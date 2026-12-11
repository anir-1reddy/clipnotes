// Background service worker: stores captured clips, owns the right-click menu and shortcuts, and prints PDFs.
import { addClip, getActiveNotebook, kvSet, listClips, newId, putImage } from '../shared/db';
import { siteName } from '../shared/html2md';
import { plainTextToMarkdown } from '../shared/plaintext';
import { RequestSchema, type ContentCommand, type Request, type Response, type Source } from '../shared/types';

chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'add-selection', title: 'Add selection to ClipNotes', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'add-image', title: 'Add picture to ClipNotes', contexts: ['image'] });
    chrome.contextMenus.create({ id: 'snip', title: 'Snip an area to ClipNotes', contexts: ['page', 'frame', 'image', 'link'] });
    chrome.contextMenus.create({
      id: 'add-answer',
      title: 'Add whole answer to ClipNotes',
      contexts: ['page', 'frame', 'selection', 'link', 'image'],
      documentUrlPatterns: [
        '*://chatgpt.com/*',
        '*://chat.openai.com/*',
        '*://claude.ai/*',
        '*://gemini.google.com/*',
        '*://www.perplexity.ai/*',
        '*://copilot.microsoft.com/*',
      ],
    });
    chrome.contextMenus.create({
      id: 'open-pdf-link',
      title: 'Open PDF in ClipNotes viewer',
      contexts: ['link'],
      targetUrlPatterns: ['*://*/*.pdf', '*://*/*.pdf?*', '*://*/*.PDF'],
    });
  });
});

function sourceFromTab(tab: chrome.tabs.Tab | undefined, fallbackUrl = ''): Source {
  const url = tab?.url ?? fallbackUrl;
  return { url, title: tab?.title || url, site: siteName(url) };
}

async function tellTab(tabId: number, command: ContentCommand, frameId?: number): Promise<boolean> {
  try {
    await chrome.tabs.sendMessage(tabId, command, frameId === undefined ? {} : { frameId });
    return true;
  } catch {
    return false; // no content script there (browser pages, the built-in PDF viewer, the web store)
  }
}

// ---- Pictures ----

const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

async function storeImage(blob: Blob): Promise<string> {
  if (blob.size === 0) throw new Error('The picture is empty.');
  if (blob.size > MAX_IMAGE_BYTES) throw new Error('The picture is larger than 25 MB.');
  let size: { width: number; height: number } | undefined;
  try {
    const bitmap = await createImageBitmap(blob);
    size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
  } catch {
    // Vector pictures (SVG) cannot be measured here; they still display fine.
    if (!blob.type.startsWith('image/')) throw new Error('That address did not return a picture.');
  }
  return putImage(blob, size);
}

async function fetchImage(url: string): Promise<Blob> {
  if (url.startsWith('blob:')) throw new Error('This picture only exists inside its page. Use "Snip an area" instead.');
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) throw new Error(`The picture could not be downloaded (${res.status}).`);
  return res.blob();
}

const imageMarkdown = (id: string, alt = ''): string => `![${alt.replace(/[\[\]\n]/g, ' ').trim()}](cnimg:${id})`;

async function addImageClip(blob: Blob, alt: string | undefined, source: Source): Promise<Response> {
  const id = await storeImage(blob);
  const notebook = await getActiveNotebook();
  const clip = await addClip({ notebookId: notebook.id, kind: 'image', markdown: imageMarkdown(id, alt), source });
  return { ok: true, notebook: notebook.title, clipId: clip.id };
}

/** Pictures inside a text selection are copied into the notebook so the notes keep working offline. */
async function localiseImages(markdown: string): Promise<string> {
  const pattern = /!\[([^\]]*)\]\((https?:\/\/[^)\s]+|data:image\/[^)\s]+)(?:\s+"[^"]*")?\)/g;
  const urls = [...new Set([...markdown.matchAll(pattern)].map((m) => m[2]))].slice(0, 20);
  if (!urls.length) return markdown;
  const stored = new Map<string, string>();
  await Promise.all(
    urls.map(async (url) => {
      try {
        stored.set(url, await storeImage(await fetchImage(url)));
      } catch {
        /* keep the remote address when the download fails */
      }
    }),
  );
  return markdown.replace(pattern, (whole, alt: string, url: string) => (stored.has(url) ? imageMarkdown(stored.get(url)!, alt) : whole));
}

async function snip(
  windowId: number | undefined,
  rect: { x: number; y: number; width: number; height: number },
  viewportWidth: number,
  source: Source,
): Promise<Response> {
  const shot = await (windowId === undefined
    ? chrome.tabs.captureVisibleTab({ format: 'png' })
    : chrome.tabs.captureVisibleTab(windowId, { format: 'png' }));
  const bitmap = await createImageBitmap(await (await fetch(shot)).blob());
  // The screenshot is in device pixels; the rectangle is in page (CSS) pixels.
  const scale = bitmap.width / viewportWidth;
  const x = Math.max(0, Math.round(rect.x * scale));
  const y = Math.max(0, Math.round(rect.y * scale));
  const width = Math.min(bitmap.width - x, Math.round(rect.width * scale));
  const height = Math.min(bitmap.height - y, Math.round(rect.height * scale));
  if (width < 2 || height < 2) return { ok: false, error: 'That area is too small or outside the visible page.' };
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext('2d')!.drawImage(bitmap, x, y, width, height, 0, 0, width, height);
  bitmap.close();
  return addImageClip(await canvas.convertToBlob({ type: 'image/png' }), 'Snip', source);
}

async function addText(markdown: string, source: Source): Promise<Response> {
  const text = markdown.trim();
  if (!text) return { ok: false, error: 'Nothing to add.' };
  const notebook = await getActiveNotebook();
  const existing = await listClips(notebook.id);
  const duplicate = existing.some((clip) => clip.markdown.trim() === text && clip.source.url === source.url);
  const body = await localiseImages(text);
  const onlyPicture = /^!\[[^\]]*\]\(cnimg:[0-9a-f-]{36}\)$/.test(body);
  const clip = await addClip({ notebookId: notebook.id, kind: onlyPicture ? 'image' : 'text', markdown: body, source });
  return { ok: true, notebook: notebook.title, clipId: clip.id, duplicate };
}

async function activeTab(): Promise<chrome.tabs.Tab | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab;
}

async function startSnip(tab: chrome.tabs.Tab | undefined): Promise<Response> {
  if (tab?.id === undefined) return { ok: false, error: 'No page is open.' };
  const reached = await tellTab(tab.id, { type: 'start-snip' }, 0);
  return reached ? { ok: true } : { ok: false, error: 'This page cannot be snipped. Browser pages and the built-in PDF viewer are off limits to extensions.' };
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  void (async () => {
    if (info.menuItemId === 'add-selection') {
      const reached = tab?.id !== undefined && (await tellTab(tab.id, { type: 'capture-selection' }, info.frameId));
      // Where our script cannot run, Chrome still hands over the selected text without formatting.
      if (!reached && info.selectionText) await addText(plainTextToMarkdown(info.selectionText), sourceFromTab(tab, info.pageUrl));
    } else if (info.menuItemId === 'add-image' && info.srcUrl) {
      let message: string;
      try {
        const res = await addImageClip(await fetchImage(info.srcUrl), undefined, sourceFromTab(tab, info.pageUrl));
        message = res.ok ? `Picture added to ${res.notebook}` : res.error;
      } catch (err) {
        message = err instanceof Error ? err.message : String(err);
      }
      if (tab?.id !== undefined) await tellTab(tab.id, { type: 'toast', text: message }, 0);
    } else if (info.menuItemId === 'add-answer') {
      if (tab?.id !== undefined) await tellTab(tab.id, { type: 'capture-answer' }, info.frameId);
    } else if (info.menuItemId === 'snip') {
      await startSnip(tab);
    } else if (info.menuItemId === 'open-pdf-link' && info.linkUrl) {
      await chrome.tabs.create({ url: viewerUrl(info.linkUrl), index: tab ? tab.index + 1 : undefined });
    }
  })();
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (tab?.id === undefined) return;
  if (command === 'add-selection') void tellTab(tab.id, { type: 'capture-selection' });
  if (command === 'start-snip') void startSnip(tab);
});

// ---- PDF viewer ----
// Chrome's built-in PDF viewer cannot be scripted, so PDFs are offered in our own viewer page.

const viewerUrl = (pdfUrl?: string): string =>
  chrome.runtime.getURL('viewer.html') + (pdfUrl ? `?file=${encodeURIComponent(pdfUrl)}` : '');

const pdfKey = (tabId: number): string => `pdf:${tabId}`;

// Many PDF links do not end in ".pdf", so remember which tabs were served a PDF.
chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0) return undefined;
    const type = details.responseHeaders?.find((h) => h.name.toLowerCase() === 'content-type')?.value ?? '';
    if (/application\/(x-)?pdf/i.test(type)) void chrome.storage.session.set({ [pdfKey(details.tabId)]: details.url });
    else void chrome.storage.session.remove(pdfKey(details.tabId));
    return undefined;
  },
  { urls: ['<all_urls>'], types: ['main_frame'] },
  ['responseHeaders'],
);
chrome.tabs.onRemoved.addListener((tabId) => void chrome.storage.session.remove(pdfKey(tabId)));

async function pdfUrlOf(tab: chrome.tabs.Tab | undefined): Promise<string | undefined> {
  if (tab?.id === undefined || !tab.url || tab.url.startsWith(chrome.runtime.getURL(''))) return undefined;
  const seen = (await chrome.storage.session.get(pdfKey(tab.id)))[pdfKey(tab.id)] as string | undefined;
  if (seen && seen === tab.url) return seen;
  return /^(https?|file):.*\.pdf([?#].*)?$/i.test(tab.url) ? tab.url : undefined;
}

// ---- PDF export ----
// The export page lays the notebook out as HTML; Chrome's own print engine turns it into the PDF.

const exportWaiters = new Map<string, () => void>();

function base64ToBlob(base64: string, type: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type });
}

const FOOTER =
  '<div style="font-size:8px;width:100%;text-align:center;color:#888;font-family:system-ui,sans-serif;">' +
  '<span class="pageNumber"></span> / <span class="totalPages"></span></div>';

async function exportPdf(notebookId: string): Promise<Response> {
  const job = newId();
  const ready = new Promise<void>((resolve, reject) => {
    exportWaiters.set(job, resolve);
    setTimeout(() => reject(new Error('The notes page took too long to load.')), 45_000);
  });
  const url = chrome.runtime.getURL(`export.html?notebook=${encodeURIComponent(notebookId)}&job=${job}`);
  const tab = await chrome.tabs.create({ url, active: false });
  const target = { tabId: tab.id! };
  try {
    await ready;
    await chrome.debugger.attach(target, '1.3');
    try {
      const result = (await chrome.debugger.sendCommand(target, 'Page.printToPDF', {
        printBackground: true,
        preferCSSPageSize: true,
        displayHeaderFooter: true,
        headerTemplate: '<span></span>',
        footerTemplate: FOOTER,
        generateDocumentOutline: true,
      })) as { data: string };
      const key = `export:${job}`;
      await kvSet(key, base64ToBlob(result.data, 'application/pdf'));
      return { ok: true, key };
    } finally {
      await chrome.debugger.detach(target).catch(() => undefined);
    }
  } finally {
    exportWaiters.delete(job);
    await chrome.tabs.remove(tab.id!).catch(() => undefined);
  }
}

// ---- Messages from pages ----

async function handle(request: Request, sender: chrome.runtime.MessageSender): Promise<Response> {
  switch (request.type) {
    case 'add-text':
      return addText(request.markdown, request.source);
    case 'add-image-url':
      return addImageClip(await fetchImage(request.srcUrl), request.alt, request.source);
    case 'add-image-data':
      return addImageClip(await (await fetch(request.dataUrl)).blob(), request.alt, request.source);
    case 'snip':
      return snip(sender.tab?.windowId, request.rect, request.viewportWidth, request.source);
    case 'snip-active-tab':
      return startSnip(await activeTab());
    case 'active-pdf': {
      const tab = await activeTab();
      return { ok: true, pdfUrl: await pdfUrlOf(tab), tabId: tab?.id };
    }
    case 'open-viewer':
      // Replace the tab that shows the PDF, or open an empty viewer for picking a local file.
      if (request.url && request.tabId !== undefined) await chrome.tabs.update(request.tabId, { url: viewerUrl(request.url) });
      else await chrome.tabs.create({ url: viewerUrl(request.url) });
      return { ok: true };
    case 'export-pdf':
      return exportPdf(request.notebookId);
    case 'export-ready':
      exportWaiters.get(request.job)?.();
      return { ok: true };
    default:
      return { ok: false, error: 'This action is not available yet.' };
  }
}

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
  const parsed = RequestSchema.safeParse(raw);
  if (!parsed.success) {
    sendResponse({ ok: false, error: 'Invalid ClipNotes request.' } satisfies Response);
    return false;
  }
  const request = parsed.data as Request;
  const extensionPage = sender.url?.startsWith(chrome.runtime.getURL('')) ?? false;
  if (!extensionPage && !['add-text', 'add-image-url', 'add-image-data', 'snip'].includes(request.type)) {
    sendResponse({ ok: false, error: 'This action is only available from ClipNotes.' } satisfies Response);
    return false;
  }
  handle(request, sender).then(sendResponse, (err: unknown) =>
    sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) } satisfies Response),
  );
  return true;
});
