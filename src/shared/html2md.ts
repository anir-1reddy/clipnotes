// Converts a text selection (as HTML) into Markdown, keeping code blocks, tables, lists and maths.
import TurndownService from 'turndown';
// @ts-expect-error the plugin ships without type definitions
import { gfm } from 'turndown-plugin-gfm';

function texOf(node: Element): string | null {
  const annotation = node.querySelector('annotation[encoding="application/x-tex"]');
  if (annotation?.textContent) return annotation.textContent.trim();
  const math = node.matches('math') ? node : node.querySelector('math');
  const alt = math?.getAttribute('alttext');
  if (alt) return alt.replace(/^\{\\displaystyle\s*([\s\S]*)\}$/, '$1').trim();
  // Wikipedia's native MathML keeps the LaTeX source in a JSON attribute.
  const mw = math?.getAttribute('data-mw');
  if (mw) {
    try {
      const src = (JSON.parse(mw) as { body?: { extsrc?: string } }).body?.extsrc?.trim();
      if (src) return src;
    } catch {
      /* not the format we know */
    }
  }
  for (const attr of ['data-latex', 'data-tex', 'data-math']) {
    const value = (math ?? node).getAttribute(attr) ?? node.getAttribute(attr);
    if (value?.trim()) return value.trim();
  }
  return null;
}

const inlineTex = (tex: string): string => `$${tex}$`;
const blockTex = (tex: string): string => `\n\n$$\n${tex}\n$$\n\n`;

function buildService(): TurndownService {
  const td = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    emDelimiter: '*',
    hr: '---',
  });
  td.use(gfm);

  // Keep sub/superscripts (H₂O, x²) as bare tags, without the page's own attributes.
  td.addRule('subSup', {
    filter: ['sub', 'sup'],
    replacement: (content, node) => {
      const tag = node.nodeName.toLowerCase();
      return content.trim() ? `<${tag}>${content.trim()}</${tag}>` : '';
    },
  });
  // Plain links: the hover title only adds noise to notes.
  td.addRule('plainLink', {
    filter: (node) => node.nodeName === 'A' && !!(node as Element).getAttribute('href'),
    replacement: (content, node) => {
      const href = (node as Element).getAttribute('href')!;
      if (!content.trim()) return '';
      if (href.startsWith('#') || href.startsWith('javascript:')) return content;
      return `[${content}](${/[\s()<>]/.test(href) ? `<${href.replace(/[<>]/g, encodeURIComponent)}>` : href})`;
    },
  });

  // KaTeX (used by ChatGPT and Claude): the LaTeX source sits in a hidden annotation.
  td.addRule('katexDisplay', {
    filter: (node) => node.nodeType === 1 && (node as Element).classList.contains('katex-display'),
    replacement: (content, node) => {
      const tex = texOf(node as Element);
      return tex ? blockTex(tex) : content;
    },
  });
  td.addRule('katexInline', {
    filter: (node) => node.nodeType === 1 && (node as Element).classList.contains('katex'),
    replacement: (content, node) => {
      const tex = texOf(node as Element);
      return tex ? inlineTex(tex) : content;
    },
  });
  // Plain MathML (Wikipedia and others).
  td.addRule('mathml', {
    filter: (node) => node.nodeName.toLowerCase() === 'math',
    replacement: (content, node) => {
      const el = node as Element;
      const tex = texOf(el);
      if (!tex) return el.textContent ?? content;
      return el.getAttribute('display') === 'block' ? blockTex(tex) : inlineTex(tex);
    },
  });
  // MathJax 2 keeps the source in a script tag.
  td.addRule('mathjaxScript', {
    filter: (node) => node.nodeName === 'SCRIPT' && /^math\/tex/.test((node as Element).getAttribute('type') ?? ''),
    replacement: (_content, node) => {
      const el = node as Element;
      const tex = (el.textContent ?? '').trim();
      if (!tex) return '';
      return /mode=display/.test(el.getAttribute('type') ?? '') ? blockTex(tex) : inlineTex(tex);
    },
  });
  // Code blocks, including ones wrapped in toolbars (language label, copy button).
  td.addRule('pre', {
    filter: 'pre',
    replacement: (_content, node) => {
      const pre = node as HTMLElement;
      const code = pre.querySelector('code');
      const text = (code ?? pre).textContent?.replace(/\n+$/, '') ?? '';
      const cls = `${code?.className ?? ''} ${pre.className}`;
      const lang = /(?:language|lang)-([\w+#-]+)/.exec(cls)?.[1] ?? '';
      let fence = '```';
      while (text.includes(fence)) fence += '`';
      return `\n\n${fence}${lang}\n${text}\n${fence}\n\n`;
    },
  });
  // Footnote markers and "[edit]" links are page furniture, not content.
  // Added last on purpose: Turndown gives the newest rule the highest priority.
  td.addRule('furniture', {
    filter: (node) => node.nodeType === 1 && (node as Element).matches('sup.reference, .mw-editsection, .mw-cite-backlink'),
    replacement: () => '',
  });
  td.remove(['script', 'style', 'noscript', 'button', 'textarea', 'select', 'svg', 'canvas', 'iframe', 'video', 'audio'] as (keyof HTMLElementTagNameMap)[]);
  return td;
}

let service: TurndownService | undefined;

export function htmlToMarkdown(root: HTMLElement): string {
  service ??= buildService();
  return service
    .turndown(root)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function closestOfTags(el: Element | null, tags: string[]): Element | null {
  while (el) {
    if (tags.includes(el.tagName)) return el;
    el = el.parentElement;
  }
  return null;
}

/**
 * Clones the selected content and re-adds the surrounding structure that a bare
 * fragment loses (a code block, a heading, table rows, list items).
 */
export function rangeToElement(original: Range): HTMLElement {
  const doc = original.startContainer.ownerDocument ?? document;
  const holder = doc.createElement('div');

  // A formula cut in half loses its LaTeX source, so widen the range to whole formulas.
  const range = original.cloneRange();
  const formulaAt = (node: Node): Element | null =>
    (node.nodeType === 1 ? (node as Element) : node.parentElement)?.closest('.katex-display, .katex, math') ?? null;
  const startFormula = formulaAt(range.startContainer);
  if (startFormula) range.setStartBefore(startFormula);
  const endFormula = formulaAt(range.endContainer);
  if (endFormula) range.setEndAfter(endFormula);

  const ancestorNode = range.commonAncestorContainer;
  const ancestor = ancestorNode.nodeType === 1 ? (ancestorNode as Element) : ancestorNode.parentElement;

  const pre = closestOfTags(ancestor, ['PRE']);
  if (pre) {
    const codeEl = closestOfTags(ancestor, ['CODE']) ?? pre.querySelector('code');
    // Chat sites put a toolbar (language name, copy button) inside the block: keep only the code itself.
    const inside = range.cloneRange();
    if (codeEl && !codeEl.contains(inside.startContainer)) inside.setStart(codeEl, 0);
    if (codeEl && !codeEl.contains(inside.endContainer)) inside.setEnd(codeEl, codeEl.childNodes.length);
    const newPre = doc.createElement('pre');
    const newCode = doc.createElement('code');
    newCode.className = codeEl?.className ?? '';
    newCode.textContent = inside.toString().replace(/\n+$/, '');
    newPre.appendChild(newCode);
    holder.appendChild(newPre);
    return holder;
  }

  const fragment = range.cloneContents();
  let wrapper: Element | null = null;
  const tag = ancestor?.tagName ?? '';
  if (['TABLE', 'THEAD', 'TBODY', 'TR'].includes(tag)) {
    const table = doc.createElement('table');
    if (tag === 'TABLE') wrapper = table;
    else if (tag === 'TR') {
      const tr = doc.createElement('tr');
      table.appendChild(doc.createElement('tbody')).appendChild(tr);
      wrapper = tr;
    } else wrapper = table.appendChild(doc.createElement(tag.toLowerCase()));
    holder.appendChild(table);
  } else if (tag === 'UL' || tag === 'OL') {
    wrapper = holder.appendChild(doc.createElement(tag.toLowerCase()));
  } else {
    const heading = closestOfTags(ancestor, ['H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
    wrapper = heading ? holder.appendChild(doc.createElement(heading.tagName.toLowerCase())) : holder;
  }
  wrapper.appendChild(fragment);

  // Relative links and image addresses would break once the clip leaves the page.
  for (const a of holder.querySelectorAll('a[href]')) {
    try {
      a.setAttribute('href', new URL(a.getAttribute('href')!, doc.baseURI).href);
    } catch {
      /* leave unparseable links as they are */
    }
  }
  for (const img of holder.querySelectorAll('img')) {
    const raw =
      img.getAttribute('src') && !img.getAttribute('src')!.startsWith('data:image/gif')
        ? img.getAttribute('src')!
        : (img.getAttribute('data-src') ?? img.getAttribute('src') ?? '');
    try {
      if (raw) img.setAttribute('src', new URL(raw, doc.baseURI).href);
    } catch {
      /* ignore */
    }
  }
  return holder;
}

/** Converts a whole element, such as one AI chat answer, to Markdown. */
export function elementToMarkdown(element: Element): string {
  const range = (element.ownerDocument ?? document).createRange();
  range.selectNodeContents(element);
  return htmlToMarkdown(rangeToElement(range));
}

// Containers that hold one assistant answer on the common AI chat sites, most specific first.
// These follow each site's current markup and may need updating when a site is redesigned.
const ANSWER_SELECTORS = [
  '[data-message-author-role="assistant"]',
  '.font-claude-response',
  '.font-claude-message',
  'message-content',
  '.model-response-text',
  '.markdown',
  '.prose',
];

/** Finds the chat answer around `from`, or the newest answer on the page when `from` is outside any. */
export function findAnswer(from: Element | null, doc: Document = document): Element | null {
  for (const selector of ANSWER_SELECTORS) {
    const hit = from?.closest(selector);
    if (hit) return hit;
  }
  for (const selector of ANSWER_SELECTORS) {
    const all = doc.querySelectorAll(selector);
    if (all.length) return all[all.length - 1];
  }
  return null;
}

export function selectionToMarkdown(selection: Selection | null): string {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return '';
  const parts: string[] = [];
  for (let i = 0; i < selection.rangeCount; i++) {
    const md = htmlToMarkdown(rangeToElement(selection.getRangeAt(i)));
    if (md) parts.push(md);
  }
  return parts.join('\n\n');
}

const SITES: [RegExp, string][] = [
  [/(^|\.)chatgpt\.com$|(^|\.)chat\.openai\.com$/, 'ChatGPT'],
  [/(^|\.)claude\.ai$/, 'Claude'],
  [/(^|\.)gemini\.google\.com$/, 'Gemini'],
  [/(^|\.)perplexity\.ai$/, 'Perplexity'],
  [/(^|\.)copilot\.microsoft\.com$/, 'Copilot'],
];

export function siteName(url: string): string | undefined {
  try {
    const host = new URL(url).hostname;
    return SITES.find(([re]) => re.test(host))?.[1];
  } catch {
    return undefined;
  }
}
