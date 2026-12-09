// Saving exported files to disk. Only usable from extension pages (not the background worker).
import { strToU8, zipSync } from 'fflate';
import { kvDelete, kvGet, kvSet } from './db';
import type { Request, Response } from './types';

export function safeFileName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  return cleaned.slice(0, 80) || 'Notes';
}

// ---- where files go ----

const FOLDER_KEY = 'saveFolder';
const MODE_KEY = 'saveExisting';
export type ExistingMode = 'keep' | 'replace';

export async function getSaveFolder(): Promise<FileSystemDirectoryHandle | undefined> {
  return kvGet<FileSystemDirectoryHandle>(FOLDER_KEY);
}
export async function setSaveFolder(handle: FileSystemDirectoryHandle | null): Promise<void> {
  if (handle) await kvSet(FOLDER_KEY, handle);
  else await kvDelete(FOLDER_KEY);
}
export async function getExistingMode(): Promise<ExistingMode> {
  return (await chrome.storage.local.get(MODE_KEY))[MODE_KEY] === 'replace' ? 'replace' : 'keep';
}
export async function setExistingMode(mode: ExistingMode): Promise<void> {
  await chrome.storage.local.set({ [MODE_KEY]: mode });
}

export type SaveTarget =
  | { kind: 'folder'; handle: FileSystemDirectoryHandle; existing: ExistingMode }
  | { kind: 'downloads'; notice?: string };

/**
 * Works out where the next export goes. Call it first thing in a click handler:
 * Chrome only lets a page ask for folder access while the click is still fresh.
 */
export async function prepareSave(): Promise<SaveTarget> {
  const handle = await getSaveFolder();
  if (!handle) return { kind: 'downloads' };
  try {
    let state = await handle.queryPermission({ mode: 'readwrite' });
    if (state !== 'granted') state = await handle.requestPermission({ mode: 'readwrite' });
    if (state === 'granted') return { kind: 'folder', handle, existing: await getExistingMode() };
  } catch {
    /* the folder was moved or deleted, or the request was dismissed */
  }
  return { kind: 'downloads', notice: `Chrome no longer has access to “${handle.name}”. Choose the folder again in Settings.` };
}

async function exists(dir: FileSystemDirectoryHandle, name: string): Promise<boolean> {
  try {
    await dir.getFileHandle(name);
    return true;
  } catch {
    try {
      await dir.getDirectoryHandle(name);
      return true;
    } catch {
      return false;
    }
  }
}

/** "Notes.pdf" -> "Notes (2).pdf" when the first name is taken and existing files must be kept. */
async function freeName(dir: FileSystemDirectoryHandle, name: string, existing: ExistingMode, alsoFree: (base: string) => string[] = () => []): Promise<string> {
  if (existing === 'replace') return name;
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let n = 1; n < 1000; n++) {
    const candidateBase = n === 1 ? base : `${base} (${n})`;
    const names = [`${candidateBase}${ext}`, ...alsoFree(candidateBase)];
    if (!(await Promise.all(names.map((x) => exists(dir, x)))).some(Boolean)) return names[0];
  }
  return `${base} ${Date.now()}${ext}`;
}

async function writeFile(dir: FileSystemDirectoryHandle, name: string, blob: Blob): Promise<void> {
  const file = await dir.getFileHandle(name, { create: true });
  const writable = await file.createWritable();
  await writable.write(blob);
  await writable.close();
}

function downloadFinished(id: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const check = async (): Promise<boolean> => {
      const [item] = await chrome.downloads.search({ id });
      if (item?.state === 'complete') {
        resolve(item.filename);
        return true;
      }
      if (item?.state === 'interrupted') {
        reject(new Error(`The download was interrupted (${item.error ?? 'unknown reason'}).`));
        return true;
      }
      return false;
    };
    const listener = (delta: chrome.downloads.DownloadDelta): void => {
      if (delta.id === id && delta.state) void check().then((done) => done && chrome.downloads.onChanged.removeListener(listener));
    };
    chrome.downloads.onChanged.addListener(listener);
    void check().then((done) => done && chrome.downloads.onChanged.removeListener(listener));
  });
}

/** Saves into Downloads/ClipNotes/. Returns the full path of the written file. */
async function saveToDownloads(blob: Blob, fileName: string): Promise<string> {
  const url = URL.createObjectURL(blob);
  try {
    const id = await chrome.downloads.download({ url, filename: `ClipNotes/${fileName}`, conflictAction: 'uniquify', saveAs: false });
    return await downloadFinished(id);
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

/** Saves one file and returns a description of where it went, for showing to the user. */
export async function saveFile(target: SaveTarget, blob: Blob, fileName: string): Promise<string> {
  if (target.kind === 'folder') {
    const name = await freeName(target.handle, fileName, target.existing);
    await writeFile(target.handle, name, blob);
    return `${target.handle.name}/${name}`;
  }
  return saveToDownloads(blob, fileName);
}

export interface Attachment {
  /** File name inside the attachments folder. */
  name: string;
  blob: Blob;
}

/**
 * Saves a text document together with its pictures. In a chosen folder the pictures go into a
 * sub-folder next to the document; in Downloads everything is packed into one zip file.
 * `build` receives the name of the pictures folder so the document can link to it.
 */
export async function saveWithAttachments(
  target: SaveTarget,
  baseName: string,
  extension: string,
  attachments: Attachment[],
  build: (attachmentsFolder: string) => string,
): Promise<string> {
  const folderFor = (base: string): string => `${base}-images`;
  if (!attachments.length) return saveFile(target, new Blob([build('')], { type: 'text/plain' }), `${baseName}.${extension}`);

  if (target.kind === 'folder') {
    const name = await freeName(target.handle, `${baseName}.${extension}`, target.existing, (base) => [folderFor(base)]);
    const base = name.slice(0, -(extension.length + 1));
    const images = await target.handle.getDirectoryHandle(folderFor(base), { create: true });
    for (const a of attachments) await writeFile(images, a.name, a.blob);
    await writeFile(target.handle, name, new Blob([build(folderFor(base))], { type: 'text/plain' }));
    return `${target.handle.name}/${name}`;
  }

  const entries: Record<string, Uint8Array> = { [`${baseName}.${extension}`]: strToU8(build(folderFor(baseName))) };
  for (const a of attachments) entries[`${folderFor(baseName)}/${a.name}`] = new Uint8Array(await a.blob.arrayBuffer());
  const zipped = zipSync(entries, { level: 6 });
  return saveToDownloads(new Blob([zipped as unknown as BlobPart], { type: 'application/zip' }), `${baseName}.zip`);
}

/** Asks the background worker to print the notebook and returns the finished PDF. */
export async function buildPdf(notebookId: string): Promise<Blob> {
  const res = (await chrome.runtime.sendMessage({ type: 'export-pdf', notebookId } satisfies Request)) as Response;
  if (!res.ok) throw new Error(res.error);
  const blob = await kvGet<Blob>(res.key!);
  await kvDelete(res.key!);
  if (!blob) throw new Error('The PDF could not be read back.');
  return blob;
}
