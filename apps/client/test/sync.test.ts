import { describe, expect, it } from 'vitest';
import { PRESENCE } from '@scram/shared';
import { ClockModel, formatClock, INTERP_DELAY_MS, PresenceBuffer, PresenceSender, presenceHz, PresenceTrack, RevGate, Stepper, type PresenceLocal } from '../src/net/sync';

describe('RevGate', () => {
  it('accepts only strictly newer revisions', () => {
    const g = new RevGate();
    expect(g.accept(3)).toBe(true);
    expect(g.accept(3)).toBe(false);
    expect(g.accept(2)).toBe(false);
    expect(g.accept(4)).toBe(true);
  });

  it('rejects junk and starts over after a reset', () => {
    const g = new RevGate();
    expect(g.accept('7')).toBe(false);
    expect(g.accept(NaN)).toBe(false);
    expect(g.accept(7)).toBe(true);
    g.reset();
    expect(g.accept(1)).toBe(true);
  });
});

describe('ClockModel', () => {
  const anchor = { serverNow: 100000, endsAt: 160000, paused: false, instability: 20, driftPerMin: 6, freezeUntil: 0 };

  it('knows nothing before the first anchor', () => {
    const c = new ClockModel();
    expect(c.remainingMs(0)).toBeNull();
    expect(c.instability(0)).toBeNull();
  });

  it('extrapolates time and drift from the anchor using the server offset', () => {
    const c = new ClockModel();
    c.setAnchor(anchor, 5000); // local clock is 95 s behind the server
    expect(c.offset).toBe(95000);
    expect(c.remainingMs(5000)).toBe(60000);
    expect(c.remainingMs(15000)).toBe(50000);
    expect(c.instability(15000)).toBeCloseTo(21, 5);
  });

  it('never runs backwards before the anchor and clamps at the limits', () => {
    const c = new ClockModel();
    c.setAnchor(anchor, 5000);
    expect(c.remainingMs(1000)).toBe(60000);
    expect(c.remainingMs(999999)).toBe(0);
    expect(c.instability(99999999)).toBe(100);
  });

  it('stands still while paused or after the game ended', () => {
    const c = new ClockModel();
    c.setAnchor({ ...anchor, paused: true }, 5000);
    expect(c.remainingMs(30000)).toBe(60000);
    expect(c.instability(30000)).toBe(20);
    c.setAnchor(anchor, 5000);
    c.frozen = true;
    expect(c.remainingMs(30000)).toBe(60000);
  });

  it('holds the gauge until freezeUntil, then drifts from there', () => {
    const c = new ClockModel();
    c.setAnchor({ ...anchor, freezeUntil: 130000 }, 5000);
    expect(c.driftFrozen(20000)).toBe(true);
    expect(c.instability(34000)).toBe(20);
    expect(c.driftFrozen(36000)).toBe(false);
    expect(c.instability(45000)).toBeCloseTo(21, 5); // 10 s past the freeze
  });

  it('smooths small offset changes and snaps on large ones', () => {
    const c = new ClockModel();
    c.sample(10000, 0);
    c.sample(10100, 0);
    expect(c.offset).toBe(10025);
    c.sample(20000, 0);
    expect(c.offset).toBe(20000);
  });

  it('uses half the round trip for ping samples', () => {
    const c = new ClockModel();
    c.sample(1000, 1040, 80);
    expect(c.offset).toBe(0);
  });

  it('ignores malformed anchors and clears on null', () => {
    const c = new ClockModel();
    c.setAnchor(anchor, 5000);
    c.setAnchor({ serverNow: 'x' }, 6000);
    expect(c.anchor?.endsAt).toBe(160000);
    c.setAnchor(null, 7000);
    expect(c.anchor).toBeNull();
  });
});

describe('PresenceTrack', () => {
  const s = (t: number, x: number, extra: Partial<{ y: number; area: string }> = {}) => ({ t, x, y: extra.y ?? 0, facing: 'r' as const, anim: 'run' as const, area: extra.area ?? 'lobby' });

  it('interpolates between two close samples', () => {
    const tr = new PresenceTrack();
    tr.push(s(1000, 10));
    tr.push(s(1100, 20));
    expect(tr.at(1050)?.x).toBeCloseTo(15, 5);
    expect(tr.at(900)?.x).toBe(10);
    expect(tr.at(2000)?.x).toBe(20);
  });

  it('drops out-of-order samples', () => {
    const tr = new PresenceTrack();
    tr.push(s(1000, 10));
    tr.push(s(900, 99));
    expect(tr.at(5000)?.x).toBe(10);
  });

  it('does not glide across a long idle gap', () => {
    const tr = new PresenceTrack();
    tr.push(s(1000, 10));
    tr.push(s(5000, 30));
    expect(tr.at(3000)?.x).toBe(10); // stood still for most of the gap
    expect(tr.at(5000 - PRESENCE.maxGlideMs / 2)?.x).toBeCloseTo(20, 5); // glide happens in the last maxGlideMs
  });

  it('glides without stopping between batches a room tick apart, from a teammate sending at the slow rate', () => {
    // A teammate walking at 60 px/s sends at 5 Hz; the server batches once per 250 ms tick, and each batch lands 50 ms
    // later. Drawn INTERP_DELAY_MS in the past, the avatar moves on every frame: it never waits for the next batch.
    const b = new PresenceBuffer();
    const tick = 250;
    let arrived = 0;
    let prev = -Infinity;
    for (let now = 600; now <= 3000; now += 16) {
      while ((arrived + 1) * tick + 50 <= now) {
        arrived++;
        b.apply({ t: arrived * tick, p: [{ u: 'ann', x: arrived * 15, y: 0, f: 'r', a: 'run', r: 'lobby' }] }, null);
      }
      const x = b.sample(now).get('ann')!.x;
      expect(x).toBeGreaterThan(prev);
      prev = x;
    }
  });

  it('snaps instead of sliding on teleports and area changes', () => {
    const tr = new PresenceTrack();
    tr.push(s(1000, 10));
    tr.push(s(1100, 400));
    expect(tr.at(1050)?.x).toBe(10);
    const tr2 = new PresenceTrack();
    tr2.push(s(1000, 10));
    tr2.push(s(1100, 20, { area: 'facility' }));
    expect(tr2.at(1050)?.area).toBe('lobby');
  });
});

describe('PresenceBuffer', () => {
  const batch = (t: number, p: unknown[]) => ({ t, p });

  it('tracks other players, skips self and malformed entries', () => {
    const b = new PresenceBuffer();
    const used = b.apply(batch(1000, [{ u: 'me', x: 1, y: 1, r: 'lobby' }, { u: 'ann', x: 5, y: 6, f: 'l', a: 'run', r: 'lobby' }, { u: 'bad', x: 'no', y: 1, r: 'lobby' }, null]), 'me');
    expect(used).toBe(1);
    expect([...b.tracks.keys()]).toEqual(['ann']);
    const out = b.sample(1000 + INTERP_DELAY_MS);
    expect(out.get('ann')).toMatchObject({ x: 5, y: 6, facing: 'l', anim: 'run' });
  });

  it('lays a change over the last sample; a change for a player with no sample yet waits for the full state', () => {
    const b = new PresenceBuffer();
    b.apply(batch(1000, [{ u: 'ann', x: 5, y: 6, f: 'l', a: 'run', r: 'lobby' }]), null);
    expect(b.apply(batch(1250, [{ u: 'ann', x: 9 }, { u: 'ben', x: 3 }]), null)).toBe(1);
    expect(b.sample(5000).get('ann')).toMatchObject({ x: 9, y: 6, facing: 'l', anim: 'run', area: 'lobby' });
    expect(b.tracks.has('ben')).toBe(false);
  });

  it('falls back to safe defaults for unknown facing and anim', () => {
    const b = new PresenceBuffer();
    b.apply(batch(1000, [{ u: 'ann', x: 5, y: 6, f: 'up', a: 'dance', r: 'lobby' }]), null);
    expect(b.sample(2000).get('ann')).toMatchObject({ facing: 'r', anim: 'idle' });
  });

  it('removes a player who went offline and ignores junk payloads', () => {
    const b = new PresenceBuffer();
    b.apply(batch(1000, [{ u: 'ann', x: 5, y: 6, r: 'lobby' }]), null);
    expect(b.apply(batch(1100, [{ u: 'ann', o: true }]), null)).toBe(1);
    expect(b.tracks.size).toBe(0);
    expect(b.apply('junk', null)).toBe(0);
    expect(b.apply({ t: 'x', p: [] }, null)).toBe(0);
    expect(b.apply({ t: 1, p: 'x' }, null)).toBe(0);
  });
});

describe('presence rate rules', () => {
  it('fast while the view asks or the player moves; slow while reading or once still for idleAfterMs', () => {
    expect(presenceHz({ fast: false, quiet: false, stillMs: 0 })).toBe(PRESENCE.fastHz);
    expect(presenceHz({ fast: false, quiet: false, stillMs: PRESENCE.idleAfterMs - 1 })).toBe(PRESENCE.fastHz);
    expect(presenceHz({ fast: false, quiet: false, stillMs: PRESENCE.idleAfterMs })).toBe(PRESENCE.slowHz);
    expect(presenceHz({ fast: false, quiet: true, stillMs: 0 })).toBe(PRESENCE.slowHz);
    // A sabotage that judges positions: fast for everyone, reading or still.
    expect(presenceHz({ fast: true, quiet: true, stillMs: 60_000 })).toBe(PRESENCE.fastHz);
  });
});

describe('PresenceSender', () => {
  const p: PresenceLocal = { x: 10.4, y: 20, facing: 'r', anim: 'idle', area: 'lobby' };
  const calm = { fast: false, quiet: false };
  /** Messages sent in `ms` of 60 fps frames from `t0`, with the state each frame gives. */
  const count = (s: PresenceSender, t0: number, ms: number, state: (f: number) => PresenceLocal, o = calm): number => {
    let n = 0;
    for (let f = 0; f * (1000 / 60) < ms; f++) if (s.next(state(f), t0 + f * (1000 / 60), o)) n++;
    return n;
  };

  it('quantizes to whole pixels and sends the full state first, then only the fields that changed', () => {
    const s = new PresenceSender();
    expect(s.next(p, 0, calm)).toEqual({ x: 10, y: 20, f: 'r', a: 'idle', r: 'lobby' });
    expect(s.next({ ...p, x: 30.6, anim: 'run' }, 200, calm)).toEqual({ x: 31, a: 'run' });
  });

  it('skips a message when nothing changed after rounding, and keeps to the rate', () => {
    const s = new PresenceSender();
    s.next(p, 0, calm);
    expect(s.next({ ...p, x: 10.2 }, 200, calm)).toBeNull(); // unchanged after rounding
    expect(s.next({ ...p, x: 30 }, 250, calm)).toEqual({ x: 30 });
    expect(s.next({ ...p, x: 40 }, 300, calm)).toBeNull(); // too soon after the last one
  });

  it('sends the full state once a second when completely still: the heartbeat, and nothing else', () => {
    const s = new PresenceSender();
    const sent: number[] = [];
    for (let t = 0; t <= 5000; t += 10) if (s.next(p, t, calm)) sent.push(t);
    expect(sent).toHaveLength(Math.floor(5000 / (1000 / PRESENCE.heartbeatHz)) + 1);
    expect(s.next(p, 6000, calm)).toEqual({ x: 10, y: 20, f: 'r', a: 'idle', r: 'lobby' });
  });

  it('moving: the fast rate; still but changing (or reading): the slow rate', () => {
    const walking = count(new PresenceSender(), 0, 2000, (f) => ({ ...p, x: 10 + f }));
    expect(walking).toBeGreaterThanOrEqual(2 * PRESENCE.fastHz - 1);
    expect(walking).toBeLessThanOrEqual(2 * PRESENCE.fastHz + 1);
    // Standing still past idleAfterMs, the animation changing every frame.
    const s = new PresenceSender();
    count(s, 0, PRESENCE.idleAfterMs, () => p);
    const idle = count(s, PRESENCE.idleAfterMs, 2000, (f) => ({ ...p, facing: f % 2 ? 'l' : 'r' }));
    expect(idle).toBeGreaterThanOrEqual(2 * PRESENCE.slowHz - 1);
    expect(idle).toBeLessThanOrEqual(2 * PRESENCE.slowHz + 1);
    // A console open: the slow rate even while something changes every frame.
    const reading = count(new PresenceSender(), 0, 2000, (f) => ({ ...p, x: 10 + f }), { fast: false, quiet: true });
    expect(reading).toBeLessThanOrEqual(2 * PRESENCE.slowHz + 1);
  });

  it('the view switching presenceFast on brings the fast rate even when still, and off brings it back down', () => {
    const s = new PresenceSender();
    count(s, 0, PRESENCE.idleAfterMs, () => p);
    const turn = (f: number): PresenceLocal => ({ ...p, facing: f % 2 ? 'l' : 'r' });
    const on = count(s, PRESENCE.idleAfterMs, 2000, turn, { fast: true, quiet: false });
    // `turn` flips facing every frame. The fast gap is a whole number of 60 fps frames (100 ms = 6, even), so the frame
    // that opens the gate shows the facing already sent: nothing changed, the sender rightly skips it and sends on the
    // next frame. A send every 7 frames over the 120 frames of 2000 ms is ceil(120 / 7) = 18, not 19.
    const gap = Math.ceil(60 / PRESENCE.fastHz);
    expect(on).toBeGreaterThanOrEqual(Math.ceil(120 / (gap % 2 === 0 ? gap + 1 : gap)));
    const off = count(s, PRESENCE.idleAfterMs + 2000, 2000, turn, { fast: false, quiet: false });
    expect(off).toBeLessThanOrEqual(2 * PRESENCE.slowHz + 1);
  });

  it('sends the full state again after a reset', () => {
    const s = new PresenceSender();
    s.next(p, 0, calm);
    s.reset();
    expect(s.next(p, 500, calm)).toEqual({ x: 10, y: 20, f: 'r', a: 'idle', r: 'lobby' });
  });
});

describe('Stepper', () => {
  it('runs whole steps and carries the remainder', () => {
    const st = new Stepper(10, 5);
    expect(st.advance(25)).toBe(2);
    expect(st.advance(5)).toBe(1);
    expect(st.advance(-50)).toBe(0);
  });

  it('caps a long frame and drops the backlog', () => {
    const st = new Stepper(10, 5);
    expect(st.advance(5000)).toBe(5);
    expect(st.advance(9)).toBe(0);
  });
});

describe('formatClock', () => {
  it('formats h:mm:ss and rounds partial seconds up', () => {
    expect(formatClock(0)).toBe('0:00:00');
    expect(formatClock(-5)).toBe('0:00:00');
    expect(formatClock(1)).toBe('0:00:01');
    expect(formatClock(3 * 3600000 + 5 * 60000 + 9000)).toBe('3:05:09');
  });
});
