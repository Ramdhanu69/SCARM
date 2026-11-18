import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FLOOR_Y, type DirectorEventType, type Floor } from '@scram/shared';
import { DIRECTOR } from '../src/director.config';
import { holdNeedMs } from '../src/hold';
import { RoomManager } from '../src/manager';
import { SABOTAGE } from '../src/sabotage.config';
import { harness } from './helpers';

type H = ReturnType<typeof harness>;

/** Make the next Director event `type`, due in one second, and deal nothing after it. The Director must be on. */
const arm = (h: H, type: DirectorEventType, i = 0): void => {
  const d = h.room(i).s.director!;
  const e = DIRECTOR.events[type] as { durationMs?: number };
  d.next = { type, at: h.room(i).gt() + 1000, telegraphMs: 500, durationMs: e.durationMs ?? 0, points: 0, lockSeconds: 0, said: false, telegraphed: false, jitter: 0 };
  d.budget.events = 0;
};
/** A presence report: where the player's client says it stands. */
const stand = (h: H, key: string, x: number, floor: Floor, i = 0): void =>
  h.room(i).updatePresence(key, { x, y: FLOOR_Y[floor], facing: 'r', anim: 'idle', area: 'shaft' });
const says = (h: H, category: string): number => h.sent.filter((s) => s.event === 'murphy:say' && s.payload.category === category).length;
const sabotageId = (h: H, i = 0): string | null => h.room(i).s.sabotage?.id ?? null;

/** A game in zone `zone` (1-based) with all four roles online and the Director on. */
async function playing(zone: number, nTeams = 1) {
  const h = harness(nTeams);
  const p = await h.startGame();
  for (let n = 0; n < zone - 1; n++) h.solveZone(p.ENGINEER, n);
  h.mgr.patchSettings({ directorEnabled: true });
  return { h, p, keys: Object.values(p) };
}

// ---------------------------------------------------------------- Corner Huddle

describe('Corner Huddle', () => {
  const corners = SABOTAGE.cornerHuddle.corners;
  const failMode = { ...SABOTAGE.cornerHuddle.failMode };
  const corner = { x0: 168, x1: 200, floor: 'upper' as Floor };
  const inside = 184;
  beforeEach(() => {
    SABOTAGE.cornerHuddle.corners = [corner];
  });
  afterEach(() => {
    SABOTAGE.cornerHuddle.corners = corners;
    SABOTAGE.cornerHuddle.failMode = { ...failMode };
  });

  /** Everyone stands in the corner (or where `where` says) before it starts, then it starts. */
  async function huddle(zone = 2, where?: (key: string) => number) {
    const g = await playing(zone);
    for (const k of g.keys) stand(g.h, k, where ? where(k) : inside, 'upper');
    arm(g.h, 'corner_huddle');
    g.h.run(1500);
    expect(sabotageId(g.h)).toBe('cornerHuddle');
    return g;
  }

  it('is dealt only in zones 2 to 4 and with minOnline players online', async () => {
    const one = await playing(1);
    expect((one.h.room() as any).sabotageWeights().corner_huddle).toBeUndefined();
    const two = await playing(2);
    expect((two.h.room() as any).sabotageWeights().corner_huddle).toBe(1);
    for (const k of two.keys.slice(1)) two.h.room().disconnect(k);
    expect((two.h.room() as any).sabotageWeights().corner_huddle).toBeUndefined();
  });

  it('shows the glowing corner to everyone, and all online players holding together for holdSec beat it', async () => {
    const { h, keys } = await huddle();
    expect(says(h, 'sabotage_cornerHuddle_intro')).toBe(1);
    expect(h.last('murphy:say').text).toContain(String(SABOTAGE.cornerHuddle.windowSec[2]));
    for (const k of keys) {
      const v = h.view(k).sabotage.huddle!;
      expect(v.zone).toEqual({ x0: corner.x0, x1: corner.x1, y: FLOOR_Y.upper });
      expect(v.hold).toMatchObject({ need: 4, holding: [], filling: false, progressMs: 0, holdMs: holdNeedMs() });
    }
    expect(h.last('director:event')).toMatchObject({ type: 'corner_huddle', state: 'start' });

    for (const k of keys.slice(0, 3)) expect(h.act(k, 'hold:start', { x: inside, y: FLOOR_Y.upper })).toEqual({ ok: true });
    expect(h.view(keys[0]).sabotage.huddle!.hold).toMatchObject({ holding: expect.any(Array), filling: false });
    h.run(2000);
    expect(h.room().s.sabotage).not.toBeNull(); // three of four is not everyone
    h.act(keys[3], 'hold:start', { x: inside, y: FLOOR_Y.upper });
    expect(h.view(keys[0]).sabotage.huddle!.hold.filling).toBe(true);
    h.run(holdNeedMs() - 500);
    expect(h.room().s.sabotage).not.toBeNull();
    h.run(750);
    expect(h.room().s.sabotage).toBeNull();
    expect(h.last('director:event')).toMatchObject({ type: 'corner_huddle', state: 'end', reason: 'cleared' });
    expect(says(h, 'sabotage_cornerHuddle_success')).toBe(1);
    expect(h.room().s.phase).toBe('PLAYING');
    for (const k of keys) expect(h.view(k).sabotage.huddle).toBeNull();
  });

  it('refuses a hold outside the corner, and a spoofed jump into it is not believed', async () => {
    const { h, keys } = await huddle(2, () => 40);
    expect(h.act(keys[0], 'hold:start', { x: 40, y: FLOOR_Y.upper })).toMatchObject({ ok: false, error: 'not_in_zone' });
    // A client that claims to be in the corner a moment after its last report has not walked there.
    h.act(keys[0], 'sabotage:pos', { x: 41, y: FLOOR_Y.upper });
    h.clock.advance(100);
    expect(h.act(keys[0], 'hold:start', { x: inside, y: FLOOR_Y.upper })).toMatchObject({ ok: false, error: 'not_in_zone' });
    expect(h.room().s.sabotage).toMatchObject({ hold: { holding: [] } });
    // Walking there at running speed works.
    for (let x = 40; x < inside; x += 7.4) {
      h.clock.advance(100);
      h.act(keys[0], 'sabotage:pos', { x, y: FLOOR_Y.upper });
    }
    h.clock.advance(100);
    expect(h.act(keys[0], 'hold:start', { x: inside, y: FLOOR_Y.upper })).toEqual({ ok: true });
  });

  it('walking out of the corner lets go; a release drains progress and the finish moves later', async () => {
    const { h, keys } = await huddle();
    for (const k of keys) h.act(k, 'hold:start', { x: inside, y: FLOOR_Y.upper });
    h.run(2000);
    stand(h, keys[0], corner.x1 + 10, 'upper');
    expect(h.room().s.sabotage).toMatchObject({ hold: { filling: false } });
    expect(h.view(keys[1]).sabotage.huddle!.hold.holding).toHaveLength(3);
    h.run(500);
    stand(h, keys[0], inside, 'upper');
    h.act(keys[0], 'hold:start', { x: inside, y: FLOOR_Y.upper });
    // About 2 s were banked, minus the drain while one was away.
    const left = holdNeedMs() - Math.max(0, 2000 - 500 * SABOTAGE.hold.drainPerSec);
    h.run(left - 300);
    expect(h.room().s.sabotage).not.toBeNull();
    h.run(600);
    expect(h.room().s.sabotage).toBeNull();
    expect(says(h, 'sabotage_cornerHuddle_success')).toBe(1);
  });

  it('race: two players taking turns never make progress; jittery quick re-holds still finish', async () => {
    const { h, keys } = await huddle();
    const [a, b, c, d] = keys;
    for (const k of [c, d]) h.act(k, 'hold:start', { x: inside, y: FLOOR_Y.upper });
    // a and b alternate: one is always off, so it never fills.
    for (let i = 0; i < 8; i++) {
      h.act(i % 2 ? a : b, 'hold:start', { x: inside, y: FLOOR_Y.upper });
      h.act(i % 2 ? b : a, 'hold:end');
      h.run(500);
    }
    expect(h.room().s.sabotage).toMatchObject({ id: 'cornerHuddle', hold: { progress: 0 } });
    // Everyone holds; lag makes a and b drop for 100 ms every 600 ms. Still done well inside the window.
    h.act(a, 'hold:start', { x: inside, y: FLOOR_Y.upper });
    h.act(b, 'hold:start', { x: inside, y: FLOOR_Y.upper });
    for (let i = 0; i < 12 && h.room().s.sabotage; i++) {
      h.run(500, 100);
      h.act(i % 2 ? a : b, 'hold:end');
      h.run(100, 100);
      h.act(i % 2 ? a : b, 'hold:start', { x: inside, y: FLOOR_Y.upper });
    }
    expect(h.room().s.sabotage).toBeNull();
    expect(says(h, 'sabotage_cornerHuddle_success')).toBe(1);
  });

  it('a player who drops out is no longer needed; the rest finish it, and the dropout is not needed when back', async () => {
    const { h, keys } = await huddle();
    h.room().disconnect(keys[3]);
    expect(h.view(keys[0]).sabotage.huddle!.hold.need).toBe(3);
    for (const k of keys.slice(0, 3)) h.act(k, 'hold:start', { x: inside, y: FLOOR_Y.upper });
    h.run(holdNeedMs() + 300);
    expect(h.room().s.sabotage).toBeNull();
    expect(says(h, 'sabotage_cornerHuddle_success')).toBe(1);
  });

  it('a holder who drops out lets go at once', async () => {
    const { h, keys } = await huddle();
    for (const k of keys) h.act(k, 'hold:start', { x: inside, y: FLOOR_Y.upper });
    h.room().disconnect(keys[0]);
    expect(h.room().s.sabotage).toMatchObject({ hold: { holding: keys.slice(1) } });
    h.room().connect(keys[0]);
    // Back, but no longer needed: the other three still hold, so it fills.
    expect(h.view(keys[0]).sabotage.huddle!.hold).toMatchObject({ need: 3, filling: true });
  });

  it('fails into a meltdown in Zones 2 to 4 when the window runs out', async () => {
    const { h } = await huddle(3, () => 40);
    h.run(SABOTAGE.cornerHuddle.windowSec[3] * 1000 + 1000);
    expect(says(h, 'sabotage_cornerHuddle_fail')).toBe(1);
    expect(h.room().s.phase).toBe('ENDED');
    expect(h.room().s.ending).toBe('MELTDOWN_GAUGE');
    expect(h.room().s.sabotage).toBeNull();
  });

  it('a zone set to instability adds failInstability and play goes on', async () => {
    SABOTAGE.cornerHuddle.failMode = { ...failMode, 2: 'instability' };
    const { h } = await huddle(2, () => 40);
    const before = h.room().s.instability;
    h.run(SABOTAGE.cornerHuddle.windowSec[2] * 1000 + 1000);
    expect(h.room().s.phase).toBe('PLAYING');
    expect(h.room().s.instability - before).toBeGreaterThanOrEqual(SABOTAGE.cornerHuddle.failInstability);
    expect(h.room().s.instability - before).toBeLessThan(SABOTAGE.cornerHuddle.failInstability + 1);
  });

  it('a pause takes the corner away with no verdict; so does a restart', async () => {
    const { h, keys } = await huddle(3, () => 40);
    h.mgr.pause(true);
    expect(h.room().s.sabotage).toBeNull();
    expect(h.view(keys[0]).sabotage.huddle).toBeNull();
    expect(h.last('director:event')).toMatchObject({ type: 'corner_huddle', state: 'end', reason: 'cancelled' });
    h.mgr.pause(false);
    h.run(SABOTAGE.cornerHuddle.windowSec[3] * 1000 + 2000);
    expect(h.room().s.phase).toBe('PLAYING');
    expect(says(h, 'sabotage_cornerHuddle_fail')).toBe(0);

    const again = await huddle(3, () => 40);
    again.h.mgr.persist();
    const m2 = new RoomManager(again.h.db, again.h.clock, again.h.cfg);
    m2.init();
    const r2 = m2.byKey.get('team-1')!;
    expect(r2.s.sabotage).toBeNull();
    expect(r2.s.director!.active).toBeNull();
    for (let t = 0; t < 15_000; t += 1000) {
      again.h.clock.advance(1000);
      m2.tick();
    }
    expect(r2.s.phase).toBe('PLAYING');
  });

  it('hold inputs have their own limit per player and second', async () => {
    const { h, keys } = await huddle();
    const acks = Array.from({ length: SABOTAGE.hold.inputsPerSec + 2 }, (_, i) => h.act(keys[0], i % 2 ? 'hold:end' : 'hold:start', { x: inside, y: FLOOR_Y.upper }));
    expect(acks.slice(0, SABOTAGE.hold.inputsPerSec).every((a) => a.ok)).toBe(true);
    expect(acks.at(-1)).toMatchObject({ ok: false, error: 'rate_limited' });
    h.clock.advance(1000);
    expect(h.act(keys[0], 'hold:end')).toEqual({ ok: true });
  });
});
