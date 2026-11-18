import { afterEach, describe, expect, it } from 'vitest';
import { SABOTAGE } from '../src/sabotage.config';
import { SabotageGate } from '../src/sabotageGate';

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
