import { afterEach, describe, expect, it } from 'vitest';
import { ROLES, SABOTAGE_IDS, VARIANTS, type AnswersDev, type DirectorEventType, type Role } from '@scram/shared';
import { directorTick, isSabotageEvent, newDirectorState, type DirectorInputs, type ScheduledEvent, type SabotageGate as DirectorGate } from '../src/director';
import { SABOTAGE } from '../src/sabotage.config';
import { SabotageGate } from '../src/sabotageGate';
import { DIRECTOR } from '../src/director.config';
import { LeakChecker } from '../src/leak';
import { RoomManager } from '../src/manager';
import type { SabotageRun } from '../src/sabotage';
import { harness, type Fixture } from './helpers';

type H = ReturnType<typeof harness>;

const devAnswers = (teamKey: string, fx: Fixture): AnswersDev => ({
  teamKey,
  keys: fx.keys,
  answers: Object.fromEntries(
    Object.entries(fx.answers).flatMap(([slotId, steps]) =>
      VARIANTS.map((v) => [`${slotId}${v}`, Object.fromEntries(steps.map((a, i) => [`s${i + 1}`, a]))]),
    ),
  ),
});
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
    expect(g.disabled()).toEqual([...SABOTAGE_IDS]);
    g.setEnabled(true, 'consoleShuffle');
    expect(g.disabled()).toEqual(SABOTAGE_IDS.filter((id) => id !== 'consoleShuffle'));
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
    // Every second of lag is 20 samples, all `ms` late.
    return (ms: number, seconds = 1): void => {
      for (let i = 0; i < seconds; i++) {
        t += 1000;
        g.recordLag(new Array<number>(20).fill(ms), t);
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
    g.recordLag([12], 1000);
    expect(g.shed()).toBe(true);
  });

  it('is a real p95 of the samples: one long stall does not shed, a loop that is late a tenth of the time does', () => {
    const one = new SabotageGate();
    one.recordLag([...new Array<number>(99).fill(5), 400], 1000);
    expect(one.shed()).toBe(false);
    expect(one.status(0).lagP95Ms).toBe(5);
    const tenth = new SabotageGate();
    tenth.recordLag([...new Array<number>(90).fill(5), ...new Array<number>(10).fill(SABOTAGE.loadShed.lagMs + 5)], 1000);
    expect(tenth.shed()).toBe(true);
  });

  it('weighs every sample of the window the same: one rough second among four calm ones is under 5% and does not shed', () => {
    const g = new SabotageGate();
    const late = SABOTAGE.loadShed.lagMs + 5;
    for (let s = 1; s <= 4; s++) g.recordLag(new Array<number>(20).fill(5), s * 1000);
    g.recordLag([...new Array<number>(16).fill(5), ...new Array<number>(4).fill(late)], 5000);
    // 4 late samples in the 100 of the window. That second on its own would read as late; the window does not.
    expect(g.shed()).toBe(false);
    expect(g.status(0).lagP95Ms).toBe(5);
    const rough = new SabotageGate();
    rough.recordLag([...new Array<number>(16).fill(5), ...new Array<number>(4).fill(late)], 1000);
    expect(rough.shed()).toBe(true);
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
    // Zone 1: the Humiliation Lock at its reduced weight, and Plate Order while all four roles are online.
    expect(weights(h)).toEqual({ humiliation_lock: SABOTAGE.humiliationLock.zoneWeight[1], plate_order: 1 });
    h.solveZone(p.ENGINEER, 0);
    expect(h.room().s.zoneIdx).toBe(1);
    expect(weights(h)).toEqual({ humiliation_lock: 1, console_shuffle: 1, private_lies: 1, corner_huddle: 1, plate_order: 1 });
    // Fewer players online: Plate Order needs all 4, Console Shuffle 3, Private Lies and Corner Huddle 2, Humiliation Lock 1.
    h.room().disconnect(p.OPERATOR);
    expect(Object.keys(weights(h)).sort()).toEqual(['console_shuffle', 'corner_huddle', 'humiliation_lock', 'private_lies']);
    h.room().disconnect(p.HACKER);
    expect(Object.keys(weights(h)).sort()).toEqual(['corner_huddle', 'humiliation_lock', 'private_lies']);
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
    expect(Object.keys(weights(g)).sort()).toEqual(['humiliation_lock', 'plate_order']);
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
    expect(Object.keys(weights(h)).sort()).toEqual(['corner_huddle', 'humiliation_lock', 'plate_order', 'private_lies']);
    h.mgr.setSabotage(false);
    expect(weights(h)).toEqual({});
    h.mgr.setSabotage(true);
    expect(Object.keys(weights(h))).toHaveLength(5);
    h.mgr.sabotageGate.recordLag([SABOTAGE.loadShed.lagMs + 50], performance.now());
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

// ---------------------------------------------------------------- Console Shuffle

describe('Console Shuffle', () => {
  const seat = (role: Role): Role => ROLES[(ROLES.indexOf(role) + 1) % ROLES.length];
  const start = async () => {
    const h = harness();
    const p = await h.startGame();
    h.solveZone(p.ENGINEER, 0);
    h.mgr.patchSettings({ directorEnabled: true });
    arm(h, 'console_shuffle');
    h.run(3000);
    return { h, p };
  };

  it('seats every player at the next role for durationSec, refuses Aux switches, then puts everyone back and leaves nothing behind', async () => {
    const { h, p } = await start();
    expect(h.room().s.sabotage).toMatchObject({ id: 'consoleShuffle' });
    expect(h.last('murphy:say')).toMatchObject({ category: 'sabotage_consoleShuffle_intro' });
    for (const role of ROLES) {
      const v = h.view(p[role]);
      expect(v.you).toMatchObject({ role, console: seat(role) });
      expect(JSON.stringify(v.blocks)).toContain(`EXCLUSIVE-${seat(role)}-`);
      expect(JSON.stringify(v.blocks)).not.toContain(`EXCLUSIVE-${role}-`);
      expect(v.effects.map((e) => e.type)).toContain('console_shuffle');
    }
    expect(h.act(p.ENGINEER, 'aux:open', { role: null })).toMatchObject({ ok: false, error: 'console_shuffled' });

    h.run(SABOTAGE.consoleShuffle.durationSec * 1000 - 5000, 1000);
    expect(h.room().s.sabotage).not.toBeNull();
    h.run(5000, 1000);
    expect(h.room().s.sabotage).toBeNull();
    expect(h.room().s.director!.active).toBeNull();
    expect(h.room().s.members.every((m) => m.console === null)).toBe(true);
    for (const role of ROLES) {
      const v = h.view(p[role]);
      expect(v.you).toMatchObject({ role, console: role, isAux: false });
      expect(JSON.stringify(v.blocks)).not.toContain(`EXCLUSIVE-${seat(role)}-`);
      expect(v.effects.map((e) => e.type)).not.toContain('console_shuffle');
    }
    expect(h.last('director:event')).toMatchObject({ type: 'console_shuffle', state: 'end', reason: 'expired' });
    expect(h.last('murphy:say')).toMatchObject({ category: 'sabotage_consoleShuffle_success' });
  });

  it('never sends one console data to a player who is not on it, during or after the shuffle', async () => {
    const { h, p } = await start();
    h.run(SABOTAGE.consoleShuffle.durationSec * 1000 + 2000, 1000);
    h.solve(p.HACKER, 'z1p1');
    const checker = new LeakChecker();
    checker.addTeam(h.room().team.id, h.mgr.packs.get('team-1')!, devAnswers('team-1', h.fixtures[0]));
    for (const rec of h.sent) checker.checkRecord(rec);
    expect(checker.violations).toEqual([]);
    expect(checker.checked).toBeGreaterThan(50);
    // The instrument is not vacuous: during the shuffle the views did carry the borrowed console.
    expect(h.sent.some((s) => s.event === 'room:view' && s.to === p.HACKER && JSON.stringify(s.payload.blocks).includes('EXCLUSIVE-ENGINEER-'))).toBe(true);
    // And the last view of everyone holds only their own console again.
    for (const role of ROLES) {
      const last = [...h.sent].reverse().find((s) => s.event === 'room:view' && s.to === p[role])!.payload;
      for (const other of ROLES.filter((r) => r !== role)) expect(JSON.stringify(last.blocks)).not.toContain(`EXCLUSIVE-${other}-`);
    }
  });

  it('is cancelled by a pause: everyone is back on their own console and no verdict is spoken', async () => {
    const { h, p } = await start();
    h.mgr.pause(true);
    expect(h.room().s.sabotage).toBeNull();
    expect(h.room().s.members.every((m) => m.console === null)).toBe(true);
    expect(h.last('director:event')).toMatchObject({ type: 'console_shuffle', state: 'end', reason: 'cancelled' });
    expect(says(h, /^sabotage_consoleShuffle_success$/)).toBe(0);
    for (const role of ROLES) expect(h.view(p[role]).you.console).toBe(role);
  });

  it('seats a player who drops out and comes back in their shuffled seat again', async () => {
    const { h, p } = await start();
    h.room().disconnect(p.HACKER);
    expect(h.view(p.HACKER).you.console).toBe('HACKER');
    h.room().connect(p.HACKER);
    expect(h.view(p.HACKER).you.console).toBe(seat('HACKER'));
  });

  it('is cancelled quietly by a restart: everyone is back on their own console', async () => {
    const { h } = await start();
    h.mgr.persist();
    const m2 = new RoomManager(h.db, h.clock, h.cfg);
    m2.init();
    const r2 = m2.byKey.get('team-1')!;
    expect(r2.s.sabotage).toBeNull();
    expect(r2.s.director!.active).toBeNull();
    expect(r2.s.members.every((m) => m.console === null)).toBe(true);
  });
});

// ---------------------------------------------------------------- Private Lies

describe('Private Lies', () => {
  const start = async () => {
    const h = harness();
    const p = await h.startGame();
    h.solveZone(p.ENGINEER, 0);
    h.mgr.patchSettings({ directorEnabled: true });
    const keys = Object.values(p);
    const idle = h.act(p.OPERATOR, 'sabotage:press');
    const before = h.sent.length;
    arm(h, 'private_lies');
    h.run(3000);
    const run = h.room().s.sabotage as Extract<SabotageRun, { id: 'privateLies' }>;
    return { h, run, before, idle, keys, target: run.target, other: keys.find((k) => k !== run.target)! };
  };

  it('whispers to one socket only and tells nobody else: no broadcast, no telegraph, no effect, nothing in the shared lines', async () => {
    const { h, run, before, keys, target } = await start();
    const sent = h.sent.slice(before);
    const whispers = sent.filter((s) => s.event === 'murphy:whisper');
    expect(whispers).toHaveLength(1);
    expect(whispers[0]).toMatchObject({ to: target, payload: { category: 'sabotage_privateLies_intro' } });
    expect(whispers[0].payload.text).toContain(run.button);
    expect(run.text).toBe(whispers[0].payload.text);
    for (const rec of sent) {
      if (rec === whispers[0] || rec.to === target) continue;
      const json = JSON.stringify(rec.payload);
      expect(json).not.toContain(whispers[0].payload.text);
      expect(json).not.toContain(run.button);
      expect(json).not.toContain('sabotage_privateLies');
      expect(json).not.toContain('private_lies');
    }
    for (const s of h.screen) expect(JSON.stringify(s.payload)).not.toContain('private_lies');
    expect(sent.some((s) => (s.event === 'director:telegraph' || s.event === 'director:event') && s.payload.type === 'private_lies')).toBe(false);
    expect(says(h, /^sabotage_privateLies/)).toBe(0);
    for (const k of keys) {
      const v = h.view(k);
      expect(v.effects.map((e) => e.type)).not.toContain('private_lies');
      expect(v.murphy.some((l) => l.category.startsWith('sabotage_privateLies'))).toBe(false);
      expect(v.sabotage.lock).toBeNull();
      expect(v.sabotage.lie).toEqual(k === target ? { id: run.eventId, button: run.button, text: run.text, endsAt: expect.any(Number) } : null);
    }
  });

  it('costs the team instability when the whispered player presses the fake button, and MURPHY tells everybody', async () => {
    const { h, idle, target, other } = await start();
    h.run(2250);
    // Anyone else gets exactly the answer they would get if nothing were running.
    expect(h.act(other, 'sabotage:press')).toEqual(idle);
    const before = h.room().s.instability;
    expect(h.act(target, 'sabotage:press')).toEqual({ ok: true });
    expect(h.room().s.instability).toBeCloseTo(before + SABOTAGE.privateLies.instability, 0);
    expect(h.room().s.sabotage).toBeNull();
    expect(h.room().s.director!.active).toBeNull();
    expect(h.last('murphy:say')).toMatchObject({ category: 'sabotage_privateLies_fail' });
    expect(h.view(target).sabotage.lie).toBeNull();
    expect(h.act(target, 'sabotage:press')).toEqual(idle);
  });

  it('expires after expireSec: the target alone hears it was a test, the team pays nothing and hears nothing', async () => {
    const { h, run, target, keys } = await start();
    h.run(SABOTAGE.privateLies.expireSec * 1000 - 5000, 1000);
    expect(h.room().s.sabotage).not.toBeNull();
    expect(h.view(target).sabotage.lie).not.toBeNull();
    const instability = h.room().s.instability;
    h.run(6000, 1000);
    expect(h.room().s.sabotage).toBeNull();
    expect(h.room().s.director!.active).toBeNull();
    expect(h.room().s.instability).toBeGreaterThanOrEqual(instability);
    expect(h.room().s.instability).toBeLessThan(instability + SABOTAGE.privateLies.instability);
    const whispers = h.sent.filter((s) => s.event === 'murphy:whisper');
    expect(whispers.map((s) => [s.to, s.payload.category])).toEqual([
      [target, 'sabotage_privateLies_intro'],
      [target, 'sabotage_privateLies_success'],
    ]);
    expect(says(h, /^sabotage_privateLies/)).toBe(0);
    expect(h.sent.some((s) => s.event === 'director:event' && s.payload.type === 'private_lies')).toBe(false);
    for (const k of keys) expect(h.view(k).sabotage.lie).toBeNull();
    expect(h.act(target, 'sabotage:press')).toMatchObject({ ok: false, error: 'no_sabotage' });
    expect(run.button).toBeTruthy();
  });

  it('survives a restart: the target still has the lie in their view and it still expires on time', async () => {
    const { h, run, target } = await start();
    h.run(10_000, 1000);
    h.mgr.persist();
    const m2 = new RoomManager(h.db, h.clock, h.cfg);
    m2.init();
    const r2 = m2.byKey.get('team-1')!;
    expect(r2.s.sabotage).toMatchObject({ id: 'privateLies', target, button: run.button });
    r2.connect(target);
    expect(r2.viewFor(r2.member(target)!).sabotage.lie).toMatchObject({ button: run.button, text: run.text });
    for (let t = 0; t < SABOTAGE.privateLies.expireSec * 1000; t += 1000) {
      h.clock.advance(1000);
      m2.tick();
    }
    expect(r2.s.sabotage).toBeNull();
    expect(r2.s.director!.active).toBeNull();
  });
});

// ---------------------------------------------------------------- Fake Victory

describe('Fake Victory', () => {
  /** A team that has completed Zone 2, with the Director on and nothing else dealt; the fake is due after one more correct answer. */
  const ready = async () => {
    const h = harness();
    const p = await h.startGame();
    h.solveZone(p.ENGINEER, 0);
    h.solveZone(p.ENGINEER, 1);
    h.mgr.patchSettings({ directorEnabled: true });
    h.room().s.director!.budget.events = 0;
    h.room().s.fakeVictory = { count: 0, need: 1, fireAt: null };
    return { h, p };
  };
  const doneAt = (h: H): number | null => h.db.get<{ fake_victory_at: number | null }>('SELECT fake_victory_at FROM team_state WHERE team_id = ?', h.room().team.id)!.fake_victory_at;
  const fv = SABOTAGE.fakeVictory;

  it('fires a moment after the Nth correct answer past Zone 2: a team-wide cinematic, then MURPHY takes it back, once per team ever', async () => {
    const { h, p } = await ready();
    expect(doneAt(h)).toBeNull();
    h.solve(p.ENGINEER, 'z4p1');
    const wait = h.room().s.fakeVictory.fireAt! - h.room().gt();
    expect(wait).toBeGreaterThanOrEqual(fv.delayMinMs);
    expect(wait).toBeLessThanOrEqual(fv.delayMaxMs);
    expect(h.room().s.sabotage).toBeNull();

    h.run(fv.delayMaxMs + 500);
    expect(h.room().s.sabotage).toMatchObject({ id: 'fakeVictory' });
    for (const k of Object.values(p)) expect(h.view(k).effects.map((e) => e.type)).toContain('fake_victory');
    expect(h.sent.filter((s) => s.event === 'director:event' && s.payload.type === 'fake_victory' && s.payload.state === 'start')).toHaveLength(1);
    expect(h.last('murphy:say')).toMatchObject({ category: 'sabotage_fakeVictory_intro' });
    expect(doneAt(h)).not.toBeNull();

    h.run(fv.cinematicSec * 1000, 250);
    expect(h.room().s.sabotage).toBeNull();
    expect(h.room().s.phase).toBe('PLAYING');
    expect(h.last('director:event')).toMatchObject({ type: 'fake_victory', state: 'end', reason: 'expired' });
    expect(h.last('murphy:say')).toMatchObject({ category: 'sabotage_fakeVictory_fail' });
    for (const k of Object.values(p)) expect(h.view(k).effects.map((e) => e.type)).not.toContain('fake_victory');

    // Once per team, ever.
    h.room().s.fakeVictory = { count: 0, need: 1, fireAt: null };
    h.solve(p.ENGINEER, 'z4p2');
    expect(h.room().s.fakeVictory.fireAt).toBeNull();
    h.run(10_000);
    expect(h.room().s.sabotage).toBeNull();
  });

  it('never fires before Zone 2 is complete', async () => {
    const h = harness();
    const p = await h.startGame();
    h.mgr.patchSettings({ directorEnabled: true });
    h.room().s.director!.budget.events = 0;
    h.room().s.fakeVictory = { count: 0, need: 1, fireAt: null };
    h.solveZone(p.ENGINEER, 0);
    expect(h.room().s.zoneIdx).toBe(1);
    expect(h.room().s.fakeVictory).toMatchObject({ count: 0, fireAt: null });
    h.run(10_000);
    expect(h.room().s.sabotage).toBeNull();
  });

  it('never fires on the answer that completes the last zone', async () => {
    const h = harness();
    const p = await h.startGame();
    for (const n of [0, 1, 2]) h.solveZone(p.ENGINEER, n);
    h.solve(p.ENGINEER, 'z2p1');
    h.solve(p.ENGINEER, 'z2p2');
    h.mgr.patchSettings({ directorEnabled: true });
    h.room().s.director!.budget.events = 0;
    h.room().s.fakeVictory = { count: 0, need: 1, fireAt: null };
    h.solve(p.ENGINEER, 'z2m');
    expect(h.room().s.zoneIdx).toBe(4);
    expect(h.room().s.fakeVictory.fireAt).toBeNull();
    h.run(10_000);
    expect(h.room().s.sabotage).toBeNull();
    expect(doneAt(h)).toBeNull();
  });

  it('does not happen while the Director is switched off', async () => {
    const { h, p } = await ready();
    h.mgr.patchSettings({ directorEnabled: false });
    h.solve(p.ENGINEER, 'z4p1');
    expect(h.room().s.fakeVictory.fireAt).toBeNull();
    h.run(10_000);
    expect(h.room().s.sabotage).toBeNull();
  });

  it('is dropped if the kill switch is flipped before it fires, and happens later once allowed', async () => {
    const { h, p } = await ready();
    h.solve(p.ENGINEER, 'z4p1');
    expect(h.room().s.fakeVictory.fireAt).not.toBeNull();
    h.mgr.setSabotage(false, 'fakeVictory');
    h.run(fv.delayMaxMs + 500);
    expect(h.room().s.sabotage).toBeNull();
    expect(h.room().s.fakeVictory.fireAt).toBeNull();
    expect(doneAt(h)).toBeNull();
    h.mgr.setSabotage(true, 'fakeVictory');
    h.solve(p.ENGINEER, 'z4p2');
    h.run(fv.delayMaxMs + 500);
    expect(h.room().s.sabotage).toMatchObject({ id: 'fakeVictory' });
  });

  it('waits while the game is paused and fires afterwards', async () => {
    const { h, p } = await ready();
    h.solve(p.ENGINEER, 'z4p1');
    h.mgr.pause(true);
    h.run(60_000, 1000);
    expect(h.room().s.sabotage).toBeNull();
    h.mgr.pause(false);
    h.run(fv.delayMaxMs + 500);
    expect(h.room().s.sabotage).toMatchObject({ id: 'fakeVictory' });
  });

  it('is cancelled quietly by a restart, and still counts as done', async () => {
    const { h, p } = await ready();
    h.solve(p.ENGINEER, 'z4p1');
    h.run(fv.delayMaxMs + 500);
    expect(h.room().s.sabotage).toMatchObject({ id: 'fakeVictory' });
    h.mgr.persist();
    const m2 = new RoomManager(h.db, h.clock, h.cfg);
    m2.init();
    const r2 = m2.byKey.get('team-1')!;
    expect(r2.s.sabotage).toBeNull();
    expect(r2.s.fakeVictory.fireAt).toBeNull();
    expect(r2.s.murphy.recent.some((l) => l.category === 'sabotage_fakeVictory_fail')).toBe(false);
    expect(doneAt(h)).not.toBeNull();
  });
});

// ---------------------------------------------------------------- operator valves in a room

describe('operator valves in a room', () => {
  const capWas = SABOTAGE.startCapPerSecond;
  afterEach(() => {
    SABOTAGE.startCapPerSecond = capWas;
  });

  it('the kill switch stops new starts at once, leaves a running one alone and survives a restart; cancel-all ends it with no verdict', async () => {
    const h = harness();
    await h.startGame();
    h.mgr.patchSettings({ directorEnabled: true });
    h.mgr.setSabotage(false, 'humiliationLock');
    arm(h, 'humiliation_lock');
    h.run(3000);
    expect(h.room().s.sabotage).toBeNull();
    expect(h.last('director:event')).toMatchObject({ type: 'flicker', state: 'start' });

    h.mgr.setSabotage(true, 'humiliationLock');
    h.run(25_000, 1000);
    arm(h, 'humiliation_lock');
    h.run(3000);
    const run = h.room().s.sabotage as Extract<SabotageRun, { id: 'humiliationLock' }>;
    expect(run).toMatchObject({ id: 'humiliationLock' });
    expect(h.mgr.sabotageStatus().running).toEqual([{ teamKey: 'team-1', id: 'humiliationLock', endsInMs: expect.any(Number) }]);

    // Switching everything off does not touch the one that is running, and the switch is kept over a restart.
    h.mgr.setSabotage(false);
    expect(h.room().s.sabotage).not.toBeNull();
    expect(h.mgr.sabotageStatus().enabled).toEqual(Object.fromEntries(SABOTAGE_IDS.map((id) => [id, false])));
    const m2 = new RoomManager(h.db, h.clock, h.cfg);
    m2.init();
    expect(m2.sabotageGate.disabled()).toHaveLength(SABOTAGE_IDS.length);

    // cancel-all: only the named kind, then everything; no verdict is spoken and the player is free.
    expect(h.mgr.cancelSabotages('privateLies')).toBe(0);
    expect(h.room().s.sabotage).not.toBeNull();
    expect(h.mgr.cancelSabotages()).toBe(1);
    expect(h.room().s.sabotage).toBeNull();
    expect(h.room().s.director!.active).toBeNull();
    expect(h.last('director:event')).toMatchObject({ type: 'humiliation_lock', state: 'end', reason: 'cancelled' });
    expect(says(h, /^sabotage_humiliationLock_(success|fail)$/)).toBe(0);
    expect(h.view(run.target).consoleLocked).toBe(false);
    expect(h.mgr.cancelSabotages()).toBe(0);
  });

  it('load shedding turns a due sabotage into the free flicker, like the kill switch', async () => {
    const h = harness();
    await h.startGame();
    h.mgr.patchSettings({ directorEnabled: true });
    h.mgr.sabotageGate.recordLag([SABOTAGE.loadShed.lagMs + 50], performance.now());
    expect(h.mgr.sabotageStatus().shedding).toBe(true);
    arm(h, 'humiliation_lock');
    h.run(3000);
    expect(h.room().s.sabotage).toBeNull();
    expect(h.last('director:event')).toMatchObject({ type: 'flicker', state: 'start' });
  });

  it('the start cap lets only startCapPerSecond rooms begin in one second; the others follow a second apart', async () => {
    SABOTAGE.startCapPerSecond = 1;
    const h = harness(3);
    for (const i of [0, 1, 2]) await h.startGame([...ROLES], i);
    h.mgr.patchSettings({ directorEnabled: true });
    for (const i of [0, 1, 2]) arm(h, 'humiliation_lock', i);
    const running = (): number => [0, 1, 2].filter((i) => h.room(i).s.sabotage !== null).length;
    h.run(1250);
    expect(running()).toBe(1);
    h.run(1000);
    expect(running()).toBe(2);
    h.run(1000);
    expect(running()).toBe(3);
  });
});
