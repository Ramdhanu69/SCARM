// The tools wheel: a GTA-style radial menu for the console tools. This file holds the pure geometry,
// the table of tools with their pixel icons, and the DOM of the wheel. Nothing here touches the server.

/** One id per tool. The wheel shows one slice per entry of TOOL_INFO, in table order. */
export type ToolId = 'notes' | 'calc' | 'convert';

/** Pixel art as rows of text: `#` is a pixel, anything else is empty. Every row has the same length. */
export type Bitmap = readonly string[];

export interface ToolInfo {
  id: ToolId;
  label: string;
  icon: Bitmap;
  /** What the tool is. */
  what: string;
  /** What it does. */
  does: string;
  /** Where in the game it helps. */
  useIt: string;
}

/** The wheel takes 2 to 8 slices; the layout is worked out from the count. */
export const MIN_SLICES = 2;
export const MAX_SLICES = 8;

/** The ring is drawn on a canvas of WHEEL_SIZE logical pixels; the hub (a dead zone) and the rim are radii in the same units. */
export const WHEEL_SIZE = 160;
export const HUB_RADIUS = 28;
export const RIM_RADIUS = 76;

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
