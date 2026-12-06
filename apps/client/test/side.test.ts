import { describe, expect, it } from 'vitest';
import { IDLE, nextStage, pageCount, pageOfItem, SIDE_INFO, sideSlices, TOOLS_SLICE, type SideId, type SideStatus, type Stage, type StageEvent } from '../src/console/side';

// Typed so that adding a SideId without listing it here is a compile error.
const SIDE_IDS = Object.keys({ team: true, mother: true, items: true, manual: true, tools: true } satisfies Record<SideId, true>) as SideId[];

const status: SideStatus = { online: 3, seats: 4, hintsLeft: 7, hintsLimit: 10, items: 2, records: 0, newHint: false, newRecord: false };

describe('SIDE_INFO', () => {
  it('has one entry per slice id, in ring order with TEAM at the top', () => {
    expect(SIDE_INFO.map((s) => s.id)).toEqual(['team', 'mother', 'items', 'manual', 'tools']);
    expect(new Set(SIDE_INFO.map((s) => s.id)).size).toBe(SIDE_IDS.length);
  });

  it('gives every slice a name, a full name, an icon and a description', () => {
    for (const id of SIDE_IDS) {
      const info = SIDE_INFO.find((s) => s.id === id);
      if (!info) throw new Error(`SIDE_INFO has no entry for ${id}`);
      expect(info.label.trim().length, `${id}.label`).toBeGreaterThan(0);
      expect(info.fullName.trim().length, `${id}.fullName`).toBeGreaterThan(0);
      expect(info.describe(status).trim().length, `${id}.describe`).toBeGreaterThan(0);
      expect(info.icon.length, `${id} rows`).toBe(12);
      expect(new Set(info.icon.map((row) => row.length)), `${id} row widths`).toEqual(new Set([12]));
      expect(info.icon.some((row) => row.includes('#')), `${id} pixels`).toBe(true);
    }
  });

  it('says how many hints are left in the MOTHER description and badge', () => {
    const mother = sideSlices(status).find((s) => s.id === 'mother')!;
    expect(mother.description).toContain('7 of 10');
    expect(mother.badge).toBe('7/10');
  });

  it('builds a slice config for every slice, with a badge only where there is something to count', () => {
    const slices = sideSlices(status);
    expect(slices.map((s) => s.id)).toEqual(SIDE_INFO.map((s) => s.id));
    for (const s of slices) {
      for (const key of ['label', 'fullName'] as const) expect(s[key].trim().length, `${s.id}.${key}`).toBeGreaterThan(0);
      expect(typeof s.description === 'string' && s.description.trim().length > 0, `${s.id}.description`).toBe(true);
    }
    expect(slices.find((s) => s.id === 'team')!.badge).toBe('3');
    expect(slices.find((s) => s.id === 'items')!.badge).toBe('2');
    expect(slices.find((s) => s.id === 'manual')!.badge).toBe('');
    expect(slices.find((s) => s.id === 'tools')!.badge).toBe('');
  });

  it('knows which slice opens the tools ring', () => {
    expect(SIDE_INFO[TOOLS_SLICE]!.id).toBe('tools');
  });
});

describe('nextStage', () => {
  const ring = (name: 'side' | 'tools' = 'side'): Stage => ({ kind: 'ring', ring: name, slice: -1 });
  const preview = (slice: number, name: 'side' | 'tools' = 'side'): Stage => ({ kind: 'preview', ring: name, slice });
  const open = (slice: number, name: 'side' | 'tools' = 'side'): Stage => ({ kind: 'open', ring: name, slice });
  const next = (s: Stage, e: StageEvent): Stage => nextStage(s, e, TOOLS_SLICE);

  it('extends the circle to the ring when the pointer enters it, and back when it leaves', () => {
    expect(next(IDLE, { type: 'enter' })).toEqual(ring());
    expect(next(ring(), { type: 'leave' })).toEqual(IDLE);
    expect(next(preview(2), { type: 'leave' })).toEqual(IDLE);
    expect(next(ring('tools'), { type: 'leave' })).toEqual(IDLE);
  });

  it('previews the slice under the pointer or the focus, and drops it over the hub', () => {
    expect(next(ring(), { type: 'point', slice: 1 })).toEqual(preview(1));
    expect(next(preview(1), { type: 'point', slice: 3 })).toEqual(preview(3));
    expect(next(preview(3), { type: 'point', slice: -1 })).toEqual(ring());
    expect(next(ring('tools'), { type: 'point', slice: 0 })).toEqual(preview(0, 'tools'));
    // Pointing means nothing while the wheel is a circle or a box is open.
    expect(next(IDLE, { type: 'point', slice: 1 })).toEqual(IDLE);
    expect(next(open(1), { type: 'point', slice: 2 })).toEqual(open(1));
  });

  it('opens the box of a clicked slice, and the tools ring for the tools slice', () => {
    expect(next(preview(1), { type: 'choose', slice: 1 })).toEqual(open(1));
    expect(next(ring(), { type: 'choose', slice: 0 })).toEqual(open(0));
    expect(next(preview(TOOLS_SLICE), { type: 'choose', slice: TOOLS_SLICE })).toEqual(ring('tools'));
    expect(next(preview(2, 'tools'), { type: 'choose', slice: 2 })).toEqual(open(2, 'tools'));
    expect(next(IDLE, { type: 'choose', slice: 1 })).toEqual(IDLE);
  });

  it('goes back one stage with BACK or Esc: box to ring, tools ring to console ring, console ring to circle', () => {
    expect(next(open(1), { type: 'back' })).toEqual(ring());
    expect(next(open(0, 'tools'), { type: 'back' })).toEqual(ring('tools'));
    expect(next(ring('tools'), { type: 'back' })).toEqual(ring());
    expect(next(preview(1, 'tools'), { type: 'back' })).toEqual(ring());
    expect(next(preview(3), { type: 'back' })).toEqual(IDLE);
    expect(next(ring(), { type: 'back' })).toEqual(IDLE);
    expect(next(IDLE, { type: 'back' })).toEqual(IDLE);
  });

  it('closes to the circle from the close button, from any stage', () => {
    expect(next(open(1), { type: 'close' })).toEqual(IDLE);
    expect(next(open(2, 'tools'), { type: 'close' })).toEqual(IDLE);
  });

  it('collapses an extended ring on an outside click, but keeps an open box', () => {
    expect(next(ring(), { type: 'outside' })).toEqual(IDLE);
    expect(next(preview(4), { type: 'outside' })).toEqual(IDLE);
    expect(next(ring('tools'), { type: 'outside' })).toEqual(IDLE);
    expect(next(open(1), { type: 'outside' })).toEqual(open(1));
    expect(next(open(1), { type: 'leave' })).toEqual(open(1));
    expect(next(IDLE, { type: 'outside' })).toEqual(IDLE);
  });

  it('toggles from the circle and the hub: circle to ring, hub back one stage', () => {
    expect(next(IDLE, { type: 'hub' })).toEqual(ring());
    expect(next(ring(), { type: 'hub' })).toEqual(IDLE);
    expect(next(ring('tools'), { type: 'hub' })).toEqual(ring());
    expect(next(open(3), { type: 'hub' })).toEqual(ring());
  });

  it('jumps to a section with a number key and to the tools ring with T, from any stage', () => {
    expect(next(IDLE, { type: 'jump', slice: 1 })).toEqual(open(1));
    expect(next(open(0, 'tools'), { type: 'jump', slice: 3 })).toEqual(open(3));
    expect(next(IDLE, { type: 'jump', slice: TOOLS_SLICE })).toEqual(ring('tools'));
    expect(next(IDLE, { type: 'tools' })).toEqual(ring('tools'));
    expect(next(open(2), { type: 'tools' })).toEqual(ring('tools'));
  });

  it('ignores entering the circle unless it is idle', () => {
    expect(next(open(1), { type: 'enter' })).toEqual(open(1));
    expect(next(preview(2), { type: 'enter' })).toEqual(preview(2));
  });
});

describe('pages', () => {
  it('counts pages after the lead pages, never fewer than one', () => {
    expect(pageCount(0, { items: 'li', per: 6, lead: 0 })).toBe(1);
    expect(pageCount(6, { items: 'li', per: 6, lead: 0 })).toBe(1);
    expect(pageCount(7, { items: 'li', per: 6, lead: 0 })).toBe(2);
    expect(pageCount(0, { items: 'li', per: 1, lead: 1 })).toBe(1);
    expect(pageCount(2, { items: 'li', per: 1, lead: 1 })).toBe(3);
  });

  it('puts each item on its page, after the lead pages', () => {
    const p = { items: 'li', per: 6, lead: 0 };
    expect([0, 5, 6, 11, 12].map((i) => pageOfItem(i, p))).toEqual([0, 0, 1, 1, 2]);
    const hints = { items: 'li', per: 1, lead: 1 };
    expect([0, 1].map((i) => pageOfItem(i, hints))).toEqual([1, 2]);
  });
});
