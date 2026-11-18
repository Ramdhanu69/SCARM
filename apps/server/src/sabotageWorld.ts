/**
 * MURPHY's Phase 2 sabotages (docs/SABOTAGE_SPEC.md): the ones with world objects, synced holds and floors. Each puts
 * its object (corner, cell, plates, fire) into the run, so it exists only while the run does, and every one of them
 * is cancelled by a pause or a restart. Registered in sabotage.ts; the room is reached only through `SabotageHost`.
 */
import { FLOOR_Y, type Ack } from '@scram/shared';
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
