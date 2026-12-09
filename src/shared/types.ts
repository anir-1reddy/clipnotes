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

export type Response =
  | { ok: true; notebook?: string; key?: string; clipId?: string; pdfUrl?: string; tabId?: number }
  | { ok: false; error: string };

/** Messages sent from the background worker to a content script. */
export type ContentCommand =
  | { type: 'capture-selection' }
  | { type: 'capture-answer' }
  | { type: 'start-snip' }
  | { type: 'toast'; text: string };
