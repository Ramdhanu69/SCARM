import { afterEach, describe, expect, it } from 'vitest';
import { ROLES, type DirectorEventType } from '@scram/shared';
import { directorTick, isSabotageEvent, newDirectorState, type DirectorInputs, type ScheduledEvent, type SabotageGate as DirectorGate } from '../src/director';
import { SABOTAGE } from '../src/sabotage.config';
import { SabotageGate } from '../src/sabotageGate';
import { harness } from './helpers';

type H = ReturnType<typeof harness>;

describe('sabotage gate: start cap', () => {
  it('allows startCapPerSecond starts in one second and the next second starts afresh', () => {
    const g = new SabotageGate();
    const t0 = 5_000_000;
    for (let i = 0; i < SABOTAGE.startCapPerSecond; i++) {
      expect(g.slot(t0 + i)).toBe(true);
      g.started(t0 + i);
    }
    expect(g.slot(t0 + 900)).toBe(false);
    expect(g.status(t0 + 900).startsThisSecond).toBe(SABOTAGE.startCapPerSecond);
    expect(g.slot(t0 + 1000)).toBe(true);
    expect(g.status(t0 + 1000).startsThisSecond).toBe(0);
  });
});

describe('sabotage gate: kill switch', () => {
  it('switches everything or one id, and restores from the saved list', () => {
    const g = new SabotageGate();
    expect(g.disabled()).toEqual([]);
    g.setEnabled(false, 'privateLies');
    expect(g.enabled('privateLies')).toBe(false);
    expect(g.enabled('fakeVictory')).toBe(true);
    g.setEnabled(false);
    expect(g.disabled()).toEqual(['fakeVictory', 'humiliationLock', 'consoleShuffle', 'privateLies']);
    g.setEnabled(true, 'consoleShuffle');
    expect(g.disabled()).toEqual(['fakeVictory', 'humiliationLock', 'privateLies']);
    g.setEnabled(true);
    expect(g.disabled()).toEqual([]);

    const again = new SabotageGate();
    again.restore(['humiliationLock', 'unknown_id']);
    expect(again.disabled()).toEqual(['humiliationLock']);
  });
});

describe('sabotage gate: load shedding', () => {
  const original = { ...SABOTAGE.loadShed };
  afterEach(() => Object.assign(SABOTAGE.loadShed, original));

  const feeder = (g: SabotageGate) => {
    let t = 0;
    return (ms: number, seconds = 1): void => {
      for (let i = 0; i < seconds; i++) {
        t += 1000;
        g.recordLag(ms, t);
      }
    };
  };

  it('stops new starts when the lag p95 is over the limit and resumes only after calmSec below it', () => {
    const g = new SabotageGate();
    const feed = feeder(g);
    feed(5, 5);
    expect(g.shed()).toBe(false);
    feed(SABOTAGE.loadShed.lagMs + 20);
    expect(g.shed()).toBe(true);
    expect(g.status(0).lagP95Ms).toBe(SABOTAGE.loadShed.lagMs + 20);
    feed(5, 4); // the spike is still inside the 5 s window
    expect(g.shed()).toBe(true);
    feed(5); // the spike has aged out: the calm period starts now
    expect(g.shed()).toBe(true);
    feed(5, 9);
    expect(g.shed()).toBe(true); // 9 s calm is not enough
    feed(5);
    expect(g.shed()).toBe(false); // 10 s calm
  });

  it('a new spike during the calm period starts the wait over', () => {
    const g = new SabotageGate();
    const feed = feeder(g);
    feed(80);
    feed(5, 5); // the spike has aged out, calm begins
    feed(5, 6); // 6 s calm
    feed(80); // spike again
    expect(g.shed()).toBe(true);
    feed(5, 5); // the spike ages out; the 10 s calm restarts from here
    feed(5, 9);
    expect(g.shed()).toBe(true);
    feed(5);
    expect(g.shed()).toBe(false);
  });

  it('uses the configured limit, so a stricter lagMs sheds earlier', () => {
    SABOTAGE.loadShed.lagMs = 10;
    const g = new SabotageGate();
    g.recordLag(12, 1000);
    expect(g.shed()).toBe(true);
  });
});

// ---------------------------------------------------------------- the Director side

const calm: DirectorInputs = {
  instability: 30, slope: 0, recentWrongs: 0, msSinceMistake: 1e9, stallMs: 0, hintsUsed: 0, disconnects: 0,
  parProgress: 1, elapsedMs: 0, openPuzzles: ['p1'], roles: [...ROLES], enabled: true, intensity: 1,
};
const gate = (over: Partial<DirectorGate> = {}): DirectorGate => ({ weight: { console_shuffle: 1 }, slot: true, hold: false, jitterMs: 3000, retryMs: 1000, ...over });
const due = (over: Partial<ScheduledEvent> = {}): ScheduledEvent => ({
  type: 'console_shuffle', at: 100_000, telegraphMs: 2500, durationMs: 30_000, points: 0, lockSeconds: 0, said: true, telegraphed: true, jitter: 0, ...over,
});
const unseen = (over: Partial<ScheduledEvent> = {}): ScheduledEvent => due({ said: false, telegraphed: false, jitter: undefined, ...over });

describe('sabotage plumbing in the Director', () => {
  it('spreads a burst of sabotages with a random extra wait of at most jitterMs, the same for the same seed', () => {
    const seen = new Set<number>();
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const jitterFor = (): number => {
        const st = newDirectorState(seed);
        st.next = unseen();
        directorTick({ ...calm, sabotage: gate() }, st, 50_000);
        expect(st.next!.at).toBe(100_000 + st.next!.jitter!);
        return st.next!.jitter!;
      };
      const j = jitterFor();
      expect(j).toBeGreaterThanOrEqual(0);
      expect(j).toBeLessThan(3000);
      expect(jitterFor()).toBe(j);
      seen.add(j);
    }
    expect(seen.size).toBeGreaterThan(1);
  });

  it('does not delay any other event', () => {
    const st = newDirectorState(3);
    st.next = unseen({ type: 'flicker', durationMs: 20_000 });
    directorTick({ ...calm, sabotage: gate() }, st, 50_000);
    expect(st.next!.jitter).toBeUndefined();
    expect(st.next!.at).toBe(100_000);
  });

  it('tries again after retryMs while the start cap is full, spends no budget, and starts as soon as there is a slot', () => {
    const st = newDirectorState(9);
    st.next = due({ at: 10_000 });
    const budget = { ...st.budget };
    expect(directorTick({ ...calm, sabotage: gate({ slot: false }) }, st, 10_000)).toEqual([]);
    expect(st.next!.at).toBe(11_000);
    expect(directorTick({ ...calm, sabotage: gate({ slot: false }) }, st, 10_500)).toEqual([]);
    expect(st.budget).toEqual(budget);
    const out = directorTick({ ...calm, sabotage: gate() }, st, 11_000);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ kind: 'start', event: { type: 'console_shuffle', startedAt: 11_000, endsAt: 41_000 } });
    expect(st.budget).toEqual({ points: budget.points, lockSeconds: budget.lockSeconds, events: budget.events - 1 });
    expect(st.active?.type).toBe('console_shuffle');
  });

  it('turns into the free cosmetic flicker if the sabotage is no longer allowed when it is due', () => {
    const st = newDirectorState(9);
    st.next = due({ at: 10_000 });
    const before = { ...st.budget };
    const out = directorTick({ ...calm, sabotage: gate({ weight: {} }) }, st, 10_000);
    expect(out[0]).toMatchObject({ kind: 'start', event: { type: 'flicker' } });
    expect(st.budget.points).toBe(before.points);
    expect(st.budget.lockSeconds).toBe(before.lockSeconds);
  });

  it('slides its schedule by the time a room-run sabotage takes, and fires nothing meanwhile', () => {
    const st = newDirectorState(9);
    st.next = due({ at: 10_000 });
    for (let t = 1000; t <= 20_000; t += 1000) expect(directorTick({ ...calm, sabotage: gate({ hold: true }) }, st, t)).toEqual([]);
    expect(st.next!.at).toBe(30_000);
    expect(st.active).toBeNull();
  });

  it('deals no sabotage unless the room allows it, and then only the allowed kind', () => {
    const dealt = (sabotage: DirectorGate | undefined): DirectorEventType[] => {
      const all: DirectorEventType[] = [];
      for (let seed = 1; seed <= 12; seed++) {
        const st = newDirectorState(seed);
        for (let t = 0; t < 3 * 3600_000; t += 1000) directorTick({ ...calm, elapsedMs: t, sabotage }, st, t);
        all.push(...st.history.map((h) => h.type));
      }
      return all;
    };
    expect(dealt(undefined).filter(isSabotageEvent)).toEqual([]);
    const lies = dealt(gate({ weight: { private_lies: 1 } }));
    expect(lies.filter(isSabotageEvent).length).toBeGreaterThan(0);
    expect(new Set(lies.filter(isSabotageEvent))).toEqual(new Set(['private_lies']));
  });
});
