# ClipNotes Privacy Policy

**Effective date: December 11, 2026**

ClipNotes saves study clips and notes in browser storage on the user's device. The maintainer does not receive or store this content on a ClipNotes server. ClipNotes has no account system, analytics, or advertising.

## Information ClipNotes handles

When a user chooses a ClipNotes capture action, the extension can read the selected text, chosen page content, image, or page area needed for that action. It may also save the source page's URL, title, site, and PDF page number with a clip. Notebooks, sections, clips, images, review schedules, settings, and the optional AI API key are stored locally in the browser (IndexedDB or Chrome local extension storage).

ClipNotes processes captured information locally to search, display, export, back up, restore, and recognize English text in PDF images. OCR runs on the device and does not upload the PDF page.

## Optional AI features

AI organization and AI-generated flashcard questions are optional and require the user to configure an API key. When the user starts one of these actions, ClipNotes sends the relevant clip text to Anthropic's API, along with limited context needed for the action. Organization requests can include the notebook title, clip labels and notes, and source site/title/page. Flashcard question requests include clip text. Stored image pixels are not sent; image references are replaced with a short placeholder. The API key is sent to the configured AI endpoint to authenticate the request. Users may configure a custom endpoint, in which case that endpoint receives the request instead of Anthropic.

Anthropic or a custom endpoint processes information under its own terms and privacy policy. ClipNotes' maintainer does not receive these requests. Do not send sensitive material to an AI provider unless you are comfortable with that provider's handling of it.

## Sharing, retention, and control

ClipNotes does not sell or share locally stored information with its maintainer. Information leaves the device only when the user invokes an AI feature or explicitly exports/shares a file using browser or operating-system features. The user can delete clips, notebooks, or settings in ClipNotes and can create or restore backups. Backups are files chosen and controlled by the user; they exclude the AI key and browser folder permissions.

## Contact

For privacy questions or requests, contact the maintainer through [ClipNotes GitHub issues](https://github.com/anir-1reddy/clipnotes/issues).
