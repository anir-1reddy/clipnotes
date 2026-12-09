// The small on-page UI: the "Add to notes" button, the toast and the snip overlay.
// It lives in a shadow root so page styles and our styles never affect each other.

const STYLE = `
:host { all: initial; }
.btn {
  position: fixed; z-index: 2147483647; display: none; align-items: center; gap: 6px;
  padding: 6px 10px; border: none; border-radius: 8px; cursor: pointer;
  font: 600 13px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
  background: #0f766e; color: #fff; box-shadow: 0 2px 10px rgba(0,0,0,.28);
}
.btn:hover { background: #115e59; }
.btn .plus { font-size: 15px; line-height: 13px; }
.toast {
  position: fixed; z-index: 2147483647; right: 20px; bottom: 20px; max-width: 320px;
  padding: 10px 14px; border-radius: 8px; background: #1f2937; color: #fff;
  font: 500 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
  box-shadow: 0 4px 16px rgba(0,0,0,.3); opacity: 0; transform: translateY(8px);
  transition: opacity .15s, transform .15s; pointer-events: none;
}
.toast.show { opacity: 1; transform: none; }
.toast.error { background: #b91c1c; }
.snip {
  position: fixed; inset: 0; z-index: 2147483647; cursor: crosshair; display: none;
  background: rgba(15, 23, 42, .25);
}
.snip .box { position: fixed; border: 2px solid #f59e0b; background: rgba(245, 158, 11, .12); display: none; }
.snip .hint {
  position: fixed; top: 14px; left: 50%; transform: translateX(-50%); padding: 8px 14px; border-radius: 8px;
  background: #1f2937; color: #fff; font: 500 13px/1.3 system-ui, -apple-system, "Segoe UI", sans-serif;
}
`;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export class PageUi {
  private host: HTMLElement;
  private root: ShadowRoot;
  private button: HTMLButtonElement;
  private toastEl: HTMLDivElement;
  private snipEl: HTMLDivElement;
  private snipBox: HTMLDivElement;
  private toastTimer: number | undefined;
  onAdd: () => void = () => undefined;

  constructor() {
    this.host = document.createElement('clipnotes-ui');
    this.root = this.host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = STYLE;

    this.button = document.createElement('button');
    this.button.className = 'btn';
    this.button.innerHTML = '<span class="plus">+</span><span>Add to notes</span>';
    // Keep the page selection alive while the button is pressed.
    this.button.addEventListener('mousedown', (e) => e.preventDefault());
    this.button.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onAdd();
    });

    this.toastEl = document.createElement('div');
    this.toastEl.className = 'toast';
    this.toastEl.setAttribute('role', 'status');

    this.snipEl = document.createElement('div');
    this.snipEl.className = 'snip';
    this.snipEl.innerHTML = '<div class="hint">Drag over the area to capture. Esc to cancel.</div><div class="box"></div>';
    this.snipBox = this.snipEl.querySelector('.box')!;

    this.root.append(style, this.button, this.toastEl, this.snipEl);
  }

  private mount(): void {
    if (!this.host.isConnected) document.documentElement.appendChild(this.host);
  }

  get element(): HTMLElement {
    return this.host;
  }

  showButton(anchor: DOMRect): void {
    this.mount();
    const width = 130;
    const left = Math.min(Math.max(8, anchor.right - width / 2), window.innerWidth - width - 8);
    let top = anchor.bottom + 8;
    if (top > window.innerHeight - 40) top = Math.max(8, anchor.top - 38);
    this.button.style.left = `${left}px`;
    this.button.style.top = `${top}px`;
    this.button.style.display = 'inline-flex';
  }

  hideButton(): void {
    this.button.style.display = 'none';
  }

  get buttonVisible(): boolean {
    return this.button.style.display !== 'none' && this.button.style.display !== '';
  }

  toast(text: string, isError = false): void {
    this.mount();
    this.toastEl.textContent = text;
    this.toastEl.classList.toggle('error', isError);
    this.toastEl.classList.add('show');
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toastEl.classList.remove('show'), isError ? 4000 : 2000);
  }

  /** Lets the user drag a rectangle. Resolves with it in viewport pixels, or null when cancelled. */
  pickArea(): Promise<Rect | null> {
    this.mount();
    this.hideButton();
    return new Promise((resolve) => {
      const overlay = this.snipEl;
      const box = this.snipBox;
      let start: { x: number; y: number } | null = null;
      overlay.style.display = 'block';
      box.style.display = 'none';

      const current = (e: MouseEvent): Rect => ({
        x: Math.min(start!.x, e.clientX),
        y: Math.min(start!.y, e.clientY),
        width: Math.abs(e.clientX - start!.x),
        height: Math.abs(e.clientY - start!.y),
      });
      const finish = (rect: Rect | null): void => {
        overlay.style.display = 'none';
        overlay.removeEventListener('mousedown', onDown);
        overlay.removeEventListener('mousemove', onMove);
        overlay.removeEventListener('mouseup', onUp);
        window.removeEventListener('keydown', onKey, true);
        resolve(rect);
      };
      const onDown = (e: MouseEvent): void => {
        e.preventDefault();
        start = { x: e.clientX, y: e.clientY };
      };
      const onMove = (e: MouseEvent): void => {
        if (!start) return;
        const r = current(e);
        Object.assign(box.style, {
          display: 'block',
          left: `${r.x}px`,
          top: `${r.y}px`,
          width: `${r.width}px`,
          height: `${r.height}px`,
        });
      };
      const onUp = (e: MouseEvent): void => {
        if (!start) return;
        const r = current(e);
        finish(r.width >= 8 && r.height >= 8 ? r : null);
      };
      const onKey = (e: KeyboardEvent): void => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          finish(null);
        }
      };
      overlay.addEventListener('mousedown', onDown);
      overlay.addEventListener('mousemove', onMove);
      overlay.addEventListener('mouseup', onUp);
      window.addEventListener('keydown', onKey, true);
    });
  }
}
