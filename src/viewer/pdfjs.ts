// PDF.js's viewer components read the core library from a global, so it has to be set
// before they are imported. Importing this module first guarantees that order.
import * as pdfjsLib from 'pdfjs-dist';

(globalThis as unknown as { pdfjsLib: typeof pdfjsLib }).pdfjsLib = pdfjsLib;
pdfjsLib.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('pdfjs/pdf.worker.min.mjs');

export { pdfjsLib };
