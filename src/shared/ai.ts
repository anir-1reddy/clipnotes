// Optional AI helpers. They run only when the user has stored their own Claude API key,
// and they only ever decide where clips go: the clip text itself is never rewritten.
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod';
import type { AiSettings } from './settings';
import { TAGS, type Clip } from './types';

const MAX_INPUT_CHARS = 600_000;

function client(settings: AiSettings): Anthropic {
  return new Anthropic({
    apiKey: settings.apiKey,
    baseURL: settings.baseUrl || undefined,
    // The key belongs to the person using this browser and is stored only on their machine.
    dangerouslyAllowBrowser: true,
  });
}

/** Clip text as the model sees it: stored pictures become a short placeholder. */
export function clipTextForModel(clip: Clip): string {
  return clip.markdown.replace(/!\[([^\]]*)\]\(cnimg:[0-9a-f-]{36}\)/g, (_m, alt: string) => `[picture${alt ? `: ${alt}` : ''}]`);
}

function describeError(err: unknown): Error {
  if (err instanceof Anthropic.AuthenticationError) return new Error('The API key was rejected. Check it in ClipNotes settings.');
  if (err instanceof Anthropic.PermissionDeniedError) return new Error('This API key is not allowed to use the chosen model.');
  if (err instanceof Anthropic.NotFoundError) return new Error('The chosen model was not found. Check the model name in ClipNotes settings.');
  if (err instanceof Anthropic.RateLimitError) return new Error('The AI service is rate limiting this key. Wait a minute and try again.');
  if (err instanceof Anthropic.APIConnectionError) return new Error('Could not reach the AI service. Check your internet connection.');
  if (err instanceof Anthropic.APIError) return new Error(`The AI service returned an error: ${err.message}`);
  return err instanceof Error ? err : new Error(String(err));
}

const ORGANISE_SYSTEM = `You organise a student's study clips into a clear outline for revision notes.

The clips were collected while reading web pages, PDFs and AI chat answers, in the order the student happened to read them, which is rarely the best order to learn from. Each clip has a number, its text, an optional label the student gave it, an optional note the student wrote, and where it came from.

Group the clips into sections and put both the sections and the clips inside each section in the order someone should study them: foundations and definitions before the ideas that build on them, a worked example after the concept it illustrates.

- Return only clip numbers. The notes keep the clip text exactly as captured, so there is nothing to rewrite or summarise.
- Place every clip in exactly one section.
- Let the material decide how many sections there are. A handful of clips on one topic is one section; do not split for the sake of it.
- Section titles are short topic names of two to six words, written in the language the clips are written in.
- A picture-only clip shows as "[picture]" and has little text to go on. Keep it next to the clips from the same source that were captured around it, since it usually illustrates them.`;

const OrganisePlan = z.object({
  sections: z.array(z.object({ title: z.string(), clips: z.array(z.number().int()) })),
});

export interface PlannedSection {
  title: string;
  clipIds: string[];
}

/** Asks the model for an outline. `clips` must be in their current display order. */
export async function planOrganisation(settings: AiSettings, notebookTitle: string, clips: Clip[]): Promise<PlannedSection[]> {
  if (!settings.apiKey) throw new Error('Add your Claude API key in ClipNotes settings first.');
  if (clips.length < 2) throw new Error('There is nothing to organise yet. Add a few clips first.');
  const payload = clips.map((c, i) => ({
    number: i + 1,
    text: clipTextForModel(c),
    ...(c.tag !== 'none' ? { label: TAGS.find((t) => t.id === c.tag)?.label } : {}),
    ...(c.comment.trim() ? { student_note: c.comment.trim() } : {}),
    source: [c.source.site, c.source.title, c.source.page ? `page ${c.source.page}` : ''].filter(Boolean).join(', '),
  }));
  const input = JSON.stringify({ notebook: notebookTitle, clips: payload });
  if (input.length > MAX_INPUT_CHARS) {
    throw new Error('This notebook is too large to organise in one request. Split it into smaller notebooks first.');
  }

  let response;
  try {
    response = await client(settings).beta.messages.parse({
      model: settings.model,
      max_tokens: 16000,
      system: ORGANISE_SYSTEM,
      messages: [{ role: 'user', content: input }],
      output_config: { effort: 'medium', format: betaZodOutputFormat(OrganisePlan) },
      // If the model's safety checks decline a request, let the service retry it on its default fallback model.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    });
  } catch (err) {
    throw describeError(err);
  }
  if (response.stop_reason === 'refusal') throw new Error('The AI service declined to process these clips.');
  if (response.stop_reason === 'max_tokens') throw new Error('The AI answer was cut off. Try again with a smaller notebook.');
  const plan = response.parsed_output;
  if (!plan) throw new Error('The AI answer could not be read. Try again.');

  // Trust nothing: ignore unknown or repeated numbers and keep every clip that was left out.
  const seen = new Set<number>();
  const sections: PlannedSection[] = [];
  for (const s of plan.sections) {
    const ids: string[] = [];
    for (const n of s.clips) {
      if (n >= 1 && n <= clips.length && !seen.has(n)) {
        seen.add(n);
        ids.push(clips[n - 1].id);
      }
    }
    if (ids.length) sections.push({ title: s.title.trim().slice(0, 120) || 'Untitled', clipIds: ids });
  }
  if (!sections.length) throw new Error('The AI answer did not contain a usable outline. Try again.');
  const missed = clips.filter((_c, i) => !seen.has(i + 1)).map((c) => c.id);
  if (missed.length) sections.push({ title: 'Other', clipIds: missed });
  return sections;
}

const QUESTIONS_SYSTEM = `You write flashcard questions for a student's revision notes.

Each clip you receive will become the back of one flashcard exactly as it is. Write the front: one question that the clip answers, so that a student who knows the material would reply with what the clip says.

- Ask about the main idea of the clip, not a side detail.
- Make the question answerable without seeing the clip: name the topic instead of saying "this" or "the text".
- Do not put the answer in the question.
- Keep it to one sentence, in the language the clip is written in.
- Skip a clip only when it has nothing to ask about, such as a bare heading.`;

const QuestionPlan = z.object({
  cards: z.array(z.object({ clip: z.number().int(), question: z.string() })),
});

/** Writes one question per clip for flashcards. Returns clip id -> question. */
export async function planQuestions(settings: AiSettings, clips: Clip[]): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (!settings.apiKey || !clips.length) return result;
  const input = JSON.stringify({ clips: clips.map((c, i) => ({ number: i + 1, text: clipTextForModel(c) })) });
  if (input.length > MAX_INPUT_CHARS) throw new Error('This notebook is too large to write questions for in one request.');
  let response;
  try {
    response = await client(settings).beta.messages.parse({
      model: settings.model,
      max_tokens: 16000,
      system: QUESTIONS_SYSTEM,
      messages: [{ role: 'user', content: input }],
      output_config: { effort: 'medium', format: betaZodOutputFormat(QuestionPlan) },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    });
  } catch (err) {
    throw describeError(err);
  }
  if (response.stop_reason === 'refusal') throw new Error('The AI service declined to process these clips.');
  if (response.stop_reason === 'max_tokens') throw new Error('The AI answer was cut off. Try again with a smaller notebook.');
  for (const card of response.parsed_output?.cards ?? []) {
    const clip = clips[card.clip - 1];
    if (clip && card.question.trim() && !result.has(clip.id)) result.set(clip.id, card.question.trim());
  }
  return result;
}
