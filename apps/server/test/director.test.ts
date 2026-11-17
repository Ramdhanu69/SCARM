import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MURPHY_CATEGORIES, ROLES } from '@scram/shared';
import { emptyDialogue, loadDialogue, pickLine, substitute, type BagState } from '../src/dialogue';
import { directorTick, newDirectorState, type Decision, type DirectorInputs } from '../src/director';
import { DIRECTOR } from '../src/director.config';
import { ARCHETYPES, simulateDirector, type Archetype, type SimResult } from '../src/directorSim';
import { tmpDir } from './helpers';

const NAMES = Object.keys(ARCHETYPES) as Archetype[];
const SEEDS = [1, 2, 3, 4, 5, 6];
const runs: SimResult[] = NAMES.flatMap((a) => SEEDS.map((s) => simulateDirector(a, s)));
const starts = (r: SimResult) => r.timeline.filter((e) => e.kind === 'start');
const calm: DirectorInputs = {
  instability: 30, slope: 0, recentWrongs: 0, msSinceMistake: 1e9, stallMs: 0, hintsUsed: 0, disconnects: 0,
  parProgress: 1, elapsedMs: 0, openPuzzles: ['p1'], roles: [...ROLES], enabled: true, intensity: 1,
};

describe('Director', () => {
  it('is deterministic for the same seed and differs across seeds', () => {
    expect(simulateDirector('average', 42).timeline).toEqual(simulateDirector('average', 42).timeline);
    expect(simulateDirector('average', 42).timeline).not.toEqual(simulateDirector('average', 43).timeline);
  });

  it('continues identically from a JSON round-trip of its state (the RNG is just a counter)', () => {
    const a = newDirectorState(7);
    const log = (st: typeof a, from: number, to: number): Decision[] => {
      const out: Decision[] = [];
      for (let now = from; now < to; now += 250) out.push(...directorTick({ ...calm, elapsedMs: now }, st, now));
      return out;
    };
    log(a, 250, 40 * 60000);
    const b = JSON.parse(JSON.stringify(a)) as typeof a;
    expect(log(b, 40 * 60000, 120 * 60000)).toEqual(log(a, 40 * 60000, 120 * 60000));
    expect(b).toEqual(a);
    expect(a.history.length).toBeGreaterThan(4);
  });

  it('gives every team the same punishment budget and never overspends it', () => {
    for (const r of runs) {
      const spent = r.state.history.reduce((t, e) => ({ points: t.points + e.points, lock: t.lock + e.lockSeconds }), { points: 0, lock: 0 });
      expect(spent.points).toBeLessThanOrEqual(DIRECTOR.crisisPointsBudget + 1e-6);
      expect(spent.lock).toBeLessThanOrEqual(DIRECTOR.lockSecondsBudget);
      expect(r.state.history.length).toBeLessThanOrEqual(DIRECTOR.maxEvents);
      expect(r.state.budget.points).toBeGreaterThanOrEqual(0);
      expect(r.state.budget.lockSeconds).toBeGreaterThanOrEqual(0);
      expect(r.state.budget.events).toBe(DIRECTOR.maxEvents - r.state.history.length);
      expect(r.budgetUsed.points).toBeCloseTo(spent.points, 5);
    }
    expect(new Set(NAMES.map(() => JSON.stringify(newDirectorState(1).budget))).size).toBe(1);
  });

  it('never overlaps crises, keeps the 3 min gap and relax hold, and always speaks then telegraphs first', () => {
    for (const r of runs) {
      let open: number | null = null;
      let lastEnd = -Infinity;
      let line = false;
      let telegraph = false;
      for (const e of r.timeline) {
        if (e.kind === 'say' && (e.category === 'pre_disaster' || e.category === 'mistake_then_crisis')) {
          expect(open).toBeNull();
          line = true;
        } else if (e.kind === 'telegraph') {
          expect(line).toBe(true);
          telegraph = true;
        } else if (e.kind === 'start') {
          expect(open).toBeNull();
          expect(telegraph).toBe(true);
          expect(e.atMs - lastEnd).toBeGreaterThanOrEqual(DIRECTOR.minGapMs);
          open = e.atMs;
          line = telegraph = false;
        } else if (e.kind === 'end') {
          expect(open).not.toBeNull();
          open = null;
          lastEnd = e.atMs;
        } else if (e.kind === 'say' && e.category === 'relax') {
          expect(e.atMs - lastEnd).toBeGreaterThanOrEqual(DIRECTOR.fadeMs);
        }
      }
      const s = starts(r);
      for (let i = 1; i < s.length; i++) expect(s[i].atMs - s[i - 1].atMs).toBeGreaterThanOrEqual(DIRECTOR.minGapMs);
    }
  });

  it('shows mercy: no crisis is announced at instability >= 85, and a far-behind team is deferred', () => {
    for (const r of runs) {
      for (const e of r.timeline) {
        if (e.kind === 'say' && (e.category === 'pre_disaster' || e.category === 'mistake_then_crisis')) expect(e.instability).toBeLessThan(DIRECTOR.mercyInstability);
      }
    }
    const count = (a: Archetype, f: (r: SimResult) => number): number => runs.filter((r) => r.archetype === a).reduce((t, r) => t + f(r), 0);
    expect(count('stuck', (r) => r.state.deferrals)).toBeGreaterThan(count('fast', (r) => r.state.deferrals));
    expect(count('stuck', (r) => r.state.history.length)).toBeLessThan(count('fast', (r) => r.state.history.length));
    // A deferred event keeps its type and cost: it is only moved.
    const st = newDirectorState(3);
    const hot = { ...calm, instability: 90 };
    for (let now = 250; now < 60 * 60000; now += 250) expect(directorTick({ ...hot, elapsedMs: now }, st, now).filter((d) => d.kind !== 'say')).toEqual([]);
    const planned = { ...st.next! };
    expect(st.deferrals).toBeGreaterThan(5);
    expect(st.budget).toEqual(newDirectorState(3).budget);
    const out: Decision[] = [];
    for (let now = 60 * 60000; now < 64 * 60000; now += 250) out.push(...directorTick({ ...calm, elapsedMs: now }, st, now));
    const started = out.find((d) => d.kind === 'start');
    expect(started?.kind === 'start' && started.event.type).toBe(planned.type);
    expect(st.history[0]).toMatchObject({ points: planned.points, lockSeconds: planned.lockSeconds });
  });

  it('paces the average team at roughly one crisis per 10-12 minutes', () => {
    const gaps = runs.filter((r) => r.archetype === 'average').flatMap((r) => starts(r).slice(1).map((e, i) => e.atMs - starts(r)[i].atMs));
    const mean = gaps.reduce((a, b) => a + b, 0) / gaps.length / 60000;
    expect(mean).toBeGreaterThan(9);
    expect(mean).toBeLessThan(13);
  });

  it('intensity scales frequency but not the budget; off means no crises', () => {
    const first = (i: number): number => starts(simulateDirector('fast', 9, 240, i))[0].atMs;
    expect(first(3)).toBeLessThan(first(1));
    expect(simulateDirector('fast', 9, 240, 3).state.history.length).toBeLessThanOrEqual(DIRECTOR.maxEvents);
    const st = newDirectorState(5);
    const out: Decision[] = [];
    for (let now = 250; now < 120 * 60000; now += 250) out.push(...directorTick({ ...calm, enabled: false, elapsedMs: now }, st, now));
    expect(out.filter((d) => d.kind === 'start' || d.kind === 'telegraph')).toEqual([]);
    expect(st.budget).toEqual(newDirectorState(5).budget);
  });
});

describe('MURPHY dialogue plumbing', () => {
  const file = path.join(process.cwd(), 'data', 'dialogue', 'murphy.json');

  it('ships at least three plain lines per category and rejects malformed files', () => {
    const d = loadDialogue(file);
    for (const c of MURPHY_CATEGORIES) expect(d[c].filter((e) => !e.tags?.length).length, c).toBeGreaterThanOrEqual(3);
    const bad = path.join(tmpDir(), 'murphy.json');
    fs.writeFileSync(bad, JSON.stringify({ relax: [{ id: '', text: 'x' }] }));
    expect(() => loadDialogue(bad)).toThrow();
    fs.writeFileSync(bad, JSON.stringify({ nope: [] }));
    expect(loadDialogue(bad).relax).toEqual([]);
  });

  it('substitutes the known placeholders with escaped values and nothing else', () => {
    const out = substitute('{team} {username} {puzzle} {role} {time} {evil} ${1+1}', { team: '<b>T&J</b>', username: 'a"b', time: '1:02:03' });
    expect(out).toBe('&lt;b&gt;T&amp;J&lt;/b&gt; a&quot;b   1:02:03 {evil} ${1+1}');
  });

  it('draws from a seeded shuffle-bag: no repeats until exhausted, stable per team, different across teams', () => {
    const d = loadDialogue(file);
    const draw = (seed: number, n: number, bags: BagState = {}): string[] => Array.from({ length: n }, () => pickLine(d, bags, seed, 'relax').entry.id);
    const six = draw(11, 6);
    expect(new Set(six.slice(0, 3)).size).toBe(3);
    expect(new Set(six.slice(3)).size).toBe(3);
    expect(draw(11, 6)).toEqual(six);
    expect(SEEDS.map((s) => draw(s, 3).join())).not.toEqual(SEEDS.map(() => draw(11, 3).join()));
    const bags: BagState = {};
    draw(11, 2, bags);
    expect(draw(11, 1, JSON.parse(JSON.stringify(bags)))).toEqual([six[2]]); // bag state survives a snapshot
  });

  it('prefers tagged reveal lines and falls back when a category is empty', () => {
    const d = loadDialogue(file);
    for (const tag of ['reveal_fake_alarm', 'reveal_bad_advice']) {
      const { entry } = pickLine(d, {}, 1, 'fourth_wall', tag);
      expect(entry.tags, entry.id).toContain(tag);
    }
    const sparse = { ...emptyDialogue(), pre_disaster: [{ id: 'only', text: 'x' }] };
    expect(pickLine(sparse, {}, 1, 'victory')).toMatchObject({ entry: { id: 'only' }, category: 'pre_disaster' });
    expect(pickLine(emptyDialogue(), {}, 1, 'victory').entry.id).toBe('fallback');
    const weighted = { ...emptyDialogue(), relax: [{ id: 'a', text: 'x', weight: 3 }, { id: 'b', text: 'y' }] };
    const bags: BagState = {};
    const ids = Array.from({ length: 4 }, () => pickLine(weighted, bags, 5, 'relax').entry.id);
    expect(ids.filter((i) => i === 'a')).toHaveLength(3);
  });

  it('draws a tagged line only when its tag is asked for', () => {
    const d = loadDialogue(file);
    for (const seed of SEEDS) {
      const bags: BagState = {};
      for (let n = 0; n < 40; n++) expect(pickLine(d, bags, seed, 'fourth_wall').entry.tags ?? [], `seed ${seed} draw ${n}`).toEqual([]);
    }
    // A tag the category has no line for gets that category's plain lines, never another tag's.
    const other = pickLine(d, {}, 1, 'relax', 'reveal_fake_alarm');
    expect(other.category).toBe('relax');
    expect(other.entry.tags ?? []).toEqual([]);
    // A category holding only tagged lines has nothing to say to a plain request: the chain moves on.
    const onlyTagged = { ...emptyDialogue(), fourth_wall: [{ id: 'tagged', text: 'x', tags: ['reveal_fake_alarm'] }], pre_disaster: [{ id: 'plain', text: 'y' }] };
    expect(pickLine(onlyTagged, {}, 1, 'fourth_wall')).toMatchObject({ entry: { id: 'plain' }, category: 'pre_disaster' });
    expect(pickLine(onlyTagged, {}, 1, 'fourth_wall', 'reveal_fake_alarm')).toMatchObject({ entry: { id: 'tagged' }, category: 'fourth_wall' });
  });
});
