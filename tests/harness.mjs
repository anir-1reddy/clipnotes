// Shared test plumbing: a local fixture server, a browser with the extension loaded, and small helpers.
import { chromium } from 'playwright';
import http from 'node:http';
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import katex from 'katex';

export const here = path.dirname(fileURLToPath(import.meta.url));
export const root = path.resolve(here, '..');
export const dist = path.join(root, 'dist');
export const tmp = path.join(here, '.tmp');

// ---- a tiny PNG so image tests need no binary fixture ----
function crc32(buf) {
  let crc = 0xffffffff;
  for (const byte of buf) {
    let c = (crc ^ byte) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
export function makePng(width, height, color) {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = y * (width * 3 + 1) + 1 + x * 3;
      const stripe = x < width / 2 ? color : [255 - color[0], 255 - color[1], 255 - color[2]];
      raw[o] = stripe[0];
      raw[o + 1] = stripe[1];
      raw[o + 2] = stripe[2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---- a page shaped like an AI chat answer: toolbar-wrapped code, a table, KaTeX maths ----
function chatPage() {
  const inline = katex.renderToString('E = mc^2', { output: 'htmlAndMathml' });
  const display = katex.renderToString('\\int_0^1 x^2 \\, dx = \\frac{1}{3}', { output: 'htmlAndMathml', displayMode: true });
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sorting question - Chat</title>
<link rel="stylesheet" href="/katex/katex.min.css">
<style>body{font:15px/1.6 system-ui;max-width:720px;margin:30px auto} pre{background:#111;color:#eee;padding:0;border-radius:8px}
pre .bar{display:flex;justify-content:space-between;padding:4px 10px;background:#333;font-size:12px} pre code{display:block;padding:10px}
table{border-collapse:collapse} td,th{border:1px solid #999;padding:4px 8px}</style></head><body>
<div data-message-author-role="user"><p>How does binary search work?</p></div>
<div data-message-author-role="assistant" id="answer"><div class="markdown">
<h3 id="heading">Binary search</h3>
<p id="p1">Binary search halves the range on every step, so it runs in <strong>O(log n)</strong> time. ✅</p>
<pre id="codeblock"><div class="bar"><span>python</span><button>Copy code</button></div><code class="language-python">def search(a, x):
    lo, hi = 0, len(a) - 1
    while lo &lt;= hi:
        mid = (lo + hi) // 2
        if a[mid] == x:
            return mid
    return -1
</code></pre>
<table id="table"><thead><tr><th>Algorithm</th><th>Time</th></tr></thead>
<tbody><tr><td>Linear search</td><td>O(n)</td></tr><tr><td>Binary search</td><td>O(log n)</td></tr></tbody></table>
<p id="math-inline">Einstein wrote ${inline} long ago.</p>
<div id="math-block">${display}</div>
<ol id="steps"><li>Sort the array.</li><li>Compare with the middle item.</li></ol>
</div></div>
<div id="composer" contenteditable="true">draft message in the prompt box</div>
</body></html>`;
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.png': 'image/png', '.pdf': 'application/pdf', '.woff2': 'font/woff2', '.json': 'application/json' };

/** Serves tests/fixtures plus generated pages. `routes` lets a phase add its own handlers. */
export async function startServer(routes = {}) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (routes[url.pathname]) return await routes[url.pathname](req, res, url);
      if (url.pathname === '/chat') {
        res.writeHead(200, { 'content-type': TYPES['.html'] });
        return res.end(chatPage());
      }
      if (url.pathname === '/fixtures/diagram.png') {
        res.writeHead(200, { 'content-type': 'image/png' });
        return res.end(makePng(300, 200, [16, 150, 120]));
      }
      let file;
      if (url.pathname.startsWith('/fixtures/')) file = path.join(here, 'fixtures', url.pathname.slice('/fixtures/'.length));
      else if (url.pathname.startsWith('/katex/')) file = path.join(root, 'node_modules/katex/dist', url.pathname.slice('/katex/'.length));
      else if (url.pathname.startsWith('/tmp/')) file = path.join(tmp, url.pathname.slice('/tmp/'.length));
      if (!file) throw new Error('not found');
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end('not found');
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { base, close: () => new Promise((r) => server.close(r)) };
}

export async function launch() {
  const profile = path.join(tmp, 'profile');
  await rm(profile, { recursive: true, force: true });
  const downloads = path.join(tmp, 'downloads');
  await mkdir(path.join(profile, 'Default'), { recursive: true });
  await mkdir(downloads, { recursive: true });
  await writeFile(
    path.join(profile, 'Default', 'Preferences'),
    JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false, directory_upgrade: true } }),
  );
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    // Playwright disables extensions by default; opt back in so the unpacked test extension can start.
    ignoreDefaultArgs: ['--disable-extensions'],
    // No emulated viewport: screenshots must match what the page believes its size is, as in a real browser.
    viewport: null,
    acceptDownloads: true,
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`, '--window-size=1100,800'],
  });
  let [worker] = context.serviceWorkers();
  worker ??= await context.waitForEvent('serviceworker');
  // Playwright normally renames downloads to random ids. Hand control back to Chrome so the
  // extension's own file names are used; the profile preference keeps files inside tests/.tmp.
  const cdp = await context.newCDPSession(context.pages()[0] ?? (await context.newPage()));
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' });
  const extensionId = worker.url().split('/')[2];
  return { context, worker, extensionId, downloads, ext: (p) => `chrome-extension://${extensionId}/${p}` };
}

/** Builds a two-page sample PDF with wrapped text, bullets and a vector diagram at a known position. */
export async function makeSamplePdf(context, file) {
  const page = await context.newPage();
  await page.setContent(`<!doctype html><html><head><title>Plant Cells Handbook</title><style>
    @page { size: A4; margin: 0 } body { margin: 0; font: 16px/1.5 Helvetica, Arial, sans-serif; }
    .sheet { position: relative; width: 794px; height: 1122px; overflow: hidden; break-after: page; }
    .text { position: absolute; left: 100px; top: 90px; width: 420px; }
    .diagram { position: absolute; left: 100px; top: 500px; }
  </style></head><body>
  <div class="sheet">
    <div class="text">
      <h1 style="font-size:26px;margin:0 0 12px">Plant Cells</h1>
      <p style="margin:0 0 12px">Chloroplasts capture light and turn it into sugar through photo-<br>synthesis, which keeps<br>the whole plant alive.</p>
      <p style="margin:0">• Cell wall gives shape<br>• Vacuole stores water</p>
      <p style="margin:12px 0 0">Cost is 5 * 3 = 15 units_total.</p>
    </div>
    <svg class="diagram" width="300" height="150" viewBox="0 0 300 150">
      <rect width="300" height="150" fill="#fde68a"/><circle cx="75" cy="75" r="50" fill="#dc2626"/><rect x="170" y="35" width="100" height="80" fill="#1d4ed8"/>
    </svg>
  </div>
  <div class="sheet"><div class="text"><p>Mitochondria release energy on the second page.</p></div></div>
  </body></html>`);
  await page.pdf({ path: file, format: 'A4', printBackground: true, margin: { top: 0, right: 0, bottom: 0, left: 0 } });
  await page.close();
}

/** Selects text in the PDF viewer, from the line containing `from` to the line containing `to`. */
export async function selectPdfText(page, pageNumber, from, to = from) {
  await page.locator(`.page[data-page-number="${pageNumber}"] .textLayer span`).first().waitFor({ state: 'attached' });
  await page.evaluate(
    ([pageNumber, from, to]) => {
      const spans = [...document.querySelectorAll(`.page[data-page-number="${pageNumber}"] .textLayer span`)].filter((s) => s.childElementCount === 0);
      const a = spans.find((s) => s.textContent.includes(from));
      const b = spans.findLast((s) => s.textContent.includes(to));
      if (!a || !b) throw new Error(`text not found on page ${pageNumber}: ${from} / ${to}. Got: ${spans.map((s) => s.textContent).join(' | ')}`);
      const range = document.createRange();
      range.setStartBefore(a.firstChild);
      range.setEndAfter(b.lastChild);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    },
    [pageNumber, from, to],
  );
}

/** Selects from the start of one element to the end of another, like a mouse drag would. */
export async function selectRange(page, fromSelector, toSelector = fromSelector) {
  await page.evaluate(
    ([from, to]) => {
      const a = document.querySelector(from);
      const b = document.querySelector(to);
      const range = document.createRange();
      range.setStartBefore(a.firstChild ?? a);
      range.setEndAfter(b.lastChild ?? b);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    },
    [fromSelector, toSelector],
  );
}

export const addButton = (page) => page.locator('clipnotes-ui button.btn');
export const toast = (page) => page.locator('clipnotes-ui .toast.show');

/** Waits until the notebook holds more clips than `before`. Toasts can be stale, the database cannot. */
export async function waitForNewClip(worker, before, page) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const clips = await storedClips(worker);
    if (clips.length > before) return clips;
    await new Promise((r) => setTimeout(r, 100));
  }
  const shown = page ? await page.locator('clipnotes-ui .toast').textContent().catch(() => '') : '';
  throw new Error(`no new clip was stored. Last toast: ${JSON.stringify(shown)}`);
}

/** Selects, presses the on-page button and waits until the clip is really stored. */
export async function clip(page, fromSelector, toSelector) {
  const worker = page.context().serviceWorkers()[0];
  const before = (await storedClips(worker)).length;
  await selectRange(page, fromSelector, toSelector);
  await addButton(page).click();
  await waitForNewClip(worker, before, page);
  await page.evaluate(() => window.getSelection().removeAllRanges());
}

/** Reads every clip of the active notebook straight from the extension's database. */
export async function storedClips(worker) {
  return worker.evaluate(async () => {
    // Never create the database from a test: an empty one would block the extension's own setup.
    if (!(await indexedDB.databases()).some((d) => d.name === 'clipnotes')) return [];
    const db = await new Promise((resolve, reject) => {
      const r = indexedDB.open('clipnotes');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const all = (store) =>
      new Promise((resolve) => {
        const r = db.transaction(store).objectStore(store).getAll();
        r.onsuccess = () => resolve(r.result);
      });
    const clips = await all('clips');
    db.close();
    return clips.sort((a, b) => a.order - b.order).map(({ markdown, source, kind, comment, tag, sectionId }) => ({ markdown, source, kind, comment, tag, sectionId }));
  });
}

/** Lists stored pictures and, when asked, reads pixel colours at relative positions (0..1) inside one. */
export async function storedImages(worker, probe) {
  return worker.evaluate(async (probe) => {
    if (!(await indexedDB.databases()).some((d) => d.name === 'clipnotes')) return [];
    const db = await new Promise((resolve, reject) => {
      const r = indexedDB.open('clipnotes');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    const images = await new Promise((resolve) => {
      const r = db.transaction('images').objectStore('images').getAll();
      r.onsuccess = () => resolve(r.result);
    });
    db.close();
    const out = [];
    for (const img of images) {
      const entry = { id: img.id, type: img.blob.type, bytes: img.blob.size, width: img.width, height: img.height };
      if (probe && probe.id === img.id) {
        const bitmap = await createImageBitmap(img.blob);
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bitmap, 0, 0);
        entry.pixels = probe.points.map(([u, v]) => [...ctx.getImageData(Math.floor(u * bitmap.width), Math.floor(v * bitmap.height), 1, 1).data].slice(0, 3));
      }
      out.push(entry);
    }
    return out;
  }, probe);
}

export async function pdfText(file) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(await readFile(file));
  const task = pdfjs.getDocument({ data, verbosity: 0 });
  const doc = await task.promise;
  const pages = [];
  let images = 0;
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    pages.push(content.items.map((it) => it.str).join(' '));
    const ops = await page.getOperatorList();
    images += ops.fnArray.filter((fn) => fn === pdfjs.OPS.paintImageXObject || fn === pdfjs.OPS.paintInlineImageXObject).length;
  }
  const outline = await doc.getOutline();
  await task.destroy();
  // PDF text comes back with unpredictable spacing, so `squashed` drops all whitespace for comparisons.
  const text = pages.join('\n');
  return { pages, text, squashed: text.replace(/\s+/g, ''), numPages: pages.length, images, outline: outline ?? [] };
}

// ---- minimal test runner ----
const results = [];
export async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ok   ${name}`);
  } catch (err) {
    results.push({ name, ok: false });
    console.log(`  FAIL ${name}\n       ${String(err?.stack ?? err).split('\n').slice(0, 6).join('\n       ')}`);
  }
}
export function assert(condition, message) {
  if (!condition) throw new Error(message);
}
export function assertIncludes(haystack, needle, label = 'text') {
  if (!String(haystack).includes(needle)) throw new Error(`${label} is missing ${JSON.stringify(needle)}\n--- got ---\n${String(haystack).slice(0, 1500)}`);
}
export function assertPdfHas(pdf, needle) {
  if (!pdf.squashed.includes(needle.replace(/\s+/g, ''))) throw new Error(`pdf is missing ${JSON.stringify(needle)}\n--- got ---\n${pdf.text.slice(0, 1500)}`);
}
export function summary() {
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  return failed.length === 0;
}
