import { kvGet, kvSet } from './db';
import type { Clip } from './types';

export type ReviewRating = 'again' | 'hard' | 'good' | 'easy';
interface Progress { dueAt: number; intervalDays: number; repetitions: number }
type ProgressMap = Record<string, Progress>;
const progressKey = (notebookId: string): string => `review:${notebookId}`;

/** Uses a clip's own note as the question; clips without a note do not get invented questions. */
export async function dueReviewCards(notebookId: string, clips: Clip[], now = Date.now()): Promise<Clip[]> {
  const progress = (await kvGet<ProgressMap>(progressKey(notebookId))) ?? {};
  return clips.filter((clip) => clip.kind === 'text' && clip.comment.trim() && (progress[clip.id]?.dueAt ?? 0) <= now);
}

export async function rateReviewCard(notebookId: string, clipId: string, rating: ReviewRating, now = Date.now()): Promise<void> {
  const key = progressKey(notebookId);
  const progress = (await kvGet<ProgressMap>(key)) ?? {};
  const previous = progress[clipId] ?? { dueAt: 0, intervalDays: 0, repetitions: 0 };
  let intervalDays: number;
  let repetitions: number;
  let dueAt: number;
  if (rating === 'again') {
    intervalDays = previous.intervalDays;
    repetitions = 0;
    dueAt = now + 10 * 60_000;
  } else {
    repetitions = previous.repetitions + 1;
    if (rating === 'hard') intervalDays = Math.max(1, Math.ceil((previous.intervalDays || 1) * 1.2));
    else if (rating === 'easy') intervalDays = Math.max(4, Math.ceil((previous.intervalDays || 1) * 3));
    else intervalDays = previous.repetitions === 0 ? 1 : previous.repetitions === 1 ? 3 : Math.ceil(previous.intervalDays * 2.5);
    dueAt = now + intervalDays * 24 * 60 * 60_000;
  }
  progress[clipId] = { dueAt, intervalDays, repetitions };
  await kvSet(key, progress);
}
