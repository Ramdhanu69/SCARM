import { describe, expect, it } from 'vitest';
import { sliceAt } from '../src/console/wheel';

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
});
