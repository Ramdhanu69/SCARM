import { describe, expect, it } from 'vitest';
import { sliceAt, TOOL_INFO, type ToolId } from '../src/console/wheel';

// Typed so that adding a ToolId without listing it here is a compile error.
const TOOL_IDS = Object.keys({ notes: true, calc: true, convert: true } satisfies Record<ToolId, true>) as ToolId[];

/** The offset (right, down) of a point `r` away from the centre at `deg` degrees clockwise from straight up. */
const at = (deg: number, r = 50): [number, number] => {
  const a = (deg * Math.PI) / 180;
  return [Math.sin(a) * r, -Math.cos(a) * r];
};
const slice = (deg: number, count: number, r = 50, inner = 10): number => sliceAt(...at(deg, r), count, inner);

describe('sliceAt', () => {
  it('finds each of three wedges at its centre: the first straight up, then clockwise', () => {
    expect(slice(0, 3)).toBe(0);
    expect(slice(120, 3)).toBe(1);
    expect(slice(240, 3)).toBe(2);
  });

  it('switches slice at the boundary angle, also across the top where the last wedge meets the first', () => {
    expect(slice(59, 3)).toBe(0);
    expect(slice(61, 3)).toBe(1);
    expect(slice(299, 3)).toBe(2);
    expect(slice(301, 3)).toBe(0);
  });

  it('answers for the whole wedge, near the hub and far out', () => {
    expect(slice(100, 3, 15)).toBe(1);
    expect(slice(100, 3, 500)).toBe(1);
    expect(slice(20, 3, 15)).toBe(0);
  });

  it('returns -1 inside the hub and a slice just outside it', () => {
    expect(sliceAt(0, 0, 3, 10)).toBe(-1);
    expect(slice(90, 3, 9.5, 10)).toBe(-1);
    expect(slice(90, 3, 10.5, 10)).toBe(1);
  });

  it('splits the wheel into a top and a bottom half for two slices', () => {
    expect(slice(0, 2)).toBe(0);
    expect(slice(180, 2)).toBe(1);
    expect(slice(89, 2)).toBe(0);
    expect(slice(91, 2)).toBe(1);
    expect(slice(269, 2)).toBe(1);
    expect(slice(271, 2)).toBe(0);
  });

  it('finds every wedge centre for eight slices and switches at 22.5 degrees', () => {
    for (let k = 0; k < 8; k++) expect(slice(k * 45, 8)).toBe(k);
    expect(slice(22, 8)).toBe(0);
    expect(slice(23, 8)).toBe(1);
    expect(slice(337, 8)).toBe(7);
    expect(slice(338, 8)).toBe(0);
  });
});

describe('TOOL_INFO', () => {
  it('has a label, a full name and the what, does and use-it text for every tool id', () => {
    for (const id of TOOL_IDS) {
      const info = TOOL_INFO.find((t) => t.id === id);
      if (!info) throw new Error(`TOOL_INFO has no entry for ${id}`);
      for (const key of ['label', 'fullName'] as const) expect(info[key].trim().length, `${id}.${key}`).toBeGreaterThan(0);
      if (typeof info.description === 'string') throw new Error(`${id} describes itself in one line, not in terms`);
      expect(info.description.map(([term]) => term), `${id} terms`).toEqual(['What', 'Does', 'Use it']);
      for (const [term, text] of info.description) expect(text.trim().length, `${id}.${term}`).toBeGreaterThan(0);
    }
  });

  it('gives every tool id an icon: rows of one width with at least one pixel', () => {
    for (const id of TOOL_IDS) {
      const icon = TOOL_INFO.find((t) => t.id === id)?.icon;
      if (!icon) throw new Error(`TOOL_INFO has no icon for ${id}`);
      expect(icon.length, `${id} rows`).toBeGreaterThan(0);
      expect(new Set(icon.map((row) => row.length)).size, `${id} row widths`).toBe(1);
      expect(icon.some((row) => row.includes('#')), `${id} pixels`).toBe(true);
    }
  });
});
