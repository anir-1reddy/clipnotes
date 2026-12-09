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
  esbuild.build({ ...common, entryPoints: pageEntries, format: 'esm' }),
]);

// PDF.js needs its worker and data files served from the extension itself.
if (existsSync('src/viewer/main.ts')) {
  const pdfjs = 'node_modules/pdfjs-dist';
  await cp(`${pdfjs}/build/pdf.worker.min.mjs`, `${out}/pdfjs/pdf.worker.min.mjs`);
  for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
    if (existsSync(`${pdfjs}/${dir}`)) await cp(`${pdfjs}/${dir}`, `${out}/pdfjs/${dir}`, { recursive: true });
  }
}
console.log('Built to dist/');
