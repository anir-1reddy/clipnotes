// Selection capture shared by the content script (any web page) and the built-in PDF viewer.
import { elementToMarkdown, findAnswer, selectionToMarkdown, siteName } from '../shared/html2md';
import type { ContentCommand, Request, Response, Source } from '../shared/types';
import { PageUi } from './ui';

export interface CaptureOptions {
  /** Where the current selection comes from. Lets the PDF viewer add a page number. */
  getSource?: (selection: Selection | null) => Source;
  /** Custom conversion of the selection to Markdown (the PDF viewer cleans up line breaks). */
  getMarkdown?: (selection: Selection) => string;
  /** Custom area capture. Without it, the background worker screenshots the visible tab. */
  snip?: (rect: { x: number; y: number; width: number; height: number }) => Promise<Response>;
}

export async function send(request: Request): Promise<Response> {
  try {
    const response = (await chrome.runtime.sendMessage(request)) as Response | undefined;
    return response ?? { ok: false, error: 'No answer from ClipNotes.' };
  } catch {
    // Happens when the extension was updated or reloaded while this page stayed open.
    return { ok: false, error: 'ClipNotes was updated. Reload this page and try again.' };
  }
}

function isEditable(node: Node | null): boolean {
  const el = node?.nodeType === 1 ? (node as Element) : node?.parentElement;
  return !!el?.closest('input, textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]');
}

export function installCapture(options: CaptureOptions = {}): PageUi {
  const ui = new PageUi();
  const defaultSource = (): Source => ({
    url: location.href,
    title: document.title || location.hostname,
    site: siteName(location.href),
  });
  const sourceOf = (sel: Selection | null): Source => (options.getSource ? options.getSource(sel) : defaultSource());

  const usableSelection = (): Selection | null => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
    // A selection with no words still counts when it holds a picture.
    if (sel.toString().trim().length < 2 && !sel.getRangeAt(0).cloneContents().querySelector('img')) return null;
    if (isEditable(sel.anchorNode)) return null;
    if (ui.element.contains(sel.anchorNode)) return null;
    return sel;
  };

  async function addSelection(): Promise<void> {
    const sel = usableSelection();
    if (!sel) {
      ui.toast('Select some text first.', true);
      return;
    }
    const markdown = options.getMarkdown ? options.getMarkdown(sel) : selectionToMarkdown(sel);
    if (!markdown.trim()) {
      ui.toast('Nothing readable in that selection.', true);
      return;
    }
    const res = await send({ type: 'add-text', markdown, source: sourceOf(sel) });
    ui.hideButton();
    if (res.ok) ui.toast(res.duplicate ? `This may be a duplicate. Added to ${res.notebook ?? 'notes'}.` : `Added to ${res.notebook ?? 'notes'}`);
    else ui.toast(res.error, true);
  }

  async function snip(): Promise<void> {
    const rect = await ui.pickArea();
    if (!rect) return;
    // Give the overlay one frame to disappear so it is not part of the picture.
    await new Promise((r) => setTimeout(r, 80));
    const res = options.snip
      ? await options.snip(rect)
      : await send({ type: 'snip', rect, viewportWidth: window.innerWidth, source: sourceOf(null) });
    if (res.ok) ui.toast(`Picture added to ${res.notebook ?? 'notes'}`);
    else ui.toast(res.error, true);
  }

  // Remember where the last right-click happened, so "Add whole answer" knows which answer is meant.
  let lastContextTarget: Element | null = null;
  document.addEventListener('contextmenu', (e) => (lastContextTarget = e.target instanceof Element ? e.target : null), true);

  async function addAnswer(): Promise<void> {
    const answer = findAnswer(lastContextTarget?.isConnected ? lastContextTarget : null);
    const markdown = answer ? elementToMarkdown(answer) : '';
    if (!markdown.trim()) {
      ui.toast('No chat answer found here. Select the text you want instead.', true);
      return;
    }
    const res = await send({ type: 'add-text', markdown, source: sourceOf(null) });
    if (res.ok) ui.toast(res.duplicate ? `This may be a duplicate. Added to ${res.notebook ?? 'notes'}.` : `Answer added to ${res.notebook ?? 'notes'}`);
    else ui.toast(res.error, true);
  }

  ui.onAdd = () => void addSelection();

  let timer: number | undefined;
  const refreshButton = (): void => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      const sel = usableSelection();
      if (!sel) {
        ui.hideButton();
        return;
      }
      const range = sel.getRangeAt(sel.rangeCount - 1);
      const rects = range.getClientRects();
      const anchor = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect();
      if (anchor.width === 0 && anchor.height === 0) {
        ui.hideButton();
        return;
      }
      ui.showButton(anchor);
    }, 120);
  };

  document.addEventListener('mouseup', (e) => {
    if (e.composedPath().includes(ui.element)) return;
    refreshButton();
  });
  document.addEventListener('keyup', (e) => {
    if (e.shiftKey || e.key === 'Shift') refreshButton();
  });
  document.addEventListener('selectionchange', () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) ui.hideButton();
  });
  window.addEventListener('scroll', () => ui.buttonVisible && refreshButton(), { passive: true, capture: true });

  chrome.runtime.onMessage.addListener((message: ContentCommand, _sender, sendResponse) => {
    // Extension pages (the PDF viewer) also see messages meant for the background worker: stay silent for those.
    if (!['capture-selection', 'capture-answer', 'start-snip', 'toast'].includes(message?.type)) return false;
    if (message.type === 'capture-selection') {
      // In pages with frames, only the frame that holds the selection answers.
      if (usableSelection()) void addSelection();
      else if (window === window.top) ui.toast('Select some text first.', true);
    } else if (message.type === 'capture-answer') {
      void addAnswer();
    } else if (message.type === 'start-snip') {
      if (window === window.top) void snip();
    } else if (message.type === 'toast') {
      if (window === window.top) ui.toast(message.text);
    }
    sendResponse({ ok: true });
    return false;
  });

  return ui;
}
