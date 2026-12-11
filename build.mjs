// Builds the extension into dist/. Run: node build.mjs
import * as esbuild from 'esbuild';
import { cp, rm, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const out = 'dist';
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
await cp('static', out, { recursive: true });

const common = {
  bundle: true,
  sourcemap: true,
  minify: true,
  target: 'chrome120',
  logLevel: 'warning',
  outdir: out,
  loader: { '.woff2': 'file', '.woff': 'file', '.ttf': 'file', '.svg': 'dataurl', '.gif': 'dataurl' },
  assetNames: 'assets/[name]',
  define: { 'process.env.NODE_ENV': '"production"' },
};

const pages = {
  sidepanel: 'src/sidepanel/main.tsx',
  export: 'src/export/main.ts',
  viewer: 'src/viewer/main.ts',
  options: 'src/options/main.tsx',
};
const pageEntries = Object.fromEntries(Object.entries(pages).filter(([, p]) => existsSync(p)));

await Promise.all([
  esbuild.build({ ...common, entryPoints: { background: 'src/background/index.ts' }, format: 'esm' }),
  esbuild.build({ ...common, entryPoints: { content: 'src/content/index.ts' }, format: 'iife' }),
  esbuild.build({ ...common, entryPoints: pageEntries, format: 'esm', splitting: true }),
]);

// PDF.js needs its worker and data files served from the extension itself.
if (existsSync('src/viewer/main.ts')) {
  const pdfjs = 'node_modules/pdfjs-dist';
  await cp(`${pdfjs}/build/pdf.worker.min.mjs`, `${out}/pdfjs/pdf.worker.min.mjs`);
  for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
    if (existsSync(`${pdfjs}/${dir}`)) await cp(`${pdfjs}/${dir}`, `${out}/pdfjs/${dir}`, { recursive: true });
  }
}

// OCR runs only when requested in the PDF viewer. Keep its worker, WASM core and
// English model inside the extension package (MV3 must not load executable code remotely).
const tesseract = 'node_modules/tesseract.js';
const tesseractCore = 'node_modules/tesseract.js-core';
const englishData = 'node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz';
if (existsSync(tesseract) && existsSync(tesseractCore) && existsSync(englishData)) {
  await mkdir(`${out}/ocr/core`, { recursive: true });
  await mkdir(`${out}/ocr/lang`, { recursive: true });
  await cp(`${tesseract}/dist/worker.min.js`, `${out}/ocr/worker.min.js`);
  await cp(`${tesseractCore}/tesseract-core-lstm.wasm.js`, `${out}/ocr/core/tesseract-core-lstm.wasm.js`);
  await cp(`${tesseractCore}/tesseract-core-lstm.wasm`, `${out}/ocr/core/tesseract-core-lstm.wasm`);
  await cp(englishData, `${out}/ocr/lang/eng.traineddata.gz`);
}
console.log('Built to dist/');
