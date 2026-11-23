import crypto from 'node:crypto';
import path from 'node:path';
import {
  ABILITY_IDS,
  ABILITY_ROLE,
  normalizeAnswer,
  PRESENCE,
  ROLES,
  SABOTAGE_EVENT,
  SABOTAGE_IDS,
  spawnSpot,
  type AbilityId,
  type Ack,
  type AvatarState,
  type Block,
  type DirectorEventType,
  type Ending,
  type Instance,
  type MurphyCategory,
  type MurphyLine,
  type Phase,
  type PlayC2SEvent,
  type PlayerPresenceState,
  type PlayerView,
  type PlayS2CEvent,
  type PresenceUpdate,
  type Role,
  type SabotageId,
  type Settings,
  type Slot,
  type Variant,
} from '@scram/shared';
import type { Clock } from './base';
import type { Config, GameConfig } from './config';
import { pickLine, substitute, type BagState, type Dialogue, type LineContext } from './dialogue';
import {
  directorBadHintUsed,
  directorCancel,
  directorForecast,
  directorRand,
  directorTick,
  isSabotageEvent,
  newDirectorState,
  type ActiveEvent,
  type Decision,
  type DirectorInputs,
  type DirectorState,
  type EndReason,
  type SabotageGate,
} from './director';
import { DIRECTOR } from './director.config';
import { hashAnswer, hashKey, type LoadedPack } from './packs';
import { Positions, type Spot } from './hold';
import {
  sabotageBlocks,
  sabotageConnected,
  sabotageDisconnected,
  sabotageEndsOnPause,
  sabotageFinish,
  sabotageInput,
  sabotageMoved,
  sabotageOfEvent,
  sabotagePinned,
  sabotageResumes,
  sabotageStart,
  sabotageTick,
  sabotageView,
  sabotageWeight,
  type SabotageHost,
  type SabotageOutcome,
  type SabotageRun,
} from './sabotage';
import { SABOTAGE } from './sabotage.config';
import { sha256Hex } from './teams';

export interface MemberState {
  username: string;
  /** Lower-cased username: the identity within the team. */
  key: string;
  sid: string;
  role: Role | null;
  ready: boolean;
  /** Aux Console target; null means the member's own console. */
  console: Role | null;
  lastSwitchAt: number;
  disconnectedAt: number | null;
  appearance?: { skin: number; hat: number };
}

export interface PuzzleState {
  status: 'open' | 'solved';
  variant: Variant;
  solvedSteps: number;
  wrongTimes: number[];
  streak: number;
  lastWrongAt: number;
  lockedUntil: number;
  lockouts: number;
  hints: { tier: number; text: string; bad: boolean; revealed: boolean }[];
  openedAt: number;
  solvedAt: number | null;
}

/** Everything a room needs to survive a restart. Timers are game time (ms since start, pauses excluded). */
export interface RoomState {
  v: 1;
  phase: Phase;
  ending: Ending | null;
  rev: number;
  members: MemberState[];
  countdownEndsAt: number | null;
  startedAt: number | null;
  durationMs: number;
  pausedAt: number | null;
  pausedTotal: number;
  teamPaused: boolean;
  endGt: number;
  winRemainingMs: number | null;
  instability: number;
  driftAt: number;
  freezeUntil: number;
  zoneIdx: number;
  puzzles: Record<string, PuzzleState>;
  inventory: { kind: 'fragment' | 'key'; role: Role; zoneId: string; puzzleId: string; text: string }[];
  /** Records unlocked so far: the solved puzzle (its record's name and value are in the pack) and the console that solved it. */
  records: { puzzleId: string; role: Role }[];
  abilities: Record<AbilityId, { usesLeft: number; cooldownUntil: number }>;
  hintCooldownUntil: number;
  pendingHints: { puzzleId: string; tier: number; at: number; by: string }[];
  scram: { inserted: Role[]; turns: Partial<Record<Role, number>>; windowEndsAt: number | null };
  director: DirectorState | null;
  /** The sabotage running now (one at a time), with its private state. Its clock is game time, so a pause stops it. */
  sabotage: SabotageRun | null;
  /** Fake Victory progress: correct submits since Zone 2, the per-team N that triggers it, and the armed moment. */
  fakeVictory: { count: number; need: number | null; fireAt: number | null };
  telemetry: {
    wrongTimes: number[];
    lastMistakeAt: number;
    lastSolveAt: number;
    disconnects: number;
    parSolvedMs: number;
    samples: [number, number][];
  };
  murphy: { recent: MurphyLine[]; bags: BagState; lastPostMistakeAt: number; nearSaidAt: number };
  stats: { solved: number; wrongs: number; hints: number; badHints: number; lastSolveGt: number | null };
}

export interface TeamInfo {
  id: number;
  key: string;
  name: string;
  seed: number;
}

export interface RoomDeps {
  clock: Clock;
  cfg: Config;
  game: GameConfig;
  settings: () => Settings;
  pack: () => LoadedPack | null;
  dialogue: () => Dialogue;
  /** `to` is a member key, or null for the whole team. */
  send: (to: string | null, event: PlayS2CEvent, payload: unknown) => void;
  /** Black Box event. */
  record: (kind: string, payload: Record<string, unknown>) => void;
  /** Big-screen moment. */
  screen: (type: 'meltdown' | 'zone_clear' | 'win' | 'solve' | 'near_meltdown') => void;
  /** Close a member's socket. */
  kick: (key: string, reason: string) => void;
  /** Presence volatile broadcast. */
  presence?: (payload: { t: number; p: PlayerPresenceState[] }) => void;
  /**
   * The team-wide hint budget. It lives in the database, not in the room: `take` spends one hint
   * atomically and is false when none is left; `reset` gives the used hints back for a new game.
   */
  hints: { state: () => { used: number; limit: number }; take: () => boolean; reset: () => void };
  /** Whether the room is closed. Kept in the database, so a closed room stays closed over a restart and a reset. */
  closed: { is: () => boolean; set: (closed: boolean) => void };
  /** Server-wide sabotage valves (kill switch, load shed, start cap) and the once-per-team Fake Victory flag. */
  sabotage: {
    /** Kill switch and load shedding: may a new sabotage of this kind start right now? */
    allowed: (id: SabotageId) => boolean;
    /** The start cap has room for one more start this second. */
    slot: () => boolean;
    /** A sabotage started: count it against the cap. */
    started: () => void;
    /** Kept in the database: the fake victory happens once per team, ever. */
    fakeVictory: { done: () => boolean; mark: () => void };
  };
}

const NEVER = -1e12;
const err = (error: string): Ack => ({ ok: false, error });
const OK: Ack = { ok: true };
const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
const title = (slot: Slot): string => `${slot.titles.reactor} (${slot.titles.cs})`;
// Deceptive events must not announce themselves on the wire; Forecast and the Black Box see the truth.
const WIRE_TYPE: Partial<Record<DirectorEventType, DirectorEventType>> = { fake_alarm: 'aftershock', bad_mother_advice: 'flicker' };
const wireType = (t: DirectorEventType): DirectorEventType => WIRE_TYPE[t] ?? t;
const CANCELLABLE: DirectorEventType[] = ['pipe_burst', 'locked_console', 'panic_mode'];
const LOCKS: DirectorEventType[] = ['locked_console', 'pipe_burst'];
/** A Private Lies whisper reaches one player only, so the team gets no telegraph, no event and no effect for it. */
const SILENT: DirectorEventType[] = ['private_lies'];
const endReason = (o: SabotageOutcome): EndReason => (o === 'expired' ? 'expired' : o === 'early' ? 'cleared' : 'cancelled');

/** A player's full presence, in wire names. */
type Pres = Required<PresenceUpdate>;
/** The fields of `b` that differ from `a`, or null when none do. */
function presenceDiff(u: string, a: Pres, b: Pres): PlayerPresenceState | null {
  const d: PlayerPresenceState = { u };
  if (a.x !== b.x) d.x = b.x;
  if (a.y !== b.y) d.y = b.y;
  if (a.f !== b.f) d.f = b.f;
  if (a.a !== b.a) d.a = b.a;
  if (a.r !== b.r) d.r = b.r;
  return Object.keys(d).length > 1 ? d : null;
}

function freshState(): RoomState {
  return {
    v: 1, phase: 'LOBBY', ending: null, rev: 0, members: [], countdownEndsAt: null,
    startedAt: null, durationMs: 0, pausedAt: null, pausedTotal: 0, teamPaused: false, endGt: 0, winRemainingMs: null,
    instability: 0, driftAt: 0, freezeUntil: 0, zoneIdx: 0, puzzles: {}, inventory: [], records: [],
    abilities: Object.fromEntries(ABILITY_IDS.map((a) => [a, { usesLeft: 0, cooldownUntil: 0 }])) as RoomState['abilities'],
    hintCooldownUntil: 0, pendingHints: [], scram: { inserted: [], turns: {}, windowEndsAt: null },
    director: null, sabotage: null, fakeVictory: { count: 0, need: null, fireAt: null },
    telemetry: { wrongTimes: [], lastMistakeAt: NEVER, lastSolveAt: 0, disconnects: 0, parSolvedMs: 0, samples: [] },
    murphy: { recent: [], bags: {}, lastPostMistakeAt: NEVER, nearSaidAt: NEVER },
    stats: { solved: 0, wrongs: 0, hints: 0, badHints: 0, lastSolveGt: null },
  };
}

/**
 * One team's reactor. Single-threaded actor: every mutation ends in `commit()`, which bumps `rev`,
 * evaluates meltdown and pushes a fresh per-player view. `viewFor` is the only source of player-visible data.
 */
export class Room {
  s: RoomState = freshState();
  readonly online = new Set<string>();
  private lastSubmit = new Map<string, number>();
  private hiddenCache = new Map<string, Set<string>>();
  /** Each player's latest presence (`cur`) and what the last batch told the team (`sent`, null: nothing yet). */
  private presence = new Map<string, { u: string; cur: Pres; sent: Pres | null; offline?: boolean }>();
  private lastPresenceBatchAt = 0;
  private lastFullPresenceAt = 0;
  private ctx = { username: '', puzzle: '', role: '' };
  /** Where the server believes each player stands (for the world sabotages). Fed by presence and position inputs. */
  private readonly positions = new Positions();
  /** Hold and position inputs per player in the current second: their own limiter, apart from puzzle submits. */
  private readonly holdInputs = new Map<string, { start: number; count: number }>();
  /** The only door a sabotage handler gets into this room. */
  private readonly host: SabotageHost;

  constructor(readonly team: TeamInfo, private d: RoomDeps) {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const self = this;
    this.host = {
      get s() { return self.s; },
      online: () => this.s.members.filter((m) => this.online.has(m.key) && m.role !== null),
      isOnline: (key) => this.online.has(key),
      pos: (key) => this.positions.get(key),
      place: (key, at, now) => this.place(key, at, now),
      zone: () => this.s.zoneIdx + 1,
      rand: () => directorRand(this.s.director!),
      consoleOf: (m) => this.consoleOf(m),
      bump: (delta) => this.bump(delta),
      record: (kind, payload) => this.record(kind, payload),
      say: (category, avatar, now, vars) => this.say(category, avatar, now, undefined, vars),
      whisper: (key, category, avatar, now, vars) => this.whisper(key, category, avatar, now, vars),
      commit: (now) => this.commit(now),
      endEarly: (now) => this.endSabotage('early', this.gt(now), now),
    };
  }

  static restore(team: TeamInfo, d: RoomDeps, state: RoomState, snapshotTs: number): Room {
    const room = new Room(team, d);
    const now = d.clock.now();
    // Snapshots from before the sabotages have neither field.
    state.sabotage ??= null;
    state.fakeVictory ??= { count: 0, need: null, fireAt: null };
    state.records ??= [];
    room.s = state;
    // Downtime is not charged to the team: game time resumes exactly where the snapshot left it,
    // whatever the new process's clock reads.
    if (state.phase === 'PLAYING' && state.startedAt !== null) {
      const g = (state.pausedAt ?? snapshotTs) - state.startedAt - state.pausedTotal;
      state.startedAt = now - g;
      state.pausedTotal = 0;
      if (state.pausedAt !== null) state.pausedAt = now;
    }
    if (state.phase === 'COUNTDOWN') {
      state.phase = 'LOBBY';
      state.countdownEndsAt = null;
    }
    for (const m of state.members) {
      m.disconnectedAt = now;
      m.console = null;
    }
    // A sabotage resumes with its remaining game time if it can; otherwise it ends quietly, with no penalty and no line.
    state.fakeVictory.fireAt = null;
    if (state.sabotage && !(state.phase === 'PLAYING' && sabotageResumes(state.sabotage))) room.dropSabotage(room.gt(now), now);
    return room;
  }

  // ---------------------------------------------------------------- time and gauge

  /** Game time: ms of play since the start, pauses excluded. */
  gt(now = this.d.clock.now()): number {
    const s = this.s;
    if (s.startedAt === null) return 0;
    if (s.phase === 'ENDED') return s.endGt;
    return (s.pausedAt ?? now) - s.startedAt - s.pausedTotal;
  }

  get paused(): boolean {
    return this.s.pausedAt !== null;
  }

  private driftRate(g: number): number {
    const q = this.d.game.gauge;
    return q.driftBasePerMin * (1 + q.driftLateFactor * clamp01(g / Math.max(1, this.s.durationMs)));
  }

  /** Integrate drift up to `now`, skipping the frozen span. */
  private advance(now: number): void {
    const s = this.s;
    if (s.phase !== 'PLAYING' || s.pausedAt !== null) return;
    const g = this.gt(now);
    if (g <= s.driftAt) return;
    const from = Math.max(s.driftAt, Math.min(g, s.freezeUntil));
    if (g > from) s.instability = Math.min(100, s.instability + (this.driftRate((from + g) / 2) * (g - from)) / 60000);
    s.driftAt = g;
  }

  private bump(delta: number): void {
    this.s.instability = Math.min(100, Math.max(0, this.s.instability + delta));
  }

  clockPayload(now = this.d.clock.now()) {
    const s = this.s;
    const g = this.gt(now);
    const frozen = s.freezeUntil > g;
    const running = s.phase === 'PLAYING' && s.pausedAt === null && !frozen;
    return {
      serverNow: Math.round(now),
      endsAt: Math.round(now + Math.max(0, s.durationMs - g)),
      paused: s.pausedAt !== null,
      instability: Math.round(s.instability * 100) / 100,
      driftPerMin: running ? Math.round(this.driftRate(g) * 10000) / 10000 : 0,
      freezeUntil: frozen ? Math.round(now + s.freezeUntil - g) : 0,
    };
  }

  syncClock(): void {
    if (this.s.phase === 'PLAYING') this.d.send(null, 'clock:sync', this.clockPayload());
  }

  // ---------------------------------------------------------------- commit / end

  private commit(now: number): void {
    const s = this.s;
    s.rev++;
    if (s.phase === 'PLAYING' && s.pausedAt === null) {
      const g = this.gt(now);
      if (s.instability >= this.d.game.gauge.nearMeltdown && s.instability < 100 && g - s.murphy.nearSaidAt >= 300000) {
        s.murphy.nearSaidAt = g;
        this.say('near_meltdown', 'angry', now);
        this.d.send(null, 'alarm', { kind: 'core_critical', by: null, ts: Math.round(now) });
        this.d.screen('near_meltdown');
      }
      if (s.instability >= 100) this.end('MELTDOWN_GAUGE', now);
      else if (g >= s.durationMs) this.end('MELTDOWN_TIMER', now);
    }
    if (s.phase === 'PLAYING' || s.phase === 'ENDED') this.d.send(null, 'clock:sync', this.clockPayload(now));
    for (const m of s.members) if (this.online.has(m.key)) this.d.send(m.key, 'room:view', this.viewFor(m));
  }

  private end(ending: Ending, now: number): void {
    const s = this.s;
    const g = this.gt(now);
    // The game is over: whatever sabotage is running stops, with no penalty and no line.
    this.dropSabotage(g, now);
    s.endGt = g;
    s.phase = 'ENDED';
    s.ending = ending;
    // A team that has played its game is done: it stays closed until an operator reopens it.
    this.d.closed.set(true);
    s.pendingHints = [];
    s.scram.windowEndsAt = null;
    if (s.director) s.director.active = null;
    if (ending === 'WIN') {
      s.winRemainingMs = Math.max(0, s.durationMs - g);
      this.d.send(null, 'victory:begin', { timeRemainingMs: Math.round(s.winRemainingMs), instability: Math.round(s.instability * 100) / 100 });
      this.say('victory', 'glitch', now);
      this.d.screen('win');
    } else {
      this.d.send(null, 'meltdown:begin', { cause: ending });
      this.say('defeat', 'talk', now);
      if (ending !== 'ADMIN_ABORT') this.d.screen('meltdown');
    }
    this.record('game_end', {
      ending,
      instability: Math.round(s.instability * 100) / 100,
      timeRemainingMs: Math.round(Math.max(0, s.durationMs - g)),
      zoneIndex: s.zoneIdx,
      ...s.stats,
      director: s.director ? { budgetLeft: s.director.budget, events: s.director.history.length, deferrals: s.director.deferrals } : null,
    });
  }

  private record(kind: string, payload: Record<string, unknown> = {}): void {
    this.d.record(kind, { gt: Math.round(this.gt()), ...payload });
  }

  /** Draws the next line of a category and fills its placeholders. `vars` override the defaults ({time} is the clock; sabotage lines pass seconds). */
  private mkLine(category: MurphyCategory, avatar: AvatarState, now: number, reveal?: 'fake_alarm' | 'bad_advice', vars?: LineContext): MurphyLine {
    const s = this.s;
    const { entry } = pickLine(this.d.dialogue(), s.murphy.bags, this.team.seed, category, reveal ? `reveal_${reveal}` : undefined);
    const left = Math.max(0, s.durationMs - this.gt(now));
    const time = `${Math.floor(left / 3600000)}:${String(Math.floor(left / 60000) % 60).padStart(2, '0')}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`;
    return {
      id: entry.id,
      category,
      text: substitute(entry.text, { team: this.team.name, time, ...this.ctx, ...vars }),
      avatarState: avatar,
      typeSpeedHint: avatar === 'angry' ? 45 : avatar === 'glitch' ? 20 : 30,
      ts: Math.round(now),
      ...(reveal ? { reveal } : {}),
    };
  }

  private say(category: MurphyCategory, avatar: AvatarState, now: number, reveal?: 'fake_alarm' | 'bad_advice', vars?: LineContext): void {
    const s = this.s;
    const line = this.mkLine(category, avatar, now, reveal, vars);
    s.murphy.recent = [...s.murphy.recent, line].slice(-this.d.game.murphyRecent);
    this.d.send(null, 'murphy:say', line);
    this.record('murphy', { id: line.id, category, reveal: reveal ?? null });
  }

  /**
   * MURPHY to one player only: a socket-targeted event. It is never kept in `murphy.recent`, which every
   * player's view carries, so nobody else can ever read it. Returns the text.
   */
  private whisper(key: string, category: MurphyCategory, avatar: AvatarState, now: number, vars?: LineContext): string {
    const line = this.mkLine(category, avatar, now, undefined, vars);
    this.d.send(key, 'murphy:whisper', line);
    this.record('murphy', { id: line.id, category, reveal: null, private: true });
    return line.text;
  }

  // ---------------------------------------------------------------- members and lobby

  member(key: string): MemberState | undefined {
    return this.s.members.find((m) => m.key === key);
  }

  private consoleOf(m: MemberState): Role | null {
    return m.console ?? m.role;
  }

  private get inLobby(): boolean {
    return this.s.phase === 'LOBBY' || this.s.phase === 'COUNTDOWN';
  }

  private get closed(): boolean {
    return this.d.closed.is();
  }

  /** Called by POST /api/login. Rotates the session id, which takes over any connected session of that username. */
  login(username: string): { ok: true; sid: string; username: string } | { ok: false; error: string } {
    const s = this.s;
    const now = this.d.clock.now();
    const key = username.toLowerCase();
    let m = this.member(key);
    if (m) {
      if (this.online.delete(key)) {
        this.d.kick(key, 'logged_in_elsewhere');
        m.disconnectedAt = now;
        m.console = null;
      }
    } else {
      if (s.phase === 'ENDED') return { ok: false, error: 'game_over' };
      if (s.members.length >= this.d.cfg.maxTeamSize) return { ok: false, error: 'team_full' };
      m = { username, key, sid: '', role: null, ready: false, console: null, lastSwitchAt: NEVER, disconnectedAt: now, appearance: { skin: 0, hat: 0 } };
      s.members.push(m);
      this.record('member_join', { username });
    }
    m.sid = crypto.randomBytes(12).toString('hex');
    if (this.inLobby) this.lobbyChanged(now);
    this.commit(now);
    return { ok: true, sid: m.sid, username: m.username };
  }

  connect(key: string): void {
    const m = this.member(key);
    if (!m) return;
    const now = this.d.clock.now();
    this.online.add(key);
    m.disconnectedAt = null;
    if (this.s.sabotage) sabotageConnected(this.host, this.s.sabotage, m);
    if (this.inLobby) this.lobbyChanged(now);
    this.commit(now);
  }

  disconnect(key: string): void {
    const m = this.member(key);
    if (!this.online.delete(key) || !m) return;
    const now = this.d.clock.now();
    m.disconnectedAt = now;
    m.console = null;
    // The position is kept: coming back does not let a player appear anywhere (on a plate, in a corner).
    this.holdInputs.delete(key);
    if (this.s.phase === 'PLAYING') {
      this.s.telemetry.disconnects++;
      this.record('disconnect', { username: m.username });
      // A player who drops out stops holding and is no longer needed by a hold.
      if (this.s.sabotage && this.s.pausedAt === null) {
        this.advance(now);
        sabotageDisconnected(this.host, this.s.sabotage, m, this.gt(now), now);
      }
    }
    const p = this.presence.get(key);
    if (p) p.offline = true;
    if (this.inLobby) this.lobbyChanged(now);
    this.commit(now);
  }

  removeMember(key: string, reason: string): boolean {
    const m = this.member(key);
    if (!m) return false;
    const now = this.d.clock.now();
    this.d.kick(key, reason);
    this.online.delete(key);
    this.s.members = this.s.members.filter((x) => x !== m);
    this.record('member_removed', { username: m.username, reason });
    if (this.inLobby) this.lobbyChanged(now);
    this.commit(now);
    return true;
  }

  /** Any lobby change cancels a running countdown; it restarts only if the start rule still holds. */
  private lobbyChanged(now: number): void {
    const s = this.s;
    if (s.phase === 'COUNTDOWN') {
      s.phase = 'LOBBY';
      s.countdownEndsAt = null;
      this.d.send(null, 'lobby:countdown', { endsAt: null });
    }
    const present = s.members.filter((m) => this.online.has(m.key));
    const go =
      this.d.settings().lobbyOpen &&
      !this.closed &&
      this.d.pack() !== null &&
      present.length >= this.d.cfg.minTeamSize &&
      present.every((m) => m.role !== null && m.ready);
    if (go) {
      s.phase = 'COUNTDOWN';
      s.countdownEndsAt = now + this.d.game.countdownMs;
      this.d.send(null, 'lobby:countdown', { endsAt: Math.round(s.countdownEndsAt) });
    }
  }

  /** The admin gate or the pack changed. */
  reevaluate(): void {
    if (!this.inLobby) return;
    const now = this.d.clock.now();
    this.lobbyChanged(now);
    this.commit(now);
  }

  private start(now: number): boolean {
    const lp = this.d.pack();
    if (!lp) return false;
    const set = this.d.settings();
    const members = this.s.members;
    const s = (this.s = { ...freshState(), rev: this.s.rev, members, teamPaused: this.s.teamPaused });
    s.phase = 'PLAYING';
    s.startedAt = now;
    s.durationMs = set.timerMinutes * 60000;
    s.pausedAt = set.globalPaused || s.teamPaused ? now : null;
    s.instability = this.d.game.gauge.start;
    for (const a of ABILITY_IDS) s.abilities[a] = { usesLeft: set.abilities[a].uses, cooldownUntil: 0 };
    s.director = newDirectorState(this.team.seed);
    for (const m of members) {
      m.console = null;
      m.lastSwitchAt = NEVER;
    }
    this.record('game_start', { members: members.map((m) => ({ username: m.username, role: m.role })), durationMs: s.durationMs });
    this.openZone(0, 0);
    return true;
  }

  private parProgress(g: number): number {
    return this.s.telemetry.parSolvedMs / Math.max(1, g);
  }

  /** Mercy downshift applies only to puzzles that have not been opened yet. */
  private pickVariant(g: number): Variant {
    const behind = g > DIRECTOR.parGraceMs && this.parProgress(g) < DIRECTOR.farBehindRatio;
    return this.d.settings().adaptiveDifficulty && behind ? 'easy' : 'normal';
  }

  private openPuzzle(slotId: string, g: number): void {
    this.s.puzzles[slotId] = {
      status: 'open', variant: this.pickVariant(g), solvedSteps: 0, wrongTimes: [], streak: 0, lastWrongAt: NEVER,
      lockedUntil: 0, lockouts: 0, hints: [], openedAt: g, solvedAt: null,
    };
  }

  private openZone(idx: number, g: number): void {
    const zone = this.d.pack()!.zones[idx];
    for (const slot of zone.puzzles) this.openPuzzle(slot.slotId, g);
  }

  // ---------------------------------------------------------------- inbound events

  handle(key: string, event: PlayC2SEvent, data: any): Ack {
    const m = this.member(key);
    if (!m) return err('not_a_member');
    const now = this.d.clock.now();
    if (event === 'ping') return { ok: true, serverNow: Math.round(now) };
    this.advance(now);
    const g = this.gt(now);
    this.ctx.username = m.username;
    this.ctx.role = this.consoleOf(m) ?? '';
    switch (event) {
      case 'lobby:claimRole':
        return this.claimRole(m, data.role, now);
      case 'lobby:releaseRole':
        if (!this.inLobby) return err('not_in_lobby');
        m.role = null;
        m.ready = false;
        this.lobbyChanged(now);
        this.commit(now);
        return OK;
      case 'lobby:ready':
        if (!this.inLobby) return err('not_in_lobby');
        if (data.ready && this.closed) return err('room_closed');
        if (data.ready && m.role === null) return err('role_required');
        m.ready = data.ready;
        this.lobbyChanged(now);
        this.commit(now);
        return OK;
      case 'lobby:setAppearance': {
        if (!this.inLobby) return err('not_in_lobby');
        if (
          typeof data?.skin !== 'number' ||
          typeof data?.hat !== 'number' ||
          !Number.isInteger(data.skin) ||
          !Number.isInteger(data.hat) ||
          data.skin < 0 ||
          data.skin > 7 ||
          data.hat < 0 ||
          data.hat > 7
        ) {
          return err('bad_appearance');
        }
        m.appearance = { skin: data.skin, hat: data.hat };
        this.commit(now);
        return OK;
      }
      case 'presence:update': {
        this.updatePresence(key, data);
        return OK;
      }
      case 'aux:open':
        return this.auxOpen(m, data.role, g, now);
      case 'sabotage:typed':
      case 'sabotage:press':
      case 'sabotage:pos':
      case 'hold:start':
      case 'hold:end':
        return this.sabotageInput(m, event, data, g, now);
      case 'puzzle:submit':
        return this.submit(m, data, g, now);
      case 'hint:request':
        return this.hintRequest(m, data.puzzleId, g, now);
      case 'ability:use':
        return this.abilityUse(m, data.ability, g, now);
      case 'scram:insertKey':
        return this.insertKey(m, data.key, g, now);
      case 'scram:turn':
        return this.turn(m, g, now);
    }
  }

  private claimRole(m: MemberState, role: Role, now: number): Ack {
    const s = this.s;
    if (s.phase === 'ENDED') return err('game_over');
    if (s.phase === 'PLAYING' && m.role !== null) return err('role_fixed_in_game');
    if (s.members.some((x) => x !== m && x.role === role)) return err('role_taken');
    m.role = role;
    m.console = null;
    // Whoever was on that role's Aux Console goes back to their own.
    for (const x of s.members) if (x.console === role) x.console = null;
    if (this.inLobby) {
      m.ready = false;
      this.lobbyChanged(now);
    }
    this.commit(now);
    return OK;
  }

  /** Error code when a gameplay action is not allowed right now, else null. */
  private blocked(m: MemberState): string | null {
    const s = this.s;
    if (s.phase !== 'PLAYING') return 'not_playing';
    if (s.pausedAt !== null) return 'paused';
    const con = this.consoleOf(m);
    if (con === null) return 'no_console';
    const a = s.director?.active;
    if (a?.type === 'locked_console' && a.targetRole === con) return 'console_locked';
    if (this.humiliated(m)) return 'console_locked';
    return s.sabotage ? sabotageBlocks(s.sabotage, m) : null;
  }

  /** The Humiliation Lock follows the player, not the console: switching consoles does not get them out of it. */
  private humiliated(m: MemberState): boolean {
    const run = this.s.sabotage;
    return run?.id === 'humiliationLock' && run.target === m.key;
  }

  private auxOpen(m: MemberState, role: Role | null, g: number, now: number): Ack {
    const s = this.s;
    if (s.phase !== 'PLAYING') return err('not_playing');
    if (s.pausedAt !== null) return err('paused');
    // During a Console Shuffle everyone sits where MURPHY put them.
    if (s.sabotage?.id === 'consoleShuffle') return err('console_shuffled');
    const held = s.sabotage ? sabotageBlocks(s.sabotage, m) : null;
    if (held) return err(held);
    if (role === m.role) role = null;
    if (role === m.console) return OK;
    if (role !== null) {
      if (s.members.some((x) => x.role === role)) return err('role_claimed');
      if (s.members.some((x) => x !== m && x.console === role)) return err('console_occupied');
    }
    if (g - m.lastSwitchAt < this.d.settings().auxSwitchSeconds * 1000) return err('cooldown');
    m.console = role;
    m.lastSwitchAt = g;
    this.commit(now);
    return OK;
  }

  private rateLimited(m: MemberState, now: number): boolean {
    if (now - (this.lastSubmit.get(m.key) ?? NEVER) < this.d.game.submit.perPlayerMs) return true;
    this.lastSubmit.set(m.key, now);
    return false;
  }

  private submit(m: MemberState, data: { puzzleId: string; stepId?: string; answer: string }, g: number, now: number): Ack {
    const s = this.s;
    const q = this.d.game;
    const result = (ok: boolean, stepId: string | null, penalty: number, lockedUntil: number, error?: string): Ack => {
      this.d.send(m.key, 'puzzle:result', {
        puzzleId: data.puzzleId, stepId, ok, penalty: Math.round(penalty * 100) / 100,
        lockedUntil: lockedUntil > g ? Math.round(now + lockedUntil - g) : 0, ...(error ? { error } : {}),
      });
      return error ? err(error) : OK;
    };
    const why = this.blocked(m);
    if (why) return result(false, null, 0, 0, why);
    const p = s.puzzles[data.puzzleId];
    const ref = this.d.pack()!.slots.get(data.puzzleId);
    if (!p || !ref || p.status !== 'open') return result(false, null, 0, 0, 'not_open');
    if (p.lockedUntil > g) return result(false, null, 0, p.lockedUntil, 'locked_out');
    if (this.rateLimited(m, now)) return result(false, null, 0, 0, 'rate_limited');
    const inst = ref.slot.variants[p.variant];
    const step = inst.answer.steps[p.solvedSteps];
    if (data.stepId !== undefined && data.stepId !== step.stepId) return result(false, step.stepId, 0, 0, 'wrong_step');
    this.ctx.puzzle = title(ref.slot);
    const salt = this.d.pack()!.pack.salt;
    const normalized = normalizeAnswer(step.normalizer, data.answer);
    const hash = hashAnswer(salt, inst.instanceId, step.stepId, normalized);
    if (step.hashes.includes(hash)) {
      p.solvedSteps++;
      p.streak = 0;
      this.record('submit_ok', { puzzleId: data.puzzleId, stepId: step.stepId, by: m.username });
      if (p.solvedSteps >= inst.answer.steps.length) this.solved(data.puzzleId, m, g);
      this.fakeVictoryAfterCorrect(g);
      const r = result(true, step.stepId, 0, 0);
      this.commit(now);
      return r;
    }
    // Only a wrong answer can be the decoy: the generator never lets the decoy be an accepted answer.
    const decoy = q.honeypot.enabled ? inst.answer.decoy : undefined;
    const honeypot = decoy !== undefined && normalized === normalizeAnswer(step.normalizer, decoy);
    p.streak = g - p.lastWrongAt <= q.gauge.wrongStreakWindowMs ? p.streak + 1 : 1;
    p.lastWrongAt = g;
    let penalty = Math.min(q.gauge.wrongCap, q.gauge.wrongBase * q.gauge.wrongEscalation ** (p.streak - 1));
    if (ref.isMeta) penalty *= q.gauge.metaWrongMult;
    if (s.director?.active?.type === 'panic_mode') penalty *= q.gauge.panicWrongMult;
    if (honeypot && q.honeypot.onHit === 'flag+penalty') penalty += q.honeypot.penalty;
    this.bump(penalty);
    p.wrongTimes = [...p.wrongTimes.filter((t) => g - t < q.submit.lockoutWindowMs), g];
    if (p.wrongTimes.length >= q.submit.lockoutWrongs) {
      p.lockedUntil = g + Math.min(q.submit.lockoutCapMs, q.submit.lockoutBaseMs * 2 ** p.lockouts);
      p.lockouts++;
      p.wrongTimes = [];
    }
    s.telemetry.wrongTimes = [...s.telemetry.wrongTimes.filter((t) => g - t < 180000), g];
    s.telemetry.lastMistakeAt = g;
    s.stats.wrongs++;
    this.record('submit_wrong', { puzzleId: data.puzzleId, stepId: step.stepId, by: m.username, penalty, lockedOut: p.lockedUntil > g });
    // The audit entry: the events row carries the team and the time; the team's own Black Box leaves it out.
    if (honeypot) this.record('honeypot_hit', { puzzleId: data.puzzleId, stepId: step.stepId, role: this.consoleOf(m), by: m.username });
    const dir = s.director!;
    if ((honeypot && q.honeypot.onHit === 'flag+murphy') || (g - s.murphy.lastPostMistakeAt >= 120000 && !dir.active && !dir.next?.said)) {
      s.murphy.lastPostMistakeAt = g;
      this.say('post_mistake', 'talk', now);
    }
    result(false, step.stepId, penalty, p.lockedUntil);
    this.commit(now);
    return OK;
  }

  private solved(slotId: string, m: MemberState, g: number): void {
    const s = this.s;
    const lp = this.d.pack()!;
    const q = this.d.game.gauge;
    const ref = lp.slots.get(slotId)!;
    const p = s.puzzles[slotId];
    const inst = ref.slot.variants[p.variant];
    p.status = 'solved';
    p.solvedAt = g;
    s.inventory.push({ kind: ref.isMeta ? 'key' : 'fragment', role: inst.fragment.role, zoneId: ref.zone.id, puzzleId: slotId, text: inst.fragment.text });
    if (ref.slot.record) s.records.push({ puzzleId: slotId, role: this.consoleOf(m)! });
    s.stats.solved++;
    s.stats.lastSolveGt = g;
    s.telemetry.lastSolveAt = g;
    s.telemetry.parSolvedMs += ref.slot.parSeconds * 1000;
    s.pendingHints = s.pendingHints.filter((h) => h.puzzleId !== slotId);
    this.bump(-(ref.isMeta ? q.reliefMeta : q.reliefPuzzle));
    this.d.send(null, 'puzzle:solved', { puzzleId: slotId, title: title(ref.slot), concept: ref.slot.concept, by: m.username, isMeta: ref.isMeta });
    this.record('puzzle_solved', { puzzleId: slotId, title: title(ref.slot), concept: ref.slot.concept, by: m.username, isMeta: ref.isMeta, variant: p.variant });
    this.d.screen('solve');
    if (!ref.isMeta) {
      if (ref.zone.puzzles.every((x) => s.puzzles[x.slotId]?.status === 'solved')) this.openPuzzle(ref.zone.meta.slotId, g);
      return;
    }
    this.bump(-q.reliefZone);
    s.zoneIdx++;
    const final = s.zoneIdx >= lp.zones.length;
    this.d.send(null, 'zone:complete', { zoneId: ref.zone.id, zoneIndex: ref.zoneIdx, name: ref.zone.name, keyOwnerRole: ref.zone.keyOwnerRole, final });
    this.record('zone_complete', { zoneId: ref.zone.id, zoneIndex: ref.zoneIdx });
    this.d.screen('zone_clear');
    if (!final) this.openZone(s.zoneIdx, g);
  }

  private hintRequest(m: MemberState, puzzleId: string, g: number, now: number): Ack {
    const s = this.s;
    const q = this.d.game;
    const why = this.blocked(m);
    if (why) return err(why);
    const p = s.puzzles[puzzleId];
    if (!p || p.status !== 'open') return err('not_open');
    if (s.pendingHints.some((h) => h.puzzleId === puzzleId)) return err('hint_pending');
    const tier = p.hints.length;
    if (tier >= 3) return err('no_hints_left');
    const budget = this.d.hints.state();
    if (budget.used >= budget.limit) return err('no_team_hints');
    if (g < s.hintCooldownUntil) return err('cooldown');
    // Spent in the database by one conditional update: a request that loses the race for the last hint gets nothing.
    if (!this.d.hints.take()) return err('no_team_hints');
    s.hintCooldownUntil = g + q.hint.cooldownMs;
    s.pendingHints.push({ puzzleId, tier, at: g + q.hint.delayMs, by: m.username });
    this.bump(q.gauge.hintCosts[tier]);
    s.stats.hints++;
    this.record('hint_request', { puzzleId, tier, by: m.username, cost: q.gauge.hintCosts[tier] });
    this.commit(now);
    return OK;
  }

  private deliverHint(h: RoomState['pendingHints'][number], g: number): void {
    const s = this.s;
    const p = s.puzzles[h.puzzleId];
    const ref = this.d.pack()!.slots.get(h.puzzleId);
    if (!p || !ref) return;
    const inst = ref.slot.variants[p.variant];
    const bad = s.director!.badHintArmed;
    if (bad) {
      directorBadHintUsed(s.director!, g);
      s.stats.badHints++;
    }
    p.hints.push({ tier: h.tier, text: bad ? inst.misleadingHint : inst.hints[h.tier], bad, revealed: false });
    this.record('hint_delivered', { puzzleId: h.puzzleId, tier: h.tier, bad });
    this.d.send(null, 'system:notice', { code: 'hint_ready', level: 'info', message: `MOTHER has advice for ${title(ref.slot)}.` });
  }

  private abilityUse(m: MemberState, ability: AbilityId, g: number, now: number): Ack {
    const s = this.s;
    const set = this.d.settings();
    const st = s.abilities[ability];
    const reply = (error: string | null, extra: Record<string, unknown> = {}): Ack => {
      this.d.send(m.key, 'ability:result', {
        ability, ok: !error, ...(error ? { error } : {}), usesLeft: st.usesLeft,
        cooldownUntil: st.cooldownUntil > g ? Math.round(now + st.cooldownUntil - g) : 0, ...extra,
      });
      return error ? err(error) : OK;
    };
    if (s.phase !== 'PLAYING') return reply('not_playing');
    if (s.pausedAt !== null) return reply('paused');
    const held = s.sabotage ? sabotageBlocks(s.sabotage, m) : null;
    if (held) return reply(held);
    const role = ABILITY_ROLE[ability];
    if (this.consoleOf(m) !== role) return reply('wrong_console');
    if (st.usesLeft <= 0) return reply('no_uses');
    if (g < st.cooldownUntil) return reply('cooldown');
    const dir = s.director!;
    const extra: Record<string, unknown> = {};
    const cancel = (types: DirectorEventType[], reason: 'repaired' | 'overridden'): boolean => {
      if (!dir.active || !types.includes(dir.active.type)) return false;
      extra.cancelled = dir.active.type;
      this.applyDecision(directorCancel(dir, g, reason)!, g, now);
      return true;
    };
    if (ability === 'hold_the_line') {
      s.freezeUntil = g + set.abilities.hold_the_line.durationSeconds * 1000;
    } else if (ability === 'forecast') {
      extra.forecast = directorForecast(dir, g, set.abilities.forecast.horizonSeconds * 1000);
    } else if (ability === 'field_repair') {
      if (!cancel(CANCELLABLE, 'repaired')) this.bump(-set.abilities.field_repair.relief);
    } else {
      if (!cancel(LOCKS, 'overridden')) return reply('nothing_locked');
      this.bump(set.abilities.override.alarmPenalty);
      this.d.send(null, 'alarm', { kind: 'override', by: m.username, ts: Math.round(now) });
    }
    const aux = m.role !== role;
    st.usesLeft--;
    st.cooldownUntil = g + set.abilities[ability].cooldownSeconds * 1000 * (aux ? set.auxAbilityCooldownMult : 1);
    this.record('ability', { ability, by: m.username, aux, cancelled: extra.cancelled ?? null });
    this.d.send(null, 'system:notice', { code: 'ability_used', level: 'info', message: `${m.username} used ${ability.replace(/_/g, ' ')}.` });
    const r = reply(null, extra);
    this.commit(now);
    return r;
  }

  private get scramReady(): boolean {
    const lp = this.d.pack();
    return this.s.phase === 'PLAYING' && lp !== null && this.s.zoneIdx >= lp.zones.length;
  }

  private requiredKeys(): Role[] {
    const h = this.d.pack()?.pack.final.keyHashesByRole ?? {};
    return ROLES.filter((r) => h[r] !== undefined);
  }

  private insertKey(m: MemberState, key: string, g: number, now: number): Ack {
    const s = this.s;
    const why = this.blocked(m);
    if (why) return err(why);
    if (!this.scramReady) return err('scram_not_ready');
    const role = this.consoleOf(m)!;
    const pack = this.d.pack()!.pack;
    const expected = pack.final.keyHashesByRole[role];
    if (!expected) return err('no_key_for_role');
    if (s.scram.inserted.includes(role)) return OK;
    if (this.rateLimited(m, now)) return err('rate_limited');
    if (hashKey(pack.salt, role, key) !== expected) {
      this.bump(this.d.game.gauge.wrongKeyPenalty);
      s.scram.turns = {};
      s.scram.windowEndsAt = null;
      s.stats.wrongs++;
      s.telemetry.lastMistakeAt = g;
      this.record('scram_wrong_key', { role, by: m.username });
      this.commit(now);
      return err('wrong_key');
    }
    s.scram.inserted.push(role);
    this.record('scram_key', { role, by: m.username });
    this.commit(now);
    return OK;
  }

  private scramMiss(now: number): void {
    const s = this.s;
    s.scram.turns = {};
    s.scram.windowEndsAt = null;
    this.bump(this.d.game.gauge.scramMissPenalty);
    this.record('scram_miss');
    this.d.send(null, 'system:notice', { code: 'scram_missed', level: 'warn', message: 'SCRAM window missed. All four keys must turn together.' });
    this.commit(now);
  }

  private turn(m: MemberState, g: number, now: number): Ack {
    const s = this.s;
    const why = this.blocked(m);
    if (why) return err(why);
    if (!this.scramReady) return err('scram_not_ready');
    if (this.requiredKeys().some((r) => !s.scram.inserted.includes(r))) return err('keys_missing');
    if (s.scram.windowEndsAt !== null && g > s.scram.windowEndsAt) {
      this.scramMiss(now);
      return err('window_missed');
    }
    const set = this.d.settings();
    if (s.scram.windowEndsAt === null) {
      const humans = s.members.filter((x) => this.online.has(x.key)).length;
      const base = this.d.pack()!.pack.final.scramWindowMs ?? set.scramWindowMs;
      s.scram.windowEndsAt = g + base + set.scramWindowPerMissingMs * Math.max(0, 4 - humans);
    }
    s.scram.turns[this.consoleOf(m)!] = g;
    this.record('scram_turn', { role: this.consoleOf(m), by: m.username });
    if (ROLES.every((r) => s.scram.turns[r] !== undefined)) this.end('WIN', now);
    this.commit(now);
    return OK;
  }

  // ---------------------------------------------------------------- tick and Director

  private directorInputs(g: number): DirectorInputs {
    const s = this.s;
    const t = s.telemetry;
    const set = this.d.settings();
    const oldest = t.samples[0];
    const span = oldest ? (g - oldest[0]) / 60000 : 0;
    return {
      instability: s.instability,
      slope: span > 0.5 ? (s.instability - oldest[1]) / span : 0,
      recentWrongs: t.wrongTimes.filter((x) => g - x < 180000).length,
      msSinceMistake: g - t.lastMistakeAt,
      stallMs: g - t.lastSolveAt,
      hintsUsed: s.stats.hints,
      disconnects: t.disconnects,
      parProgress: this.parProgress(g),
      elapsedMs: g,
      openPuzzles: Object.keys(s.puzzles).filter((id) => s.puzzles[id].status === 'open'),
      roles: [...ROLES],
      enabled: set.directorEnabled,
      intensity: set.directorIntensity,
      sabotage: this.sabotageGate(),
    };
  }

  private eventPayload(e: ActiveEvent, state: 'start' | 'end', g: number, now: number, reason?: string) {
    return {
      id: e.id, type: wireType(e.type), state, endsAt: Math.round(now + Math.max(0, e.endsAt - g)),
      targetRole: e.targetRole, targetPuzzleId: e.targetPuzzleId, magnitude: e.magnitude, ...(reason ? { reason } : {}),
    };
  }

  private applyDecision(dec: Decision, g: number, now: number): void {
    const s = this.s;
    if (dec.kind === 'say') {
      if (dec.reveal === 'bad_advice') for (const p of Object.values(s.puzzles)) for (const h of p.hints) if (h.bad) h.revealed = true;
      this.say(dec.category, dec.avatar, now, dec.reveal);
    } else if (dec.kind === 'telegraph') {
      if (!SILENT.includes(dec.eventType)) this.d.send(null, 'director:telegraph', { type: wireType(dec.eventType), inMs: Math.round(dec.inMs) });
    } else if (dec.kind === 'start') {
      const e = dec.event;
      if (e.type === 'aftershock') this.bump(e.magnitude);
      if (e.type === 'fake_alarm') this.d.send(null, 'alarm', { kind: 'core_critical', by: null, ts: Math.round(now) });
      // A sabotage that cannot start after all closes its Director event again without a word.
      if (isSabotageEvent(e.type) && !this.startSabotage(e, g, now)) return;
      if (!SILENT.includes(e.type)) this.d.send(null, 'director:event', this.eventPayload(e, 'start', g, now));
      this.record('director_event', { state: 'start', id: e.id, type: e.type, targetRole: e.targetRole, targetPuzzleId: e.targetPuzzleId, magnitude: e.magnitude, durationMs: e.endsAt - e.startedAt });
    } else {
      if (isSabotageEvent(dec.event.type)) this.finishSabotage(dec.reason === 'expired' ? 'expired' : dec.reason === 'cleared' ? 'early' : 'cancelled', now);
      if (!SILENT.includes(dec.event.type)) this.d.send(null, 'director:event', this.eventPayload(dec.event, 'end', g, now, dec.reason));
      if (dec.reason !== 'instant') this.record('director_event', { state: 'end', id: dec.event.id, type: dec.event.type, reason: dec.reason });
    }
  }

  // ---------------------------------------------------------------- sabotages (docs/SABOTAGE_SPEC.md)

  /** What the Director may deal this tick. The weights are worked out only when it asks (a room with no event due costs nothing). */
  private sabotageGate(): SabotageGate {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const room = this;
    let weight: SabotageGate['weight'] | null = null;
    return {
      get weight() {
        return (weight ??= room.sabotageWeights());
      },
      get slot() {
        return room.d.sabotage.slot();
      },
      hold: this.s.sabotage?.id === 'fakeVictory',
      jitterMs: SABOTAGE.jitterMs,
      retryMs: SABOTAGE.capRetryMs,
    };
  }

  private sabotageWeights(): SabotageGate['weight'] {
    const weight: SabotageGate['weight'] = {};
    if (this.closed || this.s.pausedAt !== null) return weight;
    for (const id of SABOTAGE_IDS) {
      // The fake victory is started by the room after a correct submit, never dealt.
      if (id === 'fakeVictory' || !this.d.sabotage.allowed(id)) continue;
      const w = sabotageWeight(id, this.host);
      if (w > 0) weight[SABOTAGE_EVENT[id]] = w;
    }
    return weight;
  }

  /** The Director has fired a sabotage event: let its handler take hold of the room. False if it cannot after all. */
  private startSabotage(e: ActiveEvent, g: number, now: number): boolean {
    const id = sabotageOfEvent(e.type)!;
    const run = sabotageStart(id, this.host, e, g, now);
    if (!run) {
      directorCancel(this.s.director!, g, 'cancelled');
      return false;
    }
    this.s.sabotage = run;
    this.d.sabotage.started();
    return true;
  }

  /** Run the handler's end and clear the run. Idempotent: the Director's end decision and an early end may both arrive. */
  private finishSabotage(outcome: SabotageOutcome, now: number): void {
    const run = this.s.sabotage;
    if (!run) return;
    this.s.sabotage = null;
    sabotageFinish(this.host, run, outcome, now);
  }

  /**
   * End the running sabotage now. `early`: the team beat it, or it ran its course. `cancelled`: no verdict, no
   * penalty, no line. `expired` is only for the fake victory's own deadline. A Director-run sabotage ends through the
   * Director's end decision (its deadline arrives there by itself); the fake victory, which the Director does not run, ends here.
   */
  private endSabotage(outcome: SabotageOutcome, g: number, now: number): void {
    const s = this.s;
    const run = s.sabotage;
    if (!run) return;
    const dir = s.director;
    if (dir?.active?.id === run.eventId) {
      this.applyDecision(directorCancel(dir, g, outcome === 'early' ? 'cleared' : 'cancelled')!, g, now);
    } else {
      this.finishSabotage(outcome, now);
      this.d.send(null, 'director:event', { id: run.eventId, type: SABOTAGE_EVENT[run.id], state: 'end', endsAt: Math.round(now), targetRole: null, targetPuzzleId: null, magnitude: 0, reason: endReason(outcome) });
    }
    this.commit(now);
  }

  /** Stop whatever sabotage is running, silently and without commit (game end, restore). The Director's event is closed too. */
  private dropSabotage(g: number, now: number): void {
    const s = this.s;
    const run = s.sabotage;
    if (!run) return;
    const dir = s.director;
    if (dir?.active?.id === run.eventId) directorCancel(dir, g, 'cancelled');
    this.finishSabotage('cancelled', now);
  }

  private sabotageInput(m: MemberState, event: PlayC2SEvent, data: unknown, g: number, now: number): Ack {
    const s = this.s;
    const run = s.sabotage;
    if (s.phase !== 'PLAYING' || !run) return err('no_sabotage');
    if (s.pausedAt !== null) return err('paused');
    if (event === 'sabotage:typed' && this.rateLimited(m, now)) return err('rate_limited');
    if (event === 'hold:start' || event === 'hold:end' || event === 'sabotage:pos') {
      if (this.inputLimited(m, now)) return err('rate_limited');
      // A position input is judged like presence: believed only if the player could have walked there.
      if (event !== 'hold:end' && !sabotagePinned(run, m)) {
        const p = data as { x: number; y: number };
        this.offerPos(m, p.x, p.y, now);
      }
      if (event === 'sabotage:pos') return OK;
    }
    // The position report above may have ended the sabotage (the last plate).
    const cur = s.sabotage;
    if (!cur) return err('no_sabotage');
    return sabotageInput(this.host, cur, m, event, data, g, now) ?? err('no_sabotage');
  }

  /** At most `hold.inputsPerSec` hold and position inputs per player and second. */
  private inputLimited(m: MemberState, now: number): boolean {
    const b = this.holdInputs.get(m.key);
    if (!b || now - b.start >= 1000) {
      this.holdInputs.set(m.key, { start: now, count: 1 });
      return false;
    }
    return ++b.count > SABOTAGE.hold.inputsPerSec;
  }

  /** A reported position. If the server believes it and a sabotage is running, its handler hears about it. */
  private offerPos(m: MemberState, x: number, y: number, now: number): void {
    // Never seen before: the player starts at their own console, where the client puts a new player. Anywhere else
    // has to be walked to, like every other report.
    if (!this.positions.get(m.key) && m.role) {
      const at = spawnSpot(m.role);
      this.positions.place(m.key, at.x, at.y, now);
    }
    if (!this.positions.offer(m.key, x, y, now)) return;
    const s = this.s;
    if (!s.sabotage || s.phase !== 'PLAYING' || s.pausedAt !== null) return;
    this.advance(now);
    sabotageMoved(this.host, s.sabotage, m, this.gt(now), now);
  }

  /** Put a player somewhere (a cell): believed by the server and shown to the team at once through presence. */
  private place(key: string, at: Spot, now: number): void {
    const m = this.member(key);
    if (!m) return;
    this.positions.place(key, at.x, at.y, now);
    const p = this.presence.get(key)?.cur;
    this.presence.set(key, { u: m.username, cur: { x: Math.round(at.x), y: Math.round(at.y), f: p?.f ?? 'r', a: 'idle', r: p?.r ?? 'shaft' }, sent: null });
  }

  /**
   * Fake Victory, step 1: count a correct submit. From Zone 3 on, the Nth one (N drawn per team) arms the fake a short
   * random moment ahead. It never fires on the submit that completes the last zone, and if anything else is going on it
   * waits for the next correct submit.
   */
  private fakeVictoryAfterCorrect(g: number): void {
    const s = this.s;
    const c = SABOTAGE.fakeVictory;
    const fv = s.fakeVictory;
    if (s.phase !== 'PLAYING' || s.zoneIdx < c.afterZonesComplete || this.scramReady || fv.fireAt !== null) return;
    const dir = s.director!;
    fv.need ??= c.afterCorrectMin + Math.floor(directorRand(dir) * (c.afterCorrectMax - c.afterCorrectMin + 1));
    fv.count++;
    if (fv.count < fv.need || !this.fakeVictoryCanStart()) return;
    fv.fireAt = g + c.delayMinMs + directorRand(dir) * (c.delayMaxMs - c.delayMinMs);
  }

  private fakeVictoryCanStart(): boolean {
    const s = this.s;
    const dir = s.director;
    return (
      s.phase === 'PLAYING' && s.pausedAt === null && dir !== null && this.d.settings().directorEnabled && !this.scramReady && !s.sabotage && !dir.active && dir.next?.said !== true &&
      s.zoneIdx >= SABOTAGE.fakeVictory.afterZonesComplete && this.host.online().length >= SABOTAGE.fakeVictory.minOnline &&
      this.d.sabotage.allowed('fakeVictory') && !this.closed && !this.d.sabotage.fakeVictory.done()
    );
  }

  /** Fake Victory, step 2 (every tick while armed): fire it, or let it go and wait for the next correct submit. */
  private fakeVictoryTick(g: number, now: number): boolean {
    const fv = this.s.fakeVictory;
    if (fv.fireAt === null || g < fv.fireAt) return false;
    if (this.fakeVictoryCanStart() && !this.d.sabotage.slot()) {
      fv.fireAt = g + SABOTAGE.capRetryMs; // the start cap is full this second
      return false;
    }
    fv.fireAt = null;
    if (!this.fakeVictoryCanStart()) return false;
    const dir = this.s.director!;
    const ev: ActiveEvent = { id: ++dir.eventSeq, type: 'fake_victory', startedAt: g, endsAt: g + SABOTAGE.fakeVictory.cinematicSec * 1000, targetRole: null, targetPuzzleId: null, magnitude: 0 };
    const run = sabotageStart('fakeVictory', this.host, ev, g, now);
    if (!run) return false;
    this.s.sabotage = run;
    this.d.sabotage.started();
    this.d.sabotage.fakeVictory.mark();
    this.d.send(null, 'director:event', this.eventPayload(ev, 'start', g, now));
    this.record('director_event', { state: 'start', id: ev.id, type: ev.type, targetRole: null, targetPuzzleId: null, magnitude: 0, durationMs: ev.endsAt - ev.startedAt });
    return true;
  }

  /** Admin: end the running sabotage (of one id, or any) with no penalty and no line. Returns whether one was running. */
  cancelSabotage(id?: SabotageId): boolean {
    const run = this.s.sabotage;
    if (!run || (id && run.id !== id) || this.s.phase !== 'PLAYING') return false;
    const now = this.d.clock.now();
    this.advance(now);
    this.endSabotage('cancelled', this.gt(now), now);
    return true;
  }

  /** For the admin status: the running sabotage and how long it has left. */
  sabotageStatus(now = this.d.clock.now()): { id: SabotageId; endsInMs: number } | null {
    const run = this.s.sabotage;
    return run && this.s.phase === 'PLAYING' ? { id: run.id, endsInMs: Math.max(0, Math.round(run.endsAt - this.gt(now))) } : null;
  }

  updatePresence(key: string, data: PresenceUpdate): void {
    const m = this.member(key);
    if (!m) return;
    // A player MURPHY holds in a cell stays where the server put them, whatever their client says.
    const run = this.s.phase === 'PLAYING' ? this.s.sabotage : null;
    if (run && sabotagePinned(run, m)) return;
    // A message carries only what changed since the client's last one, so it is laid over what the server has.
    const old = this.presence.get(key);
    const base = old && !old.offline ? old.cur : null;
    const cur = { x: data.x ?? base?.x, y: data.y ?? base?.y, f: data.f ?? base?.f, a: data.a ?? base?.a, r: data.r ?? base?.r };
    // A change with no full state under it (that one was lost): wait for the next heartbeat, which is full.
    if (cur.x === undefined || cur.y === undefined || cur.f === undefined || cur.a === undefined || cur.r === undefined) return;
    // Every report, the heartbeat too, is offered: one refused earlier may be believable now that more time has passed.
    if (cur.r !== 'lobby') this.offerPos(m, cur.x, cur.y, this.d.clock.now());
    // Nothing new (a heartbeat): nothing to tell the team.
    if (base && !presenceDiff('', base, cur as Pres)) return;
    this.presence.set(key, { u: m.username, cur: cur as Pres, sent: base ? old!.sent : null });
  }

  /** One batch per room tick at most: the players and fields that changed since the last one, everyone in full every `fullEveryMs`. */
  private tickPresence(now: number): void {
    if (now - this.lastPresenceBatchAt < PRESENCE.minBatchMs) return;
    const full = now - this.lastFullPresenceAt >= PRESENCE.fullEveryMs;
    const out: PlayerPresenceState[] = [];
    for (const [key, p] of this.presence) {
      if (p.offline) {
        out.push({ u: p.u, o: true });
        this.presence.delete(key);
        continue;
      }
      const e = full || !p.sent ? { u: p.u, ...p.cur } : presenceDiff(p.u, p.sent, p.cur);
      if (!e) continue;
      out.push(e);
      p.sent = p.cur;
    }
    if (full) this.lastFullPresenceAt = now;
    if (out.length > 0) {
      this.lastPresenceBatchAt = now;
      this.d.presence?.({ t: Math.round(now), p: out });
    }
  }

  tick(now: number): void {
    this.tickPresence(now);
    const s = this.s;
    if (this.inLobby) {
      const grace = this.d.game.lobbyGraceMs;
      const kept = s.members.filter((m) => this.online.has(m.key) || m.disconnectedAt === null || now - m.disconnectedAt < grace);
      let changed = kept.length !== s.members.length;
      if (changed) {
        s.members = kept;
        this.lobbyChanged(now);
      }
      if (s.phase === 'COUNTDOWN' && now >= s.countdownEndsAt!) changed = this.start(now) || changed;
      if (changed) this.commit(now);
      return;
    }
    if (s.phase !== 'PLAYING' || s.pausedAt !== null) return;
    this.advance(now);
    const g = this.gt(now);
    let changed = false;
    const due = s.pendingHints.filter((h) => h.at <= g);
    if (due.length) {
      s.pendingHints = s.pendingHints.filter((h) => h.at > g);
      for (const h of due) this.deliverHint(h, g);
      changed = true;
    }
    if (s.scram.windowEndsAt !== null && g > s.scram.windowEndsAt) return this.scramMiss(now);
    const t = s.telemetry;
    if (!t.samples.length || g - t.samples[t.samples.length - 1][0] >= 15000) {
      t.samples = [...t.samples.filter((x) => g - x[0] <= 300000), [g, s.instability]];
    }
    // A running sabotage checks its own deadlines first (a hold that filled up just before the Director's deadline wins).
    if (s.sabotage) sabotageTick(this.host, s.sabotage, g, now);
    for (const dec of directorTick(this.directorInputs(g), s.director!, g)) {
      this.applyDecision(dec, g, now);
      changed = true;
    }
    // The fake victory is the one sabotage the Director does not run: its own deadline and its start are checked here.
    if (s.sabotage?.id === 'fakeVictory' && g >= s.sabotage.endsAt) this.endSabotage('expired', g, now);
    if (this.fakeVictoryTick(g, now)) changed = true;
    const q = this.d.game.gauge;
    const nearDue = s.instability >= q.nearMeltdown && g - s.murphy.nearSaidAt >= 300000;
    if (changed || nearDue || s.instability >= 100 || g >= s.durationMs) this.commit(now);
  }

  // ---------------------------------------------------------------- admin

  forceStart(): Ack {
    if (!this.inLobby) return err('not_in_lobby');
    if (this.closed) return err('room_closed');
    const now = this.d.clock.now();
    if (!this.start(now)) return err('no_pack');
    this.commit(now);
    return OK;
  }

  reset(): Ack {
    const now = this.d.clock.now();
    const members = this.s.members.map((m) => ({ ...m, ready: false, console: null }));
    this.s = { ...freshState(), rev: this.s.rev, members };
    // A reset starts a new game, so the team gets its hint budget back. Hints the admin added stay.
    this.d.hints.reset();
    this.record('reset');
    this.d.send(null, 'system:notice', { code: 'reset', level: 'warn', message: 'The reactor was reset to the lobby.' });
    this.lobbyChanged(now);
    this.commit(now);
    return OK;
  }

  /** Admin: close or reopen the room. A running game goes on; a countdown in the lobby is cancelled when the room closes. */
  setClosed(closed: boolean): Ack {
    const now = this.d.clock.now();
    this.d.closed.set(closed);
    this.record(closed ? 'room_closed' : 'room_reopened');
    // A closed room gets no sabotage: the running one is stopped, with no penalty and no line.
    if (closed && this.s.sabotage && this.s.phase === 'PLAYING') this.endSabotage('cancelled', this.gt(now), now);
    if (this.inLobby) this.lobbyChanged(now);
    this.commit(now);
    return OK;
  }

  /** The admin added hints to the team's budget: tell the team and push the new count to every console. */
  hintsGranted(add: number): void {
    const now = this.d.clock.now();
    this.record('hints_granted', { add });
    this.d.send(null, 'system:notice', { code: 'hints_granted', level: 'info', message: `The operators gave your team ${add} more hint${add === 1 ? '' : 's'}.` });
    this.commit(now);
  }

  forceEnd(): Ack {
    if (this.s.phase !== 'PLAYING') return err('not_playing');
    const now = this.d.clock.now();
    this.advance(now);
    this.end('ADMIN_ABORT', now);
    this.commit(now);
    return OK;
  }

  /** Apply the team flag and the global setting. Timers are in game time, so nothing else needs shifting. */
  applyPause(teamPaused?: boolean): void {
    const s = this.s;
    if (teamPaused !== undefined) s.teamPaused = teamPaused;
    if (s.phase !== 'PLAYING') return;
    const now = this.d.clock.now();
    const want = s.teamPaused || this.d.settings().globalPaused;
    if (want === (s.pausedAt !== null)) return;
    if (want) {
      this.advance(now);
      s.pausedAt = now;
      // The clocks of most sabotages simply stop with the game. A shuffled team goes back to its own consoles, and the
      // world sabotages (corner, cell, plates, fire) are taken away: a pause is no time to keep people standing still.
      if (s.sabotage && sabotageEndsOnPause(s.sabotage)) this.endSabotage('cancelled', this.gt(now), now);
    } else {
      s.pausedTotal += now - s.pausedAt!;
      s.pausedAt = null;
    }
    this.record(want ? 'pause' : 'resume');
    this.d.send(null, 'system:notice', { code: want ? 'paused' : 'resumed', level: 'warn', message: want ? 'Game paused by the operators.' : 'Game resumed.' });
    this.commit(now);
  }

  addTime(minutes: number): Ack {
    const s = this.s;
    if (s.phase !== 'PLAYING') return err('not_playing');
    const now = this.d.clock.now();
    this.advance(now);
    s.durationMs = Math.max(0, s.durationMs + minutes * 60000);
    this.record('time_adjust', { minutes });
    this.d.send(null, 'system:notice', { code: 'time_adjusted', level: 'warn', message: `Clock adjusted by ${minutes} min.` });
    this.commit(now);
    return OK;
  }

  // ---------------------------------------------------------------- views

  private hidden(inst: Instance, role: Role): Set<string> {
    const frac = this.d.settings().auxHiddenFraction;
    const cacheKey = `${inst.instanceId}:${role}:${frac}`;
    let set = this.hiddenCache.get(cacheKey);
    if (!set) {
      const sup = inst.views[role].blocks.filter((b) => b.tier === 'supplemental').map((b) => b.id);
      const rank = new Map(sup.map((id) => [id, sha256Hex(`${this.team.seed}:${id}`)]));
      sup.sort((a, b) => (rank.get(a)! < rank.get(b)! ? -1 : 1));
      set = new Set(sup.slice(0, Math.round(sup.length * frac)));
      this.hiddenCache.set(cacheKey, set);
    }
    return set;
  }

  /** The single choke point for player-visible data. */
  viewFor(m: MemberState): PlayerView {
    const s = this.s;
    const now = this.d.clock.now();
    const g = this.gt(now);
    const set = this.d.settings();
    const lp = this.d.pack();
    const con = this.consoleOf(m);
    const isAux = con !== null && con !== m.role;
    const inGame = (s.phase === 'PLAYING' || s.phase === 'ENDED') && lp !== null;
    const wall = (t: number): number => (t > g ? Math.round(now + t - g) : 0);
    const budget = this.d.hints.state();
    const active = s.phase === 'PLAYING' ? (s.director?.active ?? null) : null;
    const run = s.phase === 'PLAYING' ? s.sabotage : null;
    const consoleLocked = (active?.type === 'locked_console' && active.targetRole === con) || (run?.id === 'humiliationLock' && run.target === m.key);

    const node = (slot: Slot, isMeta: boolean): PlayerView['zones'][number]['meta'] => {
      const p = s.puzzles[slot.slotId];
      if (!p) return { id: slot.slotId, isMeta, status: 'locked', title: null, lockedUntil: 0, steps: [], hintsTaken: 0 };
      return {
        id: slot.slotId, isMeta, status: p.status, title: title(slot), lockedUntil: wall(p.lockedUntil), hintsTaken: p.hints.length,
        steps: slot.variants[p.variant].answer.steps.map((st, i) => ({ id: st.stepId, prompt: st.prompt, format: st.normalizer.kind, solved: i < p.solvedSteps })),
      };
    };

    const blocks: PlayerView['blocks'] = [];
    if (s.phase === 'PLAYING' && lp && con && !consoleLocked) {
      for (const [slotId, p] of Object.entries(s.puzzles)) {
        if (p.status !== 'open') continue;
        const inst = lp.slots.get(slotId)!.slot.variants[p.variant];
        const flooded = active?.type === 'pipe_burst' && active.targetPuzzleId === slotId && con === 'OPERATOR';
        let list: Block[];
        if (flooded) {
          list = [{ id: `flood:${slotId}`, kind: 'text', title: 'FLOODED', tier: 'essential', data: { text: 'Console flooded. Readings unavailable.' } }];
        } else {
          const hide = isAux ? this.hidden(inst, con) : null;
          list = hide ? inst.views[con].blocks.filter((b) => !hide.has(b.id)) : inst.views[con].blocks;
        }
        // A console that has no readings for this puzzle does not see it, so it gets no decoy either.
        const decoy = this.d.game.honeypot.enabled && !flooded && inst.views[con].blocks.length > 0 ? inst.answer.decoy : undefined;
        blocks.push({ puzzleId: slotId, instanceId: inst.instanceId, flooded, blocks: list, ...(decoy ? { decoy } : {}) });
      }
    }

    // A record is shown on the console that solved its puzzle, or on every console while that one has nobody online.
    const manual: PlayerView['manual'] = [];
    if (inGame && s.records.length > 0) {
      const team = this.d.game.records.visibility === 'team';
      const manned = new Set(s.members.filter((x) => this.online.has(x.key)).map((x) => this.consoleOf(x)));
      for (const r of s.records) {
        const rec = lp.slots.get(r.puzzleId)!.slot.record!;
        if (team || r.role === con || !manned.has(r.role)) manual.push({ name: rec.name, value: rec.value });
      }
    }

    return {
      rev: s.rev,
      phase: s.phase,
      ending: s.ending,
      team: { key: this.team.key, name: this.team.name },
      you: { username: m.username, role: m.role, console: con, isAux, auxSwitchReadyAt: wall(m.lastSwitchAt + set.auxSwitchSeconds * 1000) },
      members: s.members.map((x) => ({
        username: x.username,
        role: x.role,
        console: this.consoleOf(x),
        online: this.online.has(x.key),
        ready: x.ready,
        appearance: x.appearance ?? { skin: 0, hat: 0 },
      })),
      lobby: {
        open: set.lobbyOpen,
        closed: this.closed,
        countdownEndsAt: s.countdownEndsAt === null ? null : Math.round(s.countdownEndsAt),
        minTeamSize: this.d.cfg.minTeamSize,
        maxTeamSize: this.d.cfg.maxTeamSize,
      },
      clock: s.startedAt === null ? null : this.clockPayload(now),
      zones: inGame
        ? lp.zones.map((z, i) => ({
            id: z.id, name: z.name, keyOwnerRole: z.keyOwnerRole,
            status: i < s.zoneIdx ? ('solved' as const) : i === s.zoneIdx ? ('open' as const) : ('locked' as const),
            puzzles: z.puzzles.map((slot) => node(slot, false)),
            meta: node(z.meta, true),
          }))
        : [],
      consoleLocked,
      blocks,
      inventory: s.inventory.filter((i) => i.role === con).map(({ kind, zoneId, puzzleId, text }) => ({ kind, zoneId, puzzleId, text })),
      manual,
      abilities: ABILITY_IDS.map((id) => ({
        id, role: ABILITY_ROLE[id], usesLeft: s.abilities[id].usesLeft, cooldownUntil: wall(s.abilities[id].cooldownUntil),
        usable: s.phase === 'PLAYING' && con === ABILITY_ROLE[id] && s.abilities[id].usesLeft > 0 && s.abilities[id].cooldownUntil <= g,
      })),
      effects: [
        ...(active && !SILENT.includes(active.type)
          ? [{ id: active.id, type: wireType(active.type), endsAt: wall(active.endsAt), targetRole: active.targetRole, targetPuzzleId: active.targetPuzzleId }]
          : []),
        ...(run?.id === 'fakeVictory' ? [{ id: run.eventId, type: 'fake_victory' as const, endsAt: wall(run.endsAt), targetRole: null, targetPuzzleId: null }] : []),
      ],
      // What a sabotage wants from THIS player. Nothing about another player's lock or lie is ever in a view.
      sabotage: {
        lock: run?.id === 'humiliationLock' && run.target === m.key
          ? { sentence: run.sentence, done: run.done, repeats: SABOTAGE.humiliationLock.repeats, endsAt: wall(run.endsAt) }
          : null,
        lie: run?.id === 'privateLies' && run.target === m.key ? { id: run.eventId, button: run.button, text: run.text, endsAt: wall(run.endsAt) } : null,
        // Plate Order: only the reader's own view carries the order; the team-wide `plates` never does.
        order: run?.id === 'plateOrder' && run.reader === m.key ? [...run.sequence] : null,
        ...sabotageView(this.host, run, g, now),
      },
      // Comes with the view the sabotage's start and end already push: no broadcast of its own.
      presenceFast: !!run && PRESENCE.fastDuring.includes(run.id),
      hints: {
        cooldownUntil: wall(s.hintCooldownUntil),
        pending: s.pendingHints.map((h) => ({ puzzleId: h.puzzleId, readyAt: wall(h.at) })),
        delivered: Object.entries(s.puzzles).flatMap(([puzzleId, p]) =>
          p.hints.map((h) => ({ puzzleId, tier: h.tier, text: h.text, revealedBad: h.bad && h.revealed })),
        ),
        teamLeft: Math.max(0, budget.limit - budget.used),
        teamLimit: budget.limit,
      },
      scram: {
        ready: this.scramReady,
        requiredKeys: this.requiredKeys(),
        keysInserted: s.scram.inserted,
        turned: ROLES.filter((r) => s.scram.turns[r] !== undefined),
        windowEndsAt: s.scram.windowEndsAt === null ? null : wall(s.scram.windowEndsAt),
      },
      murphy: s.murphy.recent,
      alerts: {
        nearMeltdown: s.phase === 'PLAYING' && s.instability >= this.d.game.gauge.nearMeltdown,
        panic: active?.type === 'panic_mode',
        flicker: active?.type === 'flicker',
        paused: s.pausedAt !== null,
      },
    };
  }

  /** File download authorisation: your current console role, an unlocked puzzle, the variant in play. */
  fileFor(key: string, instanceId: string, name: string): { file: string; name: string; mime: string } | null {
    const m = this.member(key);
    const lp = this.d.pack();
    if (!m || !lp || this.blocked(m) === 'console_locked' || this.s.phase !== 'PLAYING') return null;
    const con = this.consoleOf(m);
    const hit = lp.instances.get(instanceId);
    if (!con || !hit) return null;
    const p = this.s.puzzles[hit.ref.slot.slotId];
    if (!p || p.variant !== hit.variant) return null;
    const f = hit.instance.files.find((x) => x.name === name && x.roles.includes(con));
    return f ? { file: path.join(lp.dir, 'files', f.sha256), name: f.name, mime: f.mime } : null;
  }

  summary(now = this.d.clock.now()) {
    const s = this.s;
    const g = this.gt(now);
    return {
      phase: s.phase,
      ending: s.ending,
      paused: s.pausedAt !== null,
      instability: Math.round(s.instability * 100) / 100,
      timeRemainingMs: Math.round(
        s.ending === 'WIN' ? (s.winRemainingMs ?? 0) : s.startedAt === null ? this.d.settings().timerMinutes * 60000 : Math.max(0, s.durationMs - g),
      ),
      zoneIndex: s.zoneIdx,
      solved: s.stats.solved,
      /** Puzzles and metas in the team's pack; 0 while it has none. */
      total: this.d.pack()?.slots.size ?? 0,
      closed: this.closed,
      lastSolveMs: s.stats.lastSolveGt,
      members: s.members.map((m) => ({ username: m.username, role: m.role, online: this.online.has(m.key), ready: m.ready })),
    };
  }
}
