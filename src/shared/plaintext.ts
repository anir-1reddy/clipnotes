// Cleans up plain text copied out of a PDF: rejoins wrapped lines, undoes hyphenation,
// keeps bullets and numbered items, and escapes characters Markdown would misread.

export function escapeMarkdown(text: string): string {
  return text
    .replace(/([\\`*_[\]<>$~|])/g, '\\$1')
    .replace(/^(#{1,6})(\s)/, '\\$1$2')
    .replace(/^(\d+)([.)]\s)/, '$1\\$2')
    .replace(/^([+-])(\s)/, '\\$1$2');
}

interface Block {
  list: '' | 'bullet' | 'number';
  marker: string;
  text: string;
}

export function plainTextToMarkdown(raw: string): string {
  const lines = raw
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim());
  const longest = Math.max(0, ...lines.map((l) => l.length));
  const blocks: Block[] = [];
  let current: Block | null = null;
  let breakNext = false;

  const flush = (): void => {
    if (current?.text) blocks.push(current);
    current = null;
  };

  for (const line of lines) {
    if (!line) {
      flush();
      continue;
    }
    const bullet = /^[•◦▪■●○‣∙·]\s*(.+)$/.exec(line) ?? /^[–—-]\s+(.+)$/.exec(line);
    const numbered = /^\(?(\d{1,3})[.)]\s+(.+)$/.exec(line);
    if (bullet) {
      flush();
      current = { list: 'bullet', marker: '- ', text: bullet[1] };
    } else if (numbered) {
      flush();
      current = { list: 'number', marker: `${numbered[1]}. `, text: numbered[2] };
    } else if (!current || breakNext) {
      flush();
      current = { list: '', marker: '', text: line };
    } else if (/[A-Za-z]-$/.test(current.text) && /^[a-z]/.test(line)) {
      current.text = current.text.slice(0, -1) + line; // a word split across two lines
    } else {
      current.text += ` ${line}`;
    }
    // A clearly short line that ends a sentence is the end of a paragraph.
    breakNext = lines.length > 2 && !bullet && !numbered && /[.!?:]["')\]]?$/.test(line) && line.length < longest * 0.75;
  }
  flush();

  let out = '';
  blocks.forEach((b, i) => {
    const prev = blocks[i - 1];
    if (prev) out += prev.list && prev.list === b.list ? '\n' : '\n\n';
    out += b.marker + escapeMarkdown(b.text);
  });
  return out;
}
