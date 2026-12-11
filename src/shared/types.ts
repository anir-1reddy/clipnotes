import { z } from 'zod';

export type ClipTag = 'none' | 'important' | 'definition' | 'formula' | 'example' | 'question';

export const TAGS: { id: ClipTag; label: string }[] = [
  { id: 'none', label: 'No label' },
  { id: 'important', label: 'Important' },
  { id: 'definition', label: 'Definition' },
  { id: 'formula', label: 'Formula' },
  { id: 'example', label: 'Example' },
  { id: 'question', label: 'Question' },
];

export type TemplateId = 'plain' | 'cornell' | 'revision';

export const TEMPLATES: { id: TemplateId; label: string }[] = [
  { id: 'plain', label: 'Plain notes' },
  { id: 'cornell', label: 'Cornell (cue column)' },
  { id: 'revision', label: 'Revision sheet (compact)' },
];

export interface Source {
  url: string;
  title: string;
  /** Friendly name for well-known sites, e.g. "ChatGPT". */
  site?: string;
  /** 1-based page number when the clip came from a PDF. */
  page?: number;
}

export interface Notebook {
  id: string;
  title: string;
  template: TemplateId;
  createdAt: number;
  updatedAt: number;
}

export interface Section {
  id: string;
  notebookId: string;
  title: string;
  order: number;
}

export interface Clip {
  id: string;
  notebookId: string;
  /** null means the clip sits above all sections. */
  sectionId: string | null;
  order: number;
  kind: 'text' | 'image';
  /** Clip body. Stored images are referenced as ![alt](cnimg:<imageId>). */
  markdown: string;
  /** The user's own note under the clip. */
  comment: string;
  tag: ClipTag;
  source: Source;
  createdAt: number;
}

export interface StoredImage {
  id: string;
  blob: Blob;
  width?: number;
  height?: number;
}

/** Messages sent from pages and content scripts to the background worker. */
export type Request =
  | { type: 'add-text'; markdown: string; source: Source }
  | { type: 'add-image-url'; srcUrl: string; alt?: string; source: Source }
  | { type: 'add-image-data'; dataUrl: string; alt?: string; source: Source }
  | { type: 'snip'; rect: { x: number; y: number; width: number; height: number }; viewportWidth: number; source: Source }
  | { type: 'snip-active-tab' }
  | { type: 'export-pdf'; notebookId: string }
  | { type: 'export-ready'; job: string }
  | { type: 'active-pdf' }
  | { type: 'open-viewer'; url?: string; tabId?: number };

const sourceSchema = z.object({
  url: z.string().max(20_000),
  title: z.string().max(2_000),
  site: z.string().max(500).optional(),
  page: z.number().int().positive().optional(),
}).strict();
const pdfUrlSchema = z.string().url().max(20_000).refine((value) => ['http:', 'https:', 'file:'].includes(new URL(value).protocol));

/** Runtime validation for messages arriving from content scripts and extension pages. */
export const RequestSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('add-text'), markdown: z.string().min(1).max(10_000_000), source: sourceSchema }).strict(),
  z.object({ type: z.literal('add-image-url'), srcUrl: z.string().url().max(20_000), alt: z.string().max(2_000).optional(), source: sourceSchema }).strict(),
  z.object({ type: z.literal('add-image-data'), dataUrl: z.string().max(36_000_000).regex(/^data:image\//), alt: z.string().max(2_000).optional(), source: sourceSchema }).strict(),
  z.object({ type: z.literal('snip'), rect: z.object({ x: z.number().finite(), y: z.number().finite(), width: z.number().positive(), height: z.number().positive() }).strict(), viewportWidth: z.number().positive(), source: sourceSchema }).strict(),
  z.object({ type: z.literal('snip-active-tab') }).strict(),
  z.object({ type: z.literal('export-pdf'), notebookId: z.string().uuid() }).strict(),
  z.object({ type: z.literal('export-ready'), job: z.string().uuid() }).strict(),
  z.object({ type: z.literal('active-pdf') }).strict(),
  z.object({ type: z.literal('open-viewer'), url: pdfUrlSchema.optional(), tabId: z.number().int().nonnegative().optional() }).strict(),
]);

export type Response =
  | { ok: true; notebook?: string; key?: string; clipId?: string; pdfUrl?: string; tabId?: number; duplicate?: boolean }
  | { ok: false; error: string };

/** Messages sent from the background worker to a content script. */
export type ContentCommand =
  | { type: 'capture-selection' }
  | { type: 'capture-answer' }
  | { type: 'start-snip' }
  | { type: 'toast'; text: string };

