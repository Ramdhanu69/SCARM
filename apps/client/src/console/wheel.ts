// The tools wheel: a GTA-style radial menu for the console tools. This file holds the pure geometry,
// the table of tools with their pixel icons, and the DOM of the wheel. Nothing here touches the server.
import { ctx2d, makeCanvas } from '../engine/canvas';
import { PAL } from '../gfx/palette';
import { el, svg } from '../ui/dom';

/** One id per tool. The wheel shows one slice per entry of TOOL_INFO, in table order. */
export type ToolId = 'notes' | 'calc' | 'convert';

/** Pixel art as rows of text: `#` is a pixel, anything else is empty. Every row has the same length. */
export type Bitmap = readonly string[];

/** A term and its text in a slice description, such as What and "Private scratchpad." */
export type Term = readonly [term: string, text: string];

/** One slice of a ring. A ring is data-driven: one slice per entry, the first at the top, then clockwise. */
export interface SliceConfig<Id extends string = string> {
  id: Id;
  /** Short name on the ring. */
  label: string;
  /** Full name, at the top of the description box. */
  fullName: string;
  icon: Bitmap;
  /** One or two short lines, or term and text pairs (What, Does, Use it). */
  description: string | readonly Term[];
  /** A few characters on the slice, such as 7/10. Empty or missing for none. */
  badge?: string;
}

/** A tool slice. Its description is three terms: what the tool is, what it does, and where in the game it helps. */
export type ToolInfo = SliceConfig<ToolId>;

/** The wheel takes 2 to 8 slices; the layout is worked out from the count. */
export const MIN_SLICES = 2;
export const MAX_SLICES = 8;

/** The ring is drawn on a canvas of WHEEL_SIZE logical pixels; the hub (a dead zone) and the rim are radii in the same units. */
export const WHEEL_SIZE = 160;
export const HUB_RADIUS = 28;
export const RIM_RADIUS = 76;

/**
 * The sizes of a ring, in logical pixels: the square canvas it is drawn on, the hub (a dead zone in the
 * middle), the outer rim, and how far past the rim a lit slice reaches.
 */
export interface RingGeometry {
  size: number;
  hub: number;
  rim: number;
  reach: number;
}

/**
 * Both rings of the console wheel. Drawn on 124 logical pixels and shown at twice that, so the ring is
 * 220 px across and a lit slice reaches to 244.
 */
export const RING: RingGeometry = { size: 124, hub: 20, rim: 55, reach: 6 };

// ---------------------------------------------------------------- icons (12x12, hand made)

const ICON_NOTES: Bitmap = [
  '.##########.',
  '.#........#.',
  '.#.######.#.',
  '.#........#.',
  '.#.######.#.',
  '.#........#.',
  '.#.######.#.',
  '.#........#.',
  '.#.####...#.',
  '.#........#.',
  '.#........#.',
  '.##########.',
];

const ICON_CALC: Bitmap = [
  '.##########.',
  '.#........#.',
  '.#.######.#.',
  '.#.######.#.',
  '.#........#.',
  '.#.##..##.#.',
  '.#.##..##.#.',
  '.#........#.',
  '.#.##..##.#.',
  '.#.##..##.#.',
  '.#........#.',
  '.##########.',
];

/** Two arrows going opposite ways: one value turns into another. */
const ICON_CONVERT: Bitmap = [
  '............',
  '........#...',
  '.........#..',
  '.##########.',
  '.........#..',
  '........#...',
  '............',
  '...#........',
  '..#.........',
  '.##########.',
  '..#.........',
  '...#........',
];

// ---------------------------------------------------------------- the tools

/** One entry per slice, in the order they sit on the wheel (first at the top, then clockwise). */
export const TOOL_INFO: readonly ToolInfo[] = [
  {
    id: 'notes',
    label: 'Notes',
    fullName: 'Notes',
    icon: ICON_NOTES,
    description: [
      ['What', 'Private scratchpad.'],
      ['Does', 'Keeps your text after a reload; teammates cannot see it.'],
      ['Use it', 'Write down codes, readings and what MOTHER said.'],
    ],
  },
  {
    id: 'calc',
    label: 'Calculator',
    fullName: 'Calculator',
    icon: ICON_CALC,
    description: [
      ['What', 'Expression calculator.'],
      ['Does', 'Handles + - * / ^ mod xor and or << >> and brackets; 0x and 0b numbers; shows hex and binary of the result.'],
      ['Use it', 'Any puzzle that needs arithmetic or a record from your Manual.'],
    ],
  },
  {
    id: 'convert',
    label: 'Converter',
    fullName: 'Base converter',
    icon: ICON_CONVERT,
    description: [
      ['What', 'Hex, decimal and binary converter.'],
      ['Does', 'Type in any field and the others follow; several values at once work.'],
      ['Use it', 'Binary and hex puzzles. Select text in a puzzle to load it here.'],
    ],
  },
];

// ---------------------------------------------------------------- geometry

/**
 * Which slice a point belongs to, from its offset (dx right, dy down) from the centre of the wheel.
 * Slice 0 is centred straight up and the rest follow clockwise, each a wedge of 360 / count degrees,
 * so the whole wedge answers, not a box around its icon. A point closer than `innerRadius` is in the
 * hub and answers -1. A point exactly on a boundary belongs to the slice clockwise of it.
 */
export function sliceAt(dx: number, dy: number, count: number, innerRadius: number): number {
  if (Math.hypot(dx, dy) < innerRadius) return -1;
  const turn = Math.PI * 2;
  let angle = Math.atan2(dx, -dy); // 0 is up, positive is clockwise
  if (angle < 0) angle += turn;
  const width = turn / count;
  return Math.floor((angle + width / 2) / width) % count;
}

// ---------------------------------------------------------------- keyboard

/** What a key does on an open ring: move the focus one slice, choose a slice by its number, or go back. */
export type RingKey = { move: 1 | -1 } | { choose: number } | 'back';

/** The ring's meaning of a key, or null for a key the ring leaves alone (Enter and Space press the focused slice button themselves). */
export function ringKey(e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey'>, count: number): RingKey | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (e.key === 'Escape') return 'back';
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') return { move: 1 };
  if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') return { move: -1 };
  if (e.key === 'Tab') return { move: e.shiftKey ? -1 : 1 }; // Tab walks the slices too, so focus never leaves the ring
  const digit = Number(e.key);
  return Number.isInteger(digit) && digit >= 1 && digit <= count ? { choose: digit - 1 } : null;
}

/** The slice one step (1 clockwise, -1 back) from `from`, wrapping around. From no slice (-1), 1 starts at the first and -1 at the last. */
export function stepSlice(from: number, delta: 1 | -1, count: number): number {
  return from < 0 ? (delta > 0 ? 0 : count - 1) : (from + delta + count) % count;
}

// ---------------------------------------------------------------- drawing

/** The bitmap as one SVG path: a rectangle for each run of pixels in a row. */
export function iconPath(rows: Bitmap): string {
  const parts: string[] = [];
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (row[x] !== '#') continue;
      let end = x;
      while (row[end + 1] === '#') end++;
      const run = end - x + 1;
      parts.push(`M${x} ${y}h${run}v1h-${run}z`);
      x = end;
    }
  });
  return parts.join('');
}

/** A crisp, pixel-exact icon. It takes the text colour (`currentColor`), so a lit slice recolours it. */
export function iconSvg(rows: Bitmap): SVGSVGElement {
  return svg(
    'svg',
    { class: 'wheel-icon', viewBox: `0 0 ${rows[0]!.length} ${rows.length}`, 'shape-rendering': 'crispEdges', 'aria-hidden': 'true', focusable: 'false' },
    svg('path', { d: iconPath(rows), fill: 'currentColor' }),
  );
}

/** A square canvas painted pixel by pixel. `colour(x, y)` is a #rrggbb string, or null to leave the pixel clear. */
function paint(size: number, colour: (x: number, y: number) => string | null): HTMLCanvasElement {
  const canvas = makeCanvas(size, size);
  const ctx = ctx2d(canvas);
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const c = colour(x, y);
      if (!c) continue;
      img.data.set([parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16), 255], (y * size + x) * 4);
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

type Part = 'rim' | 'side' | 'gap' | 'fill';

/**
 * What the ring pixel (x, y) is made of, and which slice owns it: the gap between two slices, the
 * stripe on either side of a gap, the rim along the hub and the outer edge, or plain fill.
 * Null for a pixel in the hub or outside the ring, whose outer edge is at radius `outer`.
 */
function ringPart(x: number, y: number, count: number, g: RingGeometry, outer: number): { part: Part; slice: number } | null {
  const dx = x + 0.5 - g.size / 2;
  const dy = y + 0.5 - g.size / 2;
  const r = Math.hypot(dx, dy);
  if (r < g.hub || r >= outer) return null;
  const slice = sliceAt(dx, dy, count, 0);
  const turn = Math.PI * 2;
  const width = turn / count;
  // Angle from the centre of the wedge, wrapped to 0..PI, and from it the distance in pixels to the nearest boundary line.
  const off = Math.abs((((Math.atan2(dx, -dy) - slice * width) + Math.PI * 3) % turn) - Math.PI);
  const edge = r * Math.sin(width / 2 - Math.min(off, width / 2));
  if (edge < 1) return { part: 'gap', slice };
  if (r >= outer - 1 || r < g.hub + 1) return { part: 'rim', slice };
  return { part: edge < 2 ? 'side' : 'fill', slice };
}

/** Ring colours from the game palette. A lit slice is cyan with a white stepped edge; the rest stay in the dim blues. */
const IDLE = { rim: PAL.azure, side: PAL.blue, gap: PAL.ink0, fill: PAL.navy, fleck: PAL.steel };
const LIT = { rim: PAL.white, side: PAL.white, fill: PAL.cyan, fleck: PAL.ice };

/**
 * The ring as a small canvas, drawn once. `lit` null draws every slice idle; a slice number draws only
 * that slice in the lit colours, reaching `g.reach` pixels past the rim, and leaves the rest clear, to
 * be stacked over the idle ring and shown by toggling it, so hovering never redraws anything.
 */
export function drawRing(g: RingGeometry, count: number, lit: number | null): HTMLCanvasElement {
  const set = lit === null ? IDLE : LIT;
  const outer = lit === null ? g.rim : g.rim + g.reach;
  return paint(g.size, (x, y) => {
    const p = ringPart(x, y, count, g, outer);
    if (!p || (lit !== null && (p.slice !== lit || p.part === 'gap'))) return null;
    if (p.part === 'gap') return IDLE.gap;
    if (p.part === 'fill') return x % 4 === 0 && y % 4 === 0 ? set.fleck : set.fill;
    return set[p.part];
  });
}

/** Where the content of slice `i` sits: the middle of its wedge, as percentages of the wheel box. */
export function sliceCentre(g: RingGeometry, i: number, count: number): { left: number; top: number } {
  const angle = (i * Math.PI * 2) / count;
  const reach = ((g.hub + g.rim) / 2 / g.size) * 100;
  return { left: 50 + Math.sin(angle) * reach, top: 50 - Math.cos(angle) * reach };
}

// ---------------------------------------------------------------- the round button

/** Diameter of the round Tools button, in logical pixels. */
export const BUTTON_SIZE = 17;

/** A pixel circle `size` logical pixels across with a one pixel rim, painted in the idle or the lit colours of the ring. */
export function drawDisc(size: number, lit: boolean): HTMLCanvasElement {
  const mid = size / 2;
  const set = lit ? LIT : IDLE;
  return paint(size, (x, y) => {
    const r = Math.hypot(x + 0.5 - mid, y + 0.5 - mid);
    if (r >= mid) return null;
    return r >= mid - 1 ? set.rim : set.fill;
  });
}

/** The round pixel button that opens the wheel: the idle disc, the lit disc (shown by CSS on hover and focus) and the word Tools. */
export function toolsButton(): HTMLButtonElement {
  const idle = drawDisc(BUTTON_SIZE, false);
  idle.className = 'tools-fab-disc pix';
  const lit = drawDisc(BUTTON_SIZE, true);
  lit.className = 'tools-fab-disc tools-fab-lit pix';
  return el(
    'button',
    { class: 'tools-fab', type: 'button', title: 'Tools (T)', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-keyshortcuts': 'T' },
    idle,
    lit,
    el('span', { class: 'tools-fab-text', text: 'Tools' }),
  );
}

// ---------------------------------------------------------------- the wheel

/** The text of one slice for the description box: its full name, then its description as a line or as terms. Hidden until the slice is lit. */
function tipText(info: SliceConfig, id: string): HTMLElement {
  const body =
    typeof info.description === 'string'
      ? el('p', { class: 'wheel-tip-line', text: info.description })
      : el('dl', { class: 'wheel-tip-terms' }, ...info.description.flatMap(([term, text]) => [el('dt', { text: term }), el('dd', { text })]));
  return el('div', { class: 'wheel-tip-text', id, hidden: true }, el('p', { class: 'wheel-tip-name', text: info.fullName }), body);
}

/** What a screen reader says for a slice: its full name, and its badge when it has one. */
const sliceLabel = (info: SliceConfig): string => (info.badge ? `${info.fullName}, ${info.badge}` : info.fullName);

export interface RingOptions<Id extends string> {
  /** Names the ring in the page: `data-ring` and the prefix of its element ids. */
  name: string;
  /** What a screen reader calls the menu. */
  label: string;
  /** One slice per entry, up to MAX_SLICES, in ring order. */
  slices: readonly SliceConfig<Id>[];
  geometry: RingGeometry;
  /** The button in the hub: its icon, a short word under it (may be empty) and what a screen reader calls it. */
  hub: { icon: Bitmap; text: string; label: string };
}

export interface Ring<Id extends string> {
  /** The ring: its canvases, the hub button and a menu with one menuitem per slice. */
  node: HTMLElement;
  /** The description box of the lit slice, hidden while no slice is lit. The caller places it. */
  tip: HTMLElement;
  menu: HTMLElement;
  hub: HTMLButtonElement;
  /** One menuitem button per slice, in ring order. */
  items: readonly HTMLButtonElement[];
  ids: readonly Id[];
  /** Where a pointer is: a slice index, -1 in the hub, or null outside the ring. The reach of the lit slice counts as inside. */
  pointed(e: MouseEvent): number | null;
  /** Lights slice `i`, or none for -1: shows its reaching layer, marks its button and shows its text. Nothing is redrawn. */
  light(i: number): void;
  /** New descriptions and badges for the same slices in the same order. Only text changes. */
  setTexts(slices: readonly SliceConfig<Id>[]): void;
}

/**
 * One ring of the wheel engine, built once. Pointer hits are decided by angle (`pointed`, from `sliceAt`),
 * not by the slice buttons, which let the pointer through; they carry focus, the keyboard and the
 * accessible names. What a pointer or a key does is up to the caller.
 */
export function createRing<Id extends string>({ name, label, slices, geometry: g, hub }: RingOptions<Id>): Ring<Id> {
  const list = slices.slice(0, MAX_SLICES);
  const count = list.length;
  const tipId = (id: string): string => `${name}-tip-${id}`;

  const badges = list.map((info) => el('span', { class: 'wheel-badge', text: info.badge ?? '', hidden: !info.badge }));
  const items = list.map((info, i) => {
    const { left, top } = sliceCentre(g, i, count);
    return el(
      'button',
      {
        class: 'wheel-slice',
        type: 'button',
        role: 'menuitem',
        tabindex: -1,
        'aria-label': sliceLabel(info),
        'aria-keyshortcuts': String(i + 1),
        'aria-describedby': tipId(info.id),
        'data-slice': String(i),
        style: { left: `${left}%`, top: `${top}%` },
      },
      iconSvg(info.icon),
      el('span', { class: 'wheel-label', text: info.label }),
      badges[i],
    );
  });
  const menu = el('div', { class: 'wheel-menu', role: 'menu', 'aria-label': label, tabindex: -1 }, ...items);
  const hubButton = el('button', { class: 'wheel-hub', type: 'button', tabindex: -1, 'aria-label': hub.label }, iconSvg(hub.icon), hub.text ? el('span', { class: 'wheel-label', text: hub.text }) : null);

  // The idle ring, and on top of it one lit ring per slice, each shown by toggling `hidden`. All drawn once.
  const idle = drawRing(g, count, null);
  idle.className = 'wheel-canvas pix';
  const lits = list.map((_, i) => {
    const c = drawRing(g, count, i);
    c.className = 'wheel-canvas wheel-lit pix';
    c.hidden = true;
    return c;
  });
  const node = el('div', { class: 'wheel', 'data-ring': name, style: { '--ring-size': String(g.size) } }, idle, ...lits, hubButton, menu);

  // One block of text per slice. A block is shown by clearing its `hidden`, which starts its fade-in again each time.
  const texts = list.map((info) => tipText(info, tipId(info.id)));
  const tip = el('div', { class: 'wheel-tip', 'data-ring': name, hidden: true }, ...texts);

  let lit = -1;
  return {
    node,
    tip,
    menu,
    hub: hubButton,
    items,
    ids: list.map((info) => info.id),
    pointed(e) {
      const box = node.getBoundingClientRect();
      const toLogical = g.size / box.width;
      const dx = (e.clientX - box.left - box.width / 2) * toLogical;
      const dy = (e.clientY - box.top - box.height / 2) * toLogical;
      const r = Math.hypot(dx, dy);
      const i = sliceAt(dx, dy, count, g.hub);
      if (r >= g.rim + g.reach || (r >= g.rim && i !== lit)) return null; // past the rim only the lit slice reaches
      return i;
    },
    light(i) {
      lit = i;
      lits.forEach((c, k) => (c.hidden = k !== i));
      items.forEach((b, k) => b.classList.toggle('is-lit', k === i));
      texts.forEach((t, k) => (t.hidden = k !== i));
      tip.hidden = i < 0;
    },
    setTexts(next) {
      next.slice(0, count).forEach((info, i) => {
        const badge = info.badge ?? '';
        if (badges[i]!.textContent !== badge) badges[i]!.textContent = badge;
        badges[i]!.hidden = !badge;
        items[i]!.setAttribute('aria-label', sliceLabel(info));
        const line = texts[i]!.querySelector('.wheel-tip-line');
        if (line && typeof info.description === 'string' && line.textContent !== info.description) line.textContent = info.description;
      });
    },
  };
}

export interface WheelOptions {
  /** One slice per entry, up to MAX_SLICES, in wheel order. */
  items: readonly ToolInfo[];
  /** Where the wheel is mounted. It covers the screen, so any element of the console will do. */
  host: HTMLElement;
  /** The button that opens the wheel. Focus goes back to it when the wheel closes. */
  button: HTMLElement;
  /** A slice was chosen. The wheel is already closed. */
  onChoose(id: ToolId): void;
}

export interface Wheel {
  /** From the keyboard, focus goes to the first slice. Otherwise it goes to the wheel, so no slice lights up for a mouse that is elsewhere. */
  open(byKeyboard: boolean): void;
  close(): void;
  readonly isOpen: boolean;
}

export function createWheel({ items, host, button, onChoose }: WheelOptions): Wheel {
  const list = items.slice(0, MAX_SLICES);
  const count = list.length;
  const geometry: RingGeometry = { size: WHEEL_SIZE, hub: HUB_RADIUS, rim: RIM_RADIUS, reach: 0 };
  let isOpen = false;

  // Each slice is a real button in the middle of its wedge. Pointer hits are decided by angle (sliceAt),
  // not by these buttons, so they let the pointer through.
  const slices = list.map((info, i) => {
    const { left, top } = sliceCentre(geometry, i, count);
    return el(
      'button',
      {
        class: 'wheel-slice',
        type: 'button',
        role: 'menuitem',
        tabindex: -1,
        'aria-label': info.label,
        'aria-keyshortcuts': String(i + 1),
        'aria-describedby': `wheel-tip-${info.id}`,
        'data-slice': String(i),
        style: { left: `${left}%`, top: `${top}%` },
      },
      iconSvg(info.icon),
      el('span', { class: 'wheel-label', text: info.label }),
    );
  });
  const menu = el('div', { class: 'wheel-menu', role: 'menu', 'aria-label': 'Tools', tabindex: -1 }, ...slices);

  // The idle ring, and on top of it one lit ring per slice, each shown by toggling `hidden`. All drawn once.
  const idle = drawRing(geometry, count, null);
  idle.className = 'wheel-canvas pix';
  const lits = list.map((_, i) => {
    const c = drawRing(geometry, count, i);
    c.className = 'wheel-canvas wheel-lit pix';
    c.hidden = true;
    return c;
  });
  const stage = el('div', { class: 'wheel' }, idle, ...lits, menu);

  // The tooltip beside the wheel: a line to invite pointing, and one block of text per tool. A block is
  // shown by clearing its `hidden`, which is what starts its fade-in again each time.
  const idleText = el('p', { class: 'wheel-tip-idle', text: 'Point at a tool to see what it does.' });
  const texts = list.map((info) => tipText(info, `wheel-tip-${info.id}`));
  const tip = el('div', { class: 'wheel-tip' }, idleText, ...texts);

  const back = el('div', { class: 'wheel-back', hidden: true }, el('div', { class: 'wheel-wrap' }, stage, tip));
  host.append(back);

  // The lit slice is the one under the pointer, or else the one that has keyboard focus. Moving the
  // pointer only works out an angle and flips a few flags: nothing is redrawn.
  let hover = -1;
  let focused = -1;
  const refresh = (): void => {
    const lit = hover >= 0 ? hover : focused;
    lits.forEach((c, i) => (c.hidden = i !== lit));
    slices.forEach((b, i) => b.classList.toggle('is-lit', i === lit));
    texts.forEach((t, i) => (t.hidden = i !== lit));
    idleText.hidden = lit >= 0;
  };
  slices.forEach((b, i) =>
    b.addEventListener('focus', () => {
      focused = i;
      refresh();
    }),
  );
  /** The slice under the pointer, by its angle from the centre of the wheel; -1 in the hub, or outside the ring. */
  const pointed = (e: MouseEvent): { slice: number; outside: boolean } => {
    const box = stage.getBoundingClientRect();
    const toLogical = WHEEL_SIZE / box.width;
    const dx = (e.clientX - box.left - box.width / 2) * toLogical;
    const dy = (e.clientY - box.top - box.height / 2) * toLogical;
    const outside = Math.hypot(dx, dy) >= RIM_RADIUS;
    return { slice: outside ? -1 : sliceAt(dx, dy, count, HUB_RADIUS), outside };
  };
  const track = (e: PointerEvent): void => {
    const { slice } = pointed(e);
    if (slice === hover) return;
    hover = slice;
    refresh();
  };
  stage.addEventListener('pointermove', track);
  stage.addEventListener('pointerdown', track);
  stage.addEventListener('pointerleave', () => {
    hover = -1;
    refresh();
  });

  const close = (): void => {
    if (!isOpen) return;
    isOpen = false;
    back.hidden = true;
    hover = -1;
    focused = -1;
    refresh();
    button.setAttribute('aria-expanded', 'false');
    button.focus();
  };
  const choose = (i: number): void => {
    close();
    onChoose(list[i]!.id);
  };
  // A press on the dark backdrop, or on the wheel's box outside the ring, closes it. A press on the ring chooses.
  back.addEventListener('click', (e) => {
    if (e.target === back) close();
  });
  stage.addEventListener('click', (e) => {
    // A click that comes up from a slice button is the keyboard (Enter or Space): that button chooses for itself.
    if (e.target !== stage) return;
    const { slice, outside } = pointed(e);
    if (slice >= 0) choose(slice);
    else if (outside) close();
  });
  slices.forEach((b, i) => b.addEventListener('click', () => choose(i)));

  // Keys the wheel handles do not reach the console behind it or the game.
  back.addEventListener('keydown', (e) => {
    const key = ringKey(e, count);
    if (!key) return;
    if (key === 'back') close();
    else if ('choose' in key) choose(key.choose);
    else {
      hover = -1; // the keyboard takes over from a pointer that is resting somewhere
      slices[stepSlice(focused, key.move, count)]!.focus();
    }
    e.preventDefault();
    e.stopPropagation();
  });

  return {
    open(byKeyboard) {
      if (isOpen) return;
      isOpen = true;
      back.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      // Focus has to move in, or Esc and the arrows would go to the button instead of the wheel.
      if (byKeyboard) slices[0]?.focus();
      else menu.focus();
    },
    close,
    get isOpen() {
      return isOpen;
    },
  };
}
