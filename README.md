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

In the side panel you can keep several notebooks, add sections, drag clips around, label them, write your own note under each, and search across all notebooks. Search filters include notebook, section, label, clip type and source site. Select multiple clips to move, label or delete them. Repeated text from the same source is added with a duplicate warning.

Exports: **Export PDF**, and under **More**: Markdown (for Obsidian or Notion) and flashcards (a file Anki can import). Files go to `Downloads/ClipNotes` unless you choose a folder in Settings.

**AI organise** is optional. Add your own Claude API key in Settings and the button groups a notebook's clips into sections in study order. It only moves clips; it never rewrites them, and it can be undone.

Under **More**, **Review cards** uses a text clip's own note as the question and its captured text as the answer. Rate each card to schedule its next review. Clips without a note are skipped rather than given an invented question.

Settings includes **Download backup** and **Restore backup**. A backup contains notebooks, sections, clips, labels, notes, sources and stored pictures. Restore adds copies alongside existing notebooks. API keys and save-folder permissions are never included. Browser storage usage is shown there when Chrome reports it.

## Things to know

- Chrome's built-in PDF viewer cannot be scripted by extensions, which is why PDFs open in ClipNotes' own viewer. In the built-in viewer only right-click > **Add selection** works, as plain text.
- PDFs are produced with Chrome's print engine through the `debugger` permission. Chrome shows a "started debugging this browser" bar for a moment during each export.
- OCR bundles an English language model and local WebAssembly engine, adding about 7 MB to the extension package. Other OCR languages are not included yet.
- Scanned PDFs have no selectable text. In the ClipNotes viewer, choose **OCR page** to recognize English text locally, review or edit it, and add it with its page number. OCR does not upload the page.
- The AI chat sites change their page structure from time to time. If **Add whole answer** stops finding an answer, selecting the text still works; the selectors live in `src/shared/html2md.ts`.

## Permissions and privacy

ClipNotes runs its capture script on pages so selection capture and area snips work across sites. It uses `webRequest` to recognize PDFs served without a `.pdf` URL and `debugger` to print notes to PDF with Chrome's print engine. These permissions cover core extension features. AI actions send clip text to Anthropic using the key you configure; AI flashcard generation sends text clips without your own note. Backups exclude keys and folder permissions.

## Development

```bash
npm run typecheck
npm test            # builds, then runs the end-to-end suite in a headless Chromium
node tests/run.mjs phase3   # run one group
node tests/shots.mjs        # side panel screenshots into tests/.tmp
```

GitHub Actions runs the typecheck, build and Chromium end-to-end suite on pushes to `main` and pull requests.

Layout: `src/background` (service worker), `src/content` (on-page capture UI), `src/sidepanel`, `src/viewer` (PDF.js viewer), `src/export` (printable notes page), `src/options`, `src/shared`.
