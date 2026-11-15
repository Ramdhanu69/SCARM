import { describe, expect, it } from 'vitest';
import { ClockModel, formatClock, INTERP_DELAY_MS, PresenceBuffer, PresenceSender, PresenceTrack, RevGate, Stepper } from '../src/net/sync';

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
    expect(tr.at(4875)?.x).toBeCloseTo(20, 5); // glide happens in the last 250 ms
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
  const batch = (t: number, players: unknown[]) => ({ t, players });

  it('tracks other players, skips self and malformed entries', () => {
    const b = new PresenceBuffer();
    const used = b.apply(batch(1000, [{ username: 'me', x: 1, y: 1, area: 'lobby' }, { username: 'ann', x: 5, y: 6, facing: 'l', anim: 'run', area: 'lobby' }, { username: 'bad', x: 'no', y: 1, area: 'lobby' }, null]), 'me');
    expect(used).toBe(1);
    expect([...b.tracks.keys()]).toEqual(['ann']);
    const out = b.sample(1000 + INTERP_DELAY_MS);
    expect(out.get('ann')).toMatchObject({ x: 5, y: 6, facing: 'l', anim: 'run' });
  });

  it('falls back to safe defaults for unknown facing and anim', () => {
    const b = new PresenceBuffer();
    b.apply(batch(1000, [{ username: 'ann', x: 5, y: 6, facing: 'up', anim: 'dance', area: 'lobby' }]), null);
    expect(b.sample(2000).get('ann')).toMatchObject({ facing: 'r', anim: 'idle' });
  });

  it('removes a player who went offline and ignores junk payloads', () => {
    const b = new PresenceBuffer();
    b.apply(batch(1000, [{ username: 'ann', x: 5, y: 6, area: 'lobby' }]), null);
    expect(b.apply(batch(1100, [{ username: 'ann', offline: true }]), null)).toBe(1);
    expect(b.tracks.size).toBe(0);
    expect(b.apply('junk', null)).toBe(0);
    expect(b.apply({ t: 'x', players: [] }, null)).toBe(0);
    expect(b.apply({ t: 1, players: 'x' }, null)).toBe(0);
  });
});

describe('PresenceSender', () => {
  const p = { x: 10.4, y: 20, facing: 'r' as const, anim: 'idle' as const, area: 'lobby' };

  it('sends on change only, at most once per interval, with rounded coordinates', () => {
    const s = new PresenceSender(100);
    expect(s.next(p, 0)).toEqual({ x: 10, y: 20, facing: 'r', anim: 'idle', area: 'lobby' });
    expect(s.next({ ...p, x: 30 }, 50)).toBeNull(); // too soon
    expect(s.next({ ...p, x: 10.2 }, 200)).toBeNull(); // unchanged after rounding
    expect(s.next({ ...p, x: 30 }, 200)?.x).toBe(30);
  });

  it('resends the same state after a reset', () => {
    const s = new PresenceSender(100);
    s.next(p, 0);
    s.reset();
    expect(s.next(p, 500)).not.toBeNull();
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
