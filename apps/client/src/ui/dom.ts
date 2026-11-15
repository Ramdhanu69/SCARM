// Safe DOM builders. Server strings only ever reach the page through textContent / attributes set here.
import { PIXEL_FONT_B64 } from '../gfx/font.generated';

type Child = Node | string | number | null | undefined | false;

export interface Attrs {
  class?: string;
  text?: string;
  title?: string;
  id?: string;
  role?: string;
  type?: string;
  for?: string;
  href?: string;
  tabindex?: number;
  disabled?: boolean;
  hidden?: boolean;
  /** aria-* and data-* attributes, set verbatim. */
  [attr: `aria-${string}` | `data-${string}`]: string | undefined;
  on?: { [K in keyof HTMLElementEventMap]?: (e: HTMLElementEventMap[K]) => void };
  style?: Record<string, string>;
}

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.className = v as string;
    else if (k === 'text') node.textContent = v as string;
    else if (k === 'on') for (const [ev, fn] of Object.entries(v as object)) node.addEventListener(ev, fn as EventListener);
    else if (k === 'style') for (const [p, val] of Object.entries(v as Record<string, string>)) node.style.setProperty(p, val);
    else if (k === 'disabled' || k === 'hidden') (node as unknown as Record<string, boolean>)[k] = true;
    else node.setAttribute(k === 'tabindex' ? 'tabindex' : k, String(v));
  }
  append(node, ...children);
  return node;
}

export function append(parent: Node, ...children: Child[]): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    parent.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
}

export function clear(node: Node): void {
  while (node.firstChild) node.removeChild(node.firstChild);
}

const SVG_NS = 'http://www.w3.org/2000/svg';

export function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, ...children: (Node | string)[]): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  for (const c of children) node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  return node;
}

let fontLoaded = false;

/** Registers the embedded pixel font (a data: URL, which the server's CSP allows for fonts). */
export function loadPixelFont(): void {
  if (fontLoaded || typeof FontFace === 'undefined') return;
  fontLoaded = true;
  const face = new FontFace('ScramPixel', `url(data:font/otf;base64,${PIXEL_FONT_B64})`);
  face.load().then(
    (f) => document.fonts.add(f),
    () => undefined, // the CSS stack falls back to a system monospace font
  );
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Clipboard API needs a secure context; LAN play over plain http falls back to a hidden textarea.
    const ta = el('textarea', { class: 'sr-only', 'aria-hidden': 'true' });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

/** A button that copies `getText()` and briefly confirms. */
export function copyButton(getText: () => string, label = 'Copy'): HTMLButtonElement {
  const b = el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: label });
  b.addEventListener('click', () => {
    void copyText(getText()).then((ok) => {
      b.textContent = ok ? 'Copied' : 'Copy failed';
      window.setTimeout(() => (b.textContent = label), 1200);
    });
  });
  return b;
}

/** Keeps Tab inside `root` while it is open. Returns a disposer. */
export function trapFocus(root: HTMLElement): () => void {
  const sel = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex]:not([tabindex="-1"])';
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Tab') return;
    const items = [...root.querySelectorAll<HTMLElement>(sel)].filter((n) => n.offsetParent !== null || n === document.activeElement);
    if (items.length === 0) return;
    const first = items[0]!;
    const last = items[items.length - 1]!;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };
  root.addEventListener('keydown', onKey);
  return () => root.removeEventListener('keydown', onKey);
}

/** Modal yes/no dialog. Resolves true when confirmed. Esc and the backdrop cancel. */
export function confirmDialog(opts: { title: string; body: string; confirm: string; danger?: boolean }): Promise<boolean> {
  return new Promise((resolve) => {
    const prev = document.activeElement as HTMLElement | null;
    const done = (v: boolean): void => {
      release();
      back.remove();
      prev?.focus?.();
      resolve(v);
    };
    const cancel = el('button', { class: 'btn btn-ghost', type: 'button', text: 'Cancel', on: { click: () => done(false) } });
    const ok = el('button', { class: `btn ${opts.danger ? 'btn-danger' : ''}`, type: 'button', text: opts.confirm, on: { click: () => done(true) } });
    const box = el(
      'div',
      { class: 'dialog', role: 'alertdialog', 'aria-modal': 'true', 'aria-label': opts.title },
      el('h2', { class: 'dialog-title', text: opts.title }),
      el('p', { class: 'dialog-body', text: opts.body }),
      el('div', { class: 'dialog-actions' }, cancel, ok),
    );
    const back = el('div', { class: 'dialog-back' }, box);
    back.addEventListener('mousedown', (e) => e.target === back && done(false));
    back.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        done(false);
      }
    });
    const release = trapFocus(box);
    document.body.append(back);
    cancel.focus();
  });
}

export const fmtInt = (n: number): string => String(Math.round(n));
