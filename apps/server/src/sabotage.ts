/**
 * MURPHY's sabotages (docs/SABOTAGE_SPEC.md): a registry of handlers, one per sabotage id. The Director decides WHEN
 * (a sabotage is a Director event type); a handler decides WHAT happens to the room. A handler only touches the room
 * through `SabotageHost`, and `finish` must undo everything `start` did. Times are game time (pause-excluded).
 */
import { ROLES, SABOTAGE_EVENT, type Ack, type AvatarState, type DirectorEventType, type MurphyCategory, type PlayC2SEvent, type PlayerView, type Role, type SabotageId } from '@scram/shared';
import type { LineContext } from './dialogue';
import type { ActiveEvent } from './director';
import type { Spot } from './hold';
import type { MemberState, RoomState } from './room';
import { SABOTAGE } from './sabotage.config';
import { cornerHuddle, detained, fireFloor, plateOrder, type CornerHuddleRun, type DetainedRun, type FireFloorRun, type PlateOrderRun } from './sabotageWorld';

/** The running sabotage. Plain JSON, saved with the room snapshot. At most one per room. */
export type SabotageRun =
  | { id: 'fakeVictory'; eventId: number; startedAt: number; endsAt: number }
  | { id: 'humiliationLock'; eventId: number; startedAt: number; endsAt: number; target: string; sentence: string; done: number }
  | { id: 'consoleShuffle'; eventId: number; startedAt: number; endsAt: number; seats: Record<string, Role> }
  | { id: 'privateLies'; eventId: number; startedAt: number; endsAt: number; target: string; button: string; text: string }
  | CornerHuddleRun
  | DetainedRun
  | PlateOrderRun
  | FireFloorRun;

type Run<K extends SabotageId> = Extract<SabotageRun, { id: K }>;

/** How a sabotage ended. `cancelled` is a stop without a verdict: no line, no penalty. */
export type SabotageOutcome = 'expired' | 'early' | 'cancelled';

/** The team-wide world objects of a view (`room:view.sabotage`). */
export type WorldView = Pick<PlayerView['sabotage'], 'huddle' | 'detained' | 'plates' | 'fire'>;

/** What a handler may do to the room it runs in. */
export interface SabotageHost {
  readonly s: RoomState;
  /** Members that are connected and hold a role. */
  online(): MemberState[];
  isOnline(key: string): boolean;
  /** Where the server believes the member stands (hold.ts `Positions`), or null if it has not been told. */
  pos(key: string): Spot | null;
  /** Put a member somewhere (a cell): the server believes it and tells the team through presence. */
  place(key: string, at: Spot, now: number): void;
  /** Zone as the players count it (1-based); one past the last zone once the SCRAM is open. */
  zone(): number;
  /** The next draw of the Director's seeded RNG. */
  rand(): number;
  consoleOf(m: MemberState): Role | null;
  bump(delta: number): void;
  record(kind: string, payload?: Record<string, unknown>): void;
  /** MURPHY speaks to the whole team: the line is kept in the recent lines every player sees. */
  say(category: MurphyCategory, avatar: AvatarState, now: number, vars?: LineContext): void;
  /** MURPHY speaks to one player: a socket-targeted event, never kept in the shared lines. Returns the line's text. */
  whisper(key: string, category: MurphyCategory, avatar: AvatarState, now: number, vars?: LineContext): string;
  /** Push fresh views after a change a handler made on its own. */
  commit(now: number): void;
  /** The sabotage is over before its deadline (it was beaten, or it ran its course). Commits. */
  endEarly(now: number): void;
}

export interface SabotageHandler<R extends SabotageRun> {
  /** Whether the run can carry on after a server restart. If not it is cancelled quietly. */
  readonly resumes: boolean;
  /** Director weight multiplier from zone and players online; 0 means not now. Kill switch, load shed and the cap are the room's job. */
  weight(h: SabotageHost): number;
  /** Begin. May set `ev.targetRole`. Null if it cannot start after all. */
  start(h: SabotageHost, ev: ActiveEvent, g: number, now: number): R | null;
  /** A player input. Null when the event is not one of this sabotage's. */
  input?(h: SabotageHost, run: R, m: MemberState, event: PlayC2SEvent, data: any, g: number, now: number): Ack | null;
  /** A member (re)connected while it runs. */
  connected?(h: SabotageHost, run: R, m: MemberState): void;
  /** Ends (cancelled, no verdict) when the game is paused, instead of stopping its clock. */
  readonly endsOnPause?: boolean;
  /** The believed position of a member changed. Only called while it runs and the game is on. */
  moved?(h: SabotageHost, run: R, m: MemberState, g: number, now: number): void;
  /** A member went offline while it runs. */
  disconnected?(h: SabotageHost, run: R, m: MemberState, g: number, now: number): void;
  /** Each room tick while it runs: deadline checks only, no scans. */
  tick?(h: SabotageHost, run: R, g: number, now: number): void;
  /** Where the server holds this member (a cell), or null: their own position reports are then ignored. */
  pinned?(run: R, m: MemberState): Spot | null;
  /** An error code when this member may not work a console now, else null. */
  blocks?(run: R, m: MemberState): string | null;
  /** The team-wide world objects in every view, at game time g and wall time now. */
  view?(h: SabotageHost, run: R, g: number, now: number): Partial<WorldView>;
  /** The end. Undo everything `start` did, then react. */
  finish(h: SabotageHost, run: R, outcome: SabotageOutcome, now: number): void;
}

const pick = <T>(h: SabotageHost, list: readonly T[]): T => list[Math.floor(h.rand() * list.length)];
const nameOf = (h: SabotageHost, key: string): string => h.s.members.find((m) => m.key === key)?.username ?? '';
/** Players compare the typed sentence loosely: trimmed, spaces collapsed, case ignored. */
const loose = (t: string): string => t.trim().replace(/\s+/g, ' ').toLowerCase();

// ---------------------------------------------------------------- Fake Victory

const fakeVictory: SabotageHandler<Run<'fakeVictory'>> = {
  resumes: false,
  // Started by the room after a correct submit, never dealt by the Director.
  weight: () => 0,
  start(h, ev, g, now) {
    h.say('sabotage_fakeVictory_intro', 'talk', now);
    return { id: 'fakeVictory', eventId: ev.id, startedAt: g, endsAt: ev.endsAt };
  },
  finish(h, _run, outcome, now) {
    if (outcome !== 'cancelled') h.say('sabotage_fakeVictory_fail', 'glitch', now);
  },
};

// ---------------------------------------------------------------- Humiliation Lock

const humiliationLock: SabotageHandler<Run<'humiliationLock'>> = {
  resumes: true,
  weight(h) {
    const c = SABOTAGE.humiliationLock;
    const zone = h.zone();
    return c.zones.includes(zone) && h.online().length >= c.minOnline ? (c.zoneWeight[zone] ?? 1) : 0;
  },
  start(h, ev, g, now) {
    const c = SABOTAGE.humiliationLock;
    const who = h.online();
    if (!who.length) return null;
    const target = pick(h, who);
    const sentence = pick(h, c.sentences);
    ev.targetRole = h.consoleOf(target);
    h.say('sabotage_humiliationLock_intro', 'angry', now, { username: target.username });
    return { id: 'humiliationLock', eventId: ev.id, startedAt: g, endsAt: ev.endsAt, target: target.key, sentence, done: 0 };
  },
  input(h, run, m, event, data, _g, now) {
    if (event !== 'sabotage:typed') return null;
    if (run.target !== m.key) return { ok: false, error: 'not_locked' };
    // The server judges every attempt; a mistake starts the count over.
    if (loose(String(data?.text ?? '')) !== loose(run.sentence)) {
      run.done = 0;
      h.commit(now);
      return { ok: false, error: 'wrong_sentence' };
    }
    run.done++;
    if (run.done >= SABOTAGE.humiliationLock.repeats) h.endEarly(now);
    else h.commit(now);
    return { ok: true };
  },
  finish(h, run, outcome, now) {
    h.record('sabotage', { id: run.id, outcome, target: nameOf(h, run.target), done: run.done });
    if (outcome === 'cancelled') return;
    h.say(outcome === 'early' ? 'sabotage_humiliationLock_success' : 'sabotage_humiliationLock_fail', 'talk', now, { username: nameOf(h, run.target) });
  },
};

// ---------------------------------------------------------------- Console Shuffle

const consoleShuffle: SabotageHandler<Run<'consoleShuffle'>> = {
  // Everybody's console was reset by the restart, so the rotation cannot carry on.
  resumes: false,
  endsOnPause: true,
  weight(h) {
    const c = SABOTAGE.consoleShuffle;
    return c.zones.includes(h.zone()) && h.online().length >= c.minOnline ? 1 : 0;
  },
  start(h, ev, g, now) {
    const players = h.online();
    // Only roles held by online players take part, in their usual order; each player takes the next seat along.
    const roles = ROLES.filter((r) => players.some((m) => m.role === r));
    if (roles.length < 2) return null;
    // An Aux Console that is already open is closed first.
    for (const m of h.s.members) m.console = null;
    const seats: Record<string, Role> = {};
    for (const m of players) {
      const seat = roles[(roles.indexOf(m.role!) + 1) % roles.length];
      m.console = seat;
      seats[m.key] = seat;
    }
    h.say('sabotage_consoleShuffle_intro', 'talk', now, { time: String(SABOTAGE.consoleShuffle.durationSec) });
    return { id: 'consoleShuffle', eventId: ev.id, startedAt: g, endsAt: ev.endsAt, seats };
  },
  connected(_h, run, m) {
    // A player who dropped out and came back sits in their seat again.
    if (run.seats[m.key]) m.console = run.seats[m.key];
  },
  finish(h, run, outcome, now) {
    for (const m of h.s.members) if (run.seats[m.key]) m.console = null;
    h.record('sabotage', { id: run.id, outcome, seats: Object.keys(run.seats).length });
    if (outcome === 'expired') h.say('sabotage_consoleShuffle_success', 'idle', now);
  },
};

// ---------------------------------------------------------------- Private Lies

const privateLies: SabotageHandler<Run<'privateLies'>> = {
  resumes: true,
  weight(h) {
    const c = SABOTAGE.privateLies;
    return c.zones.includes(h.zone()) && h.online().length >= c.minOnline ? 1 : 0;
  },
  start(h, ev, g, now) {
    const c = SABOTAGE.privateLies;
    const who = h.online();
    if (!who.length) return null;
    const target = pick(h, who);
    const button = pick(h, c.buttons);
    // The whisper goes to this one socket only; nothing about it is said to the team.
    const text = h.whisper(target.key, 'sabotage_privateLies_intro', 'glitch', now, { username: target.username, button });
    return { id: 'privateLies', eventId: ev.id, startedAt: g, endsAt: ev.endsAt, target: target.key, button, text };
  },
  input(h, run, m, event, _data, g, now) {
    // Anyone but the whispered player gets the same answer as when nothing is running, so a client cannot probe for a lie.
    if (event !== 'sabotage:press' || run.target !== m.key) return null;
    if (g >= run.endsAt) return { ok: false, error: 'lie_expired' };
    h.endEarly(now);
    return { ok: true };
  },
  finish(h, run, outcome, now) {
    const vars = { username: nameOf(h, run.target) };
    h.record('sabotage', { id: run.id, outcome, target: vars.username });
    if (outcome === 'cancelled') return;
    if (outcome === 'early') {
      // They pressed the fake button: the team pays, and MURPHY tells everyone it was a lie.
      h.bump(SABOTAGE.privateLies.instability);
      h.say('sabotage_privateLies_fail', 'glitch', now, vars);
    } else {
      h.whisper(run.target, 'sabotage_privateLies_success', 'talk', now, vars);
    }
  },
};

// ---------------------------------------------------------------- registry

const HANDLERS: { [K in SabotageId]: SabotageHandler<Run<K>> } = { fakeVictory, humiliationLock, consoleShuffle, privateLies, cornerHuddle, detained, plateOrder, fireFloor };
type AnyHandler = SabotageHandler<SabotageRun>;
const handler = (id: SabotageId): AnyHandler => HANDLERS[id] as unknown as AnyHandler;

/** The sabotage a Director event type runs, or null for any other event. */
export const sabotageOfEvent = (type: DirectorEventType): SabotageId | null =>
  (Object.keys(SABOTAGE_EVENT) as SabotageId[]).find((id) => SABOTAGE_EVENT[id] === type) ?? null;

export const sabotageWeight = (id: SabotageId, h: SabotageHost): number => HANDLERS[id].weight(h);
export const sabotageStart = (id: SabotageId, h: SabotageHost, ev: ActiveEvent, g: number, now: number): SabotageRun | null => handler(id).start(h, ev, g, now);
export const sabotageInput = (h: SabotageHost, run: SabotageRun, m: MemberState, event: PlayC2SEvent, data: unknown, g: number, now: number): Ack | null =>
  handler(run.id).input?.(h, run, m, event, data, g, now) ?? null;
export const sabotageConnected = (h: SabotageHost, run: SabotageRun, m: MemberState): void => handler(run.id).connected?.(h, run, m);
export const sabotageFinish = (h: SabotageHost, run: SabotageRun, outcome: SabotageOutcome, now: number): void => handler(run.id).finish(h, run, outcome, now);
export const sabotageResumes = (run: SabotageRun): boolean => HANDLERS[run.id].resumes;
export const sabotageEndsOnPause = (run: SabotageRun): boolean => handler(run.id).endsOnPause === true;
export const sabotageMoved = (h: SabotageHost, run: SabotageRun, m: MemberState, g: number, now: number): void => handler(run.id).moved?.(h, run, m, g, now);
export const sabotageDisconnected = (h: SabotageHost, run: SabotageRun, m: MemberState, g: number, now: number): void =>
  handler(run.id).disconnected?.(h, run, m, g, now);
export const sabotageTick = (h: SabotageHost, run: SabotageRun, g: number, now: number): void => handler(run.id).tick?.(h, run, g, now);
export const sabotagePinned = (run: SabotageRun, m: MemberState): Spot | null => handler(run.id).pinned?.(run, m) ?? null;
export const sabotageBlocks = (run: SabotageRun, m: MemberState): string | null => handler(run.id).blocks?.(run, m) ?? null;
const NO_WORLD: WorldView = { huddle: null, detained: null, plates: null, fire: null };
export const sabotageView = (h: SabotageHost, run: SabotageRun | null, g: number, now: number): WorldView =>
  run ? { ...NO_WORLD, ...handler(run.id).view?.(h, run, g, now) } : NO_WORLD;
