// Walks the real facility map with the real player physics to check the places MURPHY's Phase 2 sabotages use
// (apps/server/src/sabotage.config.ts): every huddle corner is reachable from anywhere in time, and the plates and cells
// stand on walkable floor, apart from each other and off the spawn tiles.
import { describe, expect, it } from 'vitest';
import { FLOOR_Y, ROLES, spawnSpot, type Floor } from '@scram/shared';
import { SABOTAGE } from '../../server/src/sabotage.config';
import { HALF_W, newPlayer, NO_CONTROLS, stepPlayer, type Controls, type Player } from '../src/game/player';
import { FAC, facilityScene } from '../src/game/world';

const scene = facilityScene(false);
const DT = 1 / 60;
const LIFT_X = (FAC.LIFT_X0 + FAC.LIFT_X1) / 2;

interface Target {
  x0: number;
  x1: number;
  floor: Floor;
}

const standsIn = (p: Player, t: Target): boolean => p.onGround && p.mode === 'normal' && Math.abs(p.y - FLOOR_Y[t.floor]) < 1 && p.x >= t.x0 && p.x <= t.x1;

/**
 * Seconds a player who starts standing at `x` on `floor` needs to stand inside `t`, going the given way: straight
 * along the floor, or over to the ladder or the lift first. Infinity if that way does not get there.
 */
function walk(x: number, floor: Floor, t: Target, via: 'floor' | 'ladder' | 'lift'): number {
  const p = newPlayer(x, FLOOR_Y[floor]);
  let time = 0;
  let done = standsIn(p, t);
  const step = (c: Partial<Controls> = {}): void => {
    stepPlayer(p, { ...NO_CONTROLS, ...c }, scene, DT);
    time += DT;
    done ||= standsIn(p, t);
    if (time > 30) throw new Error('lost');
  };
  const goX = (tx: number): void => {
    const dir = Math.sign(tx - p.x);
    while (!done && dir !== 0 && Math.sign(tx - p.x) === dir) step(dir > 0 ? { right: true } : { left: true });
    while (!done && Math.abs(p.vx) > 1) step();
  };
  if (via !== 'floor' && floor !== t.floor) {
    const up = FLOOR_Y[t.floor] < FLOOR_Y[floor];
    if (via === 'ladder') {
      goX(FAC.LADDER_X);
      while (!done && !(p.mode === 'normal' && p.onGround && Math.abs(p.y - FLOOR_Y[t.floor]) < 1)) step(up ? { up: true } : { down: true });
    } else {
      goX(LIFT_X);
      if (!done) step(up ? { upPressed: true } : { downPressed: true });
      while (!done && p.mode === 'lift') step();
    }
  }
  if (!done && Math.abs(p.y - FLOOR_Y[t.floor]) > 1) return Infinity;
  goX((t.x0 + t.x1) / 2);
  return done ? time : Infinity;
}

const fastest = (x: number, floor: Floor, t: Target): number => Math.min(walk(x, floor, t, 'floor'), walk(x, floor, t, 'ladder'), walk(x, floor, t, 'lift'));

const FLOORS: Floor[] = ['upper', 'lower'];
const X_MIN = FAC.WALL + HALF_W;
const X_MAX = FAC.W - FAC.WALL - HALF_W;
const starts: { x: number; floor: Floor }[] = FLOORS.flatMap((floor) => Array.from({ length: Math.floor((X_MAX - X_MIN) / 4) + 1 }, (_, i) => ({ x: X_MIN + i * 4, floor })));

/** Standing still at x on a floor: the physics leaves the player there, on the ground. */
function walkable(x: number, floor: Floor): boolean {
  const p = newPlayer(x, FLOOR_Y[floor]);
  for (let i = 0; i < 30; i++) stepPlayer(p, NO_CONTROLS, scene, DT);
  return p.onGround && p.x === x && p.y === FLOOR_Y[floor];
}

const spawns = ROLES.map((role) => ({ role, ...spawnSpot(role) }));

describe('Corner Huddle corners on the real map', () => {
  const c = SABOTAGE.cornerHuddle;
  const shortest = Math.min(...c.zones.map((z) => c.windowSec[z]));

  it('the walking budget is about half of the shortest window', () => {
    expect(c.maxWalkSec).toBeLessThanOrEqual(shortest / 2);
  });

  it('every corner is reachable from anywhere on both floors within maxWalkSec', () => {
    for (const corner of c.corners) {
      let worst = 0;
      for (const s of starts) {
        const sec = fastest(s.x, s.floor, corner);
        expect(sec, `corner ${corner.floor} ${corner.x0}..${corner.x1} from ${s.floor} x=${s.x}`).toBeLessThanOrEqual(c.maxWalkSec);
        worst = Math.max(worst, sec);
      }
      expect(worst).toBeGreaterThan(1); // the walk is real, not a degenerate start inside the corner
    }
  });

  it('every corner lies on walkable floor', () => {
    for (const corner of c.corners) for (let x = corner.x0 + HALF_W; x <= corner.x1 - HALF_W; x += 2) expect(walkable(x, corner.floor)).toBe(true);
  });

  it('a corner far from the shaft would not do: the test can tell', () => {
    expect(fastest(X_MAX, 'lower', { x0: X_MIN, x1: X_MIN + 32, floor: 'upper' })).toBeGreaterThan(c.maxWalkSec);
  });
});

describe('Plate Order spots on the real map', () => {
  const c = SABOTAGE.plateOrder;
  const span = (x: number): Target['x0'][] => [x - c.plateHalfW, x + c.plateHalfW];

  it('every spot is walkable floor that a player can stand on', () => {
    for (const s of c.spots) for (const x of [s.x, ...span(s.x)]) expect(walkable(x, s.floor), `${s.floor} x=${x}`).toBe(true);
  });

  it('no two plates overlap', () => {
    for (const [i, a] of c.spots.entries()) {
      for (const b of c.spots.slice(i + 1)) if (a.floor === b.floor) expect(Math.abs(a.x - b.x), `${a.floor} ${a.x} and ${b.x}`).toBeGreaterThan(2 * c.plateHalfW);
    }
  });

  it('no plate sits on a spawn tile or in a console reach', () => {
    for (const s of c.spots) {
      for (const sp of spawns) if (FLOOR_Y[s.floor] === sp.y) expect(Math.abs(s.x - sp.x), `${s.floor} ${s.x} vs ${sp.role} spawn`).toBeGreaterThan(c.plateHalfW + HALF_W);
      for (const it of scene.interactables) if (it.y === FLOOR_Y[s.floor]) expect(Math.abs(s.x - it.x)).toBeGreaterThan(it.reach + c.plateHalfW);
    }
  });

  it('every plate is reachable from every spawn well inside the shortest window', () => {
    const shortest = Math.min(...c.zones.map((z) => c.windowSec[z]));
    for (const s of c.spots) {
      for (const sp of spawns) {
        const floor: Floor = sp.y === FLOOR_Y.upper ? 'upper' : 'lower';
        expect(fastest(sp.x, floor, { x0: s.x - c.plateHalfW, x1: s.x + c.plateHalfW, floor: s.floor })).toBeLessThan(shortest / 3);
      }
    }
  });

  it('each role room has room for a full cluster of four plates', () => {
    const rooms = new Map<string, number>();
    for (const s of c.spots) rooms.set(s.room, (rooms.get(s.room) ?? 0) + 1);
    expect(rooms.size).toBe(4);
    for (const n of rooms.values()) expect(n).toBeGreaterThanOrEqual(4);
  });
});

describe('Detained cells on the real map', () => {
  const c = SABOTAGE.detained;

  it('each cell and its rescue zone stand on walkable floor, off the spawn tiles', () => {
    for (const cell of c.cells) {
      for (let x = cell.x - c.rescueReach; x <= cell.x + c.rescueReach; x += 2) expect(walkable(x, cell.floor)).toBe(true);
      for (const sp of spawns) if (FLOOR_Y[cell.floor] === sp.y) expect(Math.abs(cell.x - sp.x)).toBeGreaterThan(HALF_W * 2);
    }
  });

  it('rescuers can reach every cell from anywhere in half the time the prisoner has', () => {
    for (const cell of c.cells) {
      const zone = { x0: cell.x - c.rescueReach, x1: cell.x + c.rescueReach, floor: cell.floor };
      for (const s of starts) expect(fastest(s.x, s.floor, zone)).toBeLessThan(c.durationSec / 2);
    }
  });
});
