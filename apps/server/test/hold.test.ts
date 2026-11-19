import { afterEach, describe, expect, it } from 'vitest';
import { FLOOR_Y, PRESENCE } from '@scram/shared';
import { floorZone, holdDoneAt, holdMark, holdNeedMs, holdProgress, holdSet, inZone, newHold, Positions } from '../src/hold';
import { SABOTAGE } from '../src/sabotage.config';

describe('hold progress timer', () => {
  const original = { ...SABOTAGE.hold };
  afterEach(() => Object.assign(SABOTAGE.hold, original));

  it('fills only while filling, and completes holdSec after a continuous overlap starts', () => {
    const h = newHold(1000);
    expect(holdProgress(h, 5000)).toBe(0);
    expect(holdDoneAt(h)).toBeNull();
    holdSet(h, 2000, true);
    expect(holdProgress(h, 3000)).toBe(1000);
    expect(holdDoneAt(h)).toBe(2000 + holdNeedMs());
    expect(holdProgress(h, 99_000)).toBe(holdNeedMs()); // capped
  });

  it('drains at drainPerSec when someone lets go, never below 0, and refills from where it was', () => {
    SABOTAGE.hold.drainPerSec = 2;
    const h = newHold(0);
    holdSet(h, 0, true);
    holdSet(h, 2000, false); // 2 s banked
    expect(holdProgress(h, 2500)).toBe(1000);
    holdSet(h, 2500, true);
    expect(holdDoneAt(h)).toBe(2500 + holdNeedMs() - 1000);
    holdSet(h, 3000, false);
    expect(holdProgress(h, 10_000)).toBe(0);
  });

  it('a short lag blip costs little: release and re-hold 150 ms later delays the finish by 450 ms at drain 2', () => {
    SABOTAGE.hold.drainPerSec = 2;
    const h = newHold(0);
    holdSet(h, 0, true);
    holdSet(h, 1000, false);
    holdSet(h, 1150, true);
    expect(holdDoneAt(h)).toBe(holdNeedMs() + 450);
  });

  it('settling twice at the same time or out of order changes nothing', () => {
    const h = newHold(0);
    holdSet(h, 1000, true);
    holdSet(h, 1000, true);
    holdSet(h, 900, true); // an older timestamp never rewinds
    expect(h.at).toBe(1000);
    expect(holdDoneAt(h)).toBe(1000 + holdNeedMs());
  });

  it('marks holders once', () => {
    const h = newHold(0);
    expect(holdMark(h, 'a', true)).toBe(true);
    expect(holdMark(h, 'a', true)).toBe(false);
    expect(holdMark(h, 'b', true)).toBe(true);
    expect(holdMark(h, 'a', false)).toBe(true);
    expect(h.holding).toEqual(['b']);
  });
});

describe('zones', () => {
  it('a zone is a stretch of one floor; feet must be on its floor line', () => {
    const z = floorZone(100, 132, 'upper');
    expect(inZone({ x: 110, y: FLOOR_Y.upper }, z)).toBe(true);
    expect(inZone({ x: 133, y: FLOOR_Y.upper }, z)).toBe(false);
    expect(inZone({ x: 110, y: FLOOR_Y.lower }, z)).toBe(false);
    expect(inZone({ x: 110, y: FLOOR_Y.upper - 20 }, z)).toBe(false); // mid-jump
    expect(inZone(null, z)).toBe(false);
  });
});

describe('trusted positions', () => {
  it('believes the first report, then only spots the player could have walked to', () => {
    const p = new Positions();
    expect(p.offer('a', 20, 88, 0)).toBe(true);
    expect(p.offer('a', 30, 88, 100)).toBe(true);
    // A teleport across the map 100 ms later is not believed...
    expect(p.offer('a', 400, 160, 200)).toBe(false);
    expect(p.get('a')).toEqual({ x: 30, y: 88 });
    // ...until as long has passed as walking there at maxSpeed would take.
    const far = Math.hypot(400 - 30, 160 - 88);
    const need = ((far - SABOTAGE.position.slackPx) / SABOTAGE.position.maxSpeed) * 1000;
    expect(p.offer('a', 400, 160, 100 + need - 50)).toBe(false);
    expect(p.offer('a', 400, 160, 100 + need + 50)).toBe(true);
  });

  it('a running player at full speed is always believed', () => {
    const p = new Positions();
    let x = 12;
    p.offer('a', x, 88, 0);
    for (let t = 100; t <= 5000; t += 100) {
      x += 7.4; // 74 px/s, 10 reports a second
      expect(p.offer('a', x, 88, t)).toBe(true);
    }
  });

  it('at the slow presence rate or the heartbeat alone, a runner is still always believed, also with arrival jitter', () => {
    // 75 px/s (faster than the run speed 74), in whole pixels. The check uses the time between arrivals, so a slower
    // rate gives a longer reach, never a false speed violation.
    for (const everyMs of [1000 / PRESENCE.slowHz, 1000 / PRESENCE.heartbeatHz]) {
      const p = new Positions();
      let x = 12;
      p.offer('a', x, 88, 0);
      for (let n = 1; n * everyMs <= 4000; n++) {
        x += Math.round((75 * everyMs) / 1000);
        // Arrivals late by 0 or 150 ms in turn: two reports may land closer together than they were sent.
        expect(p.offer('a', x, 88, n * everyMs + (n % 2) * 150)).toBe(true);
      }
      expect(p.get('a')).toEqual({ x, y: 88 });
    }
  });

  it('a slower rate does not make a teleport believable sooner than walking there would', () => {
    const p = new Positions();
    p.offer('a', 20, 88, 0);
    // One heartbeat later, a spot 200 px away: more than one second at maxSpeed plus the slack.
    expect(p.offer('a', 220, 88, 1000 / PRESENCE.heartbeatHz)).toBe(false);
    expect(p.get('a')).toEqual({ x: 20, y: 88 });
  });

  it('a placed player is where the server put them; forgetting lets the next report in', () => {
    const p = new Positions();
    p.offer('a', 20, 88, 0);
    p.place('a', 300, 160, 10);
    expect(p.get('a')).toEqual({ x: 300, y: 160 });
    expect(p.offer('a', 20, 88, 20)).toBe(false);
    p.forget('a');
    expect(p.get('a')).toBeNull();
    expect(p.offer('a', 20, 88, 30)).toBe(true);
  });

  it('never believes a spot off the map, even as the first report', () => {
    const p = new Positions();
    expect(p.offer('a', -5, 88, 0)).toBe(false);
    expect(p.offer('a', 100, 5000, 0)).toBe(false);
    expect(p.offer('a', 500, 88, 0)).toBe(false);
    expect(p.get('a')).toBeNull();
    expect(p.offer('a', 100, 88, 0)).toBe(true);
  });
});
