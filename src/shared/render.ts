// Turns stored clip Markdown into safe HTML for the side panel and the export page.
import { Marked, type TokenizerAndRendererExtension } from 'marked';
import DOMPurify from 'dompurify';
import katex from 'katex';
import { getImage } from './db';

const renderMath = (tex: string, displayMode: boolean): string =>
  katex.renderToString(tex, { displayMode, throwOnError: false, output: 'html', strict: 'ignore' });

const blockMath: TokenizerAndRendererExtension = {
  name: 'blockMath',
  level: 'block',
  start: (src) => {
    const i = src.indexOf('$$');
    return i < 0 ? undefined : i;
  },
  tokenizer(src) {
    const m = /^\$\$\s*([\s\S]+?)\s*\$\$(?:\n|$)/.exec(src);
    return m ? { type: 'blockMath', raw: m[0], text: m[1] } : undefined;
  },
  renderer: (token) => `<div class="math-block">${renderMath(token.text as string, true)}</div>`,
};

const inlineMath: TokenizerAndRendererExtension = {
  name: 'inlineMath',
  level: 'inline',
  start: (src) => {
    const i = src.indexOf('$');
    return i < 0 ? undefined : i;
  },
  tokenizer(src) {
    // No space just inside the dollars, and no digit right after, so prices like "$5 and $10" stay text.
    const m = /^\$(?!\s)((?:\\.|[^$\\\n])+?)(?<!\s)\$(?!\d)/.exec(src);
    return m ? { type: 'inlineMath', raw: m[0], text: m[1] } : undefined;
  },
  renderer: (token) => renderMath(token.text as string, false),
};

const escapeAttr = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const marked = new Marked({ gfm: true, breaks: false });
marked.use({
  extensions: [blockMath, inlineMath],
  renderer: {
    image({ href, text }) {
      const stored = /^cnimg:([0-9a-f-]{36})$/.exec(href);
      if (stored) return `<img data-cnimg="${stored[1]}" alt="${escapeAttr(text)}">`;
      return `<img src="${escapeAttr(href)}" alt="${escapeAttr(text)}">`;
    },
  },
});

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});

export function renderMarkdown(markdown: string): string {
  const html = marked.parse(markdown, { async: false });
  return DOMPurify.sanitize(html, { ADD_ATTR: ['target'] });
}

/** Points every stored-image placeholder under `root` at its blob. Resolves once the images have loaded. */
export async function hydrateImages(root: ParentNode): Promise<void> {
  const imgs = [...root.querySelectorAll<HTMLImageElement>('img[data-cnimg]')];
  await Promise.all(
    imgs.map(async (img) => {
      if (img.src) return;
      const stored = await getImage(img.dataset.cnimg!);
      if (!stored) {
        img.alt = '[missing image]';
        return;
      }
      img.src = URL.createObjectURL(stored.blob);
      await img.decode().catch(() => undefined);
    }),
  );
}

export function sourceLabel(source: { title: string; site?: string; page?: number; url: string }): string {
  let label = source.title || source.url;
  if (source.site && !label.toLowerCase().includes(source.site.toLowerCase())) label = `${source.site}: ${label}`;
  if (source.page) label += `, p. ${source.page}`;
  return label;
}
