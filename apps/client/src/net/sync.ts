// Pure state-sync logic: stale-view gate, server clock model, presence interpolation and send throttle.
// No DOM, no sockets: everything here is unit tested.
import { PRESENCE, type PresenceUpdate } from '@scram/shared';

/** Drops any `room:view` whose rev is not newer than the last one applied. */
export class RevGate {
  last = -1;

  reset(): void {
    this.last = -1;
  }

  accept(rev: unknown): boolean {
    if (typeof rev !== 'number' || !Number.isFinite(rev) || rev <= this.last) return false;
    this.last = rev;
    return true;
  }
}

export interface ClockAnchor {
  serverNow: number;
  endsAt: number;
  paused: boolean;
  instability: number;
  driftPerMin: number;
  freezeUntil: number;
}

const isAnchor = (c: unknown): c is ClockAnchor => {
  const a = c as ClockAnchor | null;
  return !!a && [a.serverNow, a.endsAt, a.instability, a.driftPerMin, a.freezeUntil].every((n) => typeof n === 'number' && Number.isFinite(n));
};

/** Server time and gauge, extrapolated locally between `clock:sync` anchors. */
export class ClockModel {
  /** serverNow - localNow, in ms. */
  offset = 0;
  anchor: ClockAnchor | null = null;
  /** Set when the game has ended: stop extrapolating. */
  frozen = false;
  private synced = false;

  /** Feed one (server time, local receive time) observation. `rttMs` is known for ping acks only. */
  sample(serverNow: number, localNow: number, rttMs = 0): void {
    if (!Number.isFinite(serverNow)) return;
    const candidate = serverNow + rttMs / 2 - localNow;
    // A large jump means the tab slept or the local clock changed: take the new value at once.
    if (!this.synced || Math.abs(candidate - this.offset) > 400) this.offset = candidate;
    else this.offset += (candidate - this.offset) * 0.25;
    this.synced = true;
  }

  setAnchor(c: unknown, localNow: number): void {
    if (c === null) {
      this.anchor = null;
      return;
    }
    if (!isAnchor(c)) return;
    this.anchor = { ...c, paused: c.paused === true };
    this.sample(c.serverNow, localNow);
  }

  now(localNow: number): number {
    return localNow + this.offset;
  }

  private at(localNow: number): number {
    const a = this.anchor!;
    return a.paused || this.frozen ? a.serverNow : Math.max(a.serverNow, this.now(localNow));
  }

  /** Milliseconds left on the game clock, or null before the game has started. */
  remainingMs(localNow: number): number | null {
    if (!this.anchor) return null;
    return Math.max(0, this.anchor.endsAt - this.at(localNow));
  }

  /** Core instability 0..100, or null before the game has started. */
  instability(localNow: number): number | null {
    const a = this.anchor;
    if (!a) return null;
    const driftMs = Math.max(0, this.at(localNow) - Math.max(a.serverNow, a.freezeUntil));
    return Math.min(100, Math.max(0, a.instability + (a.driftPerMin * driftMs) / 60000));
  }

  /** True while hold_the_line (or any freeze) is stopping the drift. */
  driftFrozen(localNow: number): boolean {
    return !!this.anchor && this.at(localNow) < this.anchor.freezeUntil;
  }
}

export type Facing = 'l' | 'r';
export type Anim = 'idle' | 'run' | 'jump' | 'climb' | 'sit' | 'interact';
const ANIMS: readonly string[] = ['idle', 'run', 'jump', 'climb', 'sit', 'interact'];

export interface PresenceSample {
  t: number;
  x: number;
  y: number;
  facing: Facing;
  anim: Anim;
  area: string;
}

/** Remote players are drawn this far in the past so there is always a sample to interpolate towards. */
export const INTERP_DELAY_MS = PRESENCE.interpDelayMs;
/** Updates are sent only on change, so a long gap means "stood still, then moved": do not glide across it. */
const MAX_GLIDE_MS = PRESENCE.maxGlideMs;
const SNAP_DISTANCE = 96;
const MAX_SAMPLES = 8;

export class PresenceTrack {
  private s: PresenceSample[] = [];

  get last(): PresenceSample | null {
    return this.s[this.s.length - 1] ?? null;
  }

  get lastT(): number {
    return this.last?.t ?? -Infinity;
  }

  push(p: PresenceSample): void {
    if (p.t <= this.lastT) return; // volatile delivery can reorder: keep the newest
    this.s.push(p);
    if (this.s.length > MAX_SAMPLES) this.s.shift();
  }

  at(renderT: number): PresenceSample | null {
    const s = this.s;
    if (s.length === 0) return null;
    const last = s[s.length - 1]!;
    if (renderT >= last.t) return last;
    if (renderT <= s[0]!.t) return s[0]!;
    let i = s.length - 2;
    while (i > 0 && s[i]!.t > renderT) i--;
    const a = s[i]!;
    const b = s[i + 1]!;
    if (a.area !== b.area || Math.hypot(b.x - a.x, b.y - a.y) > SNAP_DISTANCE) return a;
    const start = Math.max(a.t, b.t - MAX_GLIDE_MS);
    if (renderT <= start) return a;
    const k = (renderT - start) / (b.t - start);
    return { t: renderT, x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, facing: b.facing, anim: b.anim, area: b.area };
  }
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export class PresenceBuffer {
  readonly tracks = new Map<string, PresenceTrack>();

  /**
   * Applies one `presence:state` batch. An entry carries only the fields that changed, laid over the player's last
   * sample; one for a player with no sample yet waits for the full state (every `PRESENCE.fullEveryMs`). Malformed entries are skipped.
   * Returns how many were used.
   */
  apply(payload: unknown, self: string | null): number {
    const p = payload as { t?: unknown; p?: unknown } | null;
    if (!p || !num(p.t) || !Array.isArray(p.p)) return 0;
    let used = 0;
    for (const raw of p.p as Record<string, unknown>[]) {
      if (!raw || typeof raw.u !== 'string' || raw.u === self) continue;
      if (raw.o === true) {
        this.tracks.delete(raw.u);
        used++;
        continue;
      }
      const last = this.tracks.get(raw.u)?.last;
      const x = raw.x ?? last?.x;
      const y = raw.y ?? last?.y;
      const area = raw.r ?? last?.area;
      if (!num(x) || !num(y) || typeof area !== 'string') continue;
      let track = this.tracks.get(raw.u);
      if (!track) this.tracks.set(raw.u, (track = new PresenceTrack()));
      track.push({
        t: p.t,
        x,
        y,
        facing: raw.f === undefined ? (last?.facing ?? 'r') : raw.f === 'l' ? 'l' : 'r',
        anim: raw.a === undefined ? (last?.anim ?? 'idle') : ANIMS.includes(raw.a as string) ? (raw.a as Anim) : 'idle',
        area,
      });
      used++;
    }
    return used;
  }

  /** Interpolated state of every tracked player at server time `serverNow - INTERP_DELAY_MS`. */
  sample(serverNow: number): Map<string, PresenceSample> {
    const out = new Map<string, PresenceSample>();
    for (const [name, track] of this.tracks) {
      const s = track.at(serverNow - INTERP_DELAY_MS);
      if (s) out.set(name, s);
    }
    return out;
  }

  clear(): void {
    this.tracks.clear();
  }
}

/** The local player's state, before it goes on the wire. */
export interface PresenceLocal {
  x: number;
  y: number;
  facing: Facing;
  anim: Anim;
  area: string;
}

/**
 * How often presence may go out now: fast while the view asks for it (a sabotage that judges positions) or while the
 * player moves; slow while an overlay is open (`quiet`) or once still for `idleAfterMs`.
 */
export function presenceHz(o: { fast: boolean; quiet: boolean; stillMs: number }): number {
  if (o.fast) return PRESENCE.fastHz;
  return o.quiet || o.stillMs >= PRESENCE.idleAfterMs ? PRESENCE.slowHz : PRESENCE.fastHz;
}

/**
 * Adaptive presence (docs/PROTOCOL.md, "Presence"): at most `presenceHz` messages a second, with coordinates in whole
 * pixels and only the fields that changed; nothing when nothing changed, except the full state once per heartbeat.
 * The full state also repairs a change the server lost (presence is volatile).
 */
export class PresenceSender {
  private sent: PresenceLocal | null = null;
  private sentAt = -Infinity;
  private fullAt = -Infinity;
  private at: { x: number; y: number } | null = null;
  private movedAt = -Infinity;

  /** Forget what was sent, so the next message is the full state (after a reconnect). */
  reset(): void {
    this.sent = null;
  }

  next(p: PresenceLocal, nowMs: number, o: { fast: boolean; quiet: boolean }): PresenceUpdate | null {
    const cur: PresenceLocal = { x: Math.round(p.x), y: Math.round(p.y), facing: p.facing, anim: p.anim, area: p.area };
    if (!this.at || this.at.x !== cur.x || this.at.y !== cur.y) {
      this.at = { x: cur.x, y: cur.y };
      this.movedAt = nowMs;
    }
    if (nowMs - this.sentAt < 1000 / presenceHz({ ...o, stillMs: nowMs - this.movedAt })) return null;
    const l = this.sent;
    let out: PresenceUpdate;
    if (!l || nowMs - this.fullAt >= 1000 / PRESENCE.heartbeatHz) {
      out = { x: cur.x, y: cur.y, f: cur.facing, a: cur.anim, r: cur.area };
      this.fullAt = nowMs;
    } else {
      out = {};
      if (cur.x !== l.x) out.x = cur.x;
      if (cur.y !== l.y) out.y = cur.y;
      if (cur.facing !== l.facing) out.f = cur.facing;
      if (cur.anim !== l.anim) out.a = cur.anim;
      if (cur.area !== l.area) out.r = cur.area;
      if (Object.keys(out).length === 0) return null;
    }
    this.sent = cur;
    this.sentAt = nowMs;
    return out;
  }
}

/** Fixed-timestep accumulator: how many simulation steps to run for a frame of `dtMs`. */
export class Stepper {
  private acc = 0;

  constructor(
    readonly stepMs = 1000 / 60,
    readonly maxSteps = 5,
  ) {}

  advance(dtMs: number): number {
    this.acc += Math.min(Math.max(dtMs, 0), 250);
    let n = 0;
    while (this.acc >= this.stepMs && n < this.maxSteps) {
      this.acc -= this.stepMs;
      n++;
    }
    if (n === this.maxSteps) this.acc = 0; // too far behind (tab was asleep): drop the backlog
    return n;
  }
}

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return `${h}:${mm}:${ss}`;
}
