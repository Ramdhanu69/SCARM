// The whole game is drawn from this palette. The same values are mirrored as CSS variables in styles.css.
export const PAL = {
  void: '#03050b',
  ink0: '#05070f',
  ink1: '#0a1020',
  ink2: '#0f1930',
  navy: '#16264a',
  steel: '#1e3566',
  blue: '#2a52a0',
  azure: '#3b7bd6',
  cyan: '#4fc3ff',
  ice: '#a5e6ff',
  white: '#f4faff',
  red: '#ff4d5e',
  redDark: '#7a1f2e',
  amber: '#ffb347',
} as const;

/** Gauge colour: calm cyan, amber from 50, red from 80. */
export function gaugeColor(instability: number): string {
  return instability >= 80 ? PAL.red : instability >= 50 ? PAL.amber : PAL.cyan;
}
