import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server, type Socket } from 'socket.io';
import { PLAY_C2S, PRESENCE, PROTOCOL_VERSION, type Ack, type PlayC2SEvent } from '@scram/shared';
import { log, openDb, realClock, type Clock, type Db } from './base';
import { GAME, loadConfig, type Config } from './config';
import { buildHttp, type Tap } from './http';
import { RoomManager } from './manager';
import { assertProductionPacksClean } from './packs';
import { safeEqual } from './teams';

export interface AppOptions {
  cfg?: Partial<Config>;
  clock?: Clock;
  db?: Db;
  tap?: Tap;
}

function attachSockets(io: Server, mgr: RoomManager, cfg: Config, tap?: Tap): void {
  const play = io.of('/play');
  const screen = io.of('/screen');
  const admin = io.of('/admin');
  const sockets = new Map<string, Socket>();
  const id = (teamId: number, key: string): string => `${teamId}:${key}`;

  mgr.transport = {
    send(teamId, to, event, payload) {
      tap?.({ channel: 'play', teamId, to, event, payload });
      if (to === null) play.to(`team:${teamId}`).emit(event, payload);
      else sockets.get(id(teamId, to))?.emit(event, payload);
    },
    presence(teamId, payload) {
      tap?.({ channel: 'play', teamId, to: null, event: 'presence:state', payload });
      play.to(`team:${teamId}`).volatile.emit('presence:state', payload);
    },
    kick(teamId, key, reason) {
      const s = sockets.get(id(teamId, key));
      if (!s) return;
      sockets.delete(id(teamId, key));
      s.emit('kicked', { reason });
      s.disconnect(true);
    },
    screen(event, payload) {
      tap?.({ channel: 'screen', event, payload });
      screen.emit(event, payload);
    },
    admin(event, payload) {
      admin.emit(event, payload);
    },
  };

  play.use((socket, next) => {
    const who = mgr.auth(socket.handshake.auth?.token);
    if (!who) return next(new Error('unauthorized'));
    socket.data.teamId = who.room.team.id;
    socket.data.key = who.member.key;
    next();
  });

  play.on('connection', (socket) => {
    const teamId = socket.data.teamId as number;
    const key = socket.data.key as string;
    const room = mgr.rooms.get(teamId);
    const member = room?.member(key);
    if (!room || !member) return void socket.disconnect(true);
    const sid = id(teamId, key);
    const old = sockets.get(sid);
    if (old) {
      old.emit('kicked', { reason: 'replaced' });
      old.disconnect(true);
    }
    sockets.set(sid, socket);
    socket.join(`team:${teamId}`);
    socket.emit('session:ready', {
      username: member.username, teamKey: room.team.key, teamName: room.team.name,
      serverNow: Math.round(mgr.clock.now()), protocolVersion: PROTOCOL_VERSION,
    });
    room.connect(key);

    const bucket = { start: Date.now(), count: 0 };
    const presenceBucket = { start: Date.now(), count: 0 };
    for (const event of Object.keys(PLAY_C2S) as PlayC2SEvent[]) {
      if (event === 'presence:update') {
        socket.on(event, (payload: unknown, cb?: unknown) => {
          const reply = (a: Ack): void => void (typeof cb === 'function' && cb(a));
          const t = Date.now();
          if (t - presenceBucket.start > 1000) {
            presenceBucket.start = t;
            presenceBucket.count = 0;
          }
          if (++presenceBucket.count > PRESENCE.maxInPerSec) return reply({ ok: false, error: 'rate_limited' });
          if (sockets.get(sid) !== socket) return reply({ ok: false, error: 'stale_session' });
          const parsed = PLAY_C2S['presence:update'].schema.safeParse(payload ?? {});
          if (!parsed.success) return reply({ ok: false, error: 'bad_payload' });
          room.updatePresence(key, parsed.data);
          reply({ ok: true });
        });
        continue;
      }
      socket.on(event, (payload: unknown, cb: unknown) => {
        const reply = (a: Ack): void => void (typeof cb === 'function' && cb(a));
        const t = Date.now();
        if (t - bucket.start > GAME.socket.windowMs) {
          bucket.start = t;
          bucket.count = 0;
        }
        if (++bucket.count > GAME.socket.eventsPerWindow) return reply({ ok: false, error: 'rate_limited' });
        // A socket that was replaced or kicked must not act for the member any more.
        if (sockets.get(sid) !== socket) return reply({ ok: false, error: 'stale_session' });
        const parsed = PLAY_C2S[event].schema.safeParse(payload ?? {});
        if (!parsed.success) return reply({ ok: false, error: 'bad_payload' });
        try {
          reply(mgr.handle(teamId, key, event, parsed.data));
        } catch (e) {
          log.error('event handler failed', { event, error: e instanceof Error ? (e.stack ?? e.message) : String(e) });
          reply({ ok: false, error: 'internal' });
        }
      });
    }
    socket.on('disconnect', () => {
      if (sockets.get(sid) !== socket) return;
      sockets.delete(sid);
      room.disconnect(key);
    });
  });

  const keyed = (expected: string | null) => (socket: Socket, next: (e?: Error) => void) => {
    const given = socket.handshake.auth?.token ?? socket.handshake.auth?.key ?? socket.handshake.query?.key;
    if (expected !== null && (typeof given !== 'string' || !safeEqual(given, expected))) return next(new Error('unauthorized'));
    next();
  };
  screen.use(keyed(cfg.screenKey));
  screen.on('connection', (socket) => {
    socket.emit('grid:snapshot', mgr.gridSnapshot());
    socket.emit('leaderboard', mgr.leaderboard());
  });
  admin.use(keyed(cfg.adminToken));
  admin.on('connection', (socket) => void socket.emit('admin:state', mgr.adminState()));
}

/** Wires database, manager, HTTP and sockets. Used by main.ts, the tests and the sims. */
export function createApp(o: AppOptions = {}) {
  const cfg = loadConfig(o.cfg);
  if (cfg.env === 'production') {
    assertProductionPacksClean(cfg.packsDir);
  }
  const clock = o.clock ?? realClock(cfg.timeScale);
  const db = o.db ?? openDb(cfg.dbFile);
  const mgr = new RoomManager(db, clock, cfg);
  mgr.init();
  let port = cfg.port;
  let ioInstance: Server | null = null;
  const getSockets = () => ({
    play: ioInstance ? ioInstance.of('/play').sockets.size : 0,
    screen: ioInstance ? ioInstance.of('/screen').sockets.size : 0,
    admin: ioInstance ? ioInstance.of('/admin').sockets.size : 0,
  });
  const app = buildHttp(mgr, cfg, () => port, o.tap, getSockets);
  const server = http.createServer(app);
  const origins = [cfg.publicUrl, cfg.corsOrigin].filter((o): o is string => o !== null);
  const io = new Server(server, {
    serveClient: false,
    maxHttpBufferSize: GAME.socket.maxPayloadBytes,
    pingInterval: cfg.socketPingIntervalMs,
    pingTimeout: cfg.socketPingTimeoutMs,
    // Polling stays on as the fallback when a proxy or network refuses the WebSocket upgrade.
    transports: ['polling', 'websocket'],
    ...(origins.length ? { cors: { origin: origins } } : {}),
  });
  ioInstance = io;
  attachSockets(io, mgr, cfg, o.tap);
  return {
    cfg, clock, db, mgr, app, server, io,
    /** Start listening and the scheduler. Port 0 picks a free port. */
    listen: (p: number = cfg.port): Promise<number> =>
      new Promise((resolve) => {
        server.listen(p, '0.0.0.0', () => {
          port = (server.address() as AddressInfo).port;
          mgr.start();
          resolve(port);
        });
      }),
    close: async (): Promise<void> => {
      mgr.stop();
      await io.close();
      mgr.persist();
      await new Promise<void>((r) => server.close(() => r()));
      db.close();
    },
  };
}
