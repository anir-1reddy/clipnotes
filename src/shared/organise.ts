// Moving clips around: drag and drop, the up/down buttons, AI organise and its undo.
import { kvDelete, kvGet, kvSet, listClips, listSections, newId, putClips, putSections, replaceArrangement } from './db';
import type { PlannedSection } from './ai';
import type { Clip, Section } from './types';

/**
 * Moves a clip into `sectionId` (null = above all sections), placing it before `beforeClipId`
 * or at the end when that is null.
 */
export async function moveClip(clips: Clip[], clipId: string, sectionId: string | null, beforeClipId: string | null): Promise<void> {
  const moving = clips.find((c) => c.id === clipId);
  if (!moving || clipId === beforeClipId) return;
  const target = clips.filter((c) => c.sectionId === sectionId && c.id !== clipId);
  const at = beforeClipId ? target.findIndex((c) => c.id === beforeClipId) : -1;
  target.splice(at < 0 ? target.length : at, 0, { ...moving, sectionId });
  await putClips(target.map((c, i) => ({ ...c, order: i })));
}

/** Shifts a clip one place up or down inside its section. */
export async function nudgeClip(clips: Clip[], clipId: string, direction: -1 | 1): Promise<void> {
  const moving = clips.find((c) => c.id === clipId);
  if (!moving) return;
  const group = clips.filter((c) => c.sectionId === moving.sectionId);
  const from = group.findIndex((c) => c.id === clipId);
  const to = from + direction;
  if (to < 0 || to >= group.length) return;
  group.splice(to, 0, group.splice(from, 1)[0]);
  await putClips(group.map((c, i) => ({ ...c, order: i })));
}

export async function nudgeSection(sections: Section[], sectionId: string, direction: -1 | 1): Promise<void> {
  const list = [...sections];
  const from = list.findIndex((s) => s.id === sectionId);
  const to = from + direction;
  if (from < 0 || to < 0 || to >= list.length) return;
  list.splice(to, 0, list.splice(from, 1)[0]);
  await putSections(list.map((s, i) => ({ ...s, order: i })));
}

interface Snapshot {
  sections: Section[];
  clips: { id: string; sectionId: string | null; order: number }[];
}

const undoKey = (notebookId: string): string => `undo:${notebookId}`;

/** Applies an AI outline, remembering the previous arrangement so it can be restored. */
export async function applyPlan(notebookId: string, plan: PlannedSection[]): Promise<void> {
  const [sections, clips] = await Promise.all([listSections(notebookId), listClips(notebookId)]);
  const snapshot: Snapshot = { sections, clips: clips.map(({ id, sectionId, order }) => ({ id, sectionId, order })) };
  await kvSet(undoKey(notebookId), snapshot);
  const newSections: Section[] = plan.map((p, i) => ({ id: newId(), notebookId, title: p.title, order: i }));
  const placement = plan.flatMap((p, i) => p.clipIds.map((id, order) => ({ id, sectionId: newSections[i].id, order })));
  await replaceArrangement(notebookId, newSections, placement);
}

export async function canUndoOrganise(notebookId: string): Promise<boolean> {
  return (await kvGet<Snapshot>(undoKey(notebookId))) !== undefined;
}

export async function undoOrganise(notebookId: string): Promise<void> {
  const snapshot = await kvGet<Snapshot>(undoKey(notebookId));
  if (!snapshot) return;
  await kvDelete(undoKey(notebookId));
  await replaceArrangement(notebookId, snapshot.sections, snapshot.clips);
}

export async function forgetUndo(notebookId: string): Promise<void> {
  await kvDelete(undoKey(notebookId));
}
