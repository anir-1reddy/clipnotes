// Create the ZIP expected by the Chrome Web Store, with manifest.json at the archive root.
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { zipSync } from 'fflate';

const root = path.resolve('dist');
const manifest = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8'));
const packageJson = JSON.parse(await readFile('package.json', 'utf8'));
if (manifest.version !== packageJson.version) {
  throw new Error(`Manifest version (${manifest.version}) must match package version (${packageJson.version}).`);
}

const files = {};
async function collect(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) await collect(absolute);
    else if (entry.isFile() && !entry.name.endsWith('.map')) {
      const archivePath = path.relative(root, absolute).split(path.sep).join('/');
      files[archivePath] = new Uint8Array(await readFile(absolute));
    }
  }
}
await collect(root);
if (!files['manifest.json']) throw new Error('manifest.json is missing from the package root.');

const zip = zipSync(files, { level: 6 });
const outDir = path.resolve('release');
await mkdir(outDir, { recursive: true });
const output = path.join(outDir, `clipnotes-${manifest.version}.zip`);
await writeFile(output, zip);
console.log(`Packaged ${Object.keys(files).length} files (${(zip.byteLength / 1024 / 1024).toFixed(1)} MB): ${output}`);
