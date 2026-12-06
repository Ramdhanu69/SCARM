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
