// The console wheel's data: its five slices, their pixel icons and texts, the stage it is in, and how a
// section is cut into pages. All pure; the DOM is in sideWheel.ts.
import type { Bitmap } from './wheel';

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
