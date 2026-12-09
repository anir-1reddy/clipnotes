// The printable notes page. Opened in a tab for preview, or in the background when exporting a PDF.
import 'katex/dist/katex.min.css';
import './export.css';
import { getNotebook, listClips, listSections } from '../shared/db';
import { hydrateImages, renderMarkdown, sourceLabel } from '../shared/render';
import { TAGS, type Clip, type Request } from '../shared/types';

const params = new URLSearchParams(location.search);
const notebookId = params.get('notebook') ?? '';
const job = params.get('job');

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function clipNode(clip: Clip): HTMLElement {
  const wrap = el('div', `clip kind-${clip.kind} tag-${clip.tag}`);
  if (clip.tag !== 'none') wrap.append(el('div', 'tagline', TAGS.find((t) => t.id === clip.tag)?.label ?? ''));
  const content = el('div', 'content');
  content.innerHTML = renderMarkdown(clip.markdown);
  wrap.append(content);
  if (clip.comment.trim()) {
    const note = el('div', 'comment');
    note.innerHTML = renderMarkdown(clip.comment);
    note.prepend(el('div', 'comment-label', 'My note'));
    wrap.append(note);
  }
  if (clip.source.url || clip.source.title) {
    const src = el('div', 'source');
    src.append('Source: ');
    if (/^https?:/.test(clip.source.url)) {
      const a = el('a', undefined, sourceLabel(clip.source));
      a.href = clip.source.url;
      src.append(a);
    } else src.append(sourceLabel(clip.source));
    wrap.append(src);
  }
  return wrap;
}

async function build(): Promise<void> {
  const root = document.getElementById('root')!;
  const notebook = await getNotebook(notebookId);
  if (!notebook) {
    root.append(el('p', 'missing', 'This notebook no longer exists.'));
    return;
  }
  document.title = notebook.title;
  const [sections, clips] = await Promise.all([listSections(notebookId), listClips(notebookId)]);

  const doc = el('article', `doc tpl-${notebook.template}`);
  const header = el('header', 'doc-header');
  header.append(el('h1', undefined, notebook.title));
  const date = new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
  header.append(el('p', 'meta', `${date} · ${clips.length} ${clips.length === 1 ? 'clip' : 'clips'}`));
  doc.append(header);

  const filled = sections.filter((s) => clips.some((c) => c.sectionId === s.id));
  if (filled.length > 1) {
    const toc = el('nav', 'toc');
    toc.append(el('div', 'toc-title', 'Contents'));
    const list = el('ol');
    for (const s of filled) {
      const a = el('a', undefined, s.title);
      a.href = `#sec-${s.id}`;
      list.appendChild(el('li')).append(a);
    }
    toc.append(list);
    doc.append(toc);
  }

  const known = new Set(sections.map((s) => s.id));
  const loose = clips.filter((c) => !c.sectionId || !known.has(c.sectionId));
  if (loose.length) {
    const block = el('section', 'section loose');
    for (const c of loose) block.append(clipNode(c));
    doc.append(block);
  }
  for (const s of filled) {
    const block = el('section', 'section');
    block.id = `sec-${s.id}`;
    block.append(el('h2', undefined, s.title));
    for (const c of clips.filter((x) => x.sectionId === s.id)) block.append(clipNode(c));
    doc.append(block);
  }
  if (!clips.length) doc.append(el('p', 'missing', 'This notebook has no clips yet.'));
  if (notebook.template === 'cornell' && clips.length) {
    // Cornell notes end with a space to write a summary in your own words.
    const summary = el('div', 'summary-box');
    summary.append(el('div', 'summary-title', 'Summary'));
    for (let i = 0; i < 5; i++) summary.append(el('div', 'summary-line'));
    doc.append(summary);
  }

  root.append(doc);
  await hydrateImages(root);
  // Remote pictures inside clips: wait for them, but never hang on a broken one.
  await Promise.all(
    [...root.querySelectorAll('img')].map((img) =>
      img.complete ? undefined : new Promise((r) => ((img.onload = r), (img.onerror = r), setTimeout(r, 8000))),
    ),
  );
  await document.fonts.ready;
}

build()
  .catch((err) => {
    document.getElementById('root')!.textContent = `Could not build the notes: ${String(err)}`;
  })
  .finally(() => {
    document.documentElement.dataset.ready = '1';
    if (job) void chrome.runtime.sendMessage({ type: 'export-ready', job } satisfies Request);
  });
