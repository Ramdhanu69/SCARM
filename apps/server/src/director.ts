import { DIRECTOR_EVENTS, SABOTAGE_EVENT, type AvatarState, type DirectorEventType, type MurphyCategory, type Role } from '@scram/shared';
import { rand01 } from './dialogue';
import { DIRECTOR, type DirectorConfig } from './director.config';

const SABOTAGE_TYPES = new Set<DirectorEventType>(Object.values(SABOTAGE_EVENT));
type SabotageEventType = (typeof SABOTAGE_EVENT)[keyof typeof SABOTAGE_EVENT];
/** True for the four sabotage event types (docs/SABOTAGE_SPEC.md). */
export const isSabotageEvent = (t: DirectorEventType): boolean => SABOTAGE_TYPES.has(t);

/** What the room tells the Director about sabotages this tick. Without it no sabotage is ever dealt. */
export interface SabotageGate {
  /** Weight multiplier per sabotage event type. 0 or missing: not now (wrong zone, too few players online, kill switch, load shed). */
  weight: Partial<Record<DirectorEventType, number>>;
  /** The global start cap has room for one more sabotage this second. */
  slot: boolean;
  /** The room runs a sabotage of its own (the fake victory): nothing is said, scheduled or fired until it is over. */
  hold: boolean;
  /** A dealt sabotage waits a random 0..jitterMs before its line and telegraph. */
  jitterMs: number;
  /** A start refused by the global cap is tried again after this long. */
  retryMs: number;
}

/** Per-room telemetry the Director reads. All times are game time (ms, pause-excluded). */
export interface DirectorInputs {
  instability: number;
  /** Instability points per minute over the last 5 min. */
  slope: number;
  /** Wrong submissions in the last 3 min. */
  recentWrongs: number;
  msSinceMistake: number;
  /** Time since the last solve. */
  stallMs: number;
  hintsUsed: number;
  disconnects: number;
  /** Par time of solved puzzles / elapsed time. >= 1 means on or ahead of par. */
  parProgress: number;
  elapsedMs: number;
  openPuzzles: string[];
  roles: Role[];
  enabled: boolean;
  intensity: number;
  sabotage?: SabotageGate;
}

export interface ActiveEvent {
  id: number;
  type: DirectorEventType;
  startedAt: number;
  endsAt: number;
  targetRole: Role | null;
  targetPuzzleId: string | null;
  magnitude: number;
}

export interface ScheduledEvent {
  type: DirectorEventType;
  at: number;
  telegraphMs: number;
  durationMs: number;
  points: number;
  lockSeconds: number;
  said: boolean;
  telegraphed: boolean;
  /** Random extra delay already added to `at` (sabotages only); set once, when the event is first looked at. */
  jitter?: number;
}

export interface DirectorState {
  seed: number;
  /** The whole RNG state. */
  counter: number;
  phase: 'BUILD_UP' | 'PEAK' | 'FADE' | 'RELAX';
  stress: number;
  lastTickAt: number;
  budget: { points: number; lockSeconds: number; events: number };
  next: ScheduledEvent | null;
  active: ActiveEvent | null;
  lastCrisisEndAt: number;
  eventSeq: number;
  history: { id: number; type: DirectorEventType; at: number; points: number; lockSeconds: number }[];
  deferrals: number;
  badHintArmed: boolean;
  reveals: { kind: 'fake_alarm' | 'bad_advice'; at: number }[];
  lastStallSayAt: number;
  nextIdleAt: number;
}

export type Decision =
  | { kind: 'say'; category: MurphyCategory; avatar: AvatarState; reveal?: 'fake_alarm' | 'bad_advice' }
  | { kind: 'telegraph'; eventType: DirectorEventType; inMs: number }
  | { kind: 'start'; event: ActiveEvent }
  | { kind: 'end'; event: ActiveEvent; reason: EndReason };

/** `cleared`: the team beat a sabotage early. `cancelled`: it was stopped without a verdict (game end, pause, operator). */
export type EndReason = 'expired' | 'repaired' | 'overridden' | 'instant' | 'cleared' | 'cancelled';

export function newDirectorState(seed: number, cfg: DirectorConfig = DIRECTOR): DirectorState {
  return {
    seed: seed >>> 0,
    counter: 0,
    phase: 'BUILD_UP',
    stress: 0,
    lastTickAt: 0,
    budget: { points: cfg.crisisPointsBudget, lockSeconds: cfg.lockSecondsBudget, events: cfg.maxEvents },
    next: null,
    active: null,
    lastCrisisEndAt: -cfg.minGapMs,
    eventSeq: 0,
    history: [],
    deferrals: 0,
    badHintArmed: false,
    reveals: [],
    lastStallSayAt: -cfg.stallSayEveryMs,
    nextIdleAt: cfg.idleSayEveryMs,
  };
}

const rnd = (st: DirectorState): number => rand01(st.seed, st.counter++);
/** One more draw from the Director's RNG, for sabotage targets and picks: the whole game stays replayable from its seed. */
export const directorRand = (st: DirectorState): number => rnd(st);
const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));

export function rawStress(inp: DirectorInputs, cfg: DirectorConfig = DIRECTOR): number {
  const w = cfg.weights;
  const n = cfg.norms;
  return (
    w.instability * clamp01(inp.instability / 100) +
    w.slope * clamp01(inp.slope / n.slopePerMin) +
    w.wrongs * clamp01(inp.recentWrongs / n.wrongs) +
    w.stall * clamp01(inp.stallMs / n.stallMs) +
    w.hints * clamp01(inp.hintsUsed / n.hints) +
    w.disconnects * clamp01(inp.disconnects / n.disconnects) +
    w.behindPar * clamp01(1 - inp.parProgress)
  );
}

const mercy = (inp: DirectorInputs, cfg: DirectorConfig): boolean =>
  inp.instability >= cfg.mercyInstability || (inp.elapsedMs > cfg.parGraceMs && inp.parProgress < cfg.farBehindRatio);

function schedule(inp: DirectorInputs, st: DirectorState, now: number, cfg: DirectorConfig): ScheduledEvent {
  const e = cfg.events;
  const b = st.budget;
  const sab = inp.sabotage;
  const allowed = (t: DirectorEventType): boolean => (sab?.weight[t] ?? 0) > 0;
  const affordable: Partial<Record<DirectorEventType, boolean>> = {
    aftershock: b.points >= e.aftershock.minPoints,
    pipe_burst: b.lockSeconds >= e.pipe_burst.durationMs / 1000,
    panic_mode: b.points >= e.panic_mode.points,
    locked_console: b.lockSeconds >= e.locked_console.minMs / 1000,
    flicker: true,
    fake_alarm: true,
    bad_mother_advice: b.points >= e.bad_mother_advice.points && !st.badHintArmed,
  };
  // A sabotage is dealt only when the room allows it right now (the room never allows fake_victory).
  const cands = DIRECTOR_EVENTS.filter((t) => (isSabotageEvent(t) ? allowed(t) : affordable[t] === true));
  const weights = cands.map((t) => e[t].weight * (sab?.weight[t] ?? 1) * (e[t].harsh ? 1.5 - st.stress : 0.5 + st.stress));
  let roll = rnd(st) * weights.reduce((a, x) => a + x, 0);
  let type = cands[cands.length - 1];
  for (let i = 0; i < cands.length; i++) {
    roll -= weights[i];
    if (roll < 0) {
      type = cands[i];
      break;
    }
  }
  const interval = (cfg.baseIntervalMs / inp.intensity) * (0.7 + 0.6 * rnd(st)) * (0.6 + 0.8 * st.stress);
  const ev: ScheduledEvent = {
    type,
    at: Math.max(now + interval, st.lastCrisisEndAt + cfg.minGapMs),
    telegraphMs: cfg.telegraphMinMs + rnd(st) * (cfg.telegraphMaxMs - cfg.telegraphMinMs),
    durationMs: 0,
    points: 0,
    lockSeconds: 0,
    said: false,
    telegraphed: false,
  };
  const u = rnd(st);
  if (type === 'aftershock') {
    ev.points = Math.min(b.points, Math.round((e.aftershock.minPoints + u * (e.aftershock.maxPoints - e.aftershock.minPoints)) * 10) / 10);
  } else if (type === 'pipe_burst') {
    ev.durationMs = e.pipe_burst.durationMs;
    ev.lockSeconds = ev.durationMs / 1000;
  } else if (type === 'panic_mode') {
    ev.durationMs = e.panic_mode.durationMs;
    ev.points = e.panic_mode.points;
  } else if (type === 'locked_console') {
    const secs = Math.round((e.locked_console.minMs + u * (e.locked_console.maxMs - e.locked_console.minMs)) / 1000);
    ev.lockSeconds = Math.min(b.lockSeconds, secs);
    ev.durationMs = ev.lockSeconds * 1000;
  } else if (type === 'flicker') {
    ev.durationMs = e.flicker.durationMs;
  } else if (type === 'bad_mother_advice') {
    ev.points = e.bad_mother_advice.points;
  } else if (isSabotageEvent(type)) {
    // The longest the sabotage can run; a handler may end it sooner (a shorter window in this zone, or beaten).
    ev.durationMs = e[type as SabotageEventType].durationMs;
  }
  return ev;
}

function finish(st: DirectorState, now: number): void {
  st.active = null;
  st.lastCrisisEndAt = now;
  st.phase = 'FADE';
}

/**
 * Pure and deterministic: the same inputs, state and `now` always yield the same decisions.
 * `st` is advanced in place and is fully JSON-serialisable (the RNG is `seed` + `counter`).
 */
export function directorTick(inp: DirectorInputs, st: DirectorState, now: number, cfg: DirectorConfig = DIRECTOR): Decision[] {
  const out: Decision[] = [];
  const dt = Math.max(0, now - st.lastTickAt);
  st.lastTickAt = now;
  st.stress += (rawStress(inp, cfg) - st.stress) * (1 - Math.exp(-dt / cfg.stressTauMs));

  if (st.active && now >= st.active.endsAt) {
    out.push({ kind: 'end', event: st.active, reason: 'expired' });
    finish(st, now);
  }
  if (st.phase === 'FADE' && now >= st.lastCrisisEndAt + cfg.fadeMs) {
    st.phase = 'RELAX';
    out.push({ kind: 'say', category: 'relax', avatar: 'idle' });
  }
  if (st.phase === 'RELAX' && now >= st.lastCrisisEndAt + cfg.relaxHoldMs) st.phase = 'BUILD_UP';

  if (inp.sabotage?.hold) {
    // The room runs a sabotage of its own (the fake victory): the schedule slides by the time it takes.
    if (st.next) st.next.at += dt;
    return out;
  }

  const busy = st.active !== null || st.next?.said === true;
  if (!busy) {
    const due = st.reveals.findIndex((r) => r.at <= now);
    if (due >= 0) {
      const [r] = st.reveals.splice(due, 1);
      out.push({ kind: 'say', category: 'fourth_wall', avatar: 'glitch', reveal: r.kind });
    } else if (inp.stallMs >= cfg.stallSayMs && now - st.lastStallSayAt >= cfg.stallSayEveryMs) {
      st.lastStallSayAt = now;
      out.push({ kind: 'say', category: 'stalling', avatar: 'talk' });
    } else if (st.phase === 'BUILD_UP' && now >= st.nextIdleAt) {
      st.nextIdleAt = now + cfg.idleSayEveryMs * (0.75 + 0.5 * rnd(st));
      out.push({ kind: 'say', category: 'fourth_wall', avatar: 'idle' });
    }
  }
  if (!inp.enabled) return out;

  if (st.phase === 'BUILD_UP' && !st.next && !st.active && st.budget.events > 0) st.next = schedule(inp, st, now, cfg);

  const n = st.next;
  if (!n) return out;
  if (n.jitter === undefined && isSabotageEvent(n.type)) {
    // Spread a burst of sabotages: each room waits a random extra moment before its line and its telegraph.
    n.jitter = rnd(st) * (inp.sabotage?.jitterMs ?? 0);
    n.at += n.jitter;
  }
  if (!n.said && now >= n.at - cfg.lineLeadMs) {
    if (mercy(inp, cfg)) {
      // Deferred, never converted: the same event keeps its type and cost and simply moves later.
      n.at = now + cfg.lineLeadMs + cfg.deferMs;
      st.deferrals++;
    } else {
      n.said = true;
      st.phase = 'PEAK';
      const mistake = inp.msSinceMistake <= cfg.mistakeWindowMs;
      out.push({ kind: 'say', category: mistake ? 'mistake_then_crisis' : 'pre_disaster', avatar: mistake ? 'angry' : 'talk' });
    }
  }
  if (n.said && !n.telegraphed && now >= n.at - n.telegraphMs) {
    n.telegraphed = true;
    out.push({ kind: 'telegraph', eventType: n.type, inMs: Math.max(0, n.at - now) });
  }
  if (n.telegraphed && now >= n.at) {
    let { type, durationMs, points, lockSeconds } = n;
    if (isSabotageEvent(type)) {
      if ((inp.sabotage?.weight[type] ?? 0) <= 0) {
        // Not allowed any more (players left, kill switch, load shed): the cosmetic flicker takes its place and costs nothing.
        type = 'flicker';
        durationMs = cfg.events.flicker.durationMs;
        points = 0;
        lockSeconds = 0;
      } else if (!inp.sabotage!.slot) {
        // The global start cap is full this second: the same event tries again shortly.
        n.at = now + inp.sabotage!.retryMs;
        return out;
      }
    }
    st.next = null;
    let targetPuzzleId: string | null = null;
    let targetRole: Role | null = null;
    if (type === 'pipe_burst' && inp.openPuzzles.length === 0) {
      // Nothing to flood: downgrade to the cosmetic flicker and spend no punishment budget.
      type = 'flicker';
      durationMs = cfg.events.flicker.durationMs;
      points = 0;
      lockSeconds = 0;
    }
    if (type === 'pipe_burst') targetPuzzleId = inp.openPuzzles[Math.floor(rnd(st) * inp.openPuzzles.length)];
    if (type === 'locked_console') targetRole = inp.roles[Math.floor(rnd(st) * inp.roles.length)];
    st.budget.events -= 1;
    st.budget.points = Math.round((st.budget.points - points) * 10) / 10;
    st.budget.lockSeconds -= lockSeconds;
    const event: ActiveEvent = {
      id: ++st.eventSeq,
      type,
      startedAt: now,
      endsAt: now + durationMs,
      targetRole,
      targetPuzzleId,
      magnitude: type === 'aftershock' ? points : 0,
    };
    st.history.push({ id: event.id, type, at: now, points, lockSeconds });
    out.push({ kind: 'start', event });
    if (durationMs === 0) {
      if (type === 'fake_alarm') {
        st.reveals.push({ kind: 'fake_alarm', at: now + cfg.revealDelayMinMs + rnd(st) * (cfg.revealDelayMaxMs - cfg.revealDelayMinMs) });
      }
      if (type === 'bad_mother_advice') st.badHintArmed = true;
      out.push({ kind: 'end', event, reason: 'instant' });
      finish(st, now);
    } else {
      st.active = event;
    }
  }
  return out;
}

/** Field Repair / Override / a beaten or cancelled sabotage: end the active effect early. The spent budget is not refunded. */
export function directorCancel(st: DirectorState, now: number, reason: 'repaired' | 'overridden' | 'cleared' | 'cancelled'): Decision | null {
  if (!st.active) return null;
  const event = st.active;
  finish(st, now);
  return { kind: 'end', event, reason };
}

/** Forecast ability: the next scheduled event if it is within the horizon. */
export function directorForecast(
  st: DirectorState,
  now: number,
  horizonMs: number,
): { quiet: boolean; type?: DirectorEventType; etaMs?: number } {
  const n = st.next;
  if (!n || n.at - now > horizonMs) return { quiet: true };
  return { quiet: false, type: n.type, etaMs: Math.max(0, Math.round(n.at - now)) };
}

/** A bad hint was delivered: schedule the later MURPHY reveal. */
export function directorBadHintUsed(st: DirectorState, now: number, cfg: DirectorConfig = DIRECTOR): void {
  st.badHintArmed = false;
  st.reveals.push({ kind: 'bad_advice', at: now + cfg.revealDelayMinMs + rnd(st) * (cfg.revealDelayMaxMs - cfg.revealDelayMinMs) });
}
