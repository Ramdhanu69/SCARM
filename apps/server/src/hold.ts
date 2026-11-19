/**
 * The pieces Phase 2 sabotages share (docs/SABOTAGE_SPEC.md, "Hold mechanic"): the hold progress timer, zones on the
 * facility floors, and how far the server trusts a position a client reports. Plain functions over plain JSON.
 */
import { FACILITY, FLOOR_Y, type Floor } from '@scram/shared';
import { SABOTAGE } from './sabotage.config';

export interface Spot {
  x: number;
  y: number;
}

/** A stretch of floor: feet x in x0..x1 on the floor line y. */
export interface Zone {
  x0: number;
  x1: number;
  y: number;
}

export const floorZone = (x0: number, x1: number, floor: Floor): Zone => ({ x0, x1, y: FLOOR_Y[floor] });

export const inZone = (p: Spot | null | undefined, z: Zone): boolean =>
  !!p && p.x >= z.x0 && p.x <= z.x1 && Math.abs(p.y - z.y) <= SABOTAGE.position.floorSlackPx;

// ---------------------------------------------------------------- hold progress

/**
 * Who is holding, and the progress timer. Progress is `progress` ms at game time `at`, filling at 1 ms per ms while
 * `filling`, otherwise draining at `drainPerSec`. It is settled only when something changes, so it costs nothing in
 * between; the room tick just compares the game time with `holdDoneAt`.
 */
export interface Hold {
  holding: string[];
  progress: number;
  at: number;
  filling: boolean;
}

export const newHold = (g: number): Hold => ({ holding: [], progress: 0, at: g, filling: false });

export const holdNeedMs = (): number => SABOTAGE.hold.holdSec * 1000;

/** Progress (ms) at game time g. */
export function holdProgress(h: Hold, g: number): number {
  const dt = Math.max(0, g - h.at);
  const p = h.filling ? h.progress + dt : h.progress - dt * SABOTAGE.hold.drainPerSec;
  return Math.min(holdNeedMs(), Math.max(0, p));
}

/** Settle the progress up to g, then let it fill (or drain) from there. */
export function holdSet(h: Hold, g: number, filling: boolean): void {
  h.progress = holdProgress(h, g);
  h.at = Math.max(h.at, g);
  h.filling = filling;
}

/** The game time the hold completes if nothing changes, or null while it drains. */
export const holdDoneAt = (h: Hold): number | null => (h.filling ? h.at + Math.max(0, holdNeedMs() - h.progress) : null);

/** Mark `key` as holding or not. False when nothing changed. */
export function holdMark(h: Hold, key: string, on: boolean): boolean {
  const has = h.holding.includes(key);
  if (has === on) return false;
  h.holding = on ? [...h.holding, key] : h.holding.filter((k) => k !== key);
  return true;
}

// ---------------------------------------------------------------- trusted positions

/**
 * The last position of each player the server believes. A reported spot is believed only once the player could have
 * walked there from the last believed spot (`position.maxSpeed` plus `slackPx`), so a modified client cannot teleport
 * onto a plate or into a corner; it has to take as long as walking would. Not saved: a restart cancels these sabotages.
 */
export class Positions {
  private trusted = new Map<string, Spot & { t: number }>();

  /** A report from `key` at wall time `now`. Returns true when the trusted spot changed. */
  offer(key: string, x: number, y: number, now: number): boolean {
    const q = SABOTAGE.position;
    // Off the map is never believed: it would be on no floor at all (and so out of a fire).
    if (x < 0 || x > FACILITY.W || y < FACILITY.ROOF || y > FACILITY.Y3) return false;
    const old = this.trusted.get(key);
    if (old) {
      if (old.x === x && old.y === y) return false;
      const reach = q.slackPx + (q.maxSpeed * Math.max(0, now - old.t)) / 1000;
      if (Math.hypot(x - old.x, y - old.y) > reach) return false;
    }
    this.trusted.set(key, { x, y, t: now });
    return true;
  }

  /** Put a player somewhere the server chose (a cell). */
  place(key: string, x: number, y: number, now: number): void {
    this.trusted.set(key, { x, y, t: now });
  }

  get(key: string): Spot | null {
    const p = this.trusted.get(key);
    return p ? { x: p.x, y: p.y } : null;
  }

  /** Gone offline: the next report after a reconnect is believed as it comes. */
  forget(key: string): void {
    this.trusted.delete(key);
  }
}
