import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { z } from 'zod';
import { imageIdsIn, importRecords, listAllClips, listAllSections, listNotebooks, getImage, newId } from './db';
import type { Clip, Notebook, Section, StoredImage } from './types';

const MAX_ARCHIVE_BYTES = 250 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 300 * 1024 * 1024;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const uuid = z.string().uuid();
const notebookSchema = z.object({
  id: uuid, title: z.string().min(1).max(500), template: z.enum(['plain', 'cornell', 'revision']),
  createdAt: z.number().finite(), updatedAt: z.number().finite(),
}).strict();
const sectionSchema = z.object({ id: uuid, notebookId: uuid, title: z.string().max(500), order: z.number().finite() }).strict();
const clipSchema = z.object({
  id: uuid, notebookId: uuid, sectionId: uuid.nullable(), order: z.number().finite(), kind: z.enum(['text', 'image']),
  markdown: z.string().max(10_000_000), comment: z.string().max(1_000_000),
  tag: z.enum(['none', 'important', 'definition', 'formula', 'example', 'question']),
  source: z.object({ url: z.string().max(20_000), title: z.string().max(2_000), site: z.string().max(500).optional(), page: z.number().int().positive().optional() }).strict(),
  createdAt: z.number().finite(),
}).strict();
const manifestSchema = z.object({
  format: z.literal('clipnotes-backup'), version: z.literal(1), exportedAt: z.number().finite(),
  notebooks: z.array(notebookSchema).max(10_000), sections: z.array(sectionSchema).max(100_000),
  clips: z.array(clipSchema).max(1_000_000),
  images: z.array(z.object({ id: uuid, path: z.string(), type: z.string().startsWith('image/'), width: z.number().int().positive().optional(), height: z.number().int().positive().optional() }).strict()).max(100_000),
}).strict();

type BackupManifest = z.infer<typeof manifestSchema>;

/** Reject ZIP bombs and unsupported ZIP64 archives before the synchronous inflater allocates their contents. */
function checkZipBounds(bytes: Uint8Array): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const min = Math.max(0, bytes.byteLength - 22 - 65_535);
  let end = -1;
  for (let i = bytes.byteLength - 22; i >= min; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw new Error('This file is not a supported ZIP backup.');
  const count = view.getUint16(end + 10, true);
  const directoryBytes = view.getUint32(end + 12, true);
  const directoryOffset = view.getUint32(end + 16, true);
  if (count === 0xffff || directoryBytes === 0xffffffff || directoryOffset === 0xffffffff || count > 100_001) {
    throw new Error('This backup uses an unsupported or oversized ZIP format.');
  }
  if (directoryOffset + directoryBytes > end) throw new Error('The ZIP directory is damaged.');
  let offset = directoryOffset;
  let expanded = 0;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || view.getUint32(offset, true) !== 0x02014b50) throw new Error('The ZIP directory is damaged.');
    const compressed = view.getUint32(offset + 20, true);
    const uncompressed = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    if (compressed === 0xffffffff || uncompressed === 0xffffffff) throw new Error('ZIP64 backups are not supported yet.');
    if (uncompressed > 0 && compressed === 0) throw new Error('The ZIP has an invalid empty compressed entry.');
    expanded += uncompressed;
    if (expanded > MAX_UNCOMPRESSED_BYTES) throw new Error('The expanded backup is larger than 300 MB.');
    offset += 46 + nameLength + extraLength + commentLength;
  }
  if (offset > directoryOffset + directoryBytes) throw new Error('The ZIP directory is damaged.');
}

/** A portable ZIP backup. API keys, save-folder permissions, and other settings are deliberately excluded. */
export async function createBackup(): Promise<Blob> {
  const [notebooks, sections, clips] = await Promise.all([listNotebooks(), listAllSections(), listAllClips()]);
  const referenced = [...new Set(clips.flatMap((clip) => imageIdsIn(clip.markdown)))];
  const files: Record<string, Uint8Array> = {};
  const images: BackupManifest['images'] = [];
  for (const id of referenced) {
    const image = await getImage(id);
    if (!image) continue;
    const path = `images/${id}.bin`;
    files[path] = new Uint8Array(await image.blob.arrayBuffer());
    images.push({ id, path, type: image.blob.type || 'image/png', ...(image.width ? { width: image.width } : {}), ...(image.height ? { height: image.height } : {}) });
  }
  const manifest: BackupManifest = { format: 'clipnotes-backup', version: 1, exportedAt: Date.now(), notebooks, sections, clips, images };
  files['clipnotes-backup.json'] = strToU8(JSON.stringify(manifest));
  const bytes = zipSync(files, { level: 6 });
  return new Blob([bytes], { type: 'application/zip' });
}

/** Validates first, remaps every imported ID, then commits the complete backup atomically. */
export async function restoreBackup(file: File): Promise<number> {
  if (file.size <= 0 || file.size > MAX_ARCHIVE_BYTES) throw new Error('Choose a non-empty backup smaller than 250 MB.');
  const archive = new Uint8Array(await file.arrayBuffer());
  checkZipBounds(archive);
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(archive);
  } catch {
    throw new Error('This file is not a valid ClipNotes ZIP backup.');
  }
  const manifestFile = files['clipnotes-backup.json'];
  if (!manifestFile) throw new Error('The ZIP does not contain a ClipNotes backup manifest.');
  let raw: unknown;
  try {
    raw = JSON.parse(strFromU8(manifestFile));
  } catch {
    throw new Error('The backup manifest is not valid JSON.');
  }
  const parsed = manifestSchema.safeParse(raw);
  if (!parsed.success) throw new Error('The backup has an unsupported version or invalid data.');
  const manifest = parsed.data;

  const ensureUnique = (ids: string[], label: string): void => {
    if (new Set(ids).size !== ids.length) throw new Error(`The backup contains duplicate ${label} IDs.`);
  };
  ensureUnique(manifest.notebooks.map((x) => x.id), 'notebook');
  ensureUnique(manifest.sections.map((x) => x.id), 'section');
  ensureUnique(manifest.clips.map((x) => x.id), 'clip');
  ensureUnique(manifest.images.map((x) => x.id), 'image');
  const notebookIds = new Set(manifest.notebooks.map((x) => x.id));
  const sectionById = new Map(manifest.sections.map((section) => [section.id, section]));
  for (const section of manifest.sections) if (!notebookIds.has(section.notebookId)) throw new Error('A section refers to a missing notebook.');
  for (const clip of manifest.clips) {
    if (!notebookIds.has(clip.notebookId)) throw new Error('A clip refers to a missing notebook.');
    if (clip.sectionId && sectionById.get(clip.sectionId)?.notebookId !== clip.notebookId) throw new Error('A clip refers to an invalid section.');
  }

  const imageIds = new Map(manifest.images.map((image) => [image.id, newId()]));
  const imageRows: StoredImage[] = [];
  for (const image of manifest.images) {
    if (image.path !== `images/${image.id}.bin`) throw new Error('The backup contains an invalid image path.');
    const data = files[image.path];
    if (!data || data.byteLength > MAX_IMAGE_BYTES) throw new Error('A backup image is missing or exceeds 25 MB.');
    imageRows.push({ id: imageIds.get(image.id)!, blob: new Blob([data.buffer as ArrayBuffer], { type: image.type }), ...(image.width ? { width: image.width } : {}), ...(image.height ? { height: image.height } : {}) });
  }

  const notebookIdsNew = new Map(manifest.notebooks.map((x) => [x.id, newId()]));
  const sectionIdsNew = new Map(manifest.sections.map((x) => [x.id, newId()]));
  const clipIdsNew = new Map(manifest.clips.map((x) => [x.id, newId()]));
  const notebooks: Notebook[] = manifest.notebooks.map((x) => ({ ...x, id: notebookIdsNew.get(x.id)! }));
  const sections: Section[] = manifest.sections.map((x) => ({ ...x, id: sectionIdsNew.get(x.id)!, notebookId: notebookIdsNew.get(x.notebookId)! }));
  const clips: Clip[] = manifest.clips.map((x) => ({
    ...x,
    id: clipIdsNew.get(x.id)!,
    notebookId: notebookIdsNew.get(x.notebookId)!,
    sectionId: x.sectionId ? sectionIdsNew.get(x.sectionId)! : null,
    markdown: x.markdown.replace(/cnimg:([0-9a-f-]{36})/g, (whole, oldId: string) => imageIds.has(oldId) ? `cnimg:${imageIds.get(oldId)}` : whole),
  }));
  await importRecords({ notebooks, sections, clips, images: imageRows });
  return notebooks.length;
}
