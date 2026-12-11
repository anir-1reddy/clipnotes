// ClipNotes' own PDF viewer. Chrome's built-in viewer is closed to extensions, so PDFs are
// opened here instead: text selections keep their page number and diagrams can be snipped.
import { pdfjsLib } from './pdfjs';
import { EventBus, PDFLinkService, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';
import 'pdfjs-dist/web/pdf_viewer.css';
import './viewer.css';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { installCapture, send } from '../content/capture';
import { plainTextToMarkdown } from '../shared/plaintext';
import type { Response, Source } from '../shared/types';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const container = $<HTMLDivElement>('viewerContainer');
const message = $('message');
const pageInput = $<HTMLInputElement>('pageNumber');
const pageCount = $('pageCount');
const titleEl = $('docTitle');
const fileInput = $<HTMLInputElement>('fileInput');
const ocrButton = $<HTMLButtonElement>('ocrPage');
const ocrPanel = $<HTMLElement>('ocrPanel');
const ocrResult = $<HTMLTextAreaElement>('ocrResult');
let ocrSourcePage = 1;
let ocrSource: Source = { url: '', title: 'PDF', page: 1 };

const eventBus = new EventBus();
const linkService = new PDFLinkService({ eventBus });
const viewer = new PDFViewer({
  container,
  viewer: $<HTMLDivElement>('viewer'),
  eventBus,
  linkService,
  textLayerMode: 1,
  annotationMode: pdfjsLib.AnnotationMode.ENABLE,
});
linkService.setViewer(viewer);

let pdf: PDFDocumentProxy | null = null;
/** Where clips say they came from: the original address for web PDFs, the file name for local ones. */
let docSource: Source = { url: '', title: 'PDF' };

function showMessage(text: string, isError = false): void {
  message.textContent = text;
  message.hidden = !text;
  message.classList.toggle('error', isError);
}

const assets = (dir: string): string => chrome.runtime.getURL(`pdfjs/${dir}/`);

async function open(src: { url: string } | { data: Uint8Array; name: string }): Promise<void> {
  showMessage('Loading PDF…');
  ocrPanel.hidden = true;
  if (pdf) {
    viewer.setDocument(null as unknown as PDFDocumentProxy);
    linkService.setDocument(null);
    await pdf.loadingTask.destroy();
    pdf = null;
  }
  const name = 'url' in src ? decodeURIComponent(new URL(src.url).pathname.split('/').pop() || src.url) : src.name;
  try {
    const task = pdfjsLib.getDocument({
      ...('url' in src ? { url: src.url, withCredentials: true } : { data: src.data }),
      cMapUrl: assets('cmaps'),
      standardFontDataUrl: assets('standard_fonts'),
      wasmUrl: assets('wasm'),
      iccUrl: assets('iccs'),
    });
    pdf = await task.promise;
  } catch (err) {
    const local = 'url' in src && src.url.startsWith('file:');
    showMessage(
      local
        ? 'Chrome does not let extensions read local files directly. Use “Open file” above to pick the PDF.'
        : `This PDF could not be opened (${err instanceof Error ? err.message : String(err)}).`,
      true,
    );
    return;
  }
  const info = (await pdf.getMetadata().catch(() => null))?.info as { Title?: string } | undefined;
  const title = info?.Title?.trim() || name;
  docSource = { url: 'url' in src ? src.url : '', title };
  document.title = `${title} - ClipNotes`;
  titleEl.textContent = title;
  titleEl.title = 'url' in src ? src.url : name;
  pageCount.textContent = String(pdf.numPages);
  pageInput.max = String(pdf.numPages);
  viewer.setDocument(pdf);
  linkService.setDocument(pdf);
  showMessage('');
}

eventBus.on('pagesinit', () => {
  viewer.currentScaleValue = 'page-width';
  document.documentElement.dataset.ready = '1';
});
eventBus.on('pagechanging', (e: { pageNumber: number }) => {
  pageInput.value = String(e.pageNumber);
});

pageInput.addEventListener('change', () => {
  const n = Math.min(Math.max(1, Number(pageInput.value) || 1), pdf?.numPages ?? 1);
  viewer.currentPageNumber = n;
  pageInput.value = String(n);
});
$('zoomIn').addEventListener('click', () => viewer.increaseScale());
$('zoomOut').addEventListener('click', () => viewer.decreaseScale());
$('fitWidth').addEventListener('click', () => (viewer.currentScaleValue = 'page-width'));
$('closeOcr').addEventListener('click', () => (ocrPanel.hidden = true));
$('addOcrText').addEventListener('click', () => {
  const markdown = plainTextToMarkdown(ocrResult.value);
  if (!markdown.trim()) {
    showMessage('There is no OCR text to add.', true);
    return;
  }
  void send({ type: 'add-text', markdown, source: ocrSource }).then((res) => {
    if (res.ok) {
      ocrPanel.hidden = true;
      showMessage(`OCR text added from page ${ocrSourcePage} to ${res.notebook ?? 'notes'}.`);
    } else showMessage(res.error, true);
  });
});

ocrButton.addEventListener('click', () => {
  void (async () => {
    if (!pdf) return showMessage('Open a PDF first.', true);
    const activePdf = pdf;
    const pageNumber = viewer.currentPageNumber;
    const sourceAtStart = { ...docSource, page: pageNumber };
    ocrButton.disabled = true;
    ocrPanel.hidden = true;
    showMessage(`Rendering page ${pageNumber} for offline English OCR…`);
    let canvas: HTMLCanvasElement | undefined;
    let worker: { recognize: (image: HTMLCanvasElement) => Promise<{ data: { text: string } }>; terminate: () => Promise<unknown> } | undefined;
    try {
      const page = await activePdf.getPage(pageNumber);
      const viewportAtOne = page.getViewport({ scale: 1, rotation: viewer.pagesRotation + page.rotate });
      const scale = Math.min(3, 2600 / Math.max(viewportAtOne.width, viewportAtOne.height));
      const viewport = page.getViewport({ scale, rotation: viewer.pagesRotation + page.rotate });
      canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Could not prepare this PDF page for OCR.');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, canvasContext: context, viewport }).promise;
      const { createWorker } = await import('tesseract.js');
      worker = await createWorker('eng', 1, {
        workerPath: chrome.runtime.getURL('ocr/worker.min.js'),
        corePath: chrome.runtime.getURL('ocr/core/tesseract-core-lstm.wasm.js'),
        langPath: chrome.runtime.getURL('ocr/lang/'),
        workerBlobURL: false,
        gzip: true,
        logger: (progress) => showMessage(`OCR ${progress.status} · ${Math.round(progress.progress * 100)}%`),
      });
      const { data } = await worker.recognize(canvas);
      const text = data.text.trim();
      if (pdf !== activePdf) {
        showMessage('The open PDF changed during OCR. Run OCR again for the new document.', true);
        return;
      }
      if (!text) {
        showMessage('No readable English text was found on this page. Try a higher-quality scan.', true);
        return;
      }
      ocrSourcePage = pageNumber;
      ocrSource = sourceAtStart;
      $('ocrPageLabel').textContent = String(pageNumber);
      ocrResult.value = text;
      ocrPanel.hidden = false;
      showMessage('Review the OCR result, then add it to your notes if it looks right.');
    } catch (err) {
      showMessage(`OCR could not process this page (${err instanceof Error ? err.message : String(err)}).`, true);
    } finally {
      await worker?.terminate().catch(() => undefined);
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      ocrButton.disabled = false;
    }
  })();
});
$('openFile').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) void file.arrayBuffer().then((buf) => open({ data: new Uint8Array(buf), name: file.name }));
  fileInput.value = '';
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  const file = [...(e.dataTransfer?.files ?? [])].find((f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
  if (file) void file.arrayBuffer().then((buf) => open({ data: new Uint8Array(buf), name: file.name }));
});
window.addEventListener('resize', () => {
  if (pdf && typeof viewer.currentScaleValue === 'string' && !/^\d/.test(viewer.currentScaleValue)) {
    viewer.currentScaleValue = viewer.currentScaleValue;
  }
});

// ---- Capture ----

function pageElementOf(node: Node | null): HTMLElement | null {
  const el = node?.nodeType === 1 ? (node as Element) : (node?.parentElement ?? null);
  return el?.closest<HTMLElement>('.page[data-page-number]') ?? null;
}

/** Re-renders just the chosen rectangle at print quality instead of copying screen pixels. */
async function snipFromPdf(rect: { x: number; y: number; width: number; height: number }): Promise<Response> {
  if (!pdf) return { ok: false, error: 'Open a PDF first.' };
  // The page under the largest part of the rectangle wins when the drag crosses a page edge.
  let best: { el: HTMLElement; area: number } | null = null;
  for (const el of container.querySelectorAll<HTMLElement>('.page[data-page-number]')) {
    const r = el.getBoundingClientRect();
    const w = Math.min(rect.x + rect.width, r.right) - Math.max(rect.x, r.left);
    const h = Math.min(rect.y + rect.height, r.bottom) - Math.max(rect.y, r.top);
    if (w > 0 && h > 0 && (!best || w * h > best.area)) best = { el, area: w * h };
  }
  if (!best) return { ok: false, error: 'Drag over a page of the PDF.' };
  const pageNumber = Number(best.el.dataset.pageNumber);
  const box = (best.el.querySelector('.canvasWrapper') ?? best.el).getBoundingClientRect();
  const left = Math.max(rect.x, box.left);
  const top = Math.max(rect.y, box.top);
  const right = Math.min(rect.x + rect.width, box.right);
  const bottom = Math.min(rect.y + rect.height, box.bottom);

  const page = await pdf.getPage(pageNumber);
  const base = page.getViewport({ scale: 1, rotation: viewer.pagesRotation + page.rotate });
  // About 200 dpi, capped so a full-page snip of a huge page stays a sensible size.
  const scale = Math.min(2.8, 4200 / Math.max(base.width, base.height));
  const viewport = page.getViewport({ scale, rotation: viewer.pagesRotation + page.rotate });
  const sx = viewport.width / box.width;
  const sy = viewport.height / box.height;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round((right - left) * sx));
  canvas.height = Math.max(1, Math.round((bottom - top) * sy));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({
    canvas,
    canvasContext: ctx,
    viewport,
    transform: [1, 0, 0, 1, -Math.round((left - box.left) * sx), -Math.round((top - box.top) * sy)],
  }).promise;
  return send({
    type: 'add-image-data',
    dataUrl: canvas.toDataURL('image/png'),
    alt: `Snip from page ${pageNumber}`,
    source: { ...docSource, page: pageNumber },
  });
}

const ui = installCapture({
  getSource: (selection) => {
    const page = pageElementOf(selection?.anchorNode ?? null) ?? pageElementOf(selection?.focusNode ?? null);
    const number = page ? Number(page.dataset.pageNumber) : viewer.currentPageNumber;
    return { ...docSource, page: number };
  },
  getMarkdown: (selection) => plainTextToMarkdown(selection.toString()),
  snip: snipFromPdf,
});

$('snip').addEventListener('click', () => {
  void ui.pickArea().then(async (rect) => {
    if (!rect) return;
    const res = await snipFromPdf(rect);
    ui.toast(res.ok ? `Picture added to ${res.notebook ?? 'notes'}` : res.error, !res.ok);
  });
});

// ---- Start ----

const file = new URLSearchParams(location.search).get('file');
if (file) void open({ url: file });
else showMessage('Use “Open file” to choose a PDF, or drop one here.');
