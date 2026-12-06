import { describe, expect, it } from 'vitest';
import { createRing, ringKey, RING, sliceAt, stepSlice, TOOL_INFO, type ToolId } from '../src/console/wheel';

// happy-dom has no 2D canvas. createRing paints its layers through createImageData and putImageData,
// so a stand-in that takes the pixels and draws nothing is enough to build a ring here.
HTMLCanvasElement.prototype.getContext = (() => ({
  imageSmoothingEnabled: false,
  createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
  putImageData: () => undefined,
})) as unknown as HTMLCanvasElement['getContext'];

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

  it('finds each of the five console wedges at its centre: 0, 72, 144, 216 and 288 degrees', () => {
    for (let k = 0; k < 5; k++) expect(slice(k * 72, 5)).toBe(k);
  });

  it('switches between the five console wedges at 36 degrees either side of each centre', () => {
    expect(slice(35, 5)).toBe(0);
    expect(slice(37, 5)).toBe(1);
    expect(slice(107, 5)).toBe(1);
    expect(slice(109, 5)).toBe(2);
    expect(slice(323, 5)).toBe(4);
    expect(slice(325, 5)).toBe(0);
    // Exactly on a boundary belongs to the slice clockwise of it. 45 degrees is exact in floating point.
    expect(sliceAt(1, -1, 4, 0)).toBe(1);
  });

  it('keeps the hub of the console ring a dead zone', () => {
    expect(slice(72, 5, RING.hub - 0.5, RING.hub)).toBe(-1);
    expect(slice(72, 5, RING.hub + 0.5, RING.hub)).toBe(1);
  });

  it('finds every wedge centre for eight slices and switches at 22.5 degrees', () => {
    for (let k = 0; k < 8; k++) expect(slice(k * 45, 8)).toBe(k);
    expect(slice(22, 8)).toBe(0);
    expect(slice(23, 8)).toBe(1);
    expect(slice(337, 8)).toBe(7);
    expect(slice(338, 8)).toBe(0);
  });
});

describe('createRing().pointed', () => {
  // The ring shown at twice its logical size, with its box at the top-left of the page.
  const scale = 2;
  const ring = createRing({ name: 'test', label: 'Test', slices: TOOL_INFO.slice(0, 3).concat(TOOL_INFO.slice(0, 2)).map((t, i) => ({ ...t, id: `s${i}` })), geometry: RING, hub: { icon: TOOL_INFO[0]!.icon, text: '', label: 'Back' } });
  ring.node.getBoundingClientRect = () => ({ left: 0, top: 0, width: RING.size * scale, height: RING.size * scale }) as DOMRect;
  const pointer = (deg: number, r: number): MouseEvent => {
    const [dx, dy] = at(deg, r * scale);
    const mid = (RING.size * scale) / 2;
    return { clientX: mid + dx, clientY: mid + dy } as MouseEvent;
  };

  it('finds the slice of each wedge centre between the hub and the rim', () => {
    const mid = (RING.hub + RING.rim) / 2;
    for (let k = 0; k < 5; k++) expect(ring.pointed(pointer(k * 72, mid))).toBe(k);
  });

  it('answers -1 in the hub and null outside the rim', () => {
    expect(ring.pointed(pointer(0, 0))).toBe(-1);
    expect(ring.pointed(pointer(90, RING.hub - 1))).toBe(-1);
    expect(ring.pointed(pointer(72, RING.rim + 1))).toBeNull();
    expect(ring.pointed(pointer(200, RING.rim + RING.reach + 4))).toBeNull();
  });

  it('lets only the lit slice reach past the rim', () => {
    ring.light(1);
    expect(ring.pointed(pointer(72, RING.rim + 2))).toBe(1);
    expect(ring.pointed(pointer(144, RING.rim + 2))).toBeNull();
    expect(ring.pointed(pointer(72, RING.rim + RING.reach + 1))).toBeNull();
    ring.light(-1);
    expect(ring.pointed(pointer(72, RING.rim + 2))).toBeNull();
  });
});

describe('ringKey and stepSlice', () => {
  const key = (k: string, more: Partial<KeyboardEvent> = {}): Parameters<typeof ringKey>[0] => ({ key: k, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...more });

  it('moves with the arrows and Tab, goes back with Esc and chooses with a number key', () => {
    expect(ringKey(key('ArrowRight'), 5)).toEqual({ move: 1 });
    expect(ringKey(key('ArrowDown'), 5)).toEqual({ move: 1 });
    expect(ringKey(key('ArrowLeft'), 5)).toEqual({ move: -1 });
    expect(ringKey(key('ArrowUp'), 5)).toEqual({ move: -1 });
    expect(ringKey(key('Tab'), 5)).toEqual({ move: 1 });
    expect(ringKey(key('Tab', { shiftKey: true }), 5)).toEqual({ move: -1 });
    expect(ringKey(key('Escape'), 5)).toBe('back');
    expect(ringKey(key('1'), 5)).toEqual({ choose: 0 });
    expect(ringKey(key('5'), 5)).toEqual({ choose: 4 });
  });

  it('leaves Enter, Space, numbers past the ring, 0 and modified keys alone', () => {
    expect(ringKey(key('Enter'), 5)).toBeNull();
    expect(ringKey(key(' '), 5)).toBeNull();
    expect(ringKey(key('4'), 3)).toBeNull();
    expect(ringKey(key('0'), 5)).toBeNull();
    expect(ringKey(key('2', { ctrlKey: true }), 5)).toBeNull();
  });

  it('steps round the ring, starting at the first or the last from no slice', () => {
    expect(stepSlice(-1, 1, 5)).toBe(0);
    expect(stepSlice(-1, -1, 5)).toBe(4);
    expect(stepSlice(4, 1, 5)).toBe(0);
    expect(stepSlice(0, -1, 5)).toBe(4);
    expect(stepSlice(2, 1, 5)).toBe(3);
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
