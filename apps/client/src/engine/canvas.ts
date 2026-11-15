// Pixel canvas: fixed 320x180 backing store scaled by an integer number of device pixels, plus
// procedural sprite baking and bitmap text. Nothing here loads an image file.
import { FONT_3X5, FONT_5X7 } from '../gfx/glyphs';

export const VIEW_W = 320;
export const VIEW_H = 180;

export type Sprite = HTMLCanvasElement;

export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

export function ctx2d(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('2D canvas is not available');
  ctx.imageSmoothingEnabled = false;
  return ctx;
}

/** Bake a sprite from rows of palette keys. '.' and ' ' are transparent. */
export function bake(rows: readonly string[], pal: Readonly<Record<string, string>>): Sprite {
  const w = Math.max(...rows.map((r) => r.length));
  const c = makeCanvas(w, rows.length);
  const ctx = ctx2d(c);
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      const color = pal[row[x]!];
      if (!color) continue;
      ctx.fillStyle = color;
      ctx.fillRect(x, y, 1, 1);
    }
  });
  return c;
}

/** A copy of `src` with a 1 px outline around its silhouette (the result is 2 px wider and taller). */
export function outlined(src: Sprite, color: string): Sprite {
  const { width: w, height: h } = src;
  const data = ctx2d(src).getImageData(0, 0, w, h).data;
  const solid = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < w && y < h && data[(y * w + x) * 4 + 3]! > 0;
  const out = makeCanvas(w + 2, h + 2);
  const ctx = ctx2d(out);
  ctx.fillStyle = color;
  for (let y = -1; y <= h; y++) {
    for (let x = -1; x <= w; x++) {
      if (!solid(x, y) && (solid(x - 1, y) || solid(x + 1, y) || solid(x, y - 1) || solid(x, y + 1))) ctx.fillRect(x + 1, y + 1, 1, 1);
    }
  }
  ctx.drawImage(src, 1, 1);
  return out;
}

export function flipped(src: Sprite): Sprite {
  const out = makeCanvas(src.width, src.height);
  const ctx = ctx2d(out);
  ctx.translate(src.width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(src, 0, 0);
  return out;
}

// ---------------------------------------------------------------- bitmap text

interface Font {
  glyphs: Record<string, string>;
  w: number;
  h: number;
  adv: number;
  upper: boolean;
}
const BIG: Font = { glyphs: FONT_5X7, w: 5, h: 9, adv: 6, upper: false };
const TINY: Font = { glyphs: FONT_3X5, w: 3, h: 5, adv: 4, upper: true };

interface Atlas {
  canvas: HTMLCanvasElement;
  pos: Map<string, number>;
}
const atlases = new Map<string, Atlas>();

function atlas(font: Font, color: string): Atlas {
  const key = `${font.w}|${color}`;
  let a = atlases.get(key);
  if (a) return a;
  const chars = Object.keys(font.glyphs);
  const canvas = makeCanvas(chars.length * font.w, font.h);
  const ctx = ctx2d(canvas);
  ctx.fillStyle = color;
  const pos = new Map<string, number>();
  chars.forEach((ch, i) => {
    pos.set(ch, i * font.w);
    font.glyphs[ch]!.split('/').forEach((row, y) => {
      for (let x = 0; x < row.length; x++) if (row[x] === '#') ctx.fillRect(i * font.w + x, y, 1, 1);
    });
  });
  a = { canvas, pos };
  atlases.set(key, a);
  return a;
}

export interface TextOpts {
  tiny?: boolean;
  align?: 'left' | 'center' | 'right';
  /** Drop shadow colour, drawn one pixel below. */
  shadow?: string;
}

export function textWidth(text: string, tiny = false): number {
  const adv = tiny ? TINY.adv : BIG.adv;
  return Math.max(0, text.length * adv - 1);
}

export function drawText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string, opts: TextOpts = {}): void {
  const font = opts.tiny ? TINY : BIG;
  const str = font.upper ? text.toUpperCase() : text;
  let left = Math.round(x);
  if (opts.align === 'center') left -= Math.floor(textWidth(str, opts.tiny) / 2);
  else if (opts.align === 'right') left -= textWidth(str, opts.tiny);
  const top = Math.round(y);
  const passes: [string, number][] = opts.shadow ? [[opts.shadow, 1], [color, 0]] : [[color, 0]];
  for (const [c, dy] of passes) {
    const a = atlas(font, c);
    for (let i = 0; i < str.length; i++) {
      const sx = a.pos.get(str[i]!) ?? a.pos.get('?')!;
      if (str[i] !== ' ') ctx.drawImage(a.canvas, sx, 0, font.w, font.h, left + i * font.adv, top + dy, font.w, font.h);
    }
  }
}

// ---------------------------------------------------------------- stage

/** The letterboxed game surface. DOM overlays that must line up with the pixels live inside `el`. */
export class Stage {
  readonly el: HTMLDivElement;
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  /** CSS pixels per canvas pixel. */
  scale = 1;
  private readonly ro: ResizeObserver;

  constructor(private readonly host: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'stage';
    this.canvas = makeCanvas(VIEW_W, VIEW_H);
    this.canvas.className = 'stage-canvas';
    this.canvas.setAttribute('role', 'img');
    this.canvas.setAttribute('aria-label', 'SCRAM facility view');
    this.ctx = ctx2d(this.canvas);
    this.el.append(this.canvas);
    host.append(this.el);
    this.ro = new ResizeObserver(() => this.fit());
    this.ro.observe(host);
    this.fit();
  }

  fit(): void {
    const dpr = window.devicePixelRatio || 1;
    const fitW = (this.host.clientWidth * dpr) / VIEW_W;
    const fitH = (this.host.clientHeight * dpr) / VIEW_H;
    // Integer scaling in DEVICE pixels keeps every game pixel the same size at any OS zoom level.
    const dev = Math.max(1, Math.floor(Math.min(fitW, fitH)));
    this.scale = dev / dpr;
    this.el.style.width = `${VIEW_W * this.scale}px`;
    this.el.style.height = `${VIEW_H * this.scale}px`;
    this.el.style.setProperty('--px', `${this.scale}px`);
    // Small HUD text uses half-size pixels, a whole number of device pixels so the glyph edges stay sharp.
    this.el.style.setProperty('--fpx', `${Math.max(1, Math.round(dev / 2)) / dpr}px`);
  }

  dispose(): void {
    this.ro.disconnect();
    this.el.remove();
  }
}
