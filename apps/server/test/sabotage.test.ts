import { afterEach, describe, expect, it } from 'vitest';
import { ROLES, type DirectorEventType } from '@scram/shared';
import { directorTick, isSabotageEvent, newDirectorState, type DirectorInputs, type ScheduledEvent, type SabotageGate as DirectorGate } from '../src/director';
import { SABOTAGE } from '../src/sabotage.config';
import { SabotageGate } from '../src/sabotageGate';
import { DIRECTOR } from '../src/director.config';
import { RoomManager } from '../src/manager';
import { harness } from './helpers';

type H = ReturnType<typeof harness>;
type Armed = 'humiliation_lock' | 'console_shuffle' | 'private_lies';

/** Make the next Director event a sabotage, due in one second, and deal nothing after it. The Director must be on. */
const arm = (h: H, type: Armed, i = 0): void => {
  const d = h.room(i).s.director!;
  d.next = { type, at: h.room(i).gt() + 1000, telegraphMs: 500, durationMs: DIRECTOR.events[type].durationMs, points: 0, lockSeconds: 0, said: false, telegraphed: false, jitter: 0 };
  d.budget.events = 0;
};
const says = (h: H, pattern: RegExp): number => h.sent.filter((s) => s.event === 'murphy:say' && pattern.test(s.payload.category)).length;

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

// ---------------------------------------------------------------- gating in a room

describe('sabotage gating in a room', () => {
  const weights = (h: H): Record<string, number> => (h.room() as any).sabotageWeights();

  it('offers each sabotage only in its zones and with enough players online', async () => {
    const h = harness();
    const p = await h.startGame();
    // Zone 1: only the Humiliation Lock, at its reduced weight.
    expect(weights(h)).toEqual({ humiliation_lock: SABOTAGE.humiliationLock.zoneWeight[1] });
    h.solveZone(p.ENGINEER, 0);
    expect(h.room().s.zoneIdx).toBe(1);
    expect(weights(h)).toEqual({ humiliation_lock: 1, console_shuffle: 1, private_lies: 1 });
    // Fewer players online: Console Shuffle needs 3, Private Lies 2, Humiliation Lock 1.
    h.room().disconnect(p.OPERATOR);
    expect(Object.keys(weights(h)).sort()).toEqual(['console_shuffle', 'humiliation_lock', 'private_lies']);
    h.room().disconnect(p.HACKER);
    expect(Object.keys(weights(h)).sort()).toEqual(['humiliation_lock', 'private_lies']);
    h.room().disconnect(p.ENGINEER);
    expect(Object.keys(weights(h))).toEqual(['humiliation_lock']);
    h.room().disconnect(p.SAFETY_OFFICER);
    expect(weights(h)).toEqual({});
  });

  it('offers nothing once the SCRAM is open, while paused, or in a closed room', async () => {
    const h = harness();
    const p = await h.startGame();
    for (const n of [0, 1, 2, 3]) h.solveZone(p.ENGINEER, n);
    expect(h.room().s.zoneIdx).toBe(4);
    expect(weights(h)).toEqual({});

    const g = harness();
    await g.startGame();
    expect(Object.keys(weights(g))).toEqual(['humiliation_lock']);
    g.mgr.pause(true);
    expect(weights(g)).toEqual({});
    g.mgr.pause(false);
    g.room().setClosed(true);
    expect(weights(g)).toEqual({});
  });

  it('offers nothing while the kill switch is off for it, or while load is being shed', async () => {
    const h = harness();
    const p = await h.startGame();
    h.solveZone(p.ENGINEER, 0);
    h.mgr.setSabotage(false, 'consoleShuffle');
    expect(Object.keys(weights(h)).sort()).toEqual(['humiliation_lock', 'private_lies']);
    h.mgr.setSabotage(false);
    expect(weights(h)).toEqual({});
    h.mgr.setSabotage(true);
    expect(Object.keys(weights(h))).toHaveLength(3);
    h.mgr.sabotageGate.recordLag(SABOTAGE.loadShed.lagMs + 50, performance.now());
    expect(weights(h)).toEqual({});
  });
});

// ---------------------------------------------------------------- Humiliation Lock

describe('Humiliation Lock', () => {
  const start = async () => {
    const h = harness();
    const p = await h.startGame();
    h.mgr.patchSettings({ directorEnabled: true });
    arm(h, 'humiliation_lock');
    h.run(3000);
    const run = h.room().s.sabotage as Extract<NonNullable<ReturnType<H['room']>['s']['sabotage']>, { id: 'humiliationLock' }>;
    const keys = Object.values(p);
    return { h, p, run, keys, target: run.target, other: keys.find((k) => k !== run.target)! };
  };

  it('locks one player, shows the sentence to them alone, and frees them after three exact repeats', async () => {
    const { h, keys, run, target, other } = await start();
    expect(run).toMatchObject({ id: 'humiliationLock', done: 0 });
    expect(SABOTAGE.humiliationLock.sentences).toContain(run.sentence);
    for (const k of keys) {
      expect(h.view(k).effects.map((e) => e.type)).toContain('humiliation_lock');
      expect(h.view(k).consoleLocked).toBe(k === target);
      expect(h.view(k).sabotage.lie).toBeNull();
      expect(h.view(k).sabotage.lock).toEqual(k === target ? { sentence: run.sentence, done: 0, repeats: SABOTAGE.humiliationLock.repeats, endsAt: expect.any(Number) } : null);
    }
    expect(h.last('murphy:say')).toMatchObject({ category: 'sabotage_humiliationLock_intro' });

    // The locked player cannot work; the others can. Only the locked player can type the sentence.
    h.run(2250);
    expect(h.act(target, 'puzzle:submit', { puzzleId: 'z3p1', answer: 'alpha, beta' })).toMatchObject({ ok: false, error: 'console_locked' });
    expect(h.act(other, 'sabotage:typed', { text: run.sentence })).toMatchObject({ ok: false, error: 'not_locked' });

    // The server judges: spaces and case do not matter, a mistake starts the count over.
    expect(h.act(target, 'sabotage:typed', { text: `  ${run.sentence.toUpperCase().replace(/ /g, '   ')} ` })).toEqual({ ok: true });
    expect(h.view(target).sabotage.lock?.done).toBe(1);
    h.run(2250);
    expect(h.act(target, 'sabotage:typed', { text: 'I am a genius' })).toMatchObject({ ok: false, error: 'wrong_sentence' });
    expect(h.view(target).sabotage.lock?.done).toBe(0);
    for (let n = 0; n < SABOTAGE.humiliationLock.repeats; n++) {
      expect(h.room().s.sabotage).not.toBeNull();
      h.run(2250);
      expect(h.act(target, 'sabotage:typed', { text: run.sentence })).toEqual({ ok: true });
    }

    expect(h.room().s.sabotage).toBeNull();
    expect(h.room().s.director!.active).toBeNull();
    expect(h.last('director:event')).toMatchObject({ type: 'humiliation_lock', state: 'end', reason: 'cleared' });
    expect(h.last('murphy:say')).toMatchObject({ category: 'sabotage_humiliationLock_success' });
    expect(h.view(target)).toMatchObject({ consoleLocked: false, sabotage: { lock: null, lie: null } });
    h.run(2250);
    expect(h.act(target, 'puzzle:submit', { puzzleId: 'z3p1', answer: 'alpha, beta' })).toEqual({ ok: true });
    expect(h.last('puzzle:result', target)).toMatchObject({ ok: true });
  });

  it('lets go after maxLockSec if the sentence is never typed, and MURPHY gloats', async () => {
    const { h, target } = await start();
    h.run(SABOTAGE.humiliationLock.maxLockSec * 1000 - 5000, 1000);
    expect(h.room().s.sabotage).not.toBeNull();
    expect(h.view(target).consoleLocked).toBe(true);
    h.run(6000, 1000);
    expect(h.room().s.sabotage).toBeNull();
    expect(h.last('director:event')).toMatchObject({ type: 'humiliation_lock', state: 'end', reason: 'expired' });
    expect(h.last('murphy:say')).toMatchObject({ category: 'sabotage_humiliationLock_fail' });
    expect(h.view(target).consoleLocked).toBe(false);
  });

  it('also refuses the locked player hint requests', async () => {
    const { h, target } = await start();
    h.run(2250);
    expect(h.act(target, 'hint:request', { puzzleId: 'z3p1' })).toMatchObject({ ok: false, error: 'console_locked' });
  });

  it('stops its clock while paused and carries on, with the same target and sentence, after a restart', async () => {
    const { h, run, target } = await start();
    h.run(40_000, 1000);
    const g = h.room().gt();
    h.mgr.pause(true);
    h.clock.advance(10 * 60_000);
    h.mgr.pause(false);
    expect(Math.abs(h.room().gt() - g)).toBeLessThan(1000);
    h.run(1000, 250);
    expect(h.room().s.sabotage).not.toBeNull();

    h.mgr.persist();
    const m2 = new RoomManager(h.db, h.clock, h.cfg);
    m2.init();
    const r2 = m2.byKey.get('team-1')!;
    expect(r2.s.sabotage).toMatchObject({ id: 'humiliationLock', target, sentence: run.sentence });
    expect(r2.s.director!.active).toMatchObject({ type: 'humiliation_lock' });
    r2.connect(target);
    expect(r2.viewFor(r2.member(target)!)).toMatchObject({ consoleLocked: true, sabotage: { lock: { sentence: run.sentence } } });
    expect(r2.handle(target, 'puzzle:submit', { puzzleId: 'z3p1', answer: 'x' })).toMatchObject({ error: 'console_locked' });
    for (let t = 0; t < 60_000; t += 1000) {
      h.clock.advance(1000);
      m2.tick();
    }
    expect(r2.s.sabotage).toBeNull();
    expect(r2.s.director!.active).toBeNull();
  });
});
