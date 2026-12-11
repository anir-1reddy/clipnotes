// End-to-end tests. Loads the built extension into a real Chromium and drives it like a user.
// Run with: npm test   (optionally: node tests/run.mjs phase1 phase3)
import { mkdir, rm, stat, copyFile, readFile } from 'node:fs/promises';
import * as esbuild from 'esbuild';
import { unzipSync, strFromU8 } from 'fflate';
import path from 'node:path';
import { launch, startServer, tmp, summary, test, assert, assertIncludes, clip, selectRange, addButton, storedClips, storedImages, pdfText, assertPdfHas, toast, waitForNewClip, makeSamplePdf, selectPdfText, root } from './harness.mjs';

const only = process.argv.slice(2);
const wanted = (name) => only.length === 0 || only.includes(name);

await rm(tmp, { recursive: true, force: true });
await mkdir(tmp, { recursive: true });
// A stand-in for the AI service, so AI organise can be tested without a real key or any cost.
const mock = { requests: [], mode: 'ok' };
const readBody = (req) =>
  new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => resolve(data));
  });
async function mockMessages(req, res) {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, OPTIONS' };
  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors);
    return res.end();
  }
  const body = JSON.parse(await readBody(req));
  mock.requests.push({ headers: req.headers, body });
  if (mock.mode === '401') {
    res.writeHead(401, { ...cors, 'content-type': 'application/json' });
    return res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }));
  }
  const { clips } = JSON.parse(body.messages[0].content);
  const reply = (payload) => {
    res.writeHead(200, { ...cors, 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'msg_test', type: 'message', role: 'assistant', model: body.model, content: [{ type: 'text', text: JSON.stringify(payload) }], stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } }));
  };
  if (/flashcard/i.test(body.system)) {
    // One question per clip, plus a bogus entry that must be ignored.
    return reply({ cards: [...clips.map((c) => ({ clip: c.number, question: `What should you remember about item ${c.number}?` })), { clip: 99, question: 'ignored' }] });
  }
  const numbers = (re) => clips.filter((c) => re.test(c.text)).map((c) => c.number);
  const algorithms = numbers(/search|def /i);
  const biology = numbers(/photosynthesis|Calvin|CO/i).filter((n) => !algorithms.includes(n));
  // Deliberately sloppy answer: reversed order, an unknown number, a repeat, and one clip left out.
  const plan = {
    sections: [
      { title: 'Plant biology', clips: [...biology].reverse().slice(0, -1).concat(999) },
      { title: 'Algorithms', clips: [...algorithms, algorithms[0]] },
      { title: 'Empty one', clips: [] },
    ],
  };
  res.writeHead(200, { ...cors, 'content-type': 'application/json' });
  res.end(
    JSON.stringify({
      id: 'msg_test',
      type: 'message',
      role: 'assistant',
      model: body.model,
      content: [{ type: 'text', text: JSON.stringify(plan) }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 10 },
    }),
  );
}

const server = await startServer({
  '/mock/v1/messages': mockMessages,
  // A PDF address without ".pdf", like many paper and course sites use.
  '/paper/1234': async (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/pdf' });
    res.end(await readFile(path.join(tmp, 'sample.pdf')));
  },
});
const env = await launch();
const { context, worker, ext } = env;

async function openPanel() {
  const page = await context.newPage();
  await page.goto(ext('sidepanel.html'));
  await page.locator('.app').waitFor();
  return page;
}

/**
 * Clicks an export button and returns the status message that export ends with.
 * An older message may still be on screen, so only a result that follows this click's own "busy" state counts.
 */
async function runExport(panel, selector) {
  await panel.evaluate(() => {
    window.__statusLog = [];
    window.__statusObserver?.disconnect();
    const record = () => {
      const node = document.querySelector('.status');
      if (node) window.__statusLog.push([node.className, node.textContent]);
    };
    window.__statusObserver = new MutationObserver(record);
    window.__statusObserver.observe(document.querySelector('.top'), { subtree: true, childList: true, characterData: true, attributes: true });
  });
  await panel.locator(selector).click();
  const result = await panel.waitForFunction(
    () => {
      const log = window.__statusLog;
      const busyAt = log.findIndex(([cls]) => cls.includes('busy'));
      return busyAt < 0 ? null : (log.slice(busyAt).find(([cls]) => /done|error/.test(cls)) ?? null);
    },
    null,
    { timeout: 60_000 },
  );
  return (await result.jsonValue())[1].trim();
}

/** Presses Export PDF in the side panel and returns the path of the saved file. */
async function exportFromPanel(panel) {
  const text = await runExport(panel, '#export-pdf');
  assert(text.startsWith('Saved to '), `export did not finish: ${text}`);
  const file = text.slice('Saved to '.length).trim();
  assert((await stat(file)).size > 1000, 'the exported PDF is empty');
  return file;
}

let crashed = false;
try {
  if (wanted('phase1')) {
    console.log('\nPhase 1: text capture to PDF');
    const article = await context.newPage();
    await article.goto(`${server.base}/fixtures/article.html`);
    const chat = await context.newPage();
    await chat.goto(`${server.base}/chat`);

    await test('button appears for a selection and not inside typing areas', async () => {
      await article.bringToFront();
      await selectRange(article, '#intro');
      await addButton(article).waitFor({ state: 'visible' });
      await article.evaluate(() => {
        window.getSelection().removeAllRanges();
        const box = document.querySelector('#box');
        box.focus();
        box.select();
        document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      });
      await article.waitForTimeout(300);
      assert(!(await addButton(article).isVisible()), 'button showed for a textarea selection');
      await chat.bringToFront();
      await selectRange(chat, '#composer');
      await chat.waitForTimeout(300);
      assert(!(await addButton(chat).isVisible()), 'button showed inside the chat prompt box');
    });

    await test('article text keeps formatting, links and its source', async () => {
      await article.bringToFront();
      await clip(article, '#intro');
      await clip(article, '#stages', '#list');
      await clip(article, '#chem');
      await clip(article, '#unicode');
      const clips = await storedClips(worker);
      assert(clips.length === 4, `expected 4 clips, got ${clips.length}`);
      assertIncludes(clips[0].markdown, '**green plants**');
      assertIncludes(clips[0].markdown, '*chemical energy*');
      assertIncludes(clips[0].markdown, `[details page](${server.base}/fixtures/more.html)`);
      assertIncludes(clips[1].markdown, '## Two stages');
      assertIncludes(clips[1].markdown, '-   Light-dependent reactions');
      assertIncludes(clips[2].markdown, 'CO<sub>2</sub>');
      assertIncludes(clips[3].markdown, 'प्रकाश संश्लेषण');
      assert(clips[0].source.title === 'Photosynthesis basics', 'wrong source title');
      assert(clips[0].source.url.endsWith('/fixtures/article.html'), 'wrong source url');
    });

    await test('encyclopedia-style markup: formula source, footnote markers, link titles', async () => {
      await article.bringToFront();
      await clip(article, '#wiki');
      const md = (await storedClips(worker)).at(-1).markdown;
      const want = `Binary search makes $O(\\log n)$ comparisons on a [sorted array](<${server.base}/wiki/Sorted_array_(data)>) of n<sup>2</sup> items.`;
      assert(md === want, `got:  ${md}\n       want: ${want}`);
    });

    await test('AI chat answer keeps code, table and maths', async () => {
      await chat.bringToFront();
      await clip(chat, '#heading', '#steps');
      const md = (await storedClips(worker)).at(-1).markdown;
      assertIncludes(md, '### Binary search');
      assertIncludes(md, '```python\ndef search(a, x):');
      assertIncludes(md, '    while lo <= hi:');
      assert(!md.includes('Copy code'), 'the copy button text leaked into the clip');
      assertIncludes(md, '| Algorithm | Time |');
      assertIncludes(md, '| Binary search | O(log n) |');
      assertIncludes(md, '$E = mc^2$');
      assertIncludes(md, '$$\n\\int_0^1 x^2 \\, dx = \\frac{1}{3}\n$$');
      assertIncludes(md, '1.  Sort the array.');
    });

    await test('part of a code block and part of a formula are captured whole', async () => {
      await chat.evaluate(() => {
        const text = document.querySelector('#codeblock code').firstChild;
        const range = document.createRange();
        range.setStart(text, 0);
        range.setEnd(text, text.data.indexOf('\n'));
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      });
      let count = (await storedClips(worker)).length;
      await addButton(chat).click();
      let md = (await waitForNewClip(worker, count, chat)).at(-1).markdown;
      assert(md === '```python\ndef search(a, x):\n```', `partial code selection came out as: ${md}`);

      // Selecting the whole block, toolbar included, must still give only the code.
      await clip(chat, '#codeblock');
      md = (await storedClips(worker)).at(-1).markdown;
      assert(md.startsWith('```python\ndef search(a, x):\n    lo, hi') && md.endsWith('return -1\n```'), `whole code block came out as: ${md}`);

      await chat.evaluate(() => {
        const visible = document.querySelector('#math-inline .katex-html');
        const range = document.createRange();
        range.selectNodeContents(visible);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      });
      count = (await storedClips(worker)).length;
      await addButton(chat).click();
      md = (await waitForNewClip(worker, count, chat)).at(-1).markdown;
      assert(md === '$E = mc^2$', `partial formula selection came out as: ${md}`);
    });

    await test('right-click fallback stores plain text when the page script is unreachable', async () => {
      const res = await worker.evaluate(() =>
        new Promise((resolve) => {
          // Same call the menu handler makes for a page without our script (e.g. Chrome's own PDF viewer).
          chrome.contextMenus.onClicked.dispatch(
            { menuItemId: 'add-selection', selectionText: 'Plain text from the built-in viewer', pageUrl: 'https://example.com/file.pdf', editable: false },
            undefined,
          );
          setTimeout(resolve, 500);
        }),
      );
      void res;
      const last = (await storedClips(worker)).at(-1);
      assert(last.markdown === 'Plain text from the built-in viewer', `fallback clip was: ${last.markdown}`);
    });

    let panel;
    await test('side panel lists the clips with formatting and can delete one', async () => {
      panel = await openPanel();
      await panel.locator('.clip').first().waitFor();
      const count = await panel.locator('.clip').count();
      assert(count === 10, `expected 10 clip cards, got ${count}`);
      assert((await panel.locator('.clip-body .katex').count()) >= 2, 'maths was not rendered in the panel');
      assert((await panel.locator('.clip-body pre code').count()) >= 2, 'code blocks were not rendered in the panel');
      assert((await panel.locator('.clip-body table').count()) === 1, 'table was not rendered in the panel');
      await panel.locator('.clip', { hasText: 'Plain text from the built-in viewer' }).getByRole('button', { name: 'Delete clip' }).click();
      await panel.waitForFunction(() => document.querySelectorAll('.clip').length === 9);
    });

    await test('a new clip shows up in the open side panel without a reload', async () => {
      await article.bringToFront();
      await clip(article, '#title');
      await panel.waitForFunction(() => document.querySelectorAll('.clip').length === 10);
    });

    await test('Export PDF saves a real PDF with the captured content', async () => {
      await panel.bringToFront();
      const file = await exportFromPanel(panel);
      assert(file === path.join(env.downloads, 'ClipNotes', 'My Notes.pdf'), `unexpected save path: ${file}`);
      await copyFile(file, path.join(tmp, 'phase1.pdf'));
      const pdf = await pdfText(file);
      assertPdfHas(pdf, 'My Notes');
      assertPdfHas(pdf, 'green plants');
      assertPdfHas(pdf, 'Binary search');
      assertPdfHas(pdf, 'def search(a, x):');
      assertPdfHas(pdf, 'Linear search');
      assertPdfHas(pdf, 'Photosynthesis basics');
      assert(!pdf.text.includes('\\frac'), 'maths was printed as raw LaTeX instead of being typeset');
      assert(pdf.numPages >= 1 && pdf.squashed.includes(`1/${pdf.numPages}`), 'page numbers are missing from the footer');
      const tabs = context.pages().map((p) => p.url());
      assert(!tabs.some((u) => u.includes('export.html')), 'the temporary export tab was left open');
    });
  }

  if (wanted('phase2')) {
    console.log('\nPhase 2: pictures, snip and sources');
    const article = await context.newPage();
    await article.goto(`${server.base}/fixtures/article.html`);
    const before = (await storedClips(worker)).length;
    const imageId = (clipRow) => /cnimg:([0-9a-f-]{36})/.exec(clipRow.markdown)?.[1];
    const near = (rgb, want) => rgb.every((v, i) => Math.abs(v - want[i]) <= 12);

    await test('right-click "Add picture" stores the picture with its page as source', async () => {
      await article.bringToFront();
      const count = (await storedClips(worker)).length;
      await worker.evaluate(async (srcUrl) => {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        chrome.contextMenus.onClicked.dispatch({ menuItemId: 'add-image', srcUrl, pageUrl: tab.url, editable: false, mediaType: 'image' }, tab);
      }, `${server.base}/fixtures/diagram.png`);
      const last = (await waitForNewClip(worker, count, article)).at(-1);
      await toast(article).filter({ hasText: 'Picture added to My Notes' }).waitFor();
      assert(last.kind === 'image', `clip kind was ${last.kind}`);
      assert(last.source.url.endsWith('/fixtures/article.html') && last.source.title === 'Photosynthesis basics', 'picture lost its source');
      const stored = (await storedImages(worker)).find((i) => i.id === imageId(last));
      assert(stored && stored.width === 300 && stored.height === 200 && stored.type === 'image/png', `stored picture is wrong: ${JSON.stringify(stored)}`);
    });

    await test('a picture inside a text selection is copied into the notebook', async () => {
      await clip(article, '#unicode', 'figure');
      const last = (await storedClips(worker)).at(-1);
      assertIncludes(last.markdown, 'Emoji: ✅ done.');
      assert(/!\[Leaf diagram\]\(cnimg:[0-9a-f-]{36}\)/.test(last.markdown), `picture was not localised: ${last.markdown}`);
      assert(last.kind === 'text', 'mixed clip should stay a text clip');
      assert(!last.markdown.includes('typing area'), 'form field contents leaked into the clip');
    });

    await test('a selection that holds only a picture can be added too', async () => {
      await clip(article, 'figure');
      const last = (await storedClips(worker)).at(-1);
      assert(last.kind === 'image' && /^!\[Leaf diagram\]\(cnimg:/.test(last.markdown), `picture-only selection came out as: ${JSON.stringify(last)}`);
    });

    await test('snip captures exactly the dragged area', async () => {
      await article.bringToFront();
      await article.locator('#vector').scrollIntoViewIfNeeded();
      const box = await article.locator('#vector').boundingBox();
      const count = (await storedClips(worker)).length;
      await worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        chrome.commands.onCommand.dispatch('start-snip', tab);
      });
      await article.locator('clipnotes-ui .snip').waitFor({ state: 'visible' });
      await article.mouse.move(box.x, box.y);
      await article.mouse.down();
      await article.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
      await article.mouse.move(box.x + box.width, box.y + box.height, { steps: 4 });
      await article.mouse.up();
      const last = (await waitForNewClip(worker, count, article)).at(-1);
      assert(last.kind === 'image', 'snip did not create a picture clip');
      const [img] = (await storedImages(worker, { id: imageId(last), points: [[0.25, 0.5], [0.7, 0.5], [0.03, 0.06]] })).filter((i) => i.pixels);
      assert(Math.abs(img.width / img.height - 2) < 0.05, `snip has the wrong shape: ${img.width}x${img.height}`);
      assert(near(img.pixels[0], [220, 38, 38]), `expected red circle, got ${img.pixels[0]}`);
      assert(near(img.pixels[1], [29, 78, 216]), `expected blue box, got ${img.pixels[1]}`);
      assert(near(img.pixels[2], [253, 230, 138]), `expected yellow background (overlay leaked into the picture?), got ${img.pixels[2]}`);
    });

    await test('Esc cancels a snip without adding anything', async () => {
      const count = (await storedClips(worker)).length;
      await worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        chrome.commands.onCommand.dispatch('start-snip', tab);
      });
      await article.locator('clipnotes-ui .snip').waitFor({ state: 'visible' });
      await article.keyboard.press('Escape');
      await article.locator('clipnotes-ui .snip').waitFor({ state: 'hidden' });
      assert((await storedClips(worker)).length === count, 'cancelled snip still added a clip');
    });

    const panel = await openPanel();
    await test('pasting a copied picture or formatted text into the side panel adds clips', async () => {
      await panel.evaluate(async (pngUrl) => {
        const file = new File([await (await fetch(pngUrl)).blob()], 'copied.png', { type: 'image/png' });
        const withImage = new DataTransfer();
        withImage.items.add(file);
        document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: withImage, bubbles: true }));
        const withHtml = new DataTransfer();
        withHtml.setData('text/html', '<p>Copied <b>bold fact</b> from a desktop app</p>');
        withHtml.setData('text/plain', 'Copied bold fact from a desktop app');
        await new Promise((r) => setTimeout(r, 400));
        document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: withHtml, bubbles: true }));
      }, `${server.base}/fixtures/diagram.png`);
      await panel.locator('.clip', { hasText: 'bold fact' }).waitFor({ timeout: 8000 }).catch(async (err) => {
        throw new Error(`${err.message}\npanel status: ${await panel.locator('.status').textContent().catch(() => '(none)')}`);
      });
      const clips = await storedClips(worker);
      assert(clips.at(-1).markdown === 'Copied **bold fact** from a desktop app', `pasted text was: ${clips.at(-1).markdown}`);
      assert(clips.at(-2).kind === 'image' && clips.at(-2).source.title === 'Pasted from clipboard', 'pasted picture missing');
    });

    await test('side panel shows the pictures', async () => {
      assert((await storedClips(worker)).length === before + 6, 'unexpected number of clips after phase 2');
      await panel.waitForFunction(() => {
        const imgs = [...document.querySelectorAll('.clip-body img')];
        return imgs.length >= 5 && imgs.every((i) => i.complete && i.naturalWidth > 0);
      });
    });

    await test('deleting a picture clip also removes the stored picture', async () => {
      const imagesBefore = (await storedImages(worker)).length;
      await panel.locator('.clip', { has: panel.locator('img') }).last().getByRole('button', { name: 'Delete clip' }).click();
      await panel.waitForFunction((n) => document.querySelectorAll('.clip').length === n, before + 5);
      assert((await storedImages(worker)).length === imagesBefore - 1, 'orphaned picture left in storage');
    });

    await test('exported PDF contains the pictures and their source link', async () => {
      const file = await exportFromPanel(panel);
      await copyFile(file, path.join(tmp, 'phase2.pdf'));
      const pdf = await pdfText(file);
      assert(pdf.images >= 3, `expected at least 3 pictures in the PDF, found ${pdf.images}`);
      assertPdfHas(pdf, 'Source: Photosynthesis basics');
    });
  }

  if (wanted('phase3')) {
    console.log('\nPhase 3: built-in PDF viewer');
    await makeSamplePdf(context, path.join(tmp, 'sample.pdf'));
    const pdfUrl = `${server.base}/tmp/sample.pdf`;
    const imageId = (clipRow) => /cnimg:([0-9a-f-]{36})/.exec(clipRow.markdown)?.[1];
    const near = (rgb, want) => rgb.every((v, i) => Math.abs(v - want[i]) <= 12);

    await test('PDF text clean-up joins wrapped lines and keeps lists', async () => {
      await esbuild.build({ entryPoints: [path.join(root, 'src/shared/plaintext.ts')], bundle: true, format: 'esm', outfile: path.join(tmp, 'plaintext.mjs'), logLevel: 'silent' });
      const { plainTextToMarkdown } = await import(path.join(tmp, 'plaintext.mjs'));
      const eq = (input, want) => {
        const got = plainTextToMarkdown(input);
        assert(got === want, `for ${JSON.stringify(input)}\n       want ${JSON.stringify(want)}\n       got  ${JSON.stringify(got)}`);
      };
      eq('turn it into sugar through photo-\nsynthesis, which keeps\nthe plant alive.', 'turn it into sugar through photosynthesis, which keeps the plant alive.');
      eq('• Cell wall gives shape\n• Vacuole stores\nwater', '- Cell wall gives shape\n- Vacuole stores water');
      eq('1. First step\n2. Second step', '1. First step\n2. Second step');
      eq('5 * 3 = 15 units_total and a <tag> costing $4', '5 \\* 3 = 15 units\\_total and a \\<tag\\> costing \\$4');
      eq('# not a heading', '\\# not a heading');
      eq('This is a long first line of a paragraph that goes on and on\nand ends here.\nA second paragraph starts now and is also quite long indeed ok\nfinishing.', 'This is a long first line of a paragraph that goes on and on and ends here.\n\nA second paragraph starts now and is also quite long indeed ok finishing.');
    });

    const viewer = await context.newPage();
    await test('viewer opens a PDF from its address', async () => {
      await viewer.goto(ext(`viewer.html?file=${encodeURIComponent(pdfUrl)}`));
      await viewer.waitForFunction(() => document.documentElement.dataset.ready === '1');
      assert((await viewer.locator('#pageCount').textContent()) === '2', 'wrong page count');
      assert((await viewer.locator('#docTitle').textContent()) === 'Plant Cells Handbook', `title was ${await viewer.locator('#docTitle').textContent()}`);
      await viewer.locator('.page[data-page-number="1"] canvas').first().waitFor();
      await viewer.waitForTimeout(500);
      await viewer.screenshot({ path: path.join(tmp, 'viewer.png') });
    });

    await test('offline OCR previews English text and keeps its PDF page source', async () => {
      await viewer.locator('#pageNumber').fill('1');
      await viewer.locator('#pageNumber').press('Enter');
      const count = (await storedClips(worker)).length;
      await viewer.locator('#ocrPage').click();
      await viewer.waitForFunction(() => !document.querySelector('#ocrPage').disabled && !document.querySelector('#ocrPanel').hidden, null, { timeout: 120_000 });
      assertIncludes(await viewer.locator('#ocrResult').inputValue(), 'Chloroplasts');
      assert((await viewer.locator('#ocrPageLabel').textContent()) === '1', 'OCR result lost its page number');
      await viewer.locator('#addOcrText').click();
      const clipRow = (await waitForNewClip(worker, count, viewer)).at(-1);
      assert(clipRow.source.page === 1 && clipRow.source.url === pdfUrl, `OCR clip has wrong source: ${JSON.stringify(clipRow.source)}`);
      assertIncludes(clipRow.markdown.toLowerCase(), 'chloroplasts');
    });

    await test('text selected in the PDF is cleaned up and keeps its page number', async () => {
      await viewer.bringToFront();
      let count = (await storedClips(worker)).length;
      await selectPdfText(viewer, 1, 'Chloroplasts', 'Vacuole');
      await addButton(viewer).click();
      let last = (await waitForNewClip(worker, count, viewer)).at(-1);
      assertIncludes(last.markdown, 'through photosynthesis, which keeps the whole plant alive.');
      assertIncludes(last.markdown, '- Cell wall gives shape\n- Vacuole stores water');
      assert(last.source.page === 1 && last.source.url === pdfUrl && last.source.title === 'Plant Cells Handbook', `wrong source: ${JSON.stringify(last.source)}`);

      count = (await storedClips(worker)).length;
      await selectPdfText(viewer, 1, 'Cost is');
      await addButton(viewer).click();
      last = (await waitForNewClip(worker, count, viewer)).at(-1);
      assert(last.markdown === 'Cost is 5 \\* 3 = 15 units\\_total.', `special characters were not escaped: ${last.markdown}`);

      await viewer.locator('#pageNumber').fill('2');
      await viewer.locator('#pageNumber').press('Enter');
      count = (await storedClips(worker)).length;
      await selectPdfText(viewer, 2, 'Mitochondria');
      await addButton(viewer).click();
      last = (await waitForNewClip(worker, count, viewer)).at(-1);
      assert(last.markdown === 'Mitochondria release energy on the second page.', `page 2 clip was: ${last.markdown}`);
      assert(last.source.page === 2, `page 2 clip has page ${last.source.page}`);
    });

    await test('snipping a diagram re-renders it sharply from the PDF', async () => {
      await viewer.locator('#pageNumber').fill('1');
      await viewer.locator('#pageNumber').press('Enter');
      await viewer.locator('#viewerContainer').evaluate((el) => el.scrollTo(0, 0));
      const wrapper = viewer.locator('.page[data-page-number="1"] .canvasWrapper');
      // The diagram sits at 100,500 with size 300x150 on a 794x1122 sheet.
      await viewer.locator('#viewerContainer').evaluate((el, y) => el.scrollTo(0, y), 300);
      const box = await wrapper.boundingBox();
      const k = box.width / 794;
      const rect = { x: box.x + 100 * k, y: box.y + 500 * k, width: 300 * k, height: 150 * k };
      const count = (await storedClips(worker)).length;
      await viewer.locator('#snip').click();
      await viewer.locator('clipnotes-ui .snip').waitFor({ state: 'visible' });
      await viewer.mouse.move(rect.x, rect.y);
      await viewer.mouse.down();
      await viewer.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2, { steps: 3 });
      await viewer.mouse.move(rect.x + rect.width, rect.y + rect.height, { steps: 3 });
      await viewer.mouse.up();
      const last = (await waitForNewClip(worker, count, viewer)).at(-1);
      assert(last.kind === 'image' && last.source.page === 1 && last.source.url === pdfUrl, `wrong snip clip: ${JSON.stringify(last)}`);
      const [img] = (await storedImages(worker, { id: imageId(last), points: [[0.25, 0.5], [0.73, 0.5], [0.04, 0.08]] })).filter((i) => i.pixels);
      assert(img.width > 560 && img.width < 700, `snip should be about 630px wide (300px at 2.8x of 72dpi), got ${img.width}x${img.height}`);
      assert(Math.abs(img.width / img.height - 2) < 0.08, `snip has the wrong shape: ${img.width}x${img.height}`);
      assert(near(img.pixels[0], [220, 38, 38]), `expected red circle, got ${img.pixels[0]}`);
      assert(near(img.pixels[1], [29, 78, 216]), `expected blue box, got ${img.pixels[1]}`);
      assert(near(img.pixels[2], [253, 230, 138]), `expected yellow background, got ${img.pixels[2]}`);
    });

    await test('a local PDF can be opened with the file picker', async () => {
      const local = await context.newPage();
      await local.goto(ext('viewer.html'));
      assertIncludes(await local.locator('#message').textContent(), 'Open file');
      await local.locator('#fileInput').setInputFiles(path.join(tmp, 'sample.pdf'));
      await local.waitForFunction(() => document.documentElement.dataset.ready === '1');
      const count = (await storedClips(worker)).length;
      await selectPdfText(local, 1, 'Cell wall');
      await addButton(local).click();
      const last = (await waitForNewClip(worker, count, local)).at(-1);
      assert(last.markdown === '- Cell wall gives shape' && last.source.url === '' && last.source.page === 1, `local clip wrong: ${JSON.stringify(last)}`);
      await local.close();
    });

    const panel = await openPanel();
    await test('side panel offers the viewer for a PDF tab, even without ".pdf" in the address', async () => {
      const tab = await context.newPage();
      await tab.goto(`${server.base}/paper/1234`).catch(() => undefined);
      await tab.bringToFront();
      await panel.waitForFunction(() => !!document.querySelector('#pdf-banner'), null, { timeout: 10_000 });
      await panel.evaluate(() => document.querySelector('#pdf-banner button').click());
      await tab.waitForURL((u) => u.href.startsWith(ext('viewer.html')), { timeout: 10_000 });
      assert(new URL(tab.url()).searchParams.get('file') === `${server.base}/paper/1234`, `viewer got the wrong file: ${tab.url()}`);
      await tab.waitForFunction(() => document.documentElement.dataset.ready === '1');
      await panel.waitForFunction(() => !document.querySelector('#pdf-banner'));

      // The side panel's own "Snip area" button must reach the viewer page too.
      await panel.evaluate(() => document.querySelector('#snip-area').click());
      await tab.locator('clipnotes-ui .snip').waitFor({ state: 'visible' });
      await tab.keyboard.press('Escape');
      await tab.close();
    });

    await test('right-clicking a PDF link opens it in the viewer', async () => {
      const opened = context.waitForEvent('page');
      await worker.evaluate((linkUrl) => {
        chrome.contextMenus.onClicked.dispatch({ menuItemId: 'open-pdf-link', linkUrl, pageUrl: 'https://example.com/', editable: false }, undefined);
      }, pdfUrl);
      const tab = await opened;
      await tab.waitForURL((u) => u.href.startsWith(ext('viewer.html')));
      await tab.close();
    });

    await test('exported PDF cites the page numbers', async () => {
      await panel.bringToFront();
      const file = await exportFromPanel(panel);
      await copyFile(file, path.join(tmp, 'phase3.pdf'));
      const pdf = await pdfText(file);
      assertPdfHas(pdf, 'Source: Plant Cells Handbook, p. 1');
      assertPdfHas(pdf, 'Source: Plant Cells Handbook, p. 2');
      assertPdfHas(pdf, 'Cost is 5 * 3 = 15 units_total.');
      assert(pdf.images >= 1, 'the snipped diagram is missing from the PDF');
    });
  }

  if (wanted('phase4')) {
    console.log('\nPhase 4: notebooks, sections and organising');
    const panel = await openPanel();
    const article = await context.newPage();
    await article.goto(`${server.base}/fixtures/article.html`);
    const chat = await context.newPage();
    await chat.goto(`${server.base}/chat`);
    const cards = () => panel.evaluate(() => [...document.querySelectorAll('.section')].map((s) => ({
      title: s.querySelector('input.section-title')?.value ?? '',
      clips: [...s.querySelectorAll('.clip')].map((c) => (c.querySelector('.clip-body')?.textContent ?? '(editing)').trim().slice(0, 28)),
    })));
    const card = (text) => panel.locator('.clip', { hasText: text });

    await test('a new notebook becomes the place new clips go, and can be renamed', async () => {
      await panel.locator('#new-notebook').click();
      await panel.waitForFunction(() => document.querySelector('.notebook-title').value.startsWith('Notebook '));
      await panel.locator('.notebook-title').fill('Exam revision');
      await panel.locator('.notebook-title').press('Enter');
      await panel.waitForFunction(() => document.querySelector('#notebook-select').selectedOptions[0].textContent === 'Exam revision');
      await article.bringToFront();
      await clip(article, '#intro');
      assertIncludes(await toast(article).textContent(), 'Added to Exam revision');
      await clip(article, '#stages', '#list');
      await clip(article, '#chem');
      await chat.bringToFront();
      await clip(chat, '#p1');
      await clip(chat, '#codeblock');
      await panel.bringToFront();
      await panel.waitForFunction(() => document.querySelectorAll('.clip').length === 5);
    });

    await test('sections can be added, renamed and filled from a clip menu', async () => {
      await panel.locator('#add-section').click();
      await panel.locator('#add-section').click();
      await panel.waitForFunction(() => document.querySelectorAll('input.section-title').length === 2);
      await panel.locator('input.section-title').nth(0).fill('Biology');
      await panel.locator('input.section-title').nth(0).press('Enter');
      await panel.locator('input.section-title').nth(1).fill('Computing');
      await panel.locator('input.section-title').nth(1).press('Enter');
      await panel.waitForFunction(() => document.querySelector('.clip .section-select option:nth-child(3)')?.textContent === 'Computing');
      await card('Binary search halves').locator('.section-select').selectOption({ label: 'Computing' });
      await card('def search').locator('.section-select').selectOption({ label: 'Computing' });
      await card('green plants').locator('.section-select').selectOption({ label: 'Biology' });
      await panel.waitForFunction(() => document.querySelectorAll('.section:not(.loose) .clip').length === 3);
      const state = await cards();
      assert(state[1].title === 'Biology' && state[1].clips.length === 1, `Biology section wrong: ${JSON.stringify(state)}`);
      assert(state[2].title === 'Computing' && state[2].clips.length === 2, `Computing section wrong: ${JSON.stringify(state)}`);
    });

    await test('dragging a clip moves it into a section and to an exact position', async () => {
      // Drop on the section itself: goes to the end of Biology.
      await card('Two stages').locator('.grip').dragTo(panel.locator('.section', { has: panel.locator('input.section-title[value="Biology"]') }).locator('.section-head'));
      await panel.waitForFunction(() => document.querySelectorAll('.section.loose .clip').length === 1);
      let state = await cards();
      assert(state[1].clips.length === 2 && state[1].clips[1].startsWith('Two stages'), `drop on section failed: ${JSON.stringify(state)}`);

      // Drop on the upper half of a card: lands before it.
      const target = card('green plants');
      const box = await target.boundingBox();
      await card('The overall equation').locator('.grip').dragTo(target, { targetPosition: { x: box.width / 2, y: 6 } });
      await panel.waitForFunction(() => document.querySelectorAll('.section.loose .clip').length === 0);
      state = await cards();
      assert(state[1].clips[0].startsWith('The overall equation') && state[1].clips.length === 3, `drop before card failed: ${JSON.stringify(state)}`);
      assert(!(await panel.locator('.clip.dragging, .clip.drop-before, .clip.drop-after, .section.drop-target').count()), 'drag markers were left behind');
    });

    await test('up/down buttons reorder clips and sections', async () => {
      await card('The overall equation').getByRole('button', { name: 'Move clip down' }).click();
      await panel.waitForFunction(() => document.querySelectorAll('.section')[1].querySelector('.clip .clip-body').textContent.includes('green plants'));
      await panel.locator('.section', { has: panel.locator('input.section-title[value="Computing"]') }).getByRole('button', { name: 'Move section up' }).click();
      await panel.waitForFunction(() => document.querySelectorAll('input.section-title')[0].value === 'Computing');
      const stored = await storedClips(worker);
      assert(stored.filter((c) => c.sectionId).length >= 5, 'clips lost their sections');
    });

    await test('own notes, labels and edits are saved', async () => {
      const c = card('green plants');
      await c.locator('.comment-box').fill('Remember: light energy becomes **chemical** energy.');
      await c.locator('.comment-box').blur();
      await c.locator('.tag-select').selectOption('definition');
      await panel.waitForFunction(() => !!document.querySelector('.clip.tag-definition'));
      const code = panel.locator(`.clip[data-clip-id="${await card('def search').getAttribute('data-clip-id')}"]`);
      await code.getByRole('button', { name: 'Edit clip' }).click();
      const editor = code.locator('.edit-box');
      await editor.fill((await editor.inputValue()).replace('def search(a, x):', 'def binary_search(a, x):'));
      await code.getByRole('button', { name: 'Save' }).click();
      await panel.locator('.clip', { hasText: 'def binary_search' }).waitFor();
      const stored = await storedClips(worker);
      const noted = stored.find((x) => x.markdown.includes('green plants') && x.comment);
      assert(noted?.comment.includes('light energy becomes') && noted.tag === 'definition', `note or label not stored: ${JSON.stringify(noted)}`);
      assert(stored.some((x) => x.markdown.includes('def binary_search(a, x):')), 'edit not stored');
    });

    await test('exported PDF has contents, section headings, notes and labels', async () => {
      const file = await exportFromPanel(panel);
      assert(file.endsWith(path.join('ClipNotes', 'Exam revision.pdf')), `unexpected file name: ${file}`);
      await copyFile(file, path.join(tmp, 'phase4.pdf'));
      const pdf = await pdfText(file);
      assertPdfHas(pdf, 'Exam revision');
      assertPdfHas(pdf, 'CONTENTS');
      assert(!pdf.text.includes('Copy code') && !pdf.squashed.includes('pythondef'), 'code block toolbar text leaked into the clip');
      assert(pdf.squashed.indexOf('Computing') < pdf.squashed.indexOf('Biology'), 'sections are not in the arranged order');
      assert(pdf.squashed.indexOf('defbinary_search') < pdf.squashed.lastIndexOf('greenplants'), 'clips are not under their sections in order');
      assertPdfHas(pdf, 'MY NOTE');
      assertPdfHas(pdf, 'Remember: light energy becomes chemical energy.');
      assertPdfHas(pdf, 'DEFINITION');
      const titles = JSON.stringify(pdf.outline.map((o) => [o.title, (o.items ?? []).map((i) => i.title)]));
      assert(titles.includes('Computing') && titles.includes('Biology'), `PDF bookmarks are missing the sections: ${titles}`);
    });

    await test('AI organise is offered only after a key is saved in settings', async () => {
      assert(await panel.locator('#ai-setup').isVisible(), 'setup button missing before a key exists');
      const options = await context.newPage();
      await options.goto(ext('options.html'));
      await options.locator('#api-key').fill('sk-ant-test-not-a-real-key');
      await options.locator('summary', { hasText: 'Advanced' }).click();
      await options.locator('#base-url').fill(`${server.base}/mock`);
      await options.locator('#save-ai').click();
      await options.locator('.saved').waitFor();
      await options.close();
      await panel.locator('#ai-organise').waitFor();
    });

    await test('AI organise regroups clips without changing their text, and can be undone', async () => {
      const before = await cards();
      const textBefore = (await storedClips(worker)).map((c) => c.markdown).sort();
      await panel.locator('#ai-organise').click();
      await panel.locator('.status.done, .status.error').waitFor({ timeout: 30_000 });
      assertIncludes(await panel.locator('.status').textContent(), 'Organised into 3 sections');
      const req = mock.requests.at(-1);
      // SDK 1.x authenticates with a bearer header.
      assert(req.headers.authorization === 'Bearer sk-ant-test-not-a-real-key', 'the saved key was not used for the request');
      assert(req.body.model === 'claude-opus-5-5', `unexpected model ${req.body.model}`);
      assert(req.body.output_config?.format?.type === 'json_schema', `no JSON schema output format: ${JSON.stringify(req.body.output_config)}`);
      assert(req.body.output_config.effort === 'medium', 'effort not set');
      assert(req.body.fallbacks === 'default' && String(req.headers['anthropic-beta']).includes('server-side-fallback-2026-07-01'), 'refusal fallback not requested');
      const sent = JSON.parse(req.body.messages[0].content);
      assert(sent.notebook === 'Exam revision' && sent.clips.length === 5, `wrong payload: ${JSON.stringify(sent).slice(0, 300)}`);
      assert(sent.clips.some((c) => c.student_note?.includes('light energy') && c.label === 'Definition'), 'note and label were not sent as hints');
      assert(!JSON.stringify(sent).includes('data:image') && !JSON.stringify(sent).includes('cnimg:'), 'picture data leaked into the request');

      const after = await cards();
      const names = after.map((s) => s.title).filter(Boolean);
      assert(JSON.stringify(names) === JSON.stringify(['Plant biology', 'Algorithms', 'Other']), `sections after organise: ${JSON.stringify(after)}`);
      assert(after.flatMap((s) => s.clips).length === 5, 'a clip went missing');
      assert(after.find((s) => s.title === 'Other').clips.length === 1, 'the left-out clip was not kept under Other');
      assert(after.find((s) => s.title === 'Algorithms').clips.length === 2, 'a repeated number duplicated a clip');
      const textAfter = (await storedClips(worker)).map((c) => c.markdown).sort();
      assert(JSON.stringify(textAfter) === JSON.stringify(textBefore), 'clip text changed during AI organise');

      await panel.locator('#undo-organise').click();
      await panel.waitForFunction(() => document.querySelectorAll('input.section-title')[0]?.value === 'Computing');
      assert(JSON.stringify(await cards()) === JSON.stringify(before), 'undo did not restore the earlier arrangement');
      assert(!(await panel.locator('#undo-organise').count()), 'undo button stayed after undoing');
    });

    await test('a rejected key gives a clear message and changes nothing', async () => {
      const before = await cards();
      mock.mode = '401';
      await panel.locator('#ai-organise').click();
      await panel.locator('.status.error').waitFor({ timeout: 30_000 });
      assertIncludes(await panel.locator('.status').textContent(), 'API key was rejected');
      mock.mode = 'ok';
      assert(JSON.stringify(await cards()) === JSON.stringify(before), 'a failed request still rearranged clips');
    });

    await test('removing a section keeps its clips; deleting a notebook needs confirming', async () => {
      const total = await panel.locator('.clip').count();
      await panel.locator('.section', { has: panel.locator('input.section-title[value="Biology"]') }).getByRole('button', { name: 'Remove section' }).click();
      await panel.waitForFunction(() => document.querySelectorAll('input.section-title').length === 1);
      assert((await panel.locator('.clip').count()) === total, 'removing a section deleted clips');
      await panel.screenshot({ path: path.join(tmp, 'panel-wide.png'), fullPage: true });

      await panel.locator('details.more summary').click();
      await panel.locator('#delete-notebook').click();
      assert((await panel.locator('.clip').count()) === total, 'notebook was deleted without confirmation');
      await panel.locator('#confirm-delete-notebook').click();
      await panel.waitForFunction(() => ![...document.querySelector('#notebook-select').options].some((o) => o.textContent === 'Exam revision'));
      const left = await storedClips(worker);
      assert(!left.some((c) => c.markdown.includes('def binary_search')), 'clips of the deleted notebook are still stored');
    });
  }

  if (wanted('phase5')) {
    console.log('\nPhase 5: folder, layouts, exports and search');
    const panel = await openPanel();
    const article = await context.newPage();
    await article.goto(`${server.base}/fixtures/article.html`);
    const chat = await context.newPage();
    await chat.goto(`${server.base}/chat`);
    const card = (text) => panel.locator('.clip', { hasText: text });
    const openMore = () => panel.locator('details.more').evaluate((d) => (d.open = true));
    const setAi = (apiKey) =>
      worker.evaluate(([apiKey, baseUrl]) => chrome.storage.local.set({ ai: { apiKey, model: 'claude-opus-5-5', baseUrl } }), [apiKey, `${server.base}/mock`]);

    await setAi('');
    await panel.locator('#new-notebook').click();
    await panel.waitForFunction(() => document.querySelector('.notebook-title').value.startsWith('Notebook '));
    await panel.locator('.notebook-title').fill('Physics & plants');
    await panel.locator('.notebook-title').press('Enter');
    await panel.waitForFunction(() => document.querySelector('#notebook-select').selectedOptions[0].textContent === 'Physics & plants');

    await test('"Add whole answer" takes the answer that was right-clicked, not the question', async () => {
      await chat.bringToFront();
      const count = (await storedClips(worker)).length;
      await chat.locator('#p1').dispatchEvent('contextmenu');
      await worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        chrome.contextMenus.onClicked.dispatch({ menuItemId: 'add-answer', pageUrl: tab.url, frameId: 0, editable: false }, tab);
      });
      const md = (await waitForNewClip(worker, count, chat)).at(-1).markdown;
      assertIncludes(md, '### Binary search');
      assertIncludes(md, '```python\ndef search(a, x):');
      assertIncludes(md, '| Binary search | O(log n) |');
      assertIncludes(md, '$E = mc^2$');
      assert(!md.includes('How does binary search work?') && !md.includes('draft message'), `the clip includes text from outside the answer: ${md.slice(0, 200)}`);
      await toast(chat).filter({ hasText: 'Answer added to Physics & plants' }).waitFor();
    });

    await test('more clips for the following checks', async () => {
      await article.bringToFront();
      await clip(article, '#intro');
      await clip(article, 'figure');
      await chat.bringToFront();
      await clip(chat, '#math-inline');
      await panel.bringToFront();
      await panel.waitForFunction(() => document.querySelectorAll('.clip').length === 4);
      await card('green plants').locator('.comment-box').fill('What do green plants turn light energy into?');
      await card('green plants').locator('.comment-box').blur();
      await panel.locator('#add-section').click();
      await panel.locator('input.section-title').fill('Relativity');
      await panel.locator('input.section-title').press('Enter');
      await card('Einstein wrote').last().locator('.section-select').selectOption({ label: 'Relativity' });
      await panel.waitForFunction(() => document.querySelectorAll('.section:not(.loose) .clip').length === 1);
    });

    await test('search finds clips in every notebook and jumps to the right one', async () => {
      await panel.locator('#search').fill('thylakoid');
      await panel.locator('#search-results .clip').first().waitFor();
      const hits = await panel.locator('#search-results .clip').count();
      assert(hits >= 1, 'no search hits');
      const where = await panel.locator('#search-results .clip .in-notebook').first().textContent();
      assert(where.trim() !== 'In Physics & plants', `expected a hit from another notebook, got "${where}"`);
      await panel.locator('#search').fill('zzz-no-such-text');
      await panel.waitForFunction(() => document.querySelector('.results-note')?.textContent.startsWith('0 clips match'));
      await panel.locator('#search').fill('einstein');
      await panel.waitForFunction(() => document.querySelectorAll('#search-results .clip').length >= 1);
      await panel.locator('#search-results .clip .in-notebook', { hasText: 'Physics & plants' }).first().click();
      await panel.waitForFunction(() => !document.querySelector('#search-results') && document.querySelector('#search').value === '');
      assert((await panel.locator('.notebook-title').inputValue()) === 'Physics & plants', 'search did not open the notebook');
    });

    await test('search filters narrow results by section, label and source type', async () => {
      await panel.locator('#search').fill('einstein');
      await panel.locator('[aria-label="Filter by section"]').selectOption({ label: 'Physics & plants · Relativity' });
      await panel.waitForFunction(() => document.querySelectorAll('#search-results .clip').length === 1);
      await panel.locator('[aria-label="Filter by clip type"]').selectOption('image');
      await panel.waitForFunction(() => document.querySelector('.results-note')?.textContent.startsWith('0 clips match'));
      await panel.locator('[aria-label="Filter by clip type"]').selectOption('all');
      await panel.locator('[aria-label="Filter by notebook"]').selectOption('all');
      await panel.locator('[aria-label="Filter by section"]').selectOption('all');
      await panel.locator('#search').fill('');
    });

    await test('review cards use my note as the question and schedule a next review', async () => {
      await openMore();
      await panel.locator('#review-cards').click();
      await panel.locator('.review-board').waitFor();
      assertIncludes(await panel.locator('.review-question').textContent(), 'What do green plants turn light energy into?');
      await panel.locator('#show-answer').click();
      assertIncludes(await panel.locator('.review-answer').textContent(), 'green plants');
      await panel.locator('#rate-good').click();
      await panel.waitForFunction(() => document.querySelector('.status')?.textContent.includes('Review session complete'));
      await openMore();
      await panel.locator('#review-cards').click();
      await panel.waitForFunction(() => document.querySelector('.status')?.textContent.includes('No review cards are due'));
    });

    await test('Cornell and revision layouts change the PDF', async () => {
      await openMore();
      await panel.locator('#template').selectOption('cornell');
      let file = await exportFromPanel(panel);
      await copyFile(file, path.join(tmp, 'phase5-cornell.pdf'));
      let pdf = await pdfText(file);
      assertPdfHas(pdf, 'SUMMARY');
      assertPdfHas(pdf, 'What do green plants turn light energy into?');
      assertPdfHas(pdf, 'Source: Photosynthesis basics');

      await panel.locator('#template').selectOption('revision');
      file = await exportFromPanel(panel);
      await copyFile(file, path.join(tmp, 'phase5-revision.pdf'));
      pdf = await pdfText(file);
      assert(!pdf.squashed.includes('SUMMARY') && !pdf.squashed.includes('Source:'), 'revision sheet should drop the summary box and sources');
      assertPdfHas(pdf, 'Binary search halves the range');
      await panel.locator('#template').selectOption('plain');
    });

    await test('Markdown export packs the notes and their pictures into a zip', async () => {
      await openMore();
      const text = await runExport(panel, '#export-md');
      assert(text.startsWith('Saved to ') && text.endsWith('Physics & plants.zip'), `markdown export said: ${text}`);
      const files = unzipSync(new Uint8Array(await readFile(text.slice('Saved to '.length))));
      const names = Object.keys(files).sort();
      assert(JSON.stringify(names) === JSON.stringify(['Physics & plants-images/image-1.png', 'Physics & plants.md']), `zip contents: ${names}`);
      assert(files['Physics & plants-images/image-1.png'].length > 100, 'picture in the zip is empty');
      const md = strFromU8(files['Physics & plants.md']);
      assertIncludes(md, '# Physics & plants\n');
      assertIncludes(md, '## Relativity\n');
      assertIncludes(md, '![Leaf diagram](Physics%20&%20plants-images/image-1.png)');
      assertIncludes(md, '> **My note:** What do green plants turn light energy into?');
      assertIncludes(md, `*Source: [Photosynthesis basics](${server.base}/fixtures/article.html)*`);
      assertIncludes(md, '$E = mc^2$');
      assert(!md.includes('cnimg:'), 'internal picture references leaked into the Markdown');
    });

    await test('flashcards use your own notes as questions when there is no AI key', async () => {
      await openMore();
      const text = await runExport(panel, '#export-cards');
      assertIncludes(text, '(1 card for Anki)');
      assertIncludes(text, '2 clips have no note and got no card.');
      const file = text.slice('Saved to '.length, text.indexOf(' (1 card'));
      const lines = (await readFile(file, 'utf8')).split('\n').filter(Boolean);
      assert(lines[0] === '#separator:tab' && lines[1] === '#html:true' && lines[3] === '#deck:Physics & plants', `bad header: ${lines.slice(0, 4)}`);
      const rows = lines.filter((l) => !l.startsWith('#'));
      assert(rows.length === 1 && rows[0].split('\t').length === 3, `expected one three-column card, got: ${rows}`);
      const [front, back] = rows[0].split('\t');
      assertIncludes(front, 'What do green plants turn light energy into?');
      assertIncludes(back, '<strong>green plants</strong>');
    });

    await test('with an AI key every text clip gets a question, and the answers stay your clips', async () => {
      await setAi('sk-ant-test-not-a-real-key');
      await panel.locator('#ai-organise').waitFor();
      await openMore();
      const text = await runExport(panel, '#export-cards');
      assertIncludes(text, '(3 cards for Anki)');
      const sent = JSON.parse(mock.requests.at(-1).body.messages[0].content);
      assert(sent.clips.length === 2, `only the clips without a note should be sent, got ${sent.clips.length}`);
      const file = text.slice('Saved to '.length, text.indexOf(' (3 cards'));
      const rows = (await readFile(file, 'utf8')).split('\n').filter((l) => l && !l.startsWith('#'));
      assert(rows.length === 3, `expected 3 cards, got ${rows.length}`);
      assert(rows.filter((r) => r.startsWith('<p>What should you remember about item')).length === 2, 'AI questions missing');
      assert(rows.some((r) => r.includes('\\(E = mc^2\\)')), 'maths was not converted for Anki');
      assert(rows.every((r) => r.split('\t').length === 3), 'a card has stray tabs or line breaks');
      await setAi('');
    });

    await test('a chosen folder receives the files, keeps old ones by default and can replace', async () => {
      const options = await context.newPage();
      await options.goto(ext('options.html'));
      assertIncludes(await options.locator('#save-location').textContent(), 'Downloads/ClipNotes');
      // The real folder dialog cannot be automated; a private browser folder stands in for the user's pick.
      await options.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle('Study notes', { create: true });
        window.showDirectoryPicker = async () => dir;
      });
      await options.locator('#choose-folder').click();
      await options.waitForFunction(() => document.querySelector('#save-location').textContent.includes('Study notes'));
      const listing = () =>
        options.evaluate(async () => {
          const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Study notes');
          const out = {};
          const walk = async (d, prefix) => {
            for await (const [name, handle] of d.entries()) {
              if (handle.kind === 'directory') await walk(handle, `${prefix}${name}/`);
              else {
                const file = await handle.getFile();
                out[prefix + name] = { size: file.size, head: await file.slice(0, 5).text() };
              }
            }
          };
          await walk(dir, '');
          return out;
        });

      await panel.bringToFront();
      let said = await runExport(panel, '#export-pdf');
      assert(said === 'Saved to Study notes/Physics & plants.pdf', `first export did not go to the folder: ${said}`);
      said = await runExport(panel, '#export-pdf');
      assert(said === 'Saved to Study notes/Physics & plants (2).pdf', `second export should keep both files: ${said}`);
      let files = await listing();
      assert(files['Physics & plants.pdf']?.head === '%PDF-' && files['Physics & plants (2).pdf']?.head === '%PDF-', `folder contents: ${JSON.stringify(files)}`);

      await options.locator('#existing').selectOption('replace');
      await openMore();
      said = await runExport(panel, '#export-md');
      assert(said === 'Saved to Study notes/Physics & plants.md', `markdown export in the folder said: ${said}`);
      said = await runExport(panel, '#export-pdf');
      assert(said === 'Saved to Study notes/Physics & plants.pdf', `replace mode should reuse the name: ${said}`);
      files = await listing();
      const names = Object.keys(files).sort();
      assert(
        JSON.stringify(names) === JSON.stringify(['Physics & plants (2).pdf', 'Physics & plants-images/image-1.png', 'Physics & plants.md', 'Physics & plants.pdf']),
        `folder after replace + markdown: ${names}`,
      );

      await options.locator('#use-downloads').click();
      await options.waitForFunction(() => document.querySelector('#save-location').textContent.includes('Downloads/ClipNotes'));
      await options.screenshot({ path: path.join(tmp, 'options.png'), fullPage: true });
      await options.close();
      const text = await runExport(panel, '#export-pdf');
      assert(text.includes(path.join('downloads', 'ClipNotes')), `after switching back, export went to: ${text}`);
    });

    await test('bulk actions move, label and confirm deletion of selected clips', async () => {
      const clips = panel.locator('.board .clip');
      const before = await clips.count();
      assert(before >= 2, 'expected clips for bulk actions');
      await clips.nth(0).locator('.clip-select').check();
      await clips.nth(1).locator('.clip-select').check();
      await panel.locator('[aria-label="Label selected clips"]').selectOption('important');
      await panel.waitForFunction(() => [...document.querySelectorAll('.clip-select:checked')].every((box) => box.closest('.clip').querySelector('.tag-select').value === 'important'));
      await panel.locator('[aria-label="Move selected clips"]').selectOption('__none__');
      await panel.waitForFunction(() => [...document.querySelectorAll('.clip-select:checked')].every((box) => box.closest('.section').classList.contains('loose')));
      await panel.getByRole('button', { name: /Delete selected/ }).click();
      await panel.getByRole('button', { name: /Confirm delete 2/ }).click();
      await panel.waitForFunction((n) => document.querySelectorAll('.board .clip').length === n - 2, before);
    });

    await test('backup downloads full data and restore adds copies without secrets', async () => {
      const options = await context.newPage();
      await options.goto(ext('options.html'));
      const before = await panel.locator('#notebook-select option').count();
      const [download] = await Promise.all([options.waitForEvent('download'), options.locator('#download-backup').click()]);
      const file = await download.path();
      assert(file, 'backup download did not produce a file');
      const archive = unzipSync(await readFile(file));
      const manifest = JSON.parse(strFromU8(archive['clipnotes-backup.json']));
      assert(manifest.format === 'clipnotes-backup' && manifest.version === 1, 'backup manifest version is missing');
      assert(manifest.notebooks.length > 0 && manifest.clips.length > 0, 'backup omitted notebook data');
      assert(!JSON.stringify(manifest).includes('apiKey'), 'backup must not include API keys');
      await options.locator('#restore-backup').setInputFiles(file);
      await options.waitForFunction(() => document.querySelector('[role="status"]')?.textContent.startsWith('Restored '));
      await panel.waitForFunction((n) => document.querySelectorAll('#notebook-select option').length > n, before);
      await options.close();
    });
  }
} catch (err) {
  console.log(`\nTest run crashed outside a test:\n${err?.stack ?? err}`);
  crashed = true;
} finally {
  const ok = summary() && !crashed;
  await context.close();
  await server.close();
  process.exit(ok ? 0 : 1);
}
