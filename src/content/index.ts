// Content script: runs on every web page and adds the capture button.
import { installCapture } from './capture';

declare global {
  interface Window {
    __clipnotesInstalled?: boolean;
  }
}

// Extension pages (the PDF viewer) install capture themselves with extra options.
if (!window.__clipnotesInstalled && location.protocol !== 'chrome-extension:') {
  window.__clipnotesInstalled = true;
  installCapture();
}
