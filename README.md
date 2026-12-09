# ClipNotes

A Chrome extension that collects text and pictures from web pages, AI chats and PDFs into notebooks, lets you organise them, and exports them as PDF notes.

## Install (developer mode)

```bash
npm install
npm run build
```

Then in Chrome:

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Press **Load unpacked** and choose the `dist` folder.
3. Pin ClipNotes and click its icon to open the side panel.

After changing the code, run `npm run build` again and press the reload arrow on the extension card. Pages that were already open need a refresh before capture works on them.

## Using it

| To capture | Do this |
|---|---|
| Text (with code, tables, maths) | Select it, press **Add to notes** next to the selection. Or right-click, or `Alt+Shift+S`. |
| A picture | Right-click it and choose **Add picture to ClipNotes**. |
| A diagram or any area | **Snip area** in the side panel, or `Alt+Shift+X`, then drag. |
| A whole AI answer | On ChatGPT, Claude, Gemini, Perplexity or Copilot: right-click the answer, **Add whole answer to ClipNotes**. |
| Something copied elsewhere | Click the side panel and paste. |
| From a PDF | Open it in the ClipNotes viewer (the side panel offers this on PDF tabs, or use **Open PDF**). Text keeps its page number; snips are re-rendered sharply. |

In the side panel you can keep several notebooks, add sections, drag clips around, label them, write your own note under each, and search across all notebooks.

Exports: **Export PDF**, and under **More**: Markdown (for Obsidian or Notion) and flashcards (a file Anki can import). Files go to `Downloads/ClipNotes` unless you choose a folder in Settings.

**AI organise** is optional. Add your own Claude API key in Settings and the button groups a notebook's clips into sections in study order. It only moves clips; it never rewrites them, and it can be undone.

## Things to know

- Chrome's built-in PDF viewer cannot be scripted by extensions, which is why PDFs open in ClipNotes' own viewer. In the built-in viewer only right-click > **Add selection** works, as plain text.
- PDFs are produced with Chrome's print engine through the `debugger` permission. Chrome shows a "started debugging this browser" bar for a moment during each export.
- Scanned PDFs have no selectable text. Use **Snip area** for those pages.
- The AI chat sites change their page structure from time to time. If **Add whole answer** stops finding an answer, selecting the text still works; the selectors live in `src/shared/html2md.ts`.

## Development

```bash
npm run typecheck
npm test            # builds, then runs the end-to-end suite in a headless Chromium
node tests/run.mjs phase3   # run one group
node tests/shots.mjs        # side panel screenshots into tests/.tmp
```

Layout: `src/background` (service worker), `src/content` (on-page capture UI), `src/sidepanel`, `src/viewer` (PDF.js viewer), `src/export` (printable notes page), `src/options`, `src/shared`.
