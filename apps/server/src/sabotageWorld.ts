/**
 * MURPHY's Phase 2 sabotages (docs/SABOTAGE_SPEC.md): the ones with world objects, synced holds and floors. Each puts
 * its object (corner, cell, plates, fire) into the run, so it exists only while the run does, and every one of them
 * is cancelled by a pause or a restart. Registered in sabotage.ts; the room is reached only through `SabotageHost`.
 */
import { FLOOR_Y, floorOf, spawnSpot, type Ack, type Floor, type Role } from '@scram/shared';
import type { ActiveEvent } from './director';
import { floorZone, holdDoneAt, holdMark, holdNeedMs, holdProgress, holdSet, inZone, newHold, type Hold, type Spot, type Zone } from './hold';
import type { MemberState } from './room';
import type { SabotageHandler, SabotageHost, SabotageRun, WorldView } from './sabotage';
import { SABOTAGE } from './sabotage.config';

type Run<K extends SabotageRun['id']> = Extract<SabotageRun, { id: K }>;
type HoldView = NonNullable<WorldView['huddle']>['hold'];

const OK: Ack = { ok: true };
const err = (error: string): Ack => ({ ok: false, error });
const pick = <T>(h: SabotageHost, list: readonly T[]): T => list[Math.floor(h.rand() * list.length)];
const nameOf = (h: SabotageHost, key: string): string => h.s.members.find((m) => m.key === key)?.username ?? '';
const wallOf = (g: number, now: number) => (t: number): number => Math.round(now + t - g);

// ---------------------------------------------------------------- the hold mechanic, shared

interface HoldRun {
  endsAt: number;
  zone: Zone;
  hold: Hold;
}

interface HoldRules<R extends HoldRun & SabotageRun> {
  /** Why this member may not hold, or null. */
  refuse(run: R, m: MemberState): string | null;
  /** Everyone needed is holding right now. */
  full(h: SabotageHost, run: R): boolean;
  /** A member dropped out (optional bookkeeping before the hold is settled again). */
  left?(run: R, key: string): void;
}

/**
 * Hold inputs, leaving the zone, dropping out and the finish line, the same for every hold sabotage. A player holds
 * only while standing in the zone (as the server believes it); progress fills while `full` and drains otherwise.
 */
function holdHooks<R extends HoldRun & SabotageRun>(rules: HoldRules<R>): Pick<SabotageHandler<R>, 'input' | 'moved' | 'disconnected' | 'tick'> {
  const settle = (h: SabotageHost, run: R, g: number): void => holdSet(run.hold, g, rules.full(h, run));
  return {
    input(h, run, m, event, _data, g, now) {
      if (event === 'hold:start') {
        const why = rules.refuse(run, m);
        if (why) return err(why);
        if (!inZone(h.pos(m.key), run.zone)) return err('not_in_zone');
        if (holdMark(run.hold, m.key, true)) {
          settle(h, run, g);
          h.commit(now);
        }
        return OK;
      }
      if (event === 'hold:end') {
        if (holdMark(run.hold, m.key, false)) {
          settle(h, run, g);
          h.commit(now);
        }
        return OK;
      }
      return null;
    },
    moved(h, run, m, g, now) {
      // Walking out of the zone lets go.
      if (run.hold.holding.includes(m.key) && !inZone(h.pos(m.key), run.zone)) {
        holdMark(run.hold, m.key, false);
        settle(h, run, g);
        h.commit(now);
      }
    },
    disconnected(h, run, m, g) {
      // Gone: not holding, and no longer needed. The room commits after this.
      holdMark(run.hold, m.key, false);
      rules.left?.(run, m.key);
      settle(h, run, g);
    },
    tick(h, run, g, now) {
      // Who is needed can change with nobody pressing anything (a rescuer comes back online): settle again.
      if (rules.full(h, run) !== run.hold.filling) {
        settle(h, run, g);
        h.commit(now);
      }
      const done = holdDoneAt(run.hold);
      if (done !== null && g >= done && done <= run.endsAt) h.endEarly(now);
    },
  };
}

function holdView(h: SabotageHost, hold: Hold, required: string[], need: number, g: number, now: number): HoldView {
  return {
    need,
    required: required.map((k) => nameOf(h, k)),
    holding: hold.holding.map((k) => nameOf(h, k)),
    filling: hold.filling,
    progressMs: Math.round(holdProgress(hold, g)),
    at: Math.round(now),
    holdMs: holdNeedMs(),
    drainPerSec: SABOTAGE.hold.drainPerSec,
  };
}

// ---------------------------------------------------------------- Corner Huddle

export type CornerHuddleRun = {
  id: 'cornerHuddle';
  eventId: number;
  startedAt: number;
  endsAt: number;
  zone: Zone;
  /** Everyone online when it started. One who drops out is no longer needed, not even once back; one who joins later never is. */
  required: string[];
  hold: Hold;
  failMode: 'boom' | 'instability';
};

const huddleNeeded = (h: SabotageHost, run: CornerHuddleRun): string[] => run.required.filter((k) => h.isOnline(k));

export const cornerHuddle: SabotageHandler<Run<'cornerHuddle'>> = {
  resumes: false,
  endsOnPause: true,
  weight(h) {
    const c = SABOTAGE.cornerHuddle;
    return c.zones.includes(h.zone()) && h.online().length >= c.minOnline ? 1 : 0;
  },
  start(h, ev: ActiveEvent, g, now) {
    const c = SABOTAGE.cornerHuddle;
    const who = h.online();
    if (who.length < c.minOnline) return null;
    const zone = h.zone();
    const windowSec = c.windowSec[zone] ?? Math.min(...Object.values(c.windowSec));
    const corner = pick(h, c.corners);
    ev.endsAt = g + windowSec * 1000;
    h.say('sabotage_cornerHuddle_intro', 'angry', now, { time: String(windowSec) });
    return {
      id: 'cornerHuddle', eventId: ev.id, startedAt: g, endsAt: ev.endsAt,
      zone: floorZone(corner.x0, corner.x1, corner.floor),
      required: who.map((m) => m.key),
      hold: newHold(g),
      failMode: c.failMode[zone] ?? 'instability',
    };
  },
  ...holdHooks<CornerHuddleRun>({
    refuse: () => null,
    full(h, run) {
      const need = huddleNeeded(h, run);
      return need.length > 0 && need.every((k) => run.hold.holding.includes(k));
    },
    left(run, key) {
      run.required = run.required.filter((k) => k !== key);
    },
  }),
  view(h, run, g, now) {
    const need = huddleNeeded(h, run);
    return { huddle: { id: run.eventId, zone: run.zone, endsAt: wallOf(g, now)(run.endsAt), hold: holdView(h, run.hold, need, need.length, g, now) } };
  },
  finish(h, run, outcome, now) {
    const left = huddleNeeded(h, run);
    h.record('sabotage', { id: run.id, outcome, required: run.required.length, online: left.length, failMode: run.failMode });
    if (outcome === 'cancelled') return;
    if (outcome === 'early') return h.say('sabotage_cornerHuddle_success', 'talk', now);
    // Nobody who had to be there is still online: there is no one to punish.
    if (!left.length) return;
    h.say('sabotage_cornerHuddle_fail', 'glitch', now);
    h.bump(run.failMode === 'boom' ? 100 : SABOTAGE.cornerHuddle.failInstability);
  },
};

// ---------------------------------------------------------------- Detained

export type DetainedRun = {
  id: 'detained';
  eventId: number;
  startedAt: number;
  endsAt: number;
  /** The prisoner's member key. */
  target: string;
  /** Where the cell is: the prisoner stands here, and the server ignores their own position reports. */
  cell: Spot;
  /** Where the rescuers hold, either side of the cell. */
  zone: Zone;
  hold: Hold;
};

/** The teammates online who may hold the cell door, and how many must at once (fewer if fewer are left). */
function rescuers(h: SabotageHost, run: DetainedRun): { keys: string[]; need: number } {
  const keys = h.online().filter((m) => m.key !== run.target).map((m) => m.key);
  return { keys, need: Math.min(SABOTAGE.detained.rescuers, keys.length) };
}

export const detained: SabotageHandler<Run<'detained'>> = {
  resumes: false,
  endsOnPause: true,
  weight(h) {
    const c = SABOTAGE.detained;
    return c.zones.includes(h.zone()) && h.online().length >= c.minOnline ? 1 : 0;
  },
  start(h, ev, g, now) {
    const c = SABOTAGE.detained;
    const who = h.online();
    if (who.length < c.minOnline) return null;
    const target = pick(h, who);
    const where = pick(h, c.cells);
    const cell = { x: where.x, y: FLOOR_Y[where.floor] };
    h.place(target.key, cell, now);
    ev.targetRole = h.consoleOf(target);
    h.say('sabotage_detained_intro', 'angry', now, { username: target.username, time: String(c.durationSec) });
    return {
      id: 'detained', eventId: ev.id, startedAt: g, endsAt: ev.endsAt, target: target.key, cell,
      zone: floorZone(where.x - c.rescueReach, where.x + c.rescueReach, where.floor), hold: newHold(g),
    };
  },
  ...holdHooks<DetainedRun>({
    refuse: (run, m) => (m.key === run.target ? 'detained' : null),
    full(h, run) {
      const r = rescuers(h, run);
      return r.need > 0 && run.hold.holding.filter((k) => r.keys.includes(k)).length >= r.need;
    },
  }),
  // The prisoner cannot move and cannot work a console, also after dropping out and coming back.
  pinned: (run, m) => (m.key === run.target ? run.cell : null),
  blocks: (run, m) => (m.key === run.target ? 'detained' : null),
  connected(h, run, m) {
    if (m.key === run.target) h.place(m.key, run.cell, 0);
  },
  view(h, run, g, now) {
    const r = rescuers(h, run);
    return {
      detained: {
        id: run.eventId, username: nameOf(h, run.target), x: run.cell.x, y: run.cell.y, zone: run.zone,
        endsAt: wallOf(g, now)(run.endsAt), hold: holdView(h, run.hold, r.keys, r.need, g, now),
      },
    };
  },
  finish(h, run, outcome, now) {
    const vars = { username: nameOf(h, run.target) };
    h.record('sabotage', { id: run.id, outcome, target: vars.username });
    if (outcome === 'cancelled') return;
    if (outcome === 'early') return h.say('sabotage_detained_success', 'talk', now, vars);
    // Released anyway. Nobody was left online to come: no penalty.
    if (!rescuers(h, run).need) return;
    h.bump(SABOTAGE.detained.instability);
    h.say('sabotage_detained_fail', 'glitch', now, vars);
  },
};

// ---------------------------------------------------------------- Plate Order

type Plate = { role: Role; x: number; y: number };

export type PlateOrderRun = {
  id: 'plateOrder';
  eventId: number;
  startedAt: number;
  endsAt: number;
  plates: Plate[];
  sequence: Role[];
  /** Key of the one online player whose view carries the sequence. Moves to another online player when they drop out. */
  reader: string;
  /** Roles that stepped on their plate in turn and are still on it. */
  done: Role[];
  wrongs: number;
  /** Members standing on a plate at the last position seen: a step counts when one gets on, not while one stays. */
  on: string[];
  /** The zone's numbers, fixed when it starts. */
  wrongPoints: number;
  timeoutPoints: number;
};

const ROLE_SET: readonly Role[] = ['ENGINEER', 'OPERATOR', 'SAFETY_OFFICER', 'HACKER'];

function shuffle<T>(h: SabotageHost, list: readonly T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(h.rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const plateZone = (p: Plate): Zone => ({ x0: p.x - SABOTAGE.plateOrder.plateHalfW, x1: p.x + SABOTAGE.plateOrder.plateHalfW, y: p.y });
const plateUnder = (h: SabotageHost, run: PlateOrderRun, key: string): Plate | null => {
  const at = h.pos(key);
  return run.plates.find((p) => inZone(at, plateZone(p))) ?? null;
};
const onlineRoles = (h: SabotageHost): Set<Role> => new Set(h.online().flatMap((m) => (m.role ? [m.role] : [])));
/** Whose turn it is: the first role in the sequence that is online and not done. Null when every online role is done. */
const nextRole = (h: SabotageHost, run: PlateOrderRun): Role | null => {
  const roles = onlineRoles(h);
  return run.sequence.find((r) => roles.has(r) && !run.done.includes(r)) ?? null;
};

/** Settle a step on or off a plate for one member. Returns true when the order is complete. */
function plateStep(h: SabotageHost, run: PlateOrderRun, m: MemberState, now: number): boolean {
  const plate = plateUnder(h, run, m.key);
  const was = run.on.includes(m.key);
  if (!plate && was) {
    run.on = run.on.filter((k) => k !== m.key);
    // Stepping off one's own plate before the end starts the order over, with no penalty.
    if (m.role && run.done.includes(m.role)) run.done = [];
    h.commit(now);
    return false;
  }
  if (!plate || was) return false;
  run.on.push(m.key);
  // Only one's own plate counts; walking over someone else's is fine.
  if (plate.role !== m.role) return false;
  if (nextRole(h, run) === m.role) {
    run.done.push(m.role);
  } else if (!run.done.includes(m.role)) {
    run.done = [];
    run.wrongs++;
    h.bump(run.wrongPoints);
  }
  h.commit(now);
  return run.done.length > 0 && nextRole(h, run) === null;
}

export const plateOrder: SabotageHandler<Run<'plateOrder'>> = {
  resumes: false,
  endsOnPause: true,
  weight(h) {
    const c = SABOTAGE.plateOrder;
    return c.zones.includes(h.zone()) && h.online().length >= c.minOnline && onlineRoles(h).size === ROLE_SET.length ? 1 : 0;
  },
  start(h, ev, g, now) {
    const c = SABOTAGE.plateOrder;
    if (onlineRoles(h).size < ROLE_SET.length || h.online().length < c.minOnline) return null;
    const zone = h.zone();
    const windowSec = c.windowSec[zone] ?? Math.min(...Object.values(c.windowSec));
    const rooms = [...new Set(c.spots.map((s) => s.room))];
    // Clustered: four spots of one room. Spread: one spot in each room.
    let spots;
    if (h.rand() < c.clusterChance) {
      const room = pick(h, rooms);
      spots = c.spots.filter((s) => s.room === room).slice(0, ROLE_SET.length);
    } else {
      spots = rooms.slice(0, ROLE_SET.length).map((r) => pick(h, c.spots.filter((s) => s.room === r)));
    }
    const roles = shuffle(h, ROLE_SET);
    const run: PlateOrderRun = {
      id: 'plateOrder', eventId: ev.id, startedAt: g, endsAt: (ev.endsAt = g + windowSec * 1000),
      plates: spots.map((s, i) => ({ role: roles[i], x: s.x, y: FLOOR_Y[s.floor] })),
      sequence: [...pick(h, c.sequences)],
      reader: pick(h, h.online()).key,
      done: [], wrongs: 0, on: [],
      wrongPoints: c.wrongStepInstability[zone] ?? 0,
      timeoutPoints: c.timeoutInstability[zone] ?? 0,
    };
    // Already standing on a plate is not a step: one must get on.
    run.on = h.online().filter((m) => plateUnder(h, run, m.key)).map((m) => m.key);
    h.say('sabotage_plateOrder_intro', 'angry', now, { time: String(windowSec) });
    return run;
  },
  // Steps come from positions the room believes (presence and sabotage:pos), never from a separate input.
  moved(h, run, m, _g, now) {
    if (plateStep(h, run, m, now)) h.endEarly(now);
  },
  disconnected(h, run, m) {
    // Gone: off the plates. The role is skipped while offline, so what was done still stands.
    run.on = run.on.filter((k) => k !== m.key);
    // The reader hands the order to another online player. With nobody left they stay the reader and get it back on return.
    if (run.reader !== m.key) return;
    const others = h.online();
    if (others.length) run.reader = pick(h, others).key;
  },
  tick(h, run, _g, now) {
    // A role that dropped out may have been the last one missing.
    if (run.done.length > 0 && nextRole(h, run) === null) h.endEarly(now);
  },
  view(_h, run, g, now) {
    return {
      plates: {
        id: run.eventId, plates: run.plates, done: run.done, wrongs: run.wrongs,
        endsAt: wallOf(g, now)(run.endsAt),
      },
    };
  },
  finish(h, run, outcome, now) {
    h.record('sabotage', { id: run.id, outcome, done: run.done.length, wrongs: run.wrongs });
    if (outcome === 'cancelled') return;
    if (outcome === 'early') return h.say('sabotage_plateOrder_success', 'talk', now);
    if (!h.online().length) return;
    h.bump(run.timeoutPoints);
    h.say('sabotage_plateOrder_fail', 'glitch', now);
  },
};

// ---------------------------------------------------------------- Fire Floor

export type FireFloorRun = {
  id: 'fireFloor';
  eventId: number;
  startedAt: number;
  endsAt: number;
  floor: Floor;
  /** The warning ends and the floor burns from here (game time). */
  burnAt: number;
};

/** Where a member stands for the fire: the believed position, else the floor of their console (where they spawn). */
function floorOfMember(h: SabotageHost, m: MemberState): Floor | null {
  const at = h.pos(m.key);
  if (at) return floorOf(at.y);
  const role = h.consoleOf(m);
  return role ? floorOf(spawnSpot(role).y) : null;
}

export const fireFloor: SabotageHandler<Run<'fireFloor'>> = {
  resumes: false,
  endsOnPause: true,
  weight(h) {
    const c = SABOTAGE.fireFloor;
    return c.zones.includes(h.zone()) && h.online().length >= c.minOnline ? 1 : 0;
  },
  start(h, ev, g, now) {
    const c = SABOTAGE.fireFloor;
    if (h.online().length < c.minOnline) return null;
    const burnAt = g + c.warnSec * 1000;
    ev.endsAt = burnAt + c.burnSec * 1000;
    h.say('sabotage_fireFloor_intro', 'angry', now, { time: String(c.warnSec) });
    return { id: 'fireFloor', eventId: ev.id, startedAt: g, endsAt: ev.endsAt, floor: pick(h, ['upper', 'lower'] as const), burnAt };
  },
  view(_h, run, g, now) {
    const wall = wallOf(g, now);
    return { fire: { id: run.eventId, floor: run.floor, burnAt: wall(run.burnAt), endsAt: wall(run.endsAt) } };
  },
  finish(h, run, outcome, now) {
    const burnt = outcome === 'expired' ? h.online().filter((m) => floorOfMember(h, m) === run.floor).length : 0;
    h.record('sabotage', { id: run.id, outcome, floor: run.floor, burnt });
    if (outcome !== 'expired') return;
    if (!burnt) return h.say('sabotage_fireFloor_success', 'talk', now);
    h.bump(burnt * SABOTAGE.fireFloor.perPlayer);
    h.say('sabotage_fireFloor_fail', 'glitch', now);
  },
};
