# Chrome Web Store submission draft

## Listing

**Name:** ClipNotes

**Short description:** Capture web text, images, and PDF pages into searchable study notebooks.

**Single purpose:** ClipNotes lets people capture selected web and PDF material into private, searchable study notebooks and export it for revision.

**Detailed description:** Save selected text, images, and page snippets from websites, AI chats, and PDFs into notebooks. Organize clips into sections, search and filter them, review notes as flashcards, and export notebooks to PDF or Markdown. Data stays in browser storage unless you export it or choose an optional AI action. English OCR runs locally. AI features require the user's own API key and send the relevant clip text to the configured AI provider.

**Privacy policy:** Publish `docs/privacy-policy.md` on an HTTPS page and enter that page URL in the dashboard. GitHub Pages can serve the repository's `docs/` folder after Pages is enabled for the repository.

## Permission justifications

Use the narrowest wording consistent with the submitted build and its behavior. Review every permission in the Chrome Web Store dashboard before certifying.

| Permission | Justification draft |
|---|---|
| `storage` | Save the active notebook, user settings, and the user's optional AI key locally in Chrome extension storage. |
| `unlimitedStorage` | Store notebooks, captured clips, and image data in local IndexedDB without Chrome's small default storage quota. |
| `contextMenus` | Provide user-invoked menu actions to capture selected text, images, and supported AI chat answers. |
| `sidePanel` | Display the user's notebooks, search, review, and export features in Chrome's side panel. |
| `downloads` | Save files the user explicitly exports, including backups and notes. |
| `debugger` | Use Chrome's print-to-PDF flow when the user explicitly exports a notebook as PDF. |
| `tabs` | Identify the active tab for PDF handling and open the user's captured PDF in ClipNotes' viewer. |
| `webRequest` | Detect PDF responses served without a `.pdf` URL so the user can open them in ClipNotes' PDF viewer. |
| `<all_urls>` host access | Run the capture interface on pages where the user invokes capture, selection, or area-snipping actions. Browser internal pages and the Web Store remain restricted by Chrome. |

The extension injects a content script on matching pages to support capture actions. The user-facing listing and privacy policy should clearly describe this access. Store reviewers may ask for a narrower implementation or additional justification for broad host access and `debugger`.

## Before submitting

- Publish the privacy policy at a stable HTTPS URL and confirm the page opens without signing in.
- Add store screenshots and a 128×128 promotional icon if required by the dashboard.
- Complete the privacy practices and data-use disclosures to match the privacy policy and actual code.
- Upload `release/clipnotes-1.0.0.zip`; `manifest.json` is at the ZIP root.
- Submit for review in the Chrome Web Store Developer Dashboard.
