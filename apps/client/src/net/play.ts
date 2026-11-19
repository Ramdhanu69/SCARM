// The /play socket: connection lifecycle, rev-gated views, clock sync, presence, typed events.
import { io, type Socket } from 'socket.io-client';
import type { z } from 'zod';
import { PlayerViewSchema, type Ack, type PLAY_C2S, type PLAY_S2C, type PlayerView } from '@scram/shared';
import { ClockModel, PresenceBuffer, PresenceSender, RevGate, type PresenceLocal } from './sync';

export type S2C = { [K in keyof typeof PLAY_S2C]: z.infer<(typeof PLAY_S2C)[K]['schema']> };
export type C2S = { [K in keyof typeof PLAY_C2S]: z.input<(typeof PLAY_C2S)[K]['schema']> };

export type ConnState = 'offline' | 'connecting' | 'online' | 'reconnecting';

/** Why the session is over for good (no automatic reconnect). */
export type GoneReason = 'unauthorized' | 'stale_session' | 'logged_in_elsewhere' | 'replaced' | 'kicked_by_admin' | 'removed' | string;

interface LocalEvents {
  /** A view passed the rev gate and is now `client.view`. */
  view: PlayerView;
  state: ConnState;
  gone: GoneReason;
}
type Events = S2C & LocalEvents;
type Handler<T> = (payload: T) => void;

/** Server events that are forwarded to listeners unchanged. */
const FORWARDED = [
  'lobby:countdown',
  'murphy:say',
  'murphy:whisper',
  'director:telegraph',
  'director:event',
  'puzzle:result',
  'puzzle:solved',
  'zone:complete',
  'ability:result',
  'alarm',
  'meltdown:begin',
  'victory:begin',
  'system:notice',
] as const;

const ACK_TIMEOUT_MS = 8000;
const PING_EVERY_MS = 15000;

export class PlayClient {
  readonly clock = new ClockModel();
  readonly presence = new PresenceBuffer();
  view: PlayerView | null = null;
  session: S2C['session:ready'] | null = null;
  state: ConnState = 'offline';
  token: string | null = null;
  /** Counters for the debug HUD. */
  readonly stats = { applied: 0, dropped: 0, rttMs: -1, presenceIn: 0, presenceOut: 0, schemaIssue: '' };
  /** When true every view is checked against the shared zod schema (debug HUD only: it costs CPU). */
  validate = false;

  private socket: Socket | null = null;
  private readonly rev = new RevGate();
  private readonly sender = new PresenceSender();
  private readonly handlers = new Map<string, Set<Handler<any>>>();
  private pingTimer: number | null = null;
  private gone = false;
  private readonly onVisible = (): void => {
    // After a tab sleep the local clock may have drifted from the last anchor: measure again.
    if (document.visibilityState === 'visible') this.ping();
  };

  get lastRev(): number {
    return this.rev.last;
  }

  on<K extends keyof Events>(event: K, fn: Handler<Events[K]>): () => void {
    let set = this.handlers.get(event);
    if (!set) this.handlers.set(event, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }

  private emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    for (const fn of this.handlers.get(event) ?? []) {
      try {
        fn(payload);
      } catch (e) {
        console.error(`handler for ${event} failed`, e);
      }
    }
  }

  private setState(s: ConnState): void {
    if (this.state === s) return;
    this.state = s;
    this.emit('state', s);
  }

  connect(token: string): void {
    this.disconnect();
    this.token = token;
    this.gone = false;
    this.setState('connecting');
    const s = io('/play', {
      auth: { token },
      reconnection: true,
      reconnectionDelay: 500,
      reconnectionDelayMax: 8000,
      randomizationFactor: 0.5,
      timeout: 10000,
    });
    this.socket = s;

    s.on('connect_error', (err: Error) => {
      if (err.message === 'unauthorized') this.end('unauthorized');
      else if (!this.gone) this.setState('reconnecting');
    });
    s.on('disconnect', (reason) => {
      if (this.gone) return;
      this.setState('reconnecting');
      // socket.io does not retry after a server-side disconnect; a restart or deploy should still recover.
      if (reason === 'io server disconnect') window.setTimeout(() => !this.gone && this.socket === s && s.connect(), 1000);
    });

    s.on('session:ready', (p: S2C['session:ready']) => {
      if (!p || typeof p !== 'object') return;
      this.rev.reset();
      this.sender.reset();
      this.presence.clear();
      this.session = p;
      this.clock.sample(p.serverNow, Date.now());
      this.setState('online');
      this.emit('session:ready', p);
      this.ping();
    });
    s.on('room:view', (v: PlayerView) => {
      if (!v || typeof v !== 'object' || !this.rev.accept(v.rev)) {
        this.stats.dropped++;
        return;
      }
      if (this.validate) {
        const r = PlayerViewSchema.safeParse(v);
        this.stats.schemaIssue = r.success ? '' : `${r.error.issues[0]?.path.join('.')}: ${r.error.issues[0]?.message}`;
      }
      this.stats.applied++;
      this.view = v;
      this.clock.frozen = v.phase === 'ENDED';
      this.clock.setAnchor(v.clock ?? null, Date.now());
      this.emit('view', v);
    });
    s.on('clock:sync', (c: S2C['clock:sync']) => {
      this.clock.setAnchor(c, Date.now());
      this.emit('clock:sync', c);
    });
    s.on('presence:state', (p: S2C['presence:state']) => {
      this.stats.presenceIn += this.presence.apply(p, this.session?.username ?? null);
    });
    s.on('kicked', (p: S2C['kicked']) => this.end(typeof p?.reason === 'string' ? p.reason : 'removed'));
    for (const ev of FORWARDED) s.on(ev, (p: unknown) => this.emit(ev, p as never));

    document.addEventListener('visibilitychange', this.onVisible);
    this.pingTimer = window.setInterval(() => this.ping(), PING_EVERY_MS);
  }

  /** The session cannot continue with this token: stop reconnecting and tell the app. */
  private end(reason: GoneReason): void {
    if (this.gone) return;
    this.gone = true;
    this.teardown();
    this.setState('offline');
    this.emit('gone', reason);
  }

  private teardown(): void {
    document.removeEventListener('visibilitychange', this.onVisible);
    if (this.pingTimer !== null) window.clearInterval(this.pingTimer);
    this.pingTimer = null;
    const s = this.socket;
    this.socket = null;
    if (s) {
      s.io.opts.reconnection = false;
      s.removeAllListeners();
      s.disconnect();
    }
  }

  disconnect(): void {
    this.gone = true;
    this.teardown();
    this.view = null;
    this.session = null;
    this.presence.clear();
    this.clock.anchor = null;
    this.clock.frozen = false;
    this.setState('offline');
  }

  /** Emits a client event and resolves with the server's ack. Never rejects. */
  send<K extends Exclude<keyof C2S, 'presence:update'>>(event: K, payload: C2S[K]): Promise<Ack> {
    const s = this.socket;
    if (!s || !s.connected) return Promise.resolve({ ok: false, error: 'network' });
    return new Promise<Ack>((resolve) => {
      s.timeout(ACK_TIMEOUT_MS).emit(event, payload, (err: Error | null, ack: Ack | undefined) => {
        if (err) return resolve({ ok: false, error: 'timeout' });
        const a: Ack = ack && typeof ack === 'object' ? ack : { ok: false, error: 'internal' };
        if (!a.ok && a.error === 'stale_session') this.end('stale_session');
        resolve(a);
      });
    });
  }

  /** Call every frame with the local player's state; `quiet` while an overlay is open. The rate and contents are `PresenceSender`'s. */
  sendPresence(p: PresenceLocal, nowMs: number, quiet: boolean): void {
    const s = this.socket;
    if (!s || !s.connected) return;
    const out = this.sender.next(p, nowMs, { fast: this.view?.presenceFast === true, quiet });
    if (!out) return;
    this.stats.presenceOut++;
    s.volatile.emit('presence:update', out);
  }

  ping(): void {
    const s = this.socket;
    if (!s || !s.connected) return;
    const sent = Date.now();
    s.timeout(ACK_TIMEOUT_MS).emit('ping', { t: sent }, (err: Error | null, ack: Ack | undefined) => {
      if (err || !ack || typeof ack.serverNow !== 'number') return;
      const now = Date.now();
      this.stats.rttMs = now - sent;
      this.clock.sample(ack.serverNow, now, now - sent);
    });
  }
}
