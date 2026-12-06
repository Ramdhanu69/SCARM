// The console wheel's data: its five slices, their pixel icons and texts, the stage it is in, and how a
// section is cut into pages. All pure; the DOM is in sideWheel.ts.
import type { Bitmap, SliceConfig } from './wheel';

/** One id per slice of the console wheel, in ring order. */
export type SideId = 'team' | 'mother' | 'items' | 'manual' | 'tools';

/** What the badges and the descriptions say, from the live view. */
export interface SideStatus {
  /** Consoles whose player is online, you included, out of `seats`. */
  online: number;
  seats: number;
  /** Team-wide hints left, out of `hintsLimit`. */
  hintsLeft: number;
  hintsLimit: number;
  /** Items on this console and records in its Manual. */
  items: number;
  records: number;
  /** A hint arrived, or a record was added, since the player last opened MOTHER or the Manual. */
  newHint: boolean;
  newRecord: boolean;
}

// ---------------------------------------------------------------- icons (12x12, hand made)

/** Two people side by side. */
const ICON_TEAM: Bitmap = [
  '............',
  '..##....##..',
  '.####..####.',
  '.####..####.',
  '..##....##..',
  '............',
  '.####..####.',
  '#####..#####',
  '#####..#####',
  '#####..#####',
  '............',
  '............',
];

/** A speech bubble: MOTHER talking. */
const ICON_MOTHER: Bitmap = [
  '............',
  '.##########.',
  '#..........#',
  '#..........#',
  '#.##.##.##.#',
  '#..........#',
  '#..........#',
  '.##..######.',
  '...##.......',
  '...#........',
  '............',
  '............',
];

/** A key: fragments and SCRAM keys. */
const ICON_ITEMS: Bitmap = [
  '............',
  '............',
  '............',
  '.####.......',
  '#....#......',
  '#.##.#######',
  '#.##.#######',
  '#....#..#.##',
  '.####...#.##',
  '............',
  '............',
  '............',
];

/** An open book with lines on both pages. */
const ICON_MANUAL: Bitmap = [
  '............',
  '............',
  '.####..####.',
  '#....##....#',
  '#.##.##.##.#',
  '#....##....#',
  '#.##.##.##.#',
  '#....##....#',
  '#.##.##.##.#',
  '#....##....#',
  '.####..####.',
  '............',
];

/** A wrench. */
const ICON_TOOLS: Bitmap = [
  '........#.#.',
  '.......##.##',
  '.......#####',
  '......#####.',
  '.....###....',
  '....###.....',
  '...###......',
  '..###.......',
  '.###........',
  '###.........',
  '##..........',
  '............',
];

/** Four squares: the wheel itself, on the idle circle and in the hub of the console ring. */
export const ICON_HUB: Bitmap = [
  '............',
  '............',
  '..###..###..',
  '..###..###..',
  '..###..###..',
  '............',
  '............',
  '..###..###..',
  '..###..###..',
  '..###..###..',
  '............',
  '............',
];

/** An arrow pointing left: back one stage. */
export const ICON_BACK: Bitmap = [
  '............',
  '............',
  '....#.......',
  '...##.......',
  '..###.......',
  '.##########.',
  '.##########.',
  '..###.......',
  '...##.......',
  '....#.......',
  '............',
  '............',
];

// ---------------------------------------------------------------- the slices

export interface SideInfo {
  id: SideId;
  /** Short name on the ring. */
  label: string;
  /** Full name, on the description box and the section box. */
  fullName: string;
  icon: Bitmap;
  /** One or two short lines for the description box, from the live status. */
  describe(s: SideStatus): string;
  /** The few characters on the slice; empty for none. */
  badge(s: SideStatus): string;
}

/** The texts of the console wheel, one entry per slice in ring order: TEAM at the top, then clockwise. */
export const SIDE_INFO: readonly SideInfo[] = [
  {
    id: 'team',
    label: 'Team',
    fullName: 'Your team',
    icon: ICON_TEAM,
    describe: (s) => `Who plays which console, and who is at it now. ${s.online} of ${s.seats} online.`,
    badge: (s) => String(s.online),
  },
  {
    id: 'mother',
    label: 'MOTHER',
    fullName: 'Hints from MOTHER',
    icon: ICON_MOTHER,
    describe: (s) => `${s.hintsLeft} of ${s.hintsLimit} team hints left. Ask when stuck; each hint uses one and adds instability.`,
    badge: (s) => `${s.hintsLeft}/${s.hintsLimit}`,
  },
  {
    id: 'items',
    label: 'Items',
    fullName: 'Items on this console',
    icon: ICON_ITEMS,
    describe: (s) => (s.items === 0 ? 'Nothing yet. Solved puzzles deliver fragments here, solved zones a SCRAM key.' : `Fragments and SCRAM keys delivered here, ${s.items} so far. Copy them into answers.`),
    badge: (s) => (s.items > 0 ? String(s.items) : ''),
  },
  {
    id: 'manual',
    label: 'Manual',
    fullName: 'Manual',
    icon: ICON_MANUAL,
    describe: (s) => (s.records === 0 ? 'Empty. Solved puzzles add records that later puzzles ask for by name.' : `Records your team unlocked, ${s.records} so far. Later puzzles ask for them by name.`),
    badge: (s) => (s.records > 0 ? String(s.records) : ''),
  },
  {
    id: 'tools',
    label: 'Tools',
    fullName: 'Tools',
    icon: ICON_TOOLS,
    describe: () => 'Notes, calculator and base converter. Only you see them; T opens them.',
    badge: () => '',
  },
];

/** The slice that opens the tools ring instead of a box. */
export const TOOLS_SLICE = SIDE_INFO.findIndex((s) => s.id === 'tools');

/** The slice configs of the console ring for the live status. */
export function sideSlices(s: SideStatus): SliceConfig<SideId>[] {
  return SIDE_INFO.map((info) => ({ id: info.id, label: info.label, fullName: info.fullName, icon: info.icon, description: info.describe(s), badge: info.badge(s) }));
}

/** A cross: close. */
export const ICON_CLOSE: Bitmap = [
  '............',
  '............',
  '..##....##..',
  '...##..##...',
  '....####....',
  '.....##.....',
  '....####....',
  '...##..##...',
  '..##....##..',
  '............',
  '............',
  '............',
];

// ---------------------------------------------------------------- stages

/** The console ring, or the tools ring it opens in the same place. */
export type RingName = 'side' | 'tools';

/**
 * Where the wheel is. `idle`: the small circle. `ring`: the full ring with short names. `preview`: one
 * slice reaches out with its description. `open`: the box of a section (or of a tool) is open. `slice`
 * is the slice previewed or open, -1 otherwise.
 */
export interface Stage {
  kind: 'idle' | 'ring' | 'preview' | 'open';
  ring: RingName;
  slice: number;
}

export const IDLE: Stage = { kind: 'idle', ring: 'side', slice: -1 };

export type StageEvent =
  /** The pointer entered the idle circle. */
  | { type: 'enter' }
  /** The pointer left the ring. */
  | { type: 'leave' }
  /** The pointer or the focus is on a slice of the ring shown, or on its hub (-1). */
  | { type: 'point'; slice: number }
  /** A click, or Enter, on a slice of the ring shown. */
  | { type: 'choose'; slice: number }
  /** A number key: a slice of the console ring, from any stage. */
  | { type: 'jump'; slice: number }
  /** The T key: the tools ring, from any stage. */
  | { type: 'tools' }
  /** A click on the idle circle or on the hub of a ring, or Enter or Space on the circle. */
  | { type: 'hub' }
  /** The BACK button, or Esc. */
  | { type: 'back' }
  /** The close button of the box. */
  | { type: 'close' }
  /** A press outside the wheel and the box. */
  | { type: 'outside' };

const ring = (name: RingName): Stage => ({ kind: 'ring', ring: name, slice: -1 });

/** One stage back: a box goes back to its ring, the tools ring to the console ring, the console ring to the circle. */
function back(s: Stage): Stage {
  if (s.kind === 'open') return ring(s.ring);
  if (s.kind === 'idle' || s.ring === 'side') return IDLE;
  return ring('side');
}

/** Choosing slice `slice` of ring `name`: the tools slice of the console ring opens the tools ring, any other slice its box. */
function choose(name: RingName, slice: number, toolsSlice: number): Stage {
  return name === 'side' && slice === toolsSlice ? ring('tools') : { kind: 'open', ring: name, slice };
}

/**
 * The stage after `e`. `toolsSlice` is the slice of the console ring that opens the tools ring.
 * An open box stays open when the pointer leaves or the player clicks elsewhere: it holds the tools,
 * which are used next to the puzzle. Esc treats the ring and the preview as one stage.
 */
export function nextStage(s: Stage, e: StageEvent, toolsSlice: number): Stage {
  const expanded = s.kind === 'ring' || s.kind === 'preview';
  switch (e.type) {
    case 'enter':
      return s.kind === 'idle' ? ring('side') : s;
    case 'leave':
    case 'outside':
      return expanded ? IDLE : s;
    case 'point':
      if (!expanded) return s;
      return e.slice >= 0 ? { kind: 'preview', ring: s.ring, slice: e.slice } : ring(s.ring);
    case 'choose':
      return expanded && e.slice >= 0 ? choose(s.ring, e.slice, toolsSlice) : s;
    case 'jump':
      return choose('side', e.slice, toolsSlice);
    case 'tools':
      return ring('tools');
    case 'hub':
      return s.kind === 'idle' ? ring('side') : back(s);
    case 'back':
      return back(s);
    case 'close':
      return IDLE;
  }
}

// ---------------------------------------------------------------- pages

/**
 * How a section is cut into pages, so the box never scrolls: the items it matches (`items`, a selector),
 * `per` to a page, after `lead` pages that hold the rest of the section. With `lead` 0 the rest shows on
 * every page.
 */
export interface Paging {
  items: string;
  per: number;
  lead: number;
}

/**
 * The sections that page, sized for the 360 px box. MOTHER: the latest hint, the counter and the ask
 * button on the first page, then one older hint a page. Items four a page, Manual records six a page.
 * TEAM always fits on one.
 */
export const PAGING: Partial<Record<SideId, Paging>> = {
  mother: { items: '.hint-older', per: 1, lead: 1 },
  items: { items: '.inv-item', per: 4, lead: 0 },
  manual: { items: '.manual-list > li', per: 6, lead: 0 },
};

/** How many pages `n` items take. Never less than one. */
export function pageCount(n: number, p: Paging): number {
  return Math.max(1, p.lead + Math.ceil(n / p.per));
}

/** The page item `i` is on. */
export function pageOfItem(i: number, p: Paging): number {
  return p.lead + Math.floor(i / p.per);
}
