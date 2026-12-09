// Other ways out of a notebook: a Markdown file (for Obsidian, Notion and friends) and flashcards for Anki.
import { Marked, type TokenizerAndRendererExtension } from 'marked';
import DOMPurify from 'dompurify';
import { getImage, imageIdsIn } from './db';
import { sourceLabel } from './render';
import type { Attachment } from './save';
import { TAGS, type Clip, type Notebook, type Section } from './types';

const EXTENSIONS: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/svg+xml': 'svg' };

interface Grouped {
  title: string | null;
  clips: Clip[];
}

export function groupClips(sections: Section[], clips: Clip[]): Grouped[] {
  const known = new Set(sections.map((s) => s.id));
  const groups: Grouped[] = [];
  const loose = clips.filter((c) => !c.sectionId || !known.has(c.sectionId));
  if (loose.length) groups.push({ title: null, clips: loose });
  for (const s of sections) {
    const list = clips.filter((c) => c.sectionId === s.id);
    if (list.length) groups.push({ title: s.title, clips: list });
  }
  return groups;
}

export interface MarkdownExport {
  attachments: Attachment[];
  build: (attachmentsFolder: string) => string;
}

export async function notebookToMarkdown(notebook: Notebook, sections: Section[], clips: Clip[]): Promise<MarkdownExport> {
  const fileNames = new Map<string, string>();
  const attachments: Attachment[] = [];
  for (const id of new Set(clips.flatMap((c) => imageIdsIn(c.markdown)))) {
    const stored = await getImage(id);
    if (!stored) continue;
    const name = `image-${attachments.length + 1}.${EXTENSIONS[stored.blob.type] ?? 'png'}`;
    fileNames.set(id, name);
    attachments.push({ name, blob: stored.blob });
  }

  const build = (folder: string): string => {
    const out: string[] = [`# ${notebook.title}`, ''];
    for (const group of groupClips(sections, clips)) {
      if (group.title) out.push(`## ${group.title}`, '');
      for (const clip of group.clips) {
        if (clip.tag !== 'none') out.push(`**${TAGS.find((t) => t.id === clip.tag)?.label}**`, '');
        out.push(
          clip.markdown.replace(/\(cnimg:([0-9a-f-]{36})\)/g, (whole, id: string) =>
            fileNames.has(id) ? `(${encodeURI(`${folder}/${fileNames.get(id)}`)})` : whole,
          ),
          '',
        );
        if (clip.comment.trim()) {
          const lines = clip.comment.trim().split('\n');
          out.push(`> **My note:** ${lines[0]}`, ...lines.slice(1).map((l) => `> ${l}`), '');
        }
        if (clip.source.url || clip.source.title) {
          const label = sourceLabel(clip.source).replace(/([[\]])/g, '\\$1');
          out.push(/^https?:/.test(clip.source.url) ? `*Source: [${label}](${clip.source.url})*` : `*Source: ${label}*`, '');
        }
        out.push('---', '');
      }
    }
    return out.join('\n').replace(/\n---\n\n$/, '\n');
  };
  return { attachments, build };
}

// ---- flashcards ----

// Anki typesets maths with MathJax, which wants \( \) and \[ \] around the LaTeX.
const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const ankiBlockMath: TokenizerAndRendererExtension = {
  name: 'blockMath',
  level: 'block',
  start: (src) => (src.indexOf('$$') < 0 ? undefined : src.indexOf('$$')),
  tokenizer(src) {
    const m = /^\$\$\s*([\s\S]+?)\s*\$\$(?:\n|$)/.exec(src);
    return m ? { type: 'blockMath', raw: m[0], text: m[1] } : undefined;
  },
  renderer: (token) => `<p>\\[${escapeHtml(token.text as string)}\\]</p>`,
};
const ankiInlineMath: TokenizerAndRendererExtension = {
  name: 'inlineMath',
  level: 'inline',
  start: (src) => (src.indexOf('$') < 0 ? undefined : src.indexOf('$')),
  tokenizer(src) {
    const m = /^\$(?!\s)((?:\\.|[^$\\\n])+?)(?<!\s)\$(?!\d)/.exec(src);
    return m ? { type: 'inlineMath', raw: m[0], text: m[1] } : undefined;
  },
  renderer: (token) => `\\(${escapeHtml(token.text as string)}\\)`,
};
const ankiMarked = new Marked({ gfm: true });
ankiMarked.use({ extensions: [ankiBlockMath, ankiInlineMath], renderer: { image: ({ text }) => (text ? `[picture: ${escapeHtml(text)}]` : '[picture]') } });

function ankiHtml(markdown: string): string {
  const html = DOMPurify.sanitize(ankiMarked.parse(markdown, { async: false }));
  // One card per line and tab-separated fields: no raw tabs or line breaks may survive.
  return html.replace(/\t/g, '    ').replace(/\r?\n/g, (_m, offset: number, whole: string) => (insidePre(whole, offset) ? '<br>' : ' '));
}
function insidePre(html: string, offset: number): boolean {
  return html.lastIndexOf('<pre', offset) > html.lastIndexOf('</pre>', offset);
}

export interface Flashcards {
  text: string;
  count: number;
  /** Text clips that got no card because nothing says what to ask about them. */
  skipped: number;
}

/**
 * Builds an Anki import file. A card's front is the question (the clip's own note, or an
 * AI-written question when provided) and its back is the clip itself, so answers are never invented.
 */
export function notebookToFlashcards(notebook: Notebook, clips: Clip[], aiQuestions: Map<string, string> = new Map()): Flashcards {
  const rows: string[] = [];
  let skipped = 0;
  for (const clip of clips) {
    if (clip.kind === 'image') continue; // pictures cannot travel inside a text import file
    const question = clip.comment.trim() || aiQuestions.get(clip.id)?.trim();
    if (!question) {
      skipped++;
      continue;
    }
    const back = ankiHtml(clip.markdown) + (clip.source.title ? `<br><small>${escapeHtml(sourceLabel(clip.source))}</small>` : '');
    rows.push(`${ankiHtml(question)}\t${back}\t${clip.tag === 'none' ? '' : clip.tag}`);
  }
  const header = ['#separator:tab', '#html:true', '#tags column:3', `#deck:${notebook.title.replace(/[\n\t]/g, ' ')}`];
  return { text: [...header, ...rows].join('\n') + '\n', count: rows.length, skipped };
}
