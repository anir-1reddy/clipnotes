// Renders one page of a PDF to a PNG so the layout can be looked at. Usage: node tests/render-pdf.mjs file.pdf [page] [out.png]
import { readFile, writeFile } from 'node:fs/promises';
import { createCanvas } from '@napi-rs/canvas';
const [file, pageArg = '1', out = `${file}.p${pageArg}.png`] = process.argv.slice(2);
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
const task = pdfjs.getDocument({ data: new Uint8Array(await readFile(file)), verbosity: 0 });
const doc = await task.promise;
const page = await doc.getPage(Number(pageArg));
const viewport = page.getViewport({ scale: 1.6 });
const canvas = createCanvas(viewport.width, viewport.height);
await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport }).promise;
await writeFile(out, canvas.toBuffer('image/png'));
console.log(`${out} (${doc.numPages} pages)`);
await task.destroy();
