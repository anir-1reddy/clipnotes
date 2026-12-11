import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { Clip, Notebook, Section, StoredImage, TemplateId } from './types';

interface Schema extends DBSchema {
  notebooks: { key: string; value: Notebook };
  sections: { key: string; value: Section; indexes: { byNotebook: string } };
  clips: {
    key: string;
    value: Clip;
    indexes: { byNotebook: string; byNotebookTag: [string, string]; byNotebookKind: [string, string]; byNotebookSection: [string, string] };
  };
  images: { key: string; value: StoredImage };
  kv: { key: string; value: unknown };
}

let dbPromise: Promise<IDBPDatabase<Schema>> | undefined;

function db(): Promise<IDBPDatabase<Schema>> {
  dbPromise ??= openDB<Schema>('clipnotes', 2, {
    upgrade(d, oldVersion, _newVersion, transaction) {
      if (oldVersion < 1) {
        d.createObjectStore('notebooks', { keyPath: 'id' });
        d.createObjectStore('sections', { keyPath: 'id' }).createIndex('byNotebook', 'notebookId');
        d.createObjectStore('clips', { keyPath: 'id' }).createIndex('byNotebook', 'notebookId');
        d.createObjectStore('images', { keyPath: 'id' });
        d.createObjectStore('kv');
      }
      if (oldVersion < 2) {
        const clips = transaction.objectStore('clips');
        clips.createIndex('byNotebookTag', ['notebookId', 'tag']);
        clips.createIndex('byNotebookKind', ['notebookId', 'kind']);
        clips.createIndex('byNotebookSection', ['notebookId', 'sectionId']);
      }
    },
  });
  return dbPromise;
}

export const newId = (): string => crypto.randomUUID();

// Every context (background worker, side panel, export page) hears about writes made by the others.
const CHANNEL = 'clipnotes-changes';
const sender = new BroadcastChannel(CHANNEL);
export function notifyChanged(): void {
  sender.postMessage('changed');
}
export function onChanged(listener: () => void): () => void {
  const receiver = new BroadcastChannel(CHANNEL);
  receiver.onmessage = () => listener();
  return () => receiver.close();
}

const IMAGE_REF = /cnimg:([0-9a-f-]{36})/g;
export function imageIdsIn(markdown: string): string[] {
  return [...markdown.matchAll(IMAGE_REF)].map((m) => m[1]);
}

// ---- Notebooks ----

export async function listNotebooks(): Promise<Notebook[]> {
  const all = await (await db()).getAll('notebooks');
  return all.sort((a, b) => a.createdAt - b.createdAt);
}

export async function getNotebook(id: string): Promise<Notebook | undefined> {
  return (await db()).get('notebooks', id);
}

export async function createNotebook(title: string, template: TemplateId = 'plain'): Promise<Notebook> {
  const now = Date.now();
  const nb: Notebook = { id: newId(), title, template, createdAt: now, updatedAt: now };
  await (await db()).put('notebooks', nb);
  notifyChanged();
  return nb;
}

export async function updateNotebook(id: string, patch: Partial<Pick<Notebook, 'title' | 'template'>>): Promise<void> {
  const d = await db();
  const nb = await d.get('notebooks', id);
  if (!nb) return;
  await d.put('notebooks', { ...nb, ...patch, updatedAt: Date.now() });
  notifyChanged();
}

export async function deleteNotebook(id: string): Promise<void> {
  const d = await db();
  const clips = await d.getAllFromIndex('clips', 'byNotebook', id);
  const sections = await d.getAllFromIndex('sections', 'byNotebook', id);
  const tx = d.transaction(['notebooks', 'sections', 'clips', 'images'], 'readwrite');
  for (const c of clips) {
    for (const img of imageIdsIn(c.markdown)) void tx.objectStore('images').delete(img);
    void tx.objectStore('clips').delete(c.id);
  }
  for (const s of sections) void tx.objectStore('sections').delete(s.id);
  void tx.objectStore('notebooks').delete(id);
  await tx.done;
  notifyChanged();
}

const ACTIVE_KEY = 'activeNotebookId';

/** The notebook new clips go into. Creates a first notebook when none exists yet. */
export async function getActiveNotebook(): Promise<Notebook> {
  const stored = (await chrome.storage.local.get(ACTIVE_KEY))[ACTIVE_KEY] as string | undefined;
  if (stored) {
    const nb = await getNotebook(stored);
    if (nb) return nb;
  }
  const first = (await listNotebooks())[0] ?? (await createNotebook('My Notes'));
  await chrome.storage.local.set({ [ACTIVE_KEY]: first.id });
  return first;
}

export async function setActiveNotebook(id: string): Promise<void> {
  await chrome.storage.local.set({ [ACTIVE_KEY]: id });
  notifyChanged();
}

// ---- Sections ----

export async function listSections(notebookId: string): Promise<Section[]> {
  const all = await (await db()).getAllFromIndex('sections', 'byNotebook', notebookId);
  return all.sort((a, b) => a.order - b.order);
}

export async function createSection(notebookId: string, title: string): Promise<Section> {
  const existing = await listSections(notebookId);
  const order = existing.length ? existing[existing.length - 1].order + 1 : 0;
  const section: Section = { id: newId(), notebookId, title, order };
  await (await db()).put('sections', section);
  notifyChanged();
  return section;
}

export async function updateSection(id: string, patch: Partial<Pick<Section, 'title' | 'order'>>): Promise<void> {
  const d = await db();
  const s = await d.get('sections', id);
  if (!s) return;
  await d.put('sections', { ...s, ...patch });
  notifyChanged();
}

/** Removes the section heading; its clips move back to the top of the notebook. */
export async function deleteSection(id: string): Promise<void> {
  const d = await db();
  const s = await d.get('sections', id);
  if (!s) return;
  const clips = await d.getAllFromIndex('clips', 'byNotebook', s.notebookId);
  const tx = d.transaction(['sections', 'clips'], 'readwrite');
  for (const c of clips) if (c.sectionId === id) void tx.objectStore('clips').put({ ...c, sectionId: null });
  void tx.objectStore('sections').delete(id);
  await tx.done;
  notifyChanged();
}

// ---- Clips ----

export async function listClips(notebookId: string): Promise<Clip[]> {
  const all = await (await db()).getAllFromIndex('clips', 'byNotebook', notebookId);
  return all.sort((a, b) => a.order - b.order || a.createdAt - b.createdAt);
}

export async function listAllClips(): Promise<Clip[]> {
  return (await db()).getAll('clips');
}

export async function listAllSections(): Promise<Section[]> {
  return (await db()).getAll('sections');
}

/** Adds a validated backup in one IndexedDB transaction. */
export async function importRecords(records: { notebooks: Notebook[]; sections: Section[]; clips: Clip[]; images: StoredImage[] }): Promise<void> {
  const tx = (await db()).transaction(['notebooks', 'sections', 'clips', 'images'], 'readwrite');
  for (const notebook of records.notebooks) void tx.objectStore('notebooks').add(notebook);
  for (const section of records.sections) void tx.objectStore('sections').add(section);
  for (const clip of records.clips) void tx.objectStore('clips').add(clip);
  for (const image of records.images) void tx.objectStore('images').add(image);
  await tx.done;
  notifyChanged();
}

export async function addClip(
  input: Pick<Clip, 'notebookId' | 'kind' | 'markdown' | 'source'> & Partial<Pick<Clip, 'sectionId' | 'comment' | 'tag'>>,
): Promise<Clip> {
  const d = await db();
  const now = Date.now();
  const clip: Clip = {
    id: newId(),
    sectionId: null,
    comment: '',
    tag: 'none',
    ...input,
    order: now,
    createdAt: now,
  };
  await d.put('clips', clip);
  const nb = await d.get('notebooks', clip.notebookId);
  if (nb) await d.put('notebooks', { ...nb, updatedAt: now });
  notifyChanged();
  return clip;
}

export async function updateClip(id: string, patch: Partial<Omit<Clip, 'id'>>): Promise<void> {
  const d = await db();
  const c = await d.get('clips', id);
  if (!c) return;
  await d.put('clips', { ...c, ...patch });
  notifyChanged();
}

export async function updateClips(ids: string[], patch: Partial<Omit<Clip, 'id'>>): Promise<void> {
  const d = await db();
  const tx = d.transaction('clips', 'readwrite');
  for (const id of ids) {
    const clip = await tx.store.get(id);
    if (clip) await tx.store.put({ ...clip, ...patch });
  }
  await tx.done;
  notifyChanged();
}

/** Writes several clips in one transaction (used for reordering and regrouping). */
export async function putClips(clips: Clip[]): Promise<void> {
  const tx = (await db()).transaction('clips', 'readwrite');
  for (const c of clips) void tx.store.put(c);
  await tx.done;
  notifyChanged();
}

export async function putSections(sections: Section[]): Promise<void> {
  const tx = (await db()).transaction('sections', 'readwrite');
  for (const s of sections) void tx.store.put(s);
  await tx.done;
  notifyChanged();
}

/**
 * Replaces the notebook's section headings and moves clips to their new places in one step.
 * Used by AI organise and by its undo. Clips not mentioned keep their order and lose a section that no longer exists.
 */
export async function replaceArrangement(
  notebookId: string,
  sections: Section[],
  placement: { id: string; sectionId: string | null; order: number }[],
): Promise<void> {
  const d = await db();
  const oldSections = await d.getAllFromIndex('sections', 'byNotebook', notebookId);
  const clips = await d.getAllFromIndex('clips', 'byNotebook', notebookId);
  const kept = new Set(sections.map((s) => s.id));
  const placed = new Map(placement.map((p) => [p.id, p]));
  const tx = d.transaction(['sections', 'clips'], 'readwrite');
  for (const s of oldSections) void tx.objectStore('sections').delete(s.id);
  for (const s of sections) void tx.objectStore('sections').put(s);
  for (const c of clips) {
    const target = placed.get(c.id);
    if (target) void tx.objectStore('clips').put({ ...c, sectionId: target.sectionId, order: target.order });
    else if (c.sectionId && !kept.has(c.sectionId)) void tx.objectStore('clips').put({ ...c, sectionId: null });
  }
  await tx.done;
  notifyChanged();
}

export async function deleteClip(id: string): Promise<void> {
  await deleteClips([id]);
}

export async function deleteClips(ids: string[]): Promise<void> {
  if (!ids.length) return;
  const d = await db();
  const selected = new Set(ids);
  const all = await d.getAll('clips');
  const removed = all.filter((clip) => selected.has(clip.id));
  if (!removed.length) return;
  const retainedImages = new Set(all.filter((clip) => !selected.has(clip.id)).flatMap((clip) => imageIdsIn(clip.markdown)));
  const orphanedImages = new Set(removed.flatMap((clip) => imageIdsIn(clip.markdown)).filter((id) => !retainedImages.has(id)));
  const tx = d.transaction(['clips', 'images'], 'readwrite');
  for (const clip of removed) void tx.objectStore('clips').delete(clip.id);
  for (const imageId of orphanedImages) void tx.objectStore('images').delete(imageId);
  await tx.done;
  notifyChanged();
}

// ---- Images ----

export async function putImage(blob: Blob, size?: { width: number; height: number }): Promise<string> {
  const id = newId();
  await (await db()).put('images', { id, blob, ...size });
  return id;
}

export async function getImage(id: string): Promise<StoredImage | undefined> {
  return (await db()).get('images', id);
}

// ---- Small key/value store (exported files in transit, folder handle) ----

export async function kvGet<T>(key: string): Promise<T | undefined> {
  return (await (await db()).get('kv', key)) as T | undefined;
}
export async function kvSet(key: string, value: unknown): Promise<void> {
  await (await db()).put('kv', value, key);
}
export async function kvDelete(key: string): Promise<void> {
  await (await db()).delete('kv', key);
}
