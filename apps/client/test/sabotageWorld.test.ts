import { describe, expect, it } from 'vitest';
import { FLOOR_Y, PLAY_S2C, type PlayerView } from '@scram/shared';
import { holdFrac, holdZone, isPrisoner, markerAt, worldFrame } from '../src/game/sabotageWorld';

type HoldView = NonNullable<PlayerView['sabotage']['huddle']>['hold'];
const hold = (over: Partial<HoldView> = {}): HoldView => ({
  need: 2, required: ['ann', 'bob'], holding: ['ann'], filling: false, progressMs: 0, at: 1000, holdMs: 3000, drainPerSec: 2, ...over,
});
const zone = { x0: 168, x1: 200, y: FLOOR_Y.upper };
const view = (sabotage: Partial<PlayerView['sabotage']>, username = 'ann'): PlayerView => {
  const v = structuredClone(PLAY_S2C['room:view'].example) as PlayerView;
  v.phase = 'PLAYING';
  v.you.username = username;
  v.sabotage = { ...v.sabotage, ...sabotage };
  return v;
};

describe('world sabotages on the client', () => {
  it('runs the shared hold progress on from its snapshot: fills, drains twice as fast, stays within 0..1', () => {
    expect(holdFrac(hold({ filling: true, progressMs: 1500 }), 1000)).toBe(0.5);
    expect(holdFrac(hold({ filling: true, progressMs: 1500 }), 1750)).toBe(0.75);
    expect(holdFrac(hold({ filling: true, progressMs: 1500 }), 9000)).toBe(1);
    expect(holdFrac(hold({ filling: false, progressMs: 1500 }), 1375)).toBe(0.25);
    expect(holdFrac(hold({ filling: false, progressMs: 1500 }), 9000)).toBe(0);
  });

  it('holds only in the zone of a hold sabotage, and never as the prisoner', () => {
    expect(holdZone(view({}))).toBeNull();
    expect(holdZone(view({ huddle: { id: 1, zone, endsAt: 0, hold: hold() } }))).toEqual(zone);
    const cell = { id: 2, username: 'bob', x: 120, y: FLOOR_Y.upper, zone: { x0: 98, x1: 142, y: FLOOR_Y.upper }, endsAt: 0, hold: hold() };
    expect(holdZone(view({ detained: cell }))).toEqual(cell.zone);
    expect(holdZone(view({ detained: cell }, 'bob'))).toBeNull();
    expect(isPrisoner(view({ detained: cell }, 'bob'))).toBe(true);
    expect(isPrisoner(view({ detained: cell }))).toBe(false);
  });

  it('names the marker under the feet: the zone, a plate by role, or nothing', () => {
    const v = view({ huddle: { id: 1, zone, endsAt: 0, hold: hold() } });
    expect(markerAt(v, 184, FLOOR_Y.upper)).toBe('zone');
    expect(markerAt(v, 184, FLOOR_Y.upper - 10)).toBe('');
    expect(markerAt(v, 220, FLOOR_Y.upper)).toBe('');
    const p = view({ plates: { id: 3, plates: [{ role: 'HACKER', x: 44, y: FLOOR_Y.lower }], done: [], wrongs: 0, endsAt: 0 } });
    expect(markerAt(p, 49, FLOOR_Y.lower)).toBe('plate:HACKER');
    expect(markerAt(p, 52, FLOOR_Y.lower)).toBe('');
  });

  it('draws nothing without a world sabotage, and a banner with the time left when there is one', () => {
    expect(worldFrame(view({}), 0)).toBeNull();
    const fire = { id: 4, floor: 'lower' as const, burnAt: 8000, endsAt: 28000 };
    const warn = worldFrame(view({ fire }), 1000)!;
    expect(warn.fire).toEqual({ y: FLOOR_Y.lower, burning: false });
    expect(warn.banner).toMatchObject({ title: 'FIRE WARNING', secs: 7 });
    expect(worldFrame(view({ fire }), 9000)!.banner).toMatchObject({ title: 'FIRE FLOOR', secs: 19, urgent: true });
    const board = { id: 3, plates: [{ role: 'HACKER' as const, x: 44, y: FLOOR_Y.lower }, { role: 'ENGINEER' as const, x: 24, y: FLOOR_Y.lower }], done: ['ENGINEER' as const], wrongs: 0, endsAt: 30000 };
    const plates = worldFrame(view({ plates: board, order: ['ENGINEER', 'HACKER'] }), 0)!;
    expect(plates.plates.map((p) => p.state)).toEqual(['next', 'done']);
    expect(plates.banner!.line).toContain('[ENG] > HAC');
  });

  it('shows the plate order to the reader only; everyone else is told to ask', () => {
    const board = { id: 3, plates: [{ role: 'HACKER' as const, x: 44, y: FLOOR_Y.lower }, { role: 'ENGINEER' as const, x: 24, y: FLOOR_Y.lower }], done: [], wrongs: 0, endsAt: 30000 };
    const reader = worldFrame(view({ plates: board, order: ['ENGINEER', 'HACKER'] }), 0)!;
    expect(reader.banner!.line).toContain('ENG > HAC');
    expect(reader.plates.map((p) => p.state)).toEqual(['wait', 'next']);
    const other = worldFrame(view({ plates: board, order: null }), 0)!;
    expect(other.banner!.line).toBe('ASK YOUR TEAMMATE FOR THE ORDER');
    expect(other.banner!.line).not.toMatch(/ENG|HAC|SAF|OPR/);
    expect(other.plates.every((p) => p.state === 'wait')).toBe(true);
  });
});
