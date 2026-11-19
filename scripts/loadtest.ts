// Load and soak tests for the event. `npm run loadtest -- --help`.
// Test code only: every scenario starts its own server on a temp port with a temp database (the production-build
// runs in a child process) and never touches data/scram.db. Server problems are reported with numbers, not fixed.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import v8 from 'node:v8';
import vm from 'node:vm';
import Database from 'better-sqlite3';
import { io, type Socket } from 'socket.io-client';
import { FLOOR_Y, ROLES, SABOTAGE_EVENT, spawnSpot, type PlayerView, type Role, type SabotageId } from '@scram/shared';
import { createApp } from '../apps/server/src/app';
import { openDb } from '../apps/server/src/base';
import { GAME, type Config } from '../apps/server/src/config';
import { DIRECTOR } from '../apps/server/src/director.config';
import { SABOTAGE } from '../apps/server/src/sabotage.config';
import { importTeams } from '../apps/server/src/teams';
import { teamsCsv, testConfig, tmpDir, writePack, ZONE_ORDER } from '../apps/server/test/helpers';
import { PresenceSender } from '../apps/client/src/net/sync';
import { api, fail, helpIfAsked, num, parseArgs, percentile, sleep } from './lib';

type ServerApp = ReturnType<typeof createApp>;

const HELP = `
npm run loadtest -- [options]

Options:
  --scenario <name[,name]>  steady (default), stampede, reconnect-storm, submit-burst, hint-burst, crisis-storm, sabotage-storm,
                            screen-viewers, bad-network, crash-recovery, backup-under-load, http-assets,
                            proxy-ips, full-sim, or all (everything above in this order, plus the soak)
  --sockets <n>             Players for the 400-socket scenarios (default: 400; run sabotage-storm at 500 too)
  --duration <s>            Length of the steady scenario (default: 60)
  --soak-minutes <n>        With steady: hold the sockets n minutes, sample every 60 s, fail if the live heap
                            grows more than 25% after minute 5
  --churn-rate <n>          Steady only: sockets dropped and reconnected per second on purpose (default: 0)
  --quick                   Shorter durations for a smoke run
  --sim-teams <n>           full-sim: teams (default: 100)
  --sim-time-scale <n>      full-sim: game time acceleration (default: 40, i.e. the 4 h game in 6 min)
  --sim-packs <dir>         full-sim: dev packs with answers (default: generated once into the temp dir)
  --report <file>           Write the summary table to this file (default for "all": docs/LOADTEST_REPORT.md)
`;

// ---------------------------------------------------------------- constants and small helpers

const ADMIN = 'loadtest-admin-token-0001';
const JWT = 'loadtest-jwt-secret-key-0001';
const SCREEN = 'screen-loadtest';
const CWD = process.cwd();
const LAG_RESOLUTION = 10;
/** Ack errors that mean the server (or this tool) is broken. Game refusals such as `cooldown` are normal. */
const FATAL = new Set(['internal', 'bad_payload', 'stale_session', 'not_a_member', 'unauthorized']);
const r1 = (x: number): number => Math.round(x * 10) / 10;
const rnd = (a: number, b: number): number => a + Math.random() * (b - a);
const sec = (ms: number): string => (ms / 1000).toFixed(1);
const mx = (a: number[]): number => a.reduce((m, v) => (v > m ? v : m), 0);
const mn = (a: number[]): number => a.reduce((m, v) => (v < m ? v : m), Infinity);
const p95 = (a: number[]): number => r1(percentile(a, 95));
const lat = (a: number[]): string => (a.length ? `${r1(percentile(a, 50))}/${p95(a)}/${r1(mx(a))} ms` : 'n/a');
const log = (name: string, msg: string): void => console.log(`[${name}] ${msg}`);
const tally = (m: Record<string, number>, k: string): void => void (m[k] = (m[k] ?? 0) + 1);

interface Opts {
  sockets: number;
  duration: number;
  soakMinutes: number;
  churn: number;
  quick: boolean;
  simTeams: number;
  simTimeScale: number;
  simPacks: string | null;
}
/** Full value, or the shorter one for --quick. */
const pick = (o: Opts, full: number, quick: number): number => (o.quick ? quick : full);

interface Result {
  name: string;
  ok: boolean;
  key: string;
  rule: string;
  failed: string[];
}
interface Ctx {
  defer: (f: () => unknown) => void;
}

/**
 * `presence:state` the server sent, counted where the bots receive it from the raw socket.io packets (exact text size,
 * nothing re-encoded). `first` and `last` bound the time presence flowed, so setup and teardown do not dilute the rate.
 */
const presenceWire = { msgs: 0, bytes: 0, first: 0, last: 0 };
const PRESENCE_PACKET = '2/play,["presence:state"';
function presenceOut(name: string): string {
  if (name === 'full-sim') return 'presence out n/a (bots in sim-full.ts)';
  const w = presenceWire;
  if (!w.msgs) return 'presence out none';
  const s = Math.max(1, (w.last - w.first) / 1000);
  return `presence out ${r1(w.msgs / s)} msg/s, ${r1(w.bytes / 1024 / s)} KiB/s over ${r1(s)} s`;
}

/** Runs one scenario: prints its pass rule first and one result row after, and always cleans up. */
async function scenario(name: string, rule: string, fn: (c: Ctx) => Promise<{ key: string; checks: [string, boolean][] }>): Promise<Result> {
  console.log(`\n[${name}] pass rule: ${rule}`);
  const defers: (() => unknown)[] = [];
  let out: Result;
  Object.assign(presenceWire, { msgs: 0, bytes: 0, first: 0, last: 0 });
  try {
    const r = await fn({ defer: (f) => void defers.push(f) });
    const failed = r.checks.filter(([, ok]) => !ok).map(([label]) => label);
    out = { name, ok: failed.length === 0, key: `${r.key} | ${presenceOut(name)}`, rule, failed };
  } catch (e) {
    const msg = e instanceof Error ? (e.stack ?? e.message) : String(e);
    out = { name, ok: false, key: `crashed: ${msg.split('\n')[0]}`, rule, failed: [`scenario crashed: ${msg}`] };
  }
  for (const f of defers.reverse()) {
    try {
      await f();
    } catch (e) {
      console.warn(`[${name}] cleanup problem: ${e}`);
    }
  }
  console.log(`[${name}] ${out.ok ? 'PASS' : 'FAIL'}  ${out.key}`);
  for (const f of out.failed) console.log(`[${name}]   failed: ${f.split('\n')[0]}`);
  return out;
}

async function waitFor(cond: () => boolean, ms: number, step = 100): Promise<boolean> {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (cond()) return true;
    await sleep(step);
  }
  return cond();
}

/** Runs `fn` over `items` in parallel groups of `size`. */
async function each<T>(items: T[], size: number, fn: (x: T) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(fn));
}

/** Event-loop lag of this process, minus the sampling interval the histogram bakes into every reading. */
class Probe {
  private h = monitorEventLoopDelay({ resolution: LAG_RESOLUTION });
  start(): void {
    this.h.reset();
    this.h.enable();
  }
  stop(): void {
    this.h.disable();
  }
  p95(): number {
    return r1(Math.max(0, this.h.percentile(95) / 1e6 - LAG_RESOLUTION));
  }
  max(): number {
    return r1(Math.max(0, this.h.max / 1e6 - LAG_RESOLUTION));
  }
}

/** Largest gap between two 5 ms timer ticks: the longest the event loop was blocked. */
function stallWatch(): { max: () => number; reset: () => void; stop: () => void } {
  let last = performance.now();
  let max = 0;
  const t = setInterval(() => {
    const now = performance.now();
    max = Math.max(max, now - last - 5);
    last = now;
  }, 5);
  return { max: () => r1(max), reset: () => ((max = 0), (last = performance.now())), stop: () => clearInterval(t) };
}

// ---------------------------------------------------------------- servers

interface Srv {
  kind: 'inproc' | 'prod';
  base: string;
  dir: string;
  dbFile: string;
  teams: number;
  /** Plaintext answers of the fixture pack, by slot id. */
  answers: Record<string, string[]>;
  app?: ServerApp;
  child?: ChildProcess;
  /** prod only: (re)start the built server on the same database and port. */
  start?: () => Promise<void>;
  /** prod only: SIGKILL, no final snapshot. */
  kill?: () => Promise<void>;
  stop: () => Promise<void>;
}

function seedDb(dir: string, teams: number, bcryptRounds: number) {
  const dbFile = path.join(dir, 'scram.db');
  const db = openDb(dbFile);
  importTeams(db, teamsCsv(teams), { rounds: bcryptRounds, credentialsFile: null });
  const packsDir = path.join(dir, 'packs');
  let answers: Record<string, string[]> = {};
  for (let i = 1; i <= teams; i++) answers = writePack(packsDir, `team-${i}`).answers;
  return { dbFile, db, packsDir, answers };
}

const rmDir = (dir: string): void => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });

async function startInproc(teams: number, o: { rounds?: number; timeScale?: number; cfg?: Partial<Config> } = {}): Promise<Srv> {
  const dir = tmpDir();
  const { dbFile, db, answers } = seedDb(dir, teams, o.rounds ?? 4);
  const cfg = testConfig(dir, { dbFile, adminToken: ADMIN, jwtSecret: JWT, screenKey: SCREEN, timeScale: o.timeScale ?? 1, ...o.cfg });
  const app = createApp({ cfg, db });
  const port = await app.listen(0);
  return {
    kind: 'inproc', base: `http://127.0.0.1:${port}`, dir, dbFile, teams, answers, app,
    stop: async () => {
      await app.close();
      rmDir(dir);
    },
  };
}

const freePort = (): Promise<number> =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, () => {
      const p = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(p));
    });
  });

/** The production build (`npm run build` -> apps/server/dist/main.js) as a child process on a temp port and database. */
async function startProd(teams: number, o: { rounds?: number } = {}): Promise<Srv> {
  const main = path.join(CWD, 'apps', 'server', 'dist', 'main.js');
  if (!fs.existsSync(main)) throw new Error('apps/server/dist/main.js is missing: run npm run build');
  const dir = tmpDir();
  const { dbFile, db, packsDir, answers } = seedDb(dir, teams, o.rounds ?? 4);
  db.close();
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  // Every setting is explicit so the operator's .env (loaded by main.ts for unset keys only) cannot change the run.
  const env: NodeJS.ProcessEnv = {
    ...process.env, NODE_ENV: 'production', PORT: String(port), DATA_DIR: dir, DB_FILE: dbFile, PACKS_DIR: packsDir,
    DIALOGUE_FILE: path.join(CWD, 'data', 'dialogue', 'murphy.json'), JWT_SECRET: JWT, ADMIN_TOKEN: ADMIN, SCREEN_KEY: SCREEN,
    CORS_ORIGIN: '', PUBLIC_URL: '', TRUST_PROXY: '0', TIME_SCALE: '1', ALLOW_DEV_PACK: '0', BCRYPT_ROUNDS: '10',
    LOGIN_RATE_IP_PER_MIN: '600', LOGIN_RATE_EMAIL_PER_MIN: '20', ADMIN_RATE_PER_MIN: '300', BACKUP_EVERY_MIN: '10',
    BACKUP_KEEP: '24', LOG_LEVEL: 'warn', LOG_FILE: '0',
  };
  const logFile = path.join(dir, 'server.log');
  const srv: Srv = {
    kind: 'prod', base, dir, dbFile, teams, answers,
    start: async () => {
      const fd = fs.openSync(logFile, 'a');
      const child = spawn(process.execPath, [main], { cwd: CWD, env, stdio: ['ignore', fd, fd] });
      fs.closeSync(fd);
      srv.child = child;
      if (!(await pollHealthy(base, child, 30000))) throw new Error(`production server did not start: ${fs.readFileSync(logFile, 'utf8').slice(-600)}`);
    },
    kill: async () => {
      const c = srv.child;
      if (!c || c.exitCode !== null) return;
      const done = new Promise((r) => c.once('exit', r));
      c.kill('SIGKILL');
      await done;
    },
    stop: async () => {
      await srv.kill!();
      rmDir(dir);
    },
  };
  await srv.start!();
  return srv;
}

async function pollHealthy(base: string, child: ChildProcess, ms: number): Promise<boolean> {
  const end = performance.now() + ms;
  while (performance.now() < end && child.exitCode === null) {
    try {
      if ((await fetch(`${base}/healthz`)).ok) return true;
    } catch {
      // not listening yet
    }
    await sleep(100);
  }
  return false;
}

const adm = (srv: Srv, method: string, route: string, body?: unknown): Promise<any> => api(method, route, body, ADMIN, srv.base);

interface TeamSnap {
  teamKey: string;
  phase: string;
  ending: string | null;
  solved: number;
  instability: number;
  timeRemainingMs: number;
  hintsUsed: number;
  hintsLimit: number;
}
async function snap(srv: Srv): Promise<Map<string, TeamSnap>> {
  const s = await adm(srv, 'GET', '/api/admin/state');
  return new Map((s.teams as TeamSnap[]).map((t) => [t.teamKey, t]));
}
async function report(srv: Srv): Promise<Map<string, { wrongs: number; hints: number; solved: number }>> {
  const s = await adm(srv, 'GET', '/api/admin/report');
  return new Map((s.teams as any[]).map((t) => [t.teamKey, t]));
}

/** Server-side loop lag: measured in this process for the in-process server, read from /api/admin/metrics for the build. */
async function serverLag(srv: Srv, probe: Probe): Promise<number> {
  if (srv.kind === 'inproc') return probe.p95();
  const m = await adm(srv, 'GET', '/api/admin/metrics');
  return r1(Math.max(0, m.eventLoopLagP95Ms - LAG_RESOLUTION));
}

// ---------------------------------------------------------------- players

interface Net {
  lo: number;
  hi: number;
  drop: number;
}
interface Player {
  i: number;
  team: number;
  role: Role;
  email: string;
  password: string;
  username: string;
  token: string;
  sock: Socket | null;
  zombies: Socket[];
  ready: boolean;
  readyAt: number;
  view: PlayerView | null;
  views: number;
  errors: number;
  loginMs: number;
  /** Set while a deliberate close is under way, so it is not counted as an error. */
  expectClose: boolean;
  churn: boolean;
  net: Net | null;
  lastResult: any;
  directorAt: number;
  meltdownAt: number;
  /** MURPHY whispers received. A whisper goes to one socket, so only the whispered player ever counts any. */
  whispers: number;
  /** Where a walking bot stands (sabotage-storm); presence reports it. Null: the bot wanders by its console (`drive`). */
  pos: { x: number; y: number } | null;
  /** The browser client's own presence sender, so the bots follow the same rates. */
  presence: PresenceSender;
  /** Why the last Director event this player was told of ended. */
  endReason: string;
}

function makePlayers(n: number): Player[] {
  return Array.from({ length: n }, (_, i) => {
    const team = Math.floor(i / 4) + 1;
    return {
      i, team, role: ROLES[i % 4], email: `lead${team}@x.io`, password: `pw-${team}`, username: `P${team}-${(i % 4) + 1}`, token: '',
      sock: null, zombies: [], ready: false, readyAt: 0, view: null, views: 0, errors: 0, loginMs: 0, expectClose: false,
      churn: false, net: null, lastResult: null, directorAt: 0, meltdownAt: 0, whispers: 0, pos: null, endReason: '',
      presence: new PresenceSender(),
    };
  });
}
const isUp = (p: Player): boolean => !!p.sock?.connected && p.ready;
const byTeam = (ps: Player[]): Player[][] => {
  const out: Player[][] = [];
  for (const p of ps) (out[p.team - 1] ??= []).push(p);
  return out;
};

async function login(srv: Srv, p: Player): Promise<number> {
  const t0 = performance.now();
  try {
    const res = await fetch(`${srv.base}/api/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: p.email, password: p.password, username: p.username }),
    });
    const body: any = await res.json().catch(() => ({}));
    p.loginMs = performance.now() - t0;
    if (res.ok && body.token) {
      p.token = body.token;
      return 200;
    }
    return res.status;
  } catch {
    p.loginMs = performance.now() - t0;
    return 0;
  }
}

/** Opens the /play socket with the player's token; resolves true once `session:ready` arrived. */
function connect(srv: Srv, p: Player, timeoutMs = 15000): Promise<boolean> {
  return new Promise((resolve) => {
    const s = io(`${srv.base}/play`, { auth: { token: p.token }, transports: ['websocket'], reconnection: false, forceNew: true });
    (s.io as any).engine?.on('packet', (pk: { type: string; data?: unknown }) => {
      if (pk.type !== 'message' || typeof pk.data !== 'string' || !pk.data.startsWith(PRESENCE_PACKET)) return;
      const w = presenceWire;
      w.last = performance.now();
      w.first ||= w.last;
      w.msgs++;
      w.bytes += pk.data.length + 1; // the engine.io message type in front
    });
    p.sock = s;
    p.ready = false;
    p.expectClose = false;
    let done = false;
    const finish = (ok: boolean): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (!ok && !p.churn) p.errors++;
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    s.on('session:ready', () => {
      p.ready = true;
      p.readyAt = performance.now();
      p.presence.reset();
      finish(true);
    });
    s.on('connect_error', () => finish(false));
    s.on('room:view', (v: PlayerView) => {
      if (p.net && Math.random() < p.net.drop) return;
      p.view = v;
      p.views++;
    });
    s.on('puzzle:result', (r: unknown) => void (p.lastResult = r));
    s.on('director:event', (e: any) => {
      if (e.state === 'start' && !p.directorAt) p.directorAt = performance.now();
      if (e.state === 'end') p.endReason = String(e.reason ?? '');
    });
    s.on('meltdown:begin', () => void (p.meltdownAt ||= performance.now()));
    s.on('murphy:whisper', () => void p.whispers++);
    s.on('kicked', () => {
      if (!p.expectClose && !p.churn) p.errors++;
    });
    s.on('disconnect', (reason: string) => {
      p.ready = false;
      if (!p.expectClose && !p.churn && reason !== 'io client disconnect') p.errors++;
    });
  });
}

/** Logs every player in and connects its socket right away, in parallel groups: logins and connects stay close in time. */
async function bring(srv: Srv, ps: Player[], o: { batch?: number; spreadMs?: number } = {}) {
  const t0 = performance.now();
  let loginFail = 0;
  let connectFail = 0;
  const one = async (p: Player): Promise<void> => {
    if ((await login(srv, p)) !== 200) {
      loginFail++;
      p.errors++;
      return;
    }
    if (!(await connect(srv, p))) connectFail++;
  };
  if (o.spreadMs) await Promise.all(ps.map(async (p) => (await sleep(Math.random() * o.spreadMs!), one(p))));
  else await each(ps, o.batch ?? 20, one);
  return { loginFail, connectFail, ms: performance.now() - t0, connected: ps.filter(isUp).length };
}

/** emit with an ack. A player on a bad network delays the request, may lose it, and gets the ack late. */
function call(p: Player, event: string, payload: object = {}, timeoutMs = 10000): Promise<{ ok: boolean; error?: string; ms: number; [k: string]: any }> {
  return new Promise((resolve) => {
    const s = p.sock;
    if (!s || !s.connected) return resolve({ ok: false, error: 'not_connected', ms: 0 });
    const t0 = performance.now();
    let done = false;
    const finish = (a: any): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ...a, ms: performance.now() - t0 });
    };
    const timer = setTimeout(() => finish({ ok: false, error: 'timeout' }), timeoutMs);
    const send = (): void => void s.emit(event, payload, (a: any) => (p.net ? setTimeout(() => finish(a), rnd(p.net.lo, p.net.hi)) : finish(a)));
    if (!p.net) return send();
    if (Math.random() >= p.net.drop) setTimeout(send, rnd(p.net.lo, p.net.hi));
  });
}

function fire(p: Player, event: string, payload: object): void {
  if (!isUp(p)) return;
  if (!p.net) return void p.sock!.emit(event, payload);
  if (Math.random() >= p.net.drop) setTimeout(() => p.sock?.emit(event, payload), rnd(p.net!.lo, p.net!.hi));
}

/** Closes a socket without telling the server: a dead Wi-Fi link. The server keeps the old socket until a new one replaces it. */
function blackhole(p: Player): void {
  const s = p.sock;
  if (!s) return;
  p.expectClose = true;
  s.removeAllListeners();
  const ws = (s.io as any).engine?.transport?.ws;
  if (ws?.pause) {
    ws.pause();
    p.zombies.push(s);
  } else {
    s.disconnect();
  }
  p.sock = null;
  p.ready = false;
}

function closeAll(ps: Player[]): void {
  for (const p of ps) {
    p.expectClose = true;
    p.sock?.disconnect();
    for (const z of p.zombies) {
      try {
        (z.io as any).engine?.transport?.ws?._socket?.destroy();
        z.disconnect();
      } catch {
        // already gone
      }
    }
  }
}

const openPuzzles = (v: PlayerView | null) => {
  const z = v?.zones.find((x) => x.status === 'open');
  return z ? [...z.puzzles, z.meta].filter((p) => p.status === 'open') : [];
};
function nextCorrect(v: PlayerView | null, answers: Record<string, string[]>): { puzzleId: string; answer: string } | null {
  for (const p of openPuzzles(v)) {
    const i = p.steps.findIndex((s) => !s.solved);
    const answer = answers[p.id]?.[i];
    if (i >= 0 && answer !== undefined) return { puzzleId: p.id, answer };
  }
  return null;
}

/** Opens the gate, gives each player its role, readies everyone and waits until every team is PLAYING. */
async function startGames(srv: Srv, ps: Player[], director: boolean): Promise<void> {
  await adm(srv, 'PUT', '/api/admin/settings', { lobbyOpen: true, directorEnabled: director });
  await each(ps, 50, (p) => call(p, 'lobby:claimRole', { role: p.role }));
  await each(ps, 50, (p) => call(p, 'lobby:ready', { ready: true }));
  if (!(await waitFor(() => ps.every((p) => p.view?.phase === 'PLAYING'), 60000))) {
    throw new Error(`games did not start: ${ps.filter((p) => p.view?.phase !== 'PLAYING').length}/${ps.length} players are not PLAYING`);
  }
}

/** One wrong answer, one hint and one correct step per team, so a later check has real state to compare. */
async function seedState(ps: Player[], answers: Record<string, string[]>): Promise<void> {
  await Promise.all(
    byTeam(ps).map(async ([a, b, c]) => {
      const nc = nextCorrect(a.view, answers);
      const open = openPuzzles(b.view);
      await Promise.all([
        nc ? call(a, 'puzzle:submit', { puzzleId: nc.puzzleId, answer: nc.answer }) : null,
        open[0] ? call(b, 'hint:request', { puzzleId: open[0].id }) : null,
        open.length > 1 ? call(c, 'puzzle:submit', { puzzleId: open[open.length - 1].id, answer: 'WRONG' }) : null,
      ]);
    }),
  );
  await sleep(1500);
}

// ---------------------------------------------------------------- the steady stream of player activity

interface Stats {
  ping: number[];
  slowPing: number[];
  acks: Record<string, number>;
  fatal: number;
}
const newStats = (): Stats => ({ ping: [], slowPing: [], acks: {}, fatal: 0 });
const push = (a: number[], v: number): void => void (a.length < 200000 && a.push(v));

/**
 * Presence from everyone through the browser's own sender (PRESENCE rates: 10 Hz moving or when the view says
 * `presenceFast`, 5 Hz idle, the 1 Hz heartbeat when still), a ping every `pingMs` per player, and (optionally) the
 * odd hint request and wrong answer. A bot with no `pos` walks 3 s of every 10 back and forth by its console at 70 px/s
 * and stands still the rest; one with a `pos` (the world bots) reports that spot.
 */
function drive(ps: Player[], st: Stats, o: { pingMs: number; actions: boolean }): () => void {
  const timers: NodeJS.Timeout[] = [];
  const FRAME_MS = 50;
  const walk = new Map<number, { x: number; dir: 1 | -1; lx: number; ly: number; movedAt: number }>();
  timers.push(
    setInterval(() => {
      const now = performance.now();
      for (const p of ps) {
        if (!isUp(p)) continue;
        const home = spawnSpot(p.role);
        let w = walk.get(p.i);
        if (!w) walk.set(p.i, (w = { x: home.x, dir: 1, lx: NaN, ly: NaN, movedAt: -Infinity }));
        let at = p.pos;
        if (!at) {
          if ((now / 1000 + p.i * 0.7) % 10 < 3) {
            w.x += (w.dir * 70 * FRAME_MS) / 1000;
            if (Math.abs(w.x - home.x) > 100) w.dir = w.dir === 1 ? -1 : 1;
          }
          at = { x: w.x, y: home.y };
        }
        if (at.x !== w.lx || at.y !== w.ly) w.movedAt = now;
        if (at.x !== w.lx && !Number.isNaN(w.lx)) w.dir = at.x > w.lx ? 1 : -1;
        w.lx = at.x;
        w.ly = at.y;
        // The world bots step every 100 ms: still "running" between two steps.
        const out = p.presence.next(
          { x: at.x, y: at.y, facing: w.dir === 1 ? 'r' : 'l', anim: now - w.movedAt < 250 ? 'run' : 'idle', area: 'corridor' },
          now,
          { fast: p.view?.presenceFast === true, quiet: false },
        );
        if (out) fire(p, 'presence:update', out);
      }
    }, FRAME_MS),
  );
  let cursor = 0;
  const perTick = Math.max(1, Math.ceil((ps.length * 250) / o.pingMs));
  timers.push(
    setInterval(() => {
      for (let k = 0; k < perTick; k++) {
        const p = ps[cursor++ % ps.length];
        if (!isUp(p)) continue;
        const slow = !!p.net; // classified when sent: the network may recover before the answer comes back
        void call(p, 'ping', {}, slow ? 4000 : 10000).then((r) => {
          if (r.ok) push(slow ? st.slowPing : st.ping, r.ms);
          else if (!slow && !p.churn && r.error !== 'not_connected') st.fatal++;
        });
      }
    }, 250),
  );
  if (o.actions) {
    const teams = byTeam(ps);
    const note = (kind: string, r: { ok: boolean; error?: string }): void => {
      tally(st.acks, `${kind}:${r.error ?? 'ok'}`);
      if (r.error && FATAL.has(r.error)) st.fatal++;
    };
    timers.push(
      setInterval(() => {
        for (const members of teams) {
          const up = members.filter((p) => isUp(p) && !p.net);
          if (!up.length) continue;
          const actor = up[Math.floor(Math.random() * up.length)];
          const open = openPuzzles(actor.view);
          if (!open.length) continue;
          if (Math.random() < 1 / 45) void call(actor, 'hint:request', { puzzleId: open[0].id }).then((r) => note('hint', r));
          if (Math.random() < 1 / 300) void call(actor, 'puzzle:submit', { puzzleId: open[0].id, answer: 'WRONG' }).then((r) => note('wrong', r));
        }
      }, 1000),
    );
  }
  return () => timers.forEach(clearInterval);
}

/** Deliberate churn: `perSec` random sockets are closed and reconnect 150 ms later. Their errors do not count. */
function churn(srv: Srv, ps: Player[], perSec: number): { stop: () => void; count: () => number } {
  let count = 0;
  const t = setInterval(() => {
    for (let k = 0; k < perSec; k++) {
      const p = ps[Math.floor(Math.random() * ps.length)];
      if (!isUp(p)) continue;
      p.churn = true;
      p.sock!.disconnect();
      count++;
      setTimeout(() => void connect(srv, p), 150);
    }
  }, 1000);
  return { stop: () => clearInterval(t), count: () => count };
}

const countErrors = (ps: Player[], st: Stats): number => ps.reduce((a, p) => a + p.errors, 0) + st.fatal;

let gcFn: (() => void) | undefined;
/** Live heap after a forced collection, so the per-minute numbers show what is retained, not what is waiting for the collector. */
function liveHeapMb(): number {
  if (gcFn === undefined) {
    v8.setFlagsFromString('--expose-gc');
    gcFn = vm.runInNewContext('gc') as () => void;
  }
  gcFn();
  return r1(process.memoryUsage().heapUsed / 1048576);
}

// ---------------------------------------------------------------- scenarios

async function steady(o: Opts): Promise<Result> {
  const soak = o.soakMinutes > 0;
  const name = soak ? `soak ${o.soakMinutes} min` : 'steady';
  const rule = `>=99% of sockets connected, 0 errors${o.churn ? ' outside the deliberate churn' : ''}, ping p95 < 100 ms, event-loop lag p95 < 100 ms${soak ? ', live heap growth after minute 5 <= 25%' : ''}`;
  return scenario(name, rule, async (c) => {
    const n = o.sockets;
    const srv = await startInproc(Math.ceil(n / 4));
    c.defer(srv.stop);
    const ps = makePlayers(n);
    c.defer(() => closeAll(ps));
    log(name, `starting ${n}-socket test against ${srv.base} (in-process server) ...`);
    const b = await bring(srv, ps, { batch: 20 });
    log(name, `connected ${b.connected}/${n} in ${sec(b.ms)} s (failed logins ${b.loginFail}, failed connects ${b.connectFail})`);
    await startGames(srv, ps, true);

    const probe = new Probe();
    const minute = new Probe();
    const st = newStats();
    const total = soak ? o.soakMinutes * 60 : o.duration;
    probe.start();
    minute.start();
    const stopDrive = drive(ps, st, { pingMs: 5000, actions: true });
    const ch = o.churn ? churn(srv, ps, o.churn) : null;
    const heap: number[] = [];
    const handles = (): number => (process as any)._getActiveHandles?.().length ?? -1;
    const timersNow = (): number => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
    const h0 = handles();
    const t0 = timersNow();
    log(name, `holding the sockets for ${total} s (adaptive presence, ping every 5 s, occasional hint request and wrong answer)`);
    for (let done = 0; done < total; ) {
      const step = soak ? Math.min(60, total - done) : total;
      await sleep(step * 1000);
      done += step;
      if (!soak) break;
      const lag = minute.p95();
      minute.start();
      const h = liveHeapMb();
      heap.push(h);
      log(name, `t=${r1(done / 60)}m rss=${r1(process.memoryUsage().rss / 1048576)} MB heap=${h} MB (after GC) lag p95=${lag} ms ` +
        `sockets client ${ps.filter(isUp).length} / server ${srv.app!.io.of('/play').sockets.size} handles=${handles()} timers=${timersNow()}`);
    }
    stopDrive();
    ch?.stop();
    probe.stop();
    minute.stop();
    const end = ps.filter(isUp).length;
    const errors = countErrors(ps, st);
    const lag = probe.p95();
    const checks: [string, boolean][] = [
      [`connected at start >= 99% (${b.connected}/${n})`, b.connected >= Math.ceil(n * 0.99)],
      [`connected at end >= 99% (${end}/${n})`, end >= Math.ceil(n * 0.99)],
      [`errors = 0 (${errors})`, errors === 0],
      [`ping p95 < 100 ms (${p95(st.ping)})`, p95(st.ping) < 100],
      [`loop lag p95 < 100 ms (${lag})`, lag < 100],
    ];
    let key = `sockets ${end}/${n} | ping p50/p95/max ${lat(st.ping)} | lag p95 ${lag} ms (max ${probe.max()}) | errors ${errors} | server tick p95 ${srv.app!.mgr.tickSummary().p95Ms} ms | actions ${JSON.stringify(st.acks)}`;
    if (ch) key += ` | churn reconnects ${ch.count()}`;
    if (soak) {
      const bm = o.soakMinutes >= 6 ? 5 : Math.max(1, Math.floor(o.soakMinutes / 2));
      const base = heap[bm - 1];
      const last = heap[heap.length - 1];
      const growth = r1(((last - base) / base) * 100);
      log(name, `memory trend (live heap MB per minute): ${heap.join(' ')}`);
      log(name, `handles ${h0} -> ${handles()}, timers ${t0} -> ${timersNow()}; heap at minute ${bm} ${base} MB -> end ${last} MB = ${growth >= 0 ? '+' : ''}${growth}%`);
      checks.push([`heap growth after minute ${bm} <= 25% (${growth}%)`, growth <= 25]);
      key += ` | heap minute ${bm}->end ${base}->${last} MB (${growth >= 0 ? '+' : ''}${growth}%) | handles ${h0}->${handles()} timers ${t0}->${timersNow()}`;
    }
    return { key, checks };
  });
}

async function stampede(o: Opts, kind: 'prod' | 'inproc'): Promise<Result> {
  const win = pick(o, 30, 10);
  const name = `stampede (${kind === 'prod' ? 'production build' : 'in-process'})`;
  const rule = `${o.sockets} players log in and connect inside ${win} s: >=99% connected, 0 failed logins, login p95 < 2000 ms, all ready within ${win + 5} s, loop lag p95 < 100 ms`;
  return scenario(name, rule, async (c) => {
    const n = o.sockets;
    // Real bcrypt cost (10 rounds) so the login numbers are the event's, not the test's.
    const srv = kind === 'prod' ? await startProd(Math.ceil(n / 4), { rounds: 10 }) : await startInproc(Math.ceil(n / 4), { rounds: 10 });
    c.defer(srv.stop);
    const ps = makePlayers(n);
    c.defer(() => closeAll(ps));
    const probe = new Probe();
    probe.start();
    const t0 = performance.now();
    log(name, `${n} players arriving at random over ${win} s against ${srv.base}`);
    const b = await bring(srv, ps, { spreadMs: win * 1000 });
    probe.stop();
    const logins = ps.filter((p) => p.token).map((p) => p.loginMs);
    const allReady = ps.some((p) => p.readyAt) ? mx(ps.map((p) => p.readyAt)) - t0 : 0;
    const lag = await serverLag(srv, probe);
    const checks: [string, boolean][] = [
      [`connected >= 99% (${b.connected}/${n})`, b.connected >= Math.ceil(n * 0.99)],
      [`failed logins = 0 (${b.loginFail})`, b.loginFail === 0],
      [`login p95 < 2000 ms (${p95(logins)})`, p95(logins) < 2000],
      [`all ready within ${win + 5} s (${sec(allReady)} s)`, allReady <= (win + 5) * 1000],
      [`loop lag p95 < 100 ms (${lag})`, lag < 100],
    ];
    return {
      key: `connected ${b.connected}/${n} | login p50/p95/max ${lat(logins)} | failed logins ${b.loginFail}, failed connects ${b.connectFail} | all ready after ${sec(allReady)} s | server lag p95 ${lag} ms`,
      checks,
    };
  });
}

async function reconnectStorm(o: Opts): Promise<Result> {
  const win = pick(o, 10, 4);
  const rule = `every socket dropped silently at once and back within ${win} s: >=99% reconnected, every team playable within ${win + 5} s, no state lost (phase, solved, hints, roles), server holds exactly the live sockets`;
  return scenario('reconnect-storm', rule, async (c) => {
    const n = o.sockets;
    const srv = await startInproc(Math.ceil(n / 4));
    c.defer(srv.stop);
    const ps = makePlayers(n);
    c.defer(() => closeAll(ps));
    await bring(srv, ps, { batch: 20 });
    await startGames(srv, ps, false);
    await seedState(ps, srv.answers);
    const before = await snap(srv);
    const rolesBefore = ps.map((p) => p.view?.you.role);
    log('reconnect-storm', `${ps.filter(isUp).length} sockets up; dropping all of them now (silent drop, the server still holds the dead sockets)`);
    const dropAt = performance.now();
    const viewsAtDrop = ps.map((p) => p.views);
    for (const p of ps) blackhole(p);
    const playableAt: number[] = [];
    await Promise.all(
      ps.map(async (p, i) => {
        await sleep(Math.random() * win * 1000);
        if ((await connect(srv, p)) && (await waitFor(() => p.views > viewsAtDrop[i], 15000))) playableAt[i] = performance.now();
      }),
    );
    const teams = byTeam(ps);
    const teamTimes = teams.map((m) => (m.every((p) => playableAt[p.i]) ? mx(m.map((p) => playableAt[p.i])) - dropAt : Infinity));
    const allPlayable = mx(teamTimes);
    await sleep(1500);
    const after = await snap(srv);
    const lost: string[] = [];
    for (const [key, a] of before) {
      const z = after.get(key)!;
      if (z.phase !== a.phase || z.solved !== a.solved || z.hintsUsed !== a.hintsUsed || z.hintsLimit !== a.hintsLimit) lost.push(key);
      else if (Math.abs(z.instability - a.instability) > 0.5 || z.timeRemainingMs > a.timeRemainingMs || a.timeRemainingMs - z.timeRemainingMs > (win + 15) * 1000) lost.push(`${key}(gauge/clock)`);
    }
    const rolesLost = ps.filter((p, i) => p.view?.you.role !== rolesBefore[i]).length;
    const offline = teams.filter((m) => m.some((p) => p.view?.members.some((x) => !x.online))).length;
    const serverSockets = srv.app!.io.of('/play').sockets.size;
    const up = ps.filter(isUp).length;
    const errors = ps.reduce((a, p) => a + p.errors, 0);
    const checks: [string, boolean][] = [
      [`reconnected >= 99% (${up}/${n})`, up >= Math.ceil(n * 0.99)],
      [`every team playable within ${win + 5} s (${Number.isFinite(allPlayable) ? sec(allPlayable) : 'never'} s)`, allPlayable <= (win + 5) * 1000],
      [`teams with lost state = 0 (${lost.length}${lost.length ? `: ${lost.slice(0, 3).join(', ')}` : ''})`, lost.length === 0],
      [`players with a changed role = 0 (${rolesLost})`, rolesLost === 0],
      [`teams still showing a member offline = 0 (${offline})`, offline === 0],
      [`server sockets == client sockets (${serverSockets}/${up})`, serverSockets === up],
      [`errors = 0 (${errors})`, errors === 0],
    ];
    return { key: `reconnected ${up}/${n} | all ${teams.length} teams playable ${Number.isFinite(allPlayable) ? sec(allPlayable) : 'never'} s after the drop | teams with lost state ${lost.length} | roles lost ${rolesLost} | server sockets ${serverSockets}`, checks };
  });
}

async function submitBurst(o: Opts): Promise<Result> {
  const ROUNDS = 5;
  const rule = `${ROUNDS} rounds, every team submits in the same second (half right, half wrong): all acks, solved and wrong counts exact, every penalty equal to the gauge formula, instability within 0.1 of the model, submit p95 < 100 ms`;
  return scenario('submit-burst', rule, async (c) => {
    const n = o.sockets;
    const teamsN = Math.ceil(n / 4);
    // The production build in its own process: the latency is then the server's, not the server plus 400 test clients on one event loop.
    const srv = await startProd(teamsN);
    c.defer(srv.stop);
    const ps = makePlayers(n);
    c.defer(() => closeAll(ps));
    await bring(srv, ps, { batch: 20 });
    await startGames(srv, ps, false);
    const teams = byTeam(ps);
    const zone = ZONE_ORDER[0].toLowerCase();
    // The first zone's correct answers in the order a team can give them: p1, then both steps of p2.
    const script = [`${zone}p1`, `${zone}p2`, `${zone}p2`];
    const answers = [srv.answers[`${zone}p1`][0], srv.answers[`${zone}p2`][0], srv.answers[`${zone}p2`][1]];
    const g = GAME.gauge;
    const model = teams.map(() => ({ right: 0, wrongs: 0, solved: 0, streak: 0, delta: 0, bad: 0 }));
    const before = await snap(srv);
    const t0 = Date.now();
    const times: number[] = [];
    let missing = 0;
    for (let r = 0; r < ROUNDS; r++) {
      await sleep(3000);
      const calls = teams.map((members, ti) => {
        const actor = members[r % members.length];
        const correct = (ti + r) % 2 === 0;
        const payload = correct ? { puzzleId: script[model[ti].right], answer: answers[model[ti].right] } : { puzzleId: `${zone}p2`, answer: `WRONG-${r}` };
        return { actor, ti, correct, payload };
      });
      const acks = await Promise.all(calls.map((x) => call(x.actor, 'puzzle:submit', x.payload)));
      calls.forEach((x, i) => {
        const a = acks[i];
        const m = model[x.ti];
        if (!a.ok) return void missing++;
        times.push(a.ms);
        const res = x.actor.lastResult;
        if (x.correct) {
          if (res?.ok !== true) return void m.bad++;
          const solvedNow = x.payload.puzzleId === `${zone}p1` || m.right === 2;
          if (x.payload.puzzleId === `${zone}p2`) m.streak = 0;
          m.right++;
          if (solvedNow) {
            m.solved++;
            m.delta -= g.reliefPuzzle;
          }
        } else {
          m.streak++;
          m.wrongs++;
          const pen = Math.min(g.wrongCap, g.wrongBase * g.wrongEscalation ** (m.streak - 1));
          m.delta += pen;
          if (res?.ok !== false || res.penalty !== Math.round(pen * 100) / 100) m.bad++;
        }
      });
    }
    await sleep(1500);
    const dtMin = (Date.now() - t0) / 60000;
    const drift = (ps[0].view?.clock?.driftPerMin ?? 0) * dtMin;
    const after = await snap(srv);
    const rep = await report(srv);
    let wrongCounts = 0;
    let solvedCounts = 0;
    let maxDev = 0;
    teams.forEach((_, ti) => {
      const key = `team-${ti + 1}`;
      const m = model[ti];
      if (rep.get(key)?.wrongs !== m.wrongs) wrongCounts++;
      if (after.get(key)?.solved !== m.solved) solvedCounts++;
      maxDev = Math.max(maxDev, Math.abs(after.get(key)!.instability - (before.get(key)!.instability + m.delta + drift)));
    });
    const badPenalty = model.filter((m) => m.bad > 0).length;
    const dev = Math.round(maxDev * 1000) / 1000;
    const checks: [string, boolean][] = [
      [`all ${teamsN * ROUNDS} submits acked (${missing} missing)`, missing === 0],
      [`teams with a wrong-answer count off the model = 0 (${wrongCounts})`, wrongCounts === 0],
      [`teams with a solved count off the model = 0 (${solvedCounts})`, solvedCounts === 0],
      [`teams with a result or penalty off the formula = 0 (${badPenalty})`, badPenalty === 0],
      [`max instability deviation <= 0.1 (${dev})`, maxDev <= 0.1],
      [`submit p95 < 100 ms (${p95(times)})`, p95(times) < 100],
    ];
    return { key: `${teamsN} teams x ${ROUNDS} rounds (production build) | submit p50/p95/max ${lat(times)} | wrong-count mismatches ${wrongCounts}, solved mismatches ${solvedCounts}, penalty mismatches ${badPenalty} | max instability deviation ${dev}`, checks };
  });
}

async function hintBurst(o: Opts): Promise<Result> {
  const rule = 'all 4 players of every team ask for a hint in the same instant, 7 rounds: at most 1 granted per team per round, used never above the budget of 10, granted + 5 pre-spent == used == recorded hint requests';
  return scenario('hint-burst', rule, async (c) => {
    const n = o.sockets;
    const teamsN = Math.ceil(n / 4);
    // 60x game time: the 90 s hint cooldown passes in 1.5 s, so one run can reach the end of the budget.
    const srv = await startInproc(teamsN, { timeScale: 60 });
    c.defer(srv.stop);
    const ps = makePlayers(n);
    c.defer(() => closeAll(ps));
    await bring(srv, ps, { batch: 20 });
    await startGames(srv, ps, false);
    const PRE = 5;
    // A zone has only two hintable puzzles (3 tiers each), so 5 hints are spent directly in the temp database to put every team 5 from the cap.
    srv.app!.db.run('UPDATE team_state SET hints_used = ?', PRE);
    const zone = ZONE_ORDER[0].toLowerCase();
    const targets = [`${zone}p1`, `${zone}p2`, `${zone}p1`, `${zone}p2`, `${zone}p1`, `${zone}p2`, `${zone}p2`];
    const teams = byTeam(ps);
    const granted = teams.map(() => 0);
    const reasons: Record<string, number> = {};
    const times: number[] = [];
    let maxUsed = 0;
    let overshoot = 0;
    let perRoundOver = 0;
    for (let r = 0; r < targets.length; r++) {
      await sleep(2300);
      const acks = await Promise.all(ps.map((p) => call(p, 'hint:request', { puzzleId: targets[r] })));
      const perTeam = teams.map(() => 0);
      acks.forEach((a, i) => {
        times.push(a.ms);
        tally(reasons, a.error ?? 'granted');
        if (a.ok) {
          perTeam[ps[i].team - 1]++;
          granted[ps[i].team - 1]++;
        }
      });
      perRoundOver += perTeam.filter((x) => x > 1).length;
      for (const t of (await snap(srv)).values()) {
        maxUsed = Math.max(maxUsed, t.hintsUsed);
        if (t.hintsUsed > t.hintsLimit) overshoot++;
      }
    }
    await sleep(500);
    const after = await snap(srv);
    const rep = await report(srv);
    let doubleCounted = 0;
    let off = 0;
    teams.forEach((_, ti) => {
      const key = `team-${ti + 1}`;
      if (after.get(key)!.hintsUsed !== PRE + granted[ti]) doubleCounted++;
      if (rep.get(key)?.hints !== granted[ti]) off++;
    });
    const unexpected = Object.keys(reasons).filter((k) => !['granted', 'cooldown', 'hint_pending', 'no_team_hints', 'no_hints_left'].includes(k));
    const checks: [string, boolean][] = [
      [`teams granted more than 1 hint in one round = 0 (${perRoundOver})`, perRoundOver === 0],
      [`budget never exceeded: max used ${maxUsed} <= 10, over-limit observations ${overshoot}`, maxUsed <= 10 && overshoot === 0],
      [`teams whose used count != pre-spent + granted = 0 (${doubleCounted})`, doubleCounted === 0],
      [`teams whose recorded hint requests != granted = 0 (${off})`, off === 0],
      [`every team reached the cap exactly: ${granted.filter((x) => x === 10 - PRE).length}/${teamsN} granted ${10 - PRE}`, granted.every((x) => x === 10 - PRE)],
      [`only the expected refusals (${unexpected.join(', ') || 'none'})`, unexpected.length === 0],
    ];
    return { key: `${teamsN} teams x 7 rounds x 4 players | outcomes ${JSON.stringify(reasons)} | max hints used ${maxUsed}/10 | double-counted ${doubleCounted} | request latency p50/p95/max ${lat(times)}`, checks };
  });
}

async function crisisStorm(o: Opts): Promise<Result> {
  const rule = `a Director event forced into every room at once, then a meltdown in every room: >=95% of rooms hit by each, >=99% of players told, first-to-last delivery spread < 1000 ms, loop lag p95 < 100 ms, tick p95 within its ${GAME.tickBudgetMs} ms budget`;
  return scenario('crisis-storm', rule, async (c) => {
    const n = o.sockets;
    const srv = await startInproc(Math.ceil(n / 4));
    c.defer(srv.stop);
    const ps = makePlayers(n);
    c.defer(() => closeAll(ps));
    await bring(srv, ps, { batch: 20 });
    await startGames(srv, ps, true);
    const st = newStats();
    const stopDrive = drive(ps, st, { pingMs: 2000, actions: false });
    c.defer(stopDrive);
    await sleep(3000);
    const rooms = [...srv.app!.mgr.rooms.values()];
    const types = ['pipe_burst', 'panic_mode', 'locked_console', 'flicker'] as const;
    const probe = new Probe();
    probe.start();
    // Test hook: schedule the event as the Director itself would, due at once, in every room in one synchronous loop.
    rooms.forEach((room, i) => {
      const d = room.s.director!;
      d.active = null;
      d.next = { type: types[i % types.length], at: room.gt() + 400, telegraphMs: 300, durationMs: 15000, points: 0, lockSeconds: 0, said: false, telegraphed: false };
    });
    const t0 = performance.now();
    await waitFor(() => ps.every((p) => p.directorAt), 8000, 50);
    const got = ps.filter((p) => p.directorAt);
    const roomsHit = byTeam(ps).filter((m) => m.some((p) => p.directorAt)).length;
    const dTimes = got.map((p) => p.directorAt - t0);
    const dSpread = dTimes.length ? mx(dTimes) - mn(dTimes) : Infinity;
    log('crisis-storm', `director event: ${roomsHit}/${rooms.length} rooms, ${got.length}/${n} players told, spread ${r1(dSpread)} ms`);
    await sleep(1500);
    // Test hook: push every gauge to 100; the next scheduler tick ends each game with a meltdown.
    for (const room of rooms) room.s.instability = 100;
    const m0 = performance.now();
    await waitFor(() => ps.every((p) => p.meltdownAt), 8000, 50);
    const mGot = ps.filter((p) => p.meltdownAt);
    const mRooms = byTeam(ps).filter((m) => m.some((p) => p.meltdownAt)).length;
    const mTimes = mGot.map((p) => p.meltdownAt - m0);
    const mSpread = mTimes.length ? mx(mTimes) - mn(mTimes) : Infinity;
    probe.stop();
    const lag = probe.p95();
    const tick = srv.app!.mgr.tickSummary();
    const checks: [string, boolean][] = [
      [`rooms hit by the Director event >= 95% (${roomsHit}/${rooms.length})`, roomsHit >= Math.ceil(rooms.length * 0.95)],
      [`players told of the event >= 99% (${got.length}/${n})`, got.length >= Math.ceil(n * 0.99)],
      [`event delivery spread < 1000 ms (${r1(dSpread)})`, dSpread < 1000],
      [`rooms melted down >= 95% (${mRooms}/${rooms.length})`, mRooms >= Math.ceil(rooms.length * 0.95)],
      [`players told of the meltdown >= 99% (${mGot.length}/${n})`, mGot.length >= Math.ceil(n * 0.99)],
      [`meltdown delivery spread < 1000 ms (${r1(mSpread)})`, mSpread < 1000],
      [`loop lag p95 < 100 ms (${lag})`, lag < 100],
      [`tick p95 <= ${GAME.tickBudgetMs} ms (${tick.p95Ms})`, tick.p95Ms <= GAME.tickBudgetMs],
    ];
    return {
      key: `Director event: ${roomsHit}/${rooms.length} rooms, fan-out spread ${r1(dSpread)} ms | meltdown: ${mRooms}/${rooms.length} rooms, spread ${r1(mSpread)} ms (first ${r1(mn(mTimes))}, last ${r1(mx(mTimes))} ms after trigger) | lag p95 ${lag} ms (max ${probe.max()}) | tick p95/max ${tick.p95Ms}/${tick.maxMs} ms`,
      checks,
    };
  });
}

/** Solves the first `zones` zones of every room through the sockets, the four players taking turns, so every sabotage is legal there. Returns how many rooms did not get that far. */
async function advanceZones(srv: Srv, ps: Player[], zones: number): Promise<number> {
  const mgr = srv.app!.mgr;
  let stuck = 0;
  await Promise.all(
    byTeam(ps).map(async (members, k) => {
      const room = mgr.byKey.get(`team-${k + 1}`)!;
      await sleep(Math.random() * 8000);
      for (let turn = 0; room.s.zoneIdx < zones && turn < 80; turn++) {
        const p = members[turn % members.length];
        const next = nextCorrect(p.view, srv.answers);
        if (next) await call(p, 'puzzle:submit', next);
        await sleep(800);
      }
      if (room.s.zoneIdx < zones) stuck++;
    }),
  );
  return stuck;
}

const STORM_IDS = ['humiliationLock', 'consoleShuffle', 'privateLies', 'fakeVictory', 'cornerHuddle', 'detained', 'plateOrder', 'fireFloor'] as const;
const WORLD_IDS: readonly SabotageId[] = ['cornerHuddle', 'detained', 'plateOrder', 'fireFloor'];

/**
 * The bots in sabotage-storm obey the world sabotages like players would: they walk (70 px/s, under the server's speed
 * limit, with presence from `drive`, fast while the view says `presenceFast`), hold in the zone, step on their own plate when it is their turn and flee a
 * burning floor (four in five do). Arriving somewhere is also reported reliably, as the client does, and a holder lets go
 * for a beat now and then, as a laggy client would. Returns the stop function.
 */
function worldBots(ps: Player[], acts: Record<string, number>): () => void {
  for (const p of ps) p.pos = spawnSpot(p.role);
  const holding = new Set<number>();
  const reported = new Map<number, string>();
  const busy = new Set<number>();
  const fleeing = new Set<number>();
  const send = (p: Player, event: string, payload: object, ok: () => void = () => {}): void => {
    busy.add(p.i);
    void call(p, event, payload).then((r) => {
      busy.delete(p.i);
      tally(acts, `${event}:${r.error ?? 'ok'}`);
      if (r.ok) ok();
    });
  };
  /** One 100 ms step toward x, y. True once there; then the spot is reported once. */
  const goTo = (p: Player, x: number, y: number): boolean => {
    const at = p.pos!;
    const d = Math.hypot(x - at.x, y - at.y);
    if (d > 7) {
      at.x += ((x - at.x) * 7) / d;
      at.y += ((y - at.y) * 7) / d;
      return false;
    }
    at.x = x;
    at.y = y;
    const key = `${x},${y}`;
    if (reported.get(p.i) !== key) {
      reported.set(p.i, key);
      send(p, 'sabotage:pos', { x, y });
    }
    return true;
  };
  const teams = byTeam(ps);
  const timer = setInterval(() => {
    for (const members of teams) {
      for (const p of members) {
        const v = p.view;
        if (!v || !p.pos || !isUp(p) || busy.has(p.i)) continue;
        const w = v.sabotage;
        if (v.phase !== 'PLAYING') continue;
        let zone = w.huddle?.zone ?? null;
        if (w.detained) {
          if (w.detained.username === p.username) {
            p.pos = { x: w.detained.x, y: w.detained.y };
            continue;
          }
          const rescuers = members.filter((m) => m.username !== w.detained!.username && isUp(m)).slice(0, 2);
          if (rescuers.includes(p)) zone = w.detained.zone;
        }
        if (zone) {
          const there = goTo(p, Math.round((zone.x0 + zone.x1) / 2), zone.y);
          if (!there) continue;
          if (!holding.has(p.i)) send(p, 'hold:start', { x: p.pos.x, y: p.pos.y }, () => holding.add(p.i));
          else if (Math.random() < 0.01) {
            acts.jitters = (acts.jitters ?? 0) + 1;
            holding.delete(p.i);
            send(p, 'hold:end', {});
          }
          continue;
        }
        // Not needed at the zone any more: let go. Once the sabotage is over the server has let go already, as the client assumes.
        if (holding.delete(p.i) && (w.huddle || w.detained)) {
          send(p, 'hold:end', {});
          continue;
        }
        if (w.plates) {
          const mine = w.plates.plates.find((pl) => pl.role === p.role);
          if (!mine) continue;
          // Only the reader's view has the order; the reader tells the team, so a bot takes it from whoever has it.
          const order = members.find((m) => m.view?.sabotage.order)?.view?.sabotage.order ?? [];
          const next = order.find((r) => !w.plates!.done.includes(r));
          // Wait beside the plate, on the side one comes from, until it is one's turn; then step on and stay.
          const side = p.pos.x < mine.x ? -14 : 14;
          if (w.plates.done.includes(p.role) || next === p.role) goTo(p, mine.x, mine.y);
          else goTo(p, mine.x + side, mine.y);
          continue;
        }
        if (w.fire && p.i % 5 !== 0) {
          // On the burning floor, or on the way off it: keep going to the other floor.
          const safe = FLOOR_Y[w.fire.floor === 'upper' ? 'lower' : 'upper'];
          if (Math.abs(p.pos.y - FLOOR_Y[w.fire.floor]) < 3 || fleeing.has(p.i)) {
            fleeing.add(p.i);
            if (goTo(p, Math.round(p.pos.x), safe)) fleeing.delete(p.i);
          }
        }
      }
    }
  }, 100);
  return () => clearInterval(timer);
}

/** Every room in Zone 3 is due a sabotage in the same second, a quarter of the rooms for each kind. The valves must spread the starts out. */
async function sabotageStorm(o: Opts): Promise<Result> {
  const n = o.sockets;
  const cap = SABOTAGE.startCapPerSecond;
  const name = `sabotage-storm ${n}`;
  const rule = `${n} players in ${Math.ceil(n / 4)} rooms, all in Zone 3, every room due a sabotage in the same second (an eighth each of Humiliation Lock, Console Shuffle, Private Lies, Fake Victory, Corner Huddle, Detained, Plate Order and Fire Floor; the bots walk, hold and step with real position inputs): >=95% of rooms start theirs and every one ends, at most ${cap} starts in any one second, >=99% of the players in a room with a public sabotage are told and a room is told within 1000 ms, a whisper reaches only its target, consoles are back after the shuffle, >=90% of the huddles, cells and plate orders are beaten by the bots, errors 0, loop lag p95 < 100 ms, tick p95 within its ${GAME.tickBudgetMs} ms budget`;
  return scenario(name, rule, async (c) => {
    const srv = await startInproc(Math.ceil(n / 4));
    c.defer(srv.stop);
    const mgr = srv.app!.mgr;
    const ps = makePlayers(n);
    c.defer(() => closeAll(ps));
    const b = await bring(srv, ps, { batch: 20 });
    log(name, `connected ${b.connected}/${n} in ${sec(b.ms)} s`);
    await startGames(srv, ps, false);
    const st = newStats();
    c.defer(drive(ps, st, { pingMs: 5000, actions: false }));
    const teams = byTeam(ps);
    const rooms = teams.map((_, k) => mgr.byKey.get(`team-${k + 1}`)!);
    const idOf = (k: number): SabotageId => STORM_IDS[k % STORM_IDS.length];
    const stuckZones = await advanceZones(srv, ps, 2);
    log(name, `${rooms.length - stuckZones}/${rooms.length} rooms are in Zone 3`);
    await adm(srv, 'PUT', '/api/admin/settings', { directorEnabled: true });

    // The players obey MURPHY: a locked player types the sentence out, and half of the whispered players press the fake button.
    const acts = { typed: 0, typeFailed: 0, pressed: 0, pressFailed: 0, ignored: 0 };
    const busy = new Set<number>();
    const behave = setInterval(() => {
      for (const p of ps) {
        const sab = p.view?.sabotage;
        if (!sab || busy.has(p.i) || !isUp(p)) continue;
        if (sab.lock) {
          const sentence = sab.lock.sentence;
          busy.add(p.i);
          void (async () => {
            await sleep(rnd(500, 2500));
            for (let i = 0; i < SABOTAGE.humiliationLock.repeats; i++) {
              const r = await call(p, 'sabotage:typed', { text: sentence });
              if (r.ok) acts.typed++;
              else acts.typeFailed++;
              await sleep(2100); // the server allows one attempt every 2 s per player
            }
            await waitFor(() => !p.view?.sabotage.lock, 10000, 250);
            busy.delete(p.i);
          })();
        } else if (sab.lie) {
          busy.add(p.i);
          const press = Math.random() < 0.5;
          void (async () => {
            if (press) {
              await sleep(rnd(1000, 8000));
              const r = await call(p, 'sabotage:press');
              if (r.ok) acts.pressed++;
              else acts.pressFailed++;
            } else acts.ignored++;
            await waitFor(() => !p.view?.sabotage.lie, 60000, 250);
            busy.delete(p.i);
          })();
        }
      }
    }, 250);
    c.defer(() => clearInterval(behave));
    const world: Record<string, number> = {};
    c.defer(worldBots(ps, world));

    // Watch every room for its sabotage, and the valves, 40 times a second. A room that never gets one (a valve turned it into a
    // flicker, or the fake victory gave up) goes in `skipped`. A start and the Director dealing it are one synchronous step, so
    // a room with no sabotage and nothing left to deal was skipped.
    const seen = new Map<number, { id: SabotageId; at: number; end: number }>();
    const skipped = new Set<number>();
    let maxStarts = 0;
    let startedWhileShed = 0;
    let wasShedding = false;
    let armed = false;
    let gateLag = 0;
    let shedFirst = -1;
    let shedMs = 0;
    let last = performance.now();
    // Once a second: the lag the shedder saw, and this process's own loop lag, side by side.
    const trace: { at: number; gate: number; shed: boolean; loop: number }[] = [];
    const second = new Probe();
    second.start();
    let traceSec = -1;
    const watch = setInterval(() => {
      const now = performance.now();
      const dt = now - last;
      last = now;
      const status = mgr.sabotageStatus();
      rooms.forEach((room, k) => {
        const run = room.s.sabotage;
        const s = seen.get(k);
        if (run && !s) {
          seen.set(k, { id: run.id, at: now, end: 0 });
          if (status.shedding && wasShedding) startedWhileShed++;
        } else if (!run && s && !s.end) s.end = now;
        else if (!run && !s && armed) {
          const fv = room.s.fakeVictory;
          if (idOf(k) === 'fakeVictory' ? fv.count > 0 && fv.fireAt === null : room.s.director!.next === null) skipped.add(k);
        }
      });
      wasShedding = status.shedding;
      maxStarts = Math.max(maxStarts, status.startsThisSecond);
      gateLag = Math.max(gateLag, status.lagP95Ms);
      if (status.shedding) {
        if (shedFirst < 0) shedFirst = now;
        shedMs += dt;
      }
      if (Math.floor(now / 1000) !== traceSec) {
        traceSec = Math.floor(now / 1000);
        trace.push({ at: now, gate: status.lagP95Ms, shed: status.shedding, loop: second.p95() });
        second.start();
      }
    }, 25);
    c.defer(() => {
      clearInterval(watch);
      second.stop();
    });

    // Start from a calm server: the shedder may still be holding back after the zone-solving burst.
    const calm = await waitFor(() => !mgr.sabotageStatus().shedding, 60_000, 250);
    log(name, `sabotage shedder calm before the trigger: ${calm}`);
    await sleep(2500); // past the per-player submit limit, views settled
    gateLag = 0;
    shedFirst = -1;
    shedMs = 0;
    maxStarts = 0;
    for (const p of ps) p.directorAt = 0;
    mgr.tickStats.samples.length = 0;
    mgr.tickStats.maxMs = 0;
    const probe = new Probe();
    probe.start();
    const t0 = performance.now();
    // Test hook: in every room at once, schedule the event as the Director would, so its line comes in a second (lineLeadMs ahead
    // of the event). The Director adds each room's own jitter on top, and the cap decides who starts in which second. Fake Victory is
    // not dealt by the Director: its rooms are armed instead, and the first correct answer starts the countdown.
    rooms.forEach((room, k) => {
      const d = room.s.director!;
      d.active = null;
      d.budget.events = 0;
      const id = idOf(k);
      const base = { telegraphMs: 500, points: 0, lockSeconds: 0, said: false, telegraphed: false };
      if (id === 'fakeVictory') {
        d.next = { ...base, type: 'flicker', at: room.gt() + 3_600_000, durationMs: 15000 };
        room.s.fakeVictory = { count: 0, need: 1, fireAt: null };
      } else {
        d.next = { ...base, type: SABOTAGE_EVENT[id], at: room.gt() + DIRECTOR.lineLeadMs + 1000, durationMs: DIRECTOR.events[SABOTAGE_EVENT[id]].durationMs };
      }
    });
    armed = true;
    await Promise.all(
      teams.map(async (members, k) => {
        if (idOf(k) !== 'fakeVictory') return;
        for (const p of members) {
          const next = nextCorrect(p.view, srv.answers);
          if (!next) continue;
          await call(p, 'puzzle:submit', next);
          return;
        }
      }),
    );
    const finished = await waitFor(() => rooms.every((_, k) => skipped.has(k) || (seen.get(k)?.end ?? 0) > 0), 180_000, 200);
    await sleep(1500); // the last views
    probe.stop();

    const lag = probe.p95();
    const tick = mgr.tickSummary();
    const errors = countErrors(ps, st);
    const left = mgr.sabotageStatus().running.length;
    const started = seen.size;
    const lastStart = started ? mx([...seen.values()].map((s) => s.at)) - t0 : Infinity;
    const ran = (id: SabotageId): number => [...seen.values()].filter((s) => s.id === id).length;
    const want = (id: SabotageId): number => rooms.filter((_, k) => idOf(k) === id).length;
    // A public sabotage is announced to the whole team (Private Lies is silent on purpose, and whispers to one socket).
    const told = { players: 0, expect: 0 };
    const spread: number[] = [];
    const latency: number[] = [];
    teams.forEach((members, k) => {
      const s = seen.get(k);
      if (!s || s.id === 'privateLies') return;
      const got = members.filter((p) => p.directorAt);
      told.expect += members.length;
      told.players += got.length;
      if (got.length) spread.push(mx(got.map((p) => p.directorAt)) - mn(got.map((p) => p.directorAt)));
      for (const p of got) latency.push(Math.max(0, p.directorAt - s.at));
    });
    let whispered = 0;
    let whisperWrong = 0;
    teams.forEach((members, k) => {
      const w = members.filter((p) => p.whispers > 0).length;
      whispered += w;
      if (w !== (seen.get(k)?.id === 'privateLies' ? 1 : 0)) whisperWrong++;
    });
    const shuffled = teams.flatMap((members, k) => (seen.get(k)?.id === 'consoleShuffle' ? members : []));
    const restored = shuffled.filter((p) => p.view?.you.console === p.role).length;
    // World sabotages: how each one ended, as the room's players were told. Fire Floor always runs its course.
    const ended = (id: SabotageId, reason: string): number => teams.filter((members, k) => seen.get(k)?.id === id && members.some((p) => p.endReason === reason)).length;
    const beatable = WORLD_IDS.filter((id) => id !== 'fireFloor');
    const beaten = beatable.reduce((a, id) => a + ended(id, 'cleared'), 0);
    const tried = beatable.reduce((a, id) => a + ran(id), 0);
    const melted = rooms.filter((r) => r.s.phase === 'ENDED').length;
    const worldKey = WORLD_IDS.map((id) => `${id} ${ran(id)}/${want(id)}${id === 'fireFloor' ? '' : ` beaten ${ended(id, 'cleared')}`}`).join(', ');
    const inputs = Object.entries(world).map(([k, v]) => `${k} ${v}`).join(', ');
    const checks: [string, boolean][] = [
      [`rooms that started their sabotage >= 95% (${started}/${rooms.length})`, started >= Math.ceil(rooms.length * 0.95)],
      [`every sabotage ended and none is left running (finished ${finished}, ${left} left)`, finished && left === 0],
      [`starts in any one second <= ${cap} (${maxStarts})`, maxStarts <= cap],
      [`no sabotage starts while the shedder is on (${startedWhileShed})`, startedWhileShed === 0],
      [`players told of a public sabotage >= 99% (${told.players}/${told.expect})`, told.players >= Math.ceil(told.expect * 0.99)],
      [`delivery spread inside a room < 1000 ms (max ${r1(mx(spread))})`, mx(spread) < 1000],
      [`a whisper reaches only its target (rooms where it did not: ${whisperWrong})`, whisperWrong === 0],
      [`consoles back after the shuffle >= 99% (${restored}/${shuffled.length})`, restored >= Math.ceil(shuffled.length * 0.99)],
      [`huddles, cells and plate orders beaten >= 90% (${beaten}/${tried})`, beaten >= Math.ceil(tried * 0.9)],
      [`errors = 0 (${errors})`, errors === 0],
      [`loop lag p95 < 100 ms (${lag})`, lag < 100],
      [`tick p95 <= ${GAME.tickBudgetMs} ms (${tick.p95Ms})`, tick.p95Ms <= GAME.tickBudgetMs],
    ];
    const typed = `typed ${acts.typed}${acts.typeFailed ? ` (refused ${acts.typeFailed})` : ''}, pressed ${acts.pressed}${acts.pressFailed ? ` (refused ${acts.pressFailed})` : ''}, ignored ${acts.ignored}`;
    if (checks.some(([, ok]) => !ok)) {
      log(name, `per second after the trigger, shedder lag / own loop lag in ms (S = shedding): ${trace.filter((x) => x.at >= t0).slice(0, 120).map((x) => `${Math.round((x.at - t0) / 1000)}s ${x.gate}/${x.loop}${x.shed ? 'S' : ''}`).join(', ')}`);
    }
    return {
      key: `rooms ${started}/${rooms.length} started, ${skipped.size} turned into a flicker or given up (lock ${ran('humiliationLock')}/${want('humiliationLock')}, shuffle ${ran('consoleShuffle')}/${want('consoleShuffle')}, lies ${ran('privateLies')}/${want('privateLies')}, fake victory ${ran('fakeVictory')}/${want('fakeVictory')}) / last start ${sec(lastStart)} s after the trigger, most starts in one second ${maxStarts} (cap ${cap}), shedder ${shedFirst < 0 ? 'never on' : `on for ${sec(shedMs)} s from ${sec(shedFirst - t0)} s`} (lag it saw: max ${r1(gateLag)} ms, limit ${SABOTAGE.loadShed.lagMs}) / public sabotage told ${told.players}/${told.expect}, spread inside a room p95/max ${p95(spread)}/${r1(mx(spread))} ms, start to delivery p50/p95/max ${lat(latency)} / whispers: ${whispered} players, ${whisperWrong} rooms wrong / shuffle consoles back ${restored}/${shuffled.length} / players ${typed} / world: ${worldKey}, rooms melted ${melted} / world inputs: ${inputs} / errors ${errors} / lag p95 ${lag} ms (max ${probe.max()}) / tick p95/max ${tick.p95Ms}/${tick.maxMs} ms`,
      checks,
    };
  });
}

interface Viewer {
  sock: Socket;
  up: boolean;
  grid: number;
  board: number;
  reorders: number;
  order: string;
  states: number;
}
function viewer(srv: Srv, ns: 'screen' | 'admin'): Viewer {
  const sock = io(`${srv.base}/${ns}`, { auth: ns === 'screen' ? { key: SCREEN } : { token: ADMIN }, transports: ['websocket'], reconnection: false, forceNew: true });
  const v: Viewer = { sock, up: false, grid: 0, board: 0, reorders: 0, order: '', states: 0 };
  sock.on('connect', () => void (v.up = true));
  sock.on('disconnect', () => void (v.up = false));
  sock.on('grid:snapshot', () => void v.grid++);
  sock.on('admin:state', () => void v.states++);
  sock.on('leaderboard', (b: { rows: { teamName: string }[] }) => {
    v.board++;
    const order = b.rows.map((r) => r.teamName).join('|');
    if (v.order && order !== v.order) v.reorders++;
    v.order = order;
  });
  return v;
}

async function screenViewers(o: Opts): Promise<Result> {
  const dur = pick(o, 45, 15);
  const rule = '400 players + 30 /screen + 5 /admin clients: all connected, every viewer gets >= 0.8 updates/s, leaderboard reorders seen and identical on every screen, ping p95 < 100 ms, loop lag p95 < 100 ms, 0 errors';
  return scenario('screen-viewers', rule, async (c) => {
    const n = o.sockets;
    const srv = await startInproc(Math.ceil(n / 4));
    c.defer(srv.stop);
    const ps = makePlayers(n);
    c.defer(() => closeAll(ps));
    await bring(srv, ps, { batch: 20 });
    await startGames(srv, ps, true);
    const screens = Array.from({ length: 30 }, () => viewer(srv, 'screen'));
    const admins = Array.from({ length: 5 }, () => viewer(srv, 'admin'));
    c.defer(() => [...screens, ...admins].forEach((v) => v.sock.disconnect()));
    await waitFor(() => [...screens, ...admins].every((v) => v.up), 15000);
    await sleep(1500);
    const g0 = screens.map((v) => v.grid);
    const b0 = screens.map((v) => v.board);
    const a0 = admins.map((v) => v.states);
    const r0 = screens.map((v) => v.reorders);
    const st = newStats();
    const probe = new Probe();
    probe.start();
    const stopDrive = drive(ps, st, { pingMs: 5000, actions: true });
    // Stimulus: every 3 s, 8 random teams solve a step, so completion percentages (and the leaderboard order) move.
    const teams = byTeam(ps);
    const solver = setInterval(() => {
      for (let k = 0; k < 8; k++) {
        const m = teams[Math.floor(Math.random() * teams.length)];
        const actor = m[Math.floor(Math.random() * m.length)];
        const nc = isUp(actor) ? nextCorrect(actor.view, srv.answers) : null;
        if (nc) void call(actor, 'puzzle:submit', nc);
      }
    }, 3000);
    const t0 = performance.now();
    await sleep(dur * 1000);
    const secs = (performance.now() - t0) / 1000;
    clearInterval(solver);
    stopDrive();
    probe.stop();
    const gridRate = screens.map((v, i) => (v.grid - g0[i]) / secs);
    const boardRate = screens.map((v, i) => (v.board - b0[i]) / secs);
    const adminRate = admins.map((v, i) => (v.states - a0[i]) / secs);
    const reorders = screens.map((v, i) => v.reorders - r0[i]);
    const up = ps.filter(isUp).length;
    const errors = countErrors(ps, st);
    const lag = probe.p95();
    const minRate = Math.min(...gridRate, ...boardRate, ...adminRate);
    const rate = (x: number): number => Math.round(x * 100) / 100;
    const checks: [string, boolean][] = [
      [`players connected >= 99% (${up}/${n})`, up >= Math.ceil(n * 0.99)],
      [`30 screens and 5 admins connected (${screens.filter((v) => v.up).length}/30, ${admins.filter((v) => v.up).length}/5)`, screens.every((v) => v.up) && admins.every((v) => v.up)],
      [`slowest update rate >= 0.8/s (${rate(minRate)}/s)`, minRate >= 0.8],
      [`leaderboard reorders seen (${reorders[0]})`, reorders[0] > 0],
      [`reorders identical on every screen (${mn(reorders)}..${mx(reorders)})`, mn(reorders) === mx(reorders)],
      [`ping p95 < 100 ms (${p95(st.ping)})`, p95(st.ping) < 100],
      [`loop lag p95 < 100 ms (${lag})`, lag < 100],
      [`errors = 0 (${errors})`, errors === 0],
    ];
    return {
      key: `players ${up}/${n}, screens 30, admins 5 | screen grid ${rate(gridRate[0])}/s, leaderboard ${rate(boardRate[0])}/s, admin state ${rate(adminRate[0])}/s | reorders in ${r1(secs)} s: ${reorders[0]} | player ping p50/p95/max ${lat(st.ping)} | lag p95 ${lag} ms | errors ${errors}`,
      checks,
    };
  });
}

async function badNetwork(o: Opts): Promise<Result> {
  const bad = pick(o, 30, 10);
  const rule = '10% of players get +300..800 ms and lose 15% of messages: the other 90% keep ping p95 < 100 ms and loop lag p95 < 100 ms; every slow client stays connected, gets the next room update, and is back under 100 ms ping once the network recovers';
  return scenario('bad-network', rule, async (c) => {
    const n = o.sockets;
    const srv = await startInproc(Math.ceil(n / 4));
    c.defer(srv.stop);
    const ps = makePlayers(n);
    c.defer(() => closeAll(ps));
    await bring(srv, ps, { batch: 20 });
    await startGames(srv, ps, true);
    const slow = ps.filter((p) => p.i % 10 === 0);
    for (const p of slow) p.net = { lo: 300, hi: 800, drop: 0.15 };
    const st = newStats();
    const probe = new Probe();
    probe.start();
    const stopDrive = drive(ps, st, { pingMs: 3000, actions: true });
    log('bad-network', `${slow.length} of ${n} players on a bad network for ${bad} s`);
    await sleep(bad * 1000);
    stopDrive();
    probe.stop();
    const lag = probe.p95();
    const stillUp = slow.filter(isUp).length;
    // Network back: clear the impairment, change state in every affected team, and watch the slow clients catch up.
    for (const p of slow) p.net = null;
    const endsBefore = new Map(slow.map((p) => [p.i, p.view?.clock?.endsAt ?? 0]));
    for (const key of new Set(slow.map((p) => `team-${p.team}`))) await adm(srv, 'POST', `/api/admin/teams/${key}/time`, { minutes: 1 });
    const rst = newStats();
    const stopRecovery = drive(slow, rst, { pingMs: 1000, actions: false });
    const caught = await waitFor(() => slow.every((p) => (p.view?.clock?.endsAt ?? 0) > endsBefore.get(p.i)!), 10000, 100);
    await sleep(3000);
    stopRecovery();
    const missed = slow.filter((p) => (p.view?.clock?.endsAt ?? 0) <= endsBefore.get(p.i)!).length;
    const slowSet = new Set(slow);
    const normalErr = ps.filter((p) => !slowSet.has(p)).reduce((a, p) => a + p.errors, 0) + st.fatal;
    const checks: [string, boolean][] = [
      [`normal clients ping p95 < 100 ms (${p95(st.ping)})`, p95(st.ping) < 100],
      [`loop lag p95 < 100 ms (${lag})`, lag < 100],
      [`slow clients still connected (${stillUp}/${slow.length})`, stillUp === slow.length],
      [`slow clients received the post-recovery update (${slow.length - missed}/${slow.length}${caught ? '' : ', timed out'})`, missed === 0],
      [`slow clients ping p95 < 100 ms after recovery (${p95(rst.ping)})`, p95(rst.ping) < 100],
      [`errors on the normal clients = 0 (${normalErr})`, normalErr === 0],
    ];
    return {
      key: `normal ping p50/p95/max ${lat(st.ping)} | slow ping while impaired ${lat(st.slowPing)} | slow recovered ${lat(rst.ping)} | slow connected ${stillUp}/${slow.length}, caught up ${slow.length - missed}/${slow.length} | lag p95 ${lag} ms`,
      checks,
    };
  });
}

async function crashRecovery(o: Opts): Promise<Result> {
  const rule = 'production build killed (SIGKILL) with all players connected, restarted on the same database, everyone reconnects with the old token: >=99% reconnected, no unauthorized, every team playable within 60 s of the kill, phase/solved/hints/gauge/clock restored';
  return scenario('crash-recovery', rule, async (c) => {
    const n = o.sockets;
    const srv = await startProd(Math.ceil(n / 4));
    c.defer(srv.stop);
    const ps = makePlayers(n);
    c.defer(() => closeAll(ps));
    const b = await bring(srv, ps, { batch: 20 });
    log('crash-recovery', `connected ${b.connected}/${n} to the production build`);
    await startGames(srv, ps, true);
    await seedState(ps, srv.answers);
    await sleep(7000); // past one 5 s snapshot, so the stored state is the state we compare to
    const before = await snap(srv);
    const rolesBefore = ps.map((p) => p.view?.you.role);
    for (const p of ps) p.expectClose = true;
    const killAt = performance.now();
    log('crash-recovery', 'killing the server process');
    await srv.kill!();
    // Clients retry every second or so, as the browser client does, until the server is back.
    const deadline = killAt + 90000;
    const playableAt: number[] = [];
    let unauthorized = 0;
    const loops = Promise.all(
      ps.map(async (p, i) => {
        const viewsBefore = p.views;
        while (performance.now() < deadline) {
          await sleep(rnd(800, 1500));
          const probe = io(`${srv.base}/play`, { auth: { token: p.token }, transports: ['websocket'], reconnection: false, forceNew: true });
          const res = await new Promise<string>((resolve) => {
            probe.on('session:ready', () => resolve('ok'));
            probe.on('connect_error', (e) => resolve(e.message));
            setTimeout(() => resolve('timeout'), 5000);
          });
          probe.disconnect();
          if (res === 'unauthorized') {
            unauthorized++;
            return;
          }
          if (res === 'ok') {
            if ((await connect(srv, p)) && (await waitFor(() => p.views > viewsBefore, 15000))) playableAt[i] = performance.now();
            return;
          }
        }
      }),
    );
    await sleep(2000);
    await srv.start!();
    const upAt = performance.now();
    log('crash-recovery', `server healthy again ${sec(upAt - killAt)} s after the kill; players reconnecting`);
    await loops;
    const teams = byTeam(ps);
    const teamTimes = teams.map((m) => (m.every((p) => playableAt[p.i]) ? mx(m.map((p) => playableAt[p.i])) - killAt : Infinity));
    const allPlayable = mx(teamTimes);
    await sleep(1500);
    const after = await snap(srv);
    const rep = await report(srv);
    const bad: string[] = [];
    for (const [key, a] of before) {
      const z = after.get(key)!;
      if (z.phase !== a.phase) bad.push(`${key} phase ${a.phase}->${z.phase}`);
      else if (z.solved !== a.solved) bad.push(`${key} solved ${a.solved}->${z.solved}`);
      else if (z.hintsUsed !== a.hintsUsed || z.hintsLimit !== a.hintsLimit) bad.push(`${key} hints ${a.hintsUsed}/${a.hintsLimit}->${z.hintsUsed}/${z.hintsLimit}`);
      else if (Math.abs(z.instability - a.instability) > 1) bad.push(`${key} gauge ${a.instability}->${z.instability}`);
      // Downtime is not charged to the team: the clock resumes where the last snapshot left it.
      else if (Math.abs(z.timeRemainingMs - a.timeRemainingMs) > 15000) bad.push(`${key} clock ${a.timeRemainingMs}->${z.timeRemainingMs}`);
    }
    const rolesLost = ps.filter((p, i) => p.view?.you.role !== rolesBefore[i]).length;
    const up = ps.filter(isUp).length;
    const wrongsRestored = [...rep.values()].filter((r) => r.wrongs > 0).length;
    const checks: [string, boolean][] = [
      [`reconnected >= 99% (${up}/${n})`, up >= Math.ceil(n * 0.99)],
      [`unauthorized after restart = 0 (${unauthorized})`, unauthorized === 0],
      [`every team playable within 60 s of the kill (${Number.isFinite(allPlayable) ? sec(allPlayable) : 'never'} s)`, allPlayable <= 60000],
      [`teams with state not restored = 0 (${bad.length}${bad.length ? `: ${bad.slice(0, 3).join('; ')}` : ''})`, bad.length === 0],
      [`players with a changed role = 0 (${rolesLost})`, rolesLost === 0],
    ];
    return {
      key: `reconnected ${up}/${n} | server up ${sec(upAt - killAt)} s after kill, every team playable ${Number.isFinite(allPlayable) ? sec(allPlayable) : 'never'} s | teams not restored ${bad.length} (phase, solved, hint budget, gauge, clock) | roles lost ${rolesLost} | unauthorized ${unauthorized} | ${wrongsRestored} teams keep their wrong-answer count`,
      checks,
    };
  });
}

function integrity(file: string): { ok: string; teams: number; snapshots: number } {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return {
      ok: String(db.pragma('integrity_check', { simple: true })),
      teams: (db.prepare('SELECT COUNT(*) c FROM teams').get() as { c: number }).c,
      snapshots: (db.prepare('SELECT COUNT(*) c FROM snapshots').get() as { c: number }).c,
    };
  } finally {
    db.close();
  }
}

async function backupUnderLoad(o: Opts): Promise<Result> {
  const rule = "npm run backup (a separate process) and the server's own /api/admin/backup run while the players are active: both files open and pass PRAGMA integrity_check with every team, longest event-loop stall <= 250 ms";
  return scenario('backup-under-load', rule, async (c) => {
    const n = o.sockets;
    const teamsN = Math.ceil(n / 4);
    const srv = await startInproc(teamsN);
    c.defer(srv.stop);
    const ps = makePlayers(n);
    c.defer(() => closeAll(ps));
    await bring(srv, ps, { batch: 20 });
    await startGames(srv, ps, true);
    const st = newStats();
    const stopDrive = drive(ps, st, { pingMs: 2000, actions: true });
    c.defer(stopDrive);
    const watch = stallWatch();
    c.defer(watch.stop);
    await sleep(pick(o, 10, 4) * 1000);
    const baseStall = watch.max();
    watch.reset();
    const pingsBefore = st.ping.length;
    // 1. The script, as the operator runs it: its own process, same database file, WAL mode.
    const t0 = performance.now();
    const out = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
      const child = spawn(process.execPath, [path.join(CWD, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'scripts/backup.ts'], {
        cwd: CWD, env: { ...process.env, NODE_ENV: 'development', DATA_DIR: srv.dir, DB_FILE: srv.dbFile, LOG_LEVEL: 'warn' },
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => (stdout += d));
      child.stderr.on('data', (d) => (stderr += d));
      child.on('exit', (code) => resolve({ code, stdout, stderr }));
    });
    const scriptMs = performance.now() - t0;
    const scriptStall = watch.max();
    const scriptPings = st.ping.slice(pingsBefore);
    const scriptFile = out.stdout.trim().split(/\r?\n/).pop() ?? '';
    // 2. The server's own backup: it runs VACUUM INTO on the server's thread.
    watch.reset();
    const t1 = performance.now();
    const own = await adm(srv, 'POST', '/api/admin/backup');
    const ownMs = performance.now() - t1;
    const ownStall = watch.max();
    stopDrive();
    const check = (f: string): { ok: string; teams: number; snapshots: number } => {
      try {
        return integrity(f);
      } catch (e) {
        return { ok: `cannot open: ${e}`, teams: 0, snapshots: 0 };
      }
    };
    const a = check(scriptFile);
    const b = check(own.file);
    const checks: [string, boolean][] = [
      [`backup script exit code 0 (${out.code}${out.code ? `: ${out.stderr.slice(-200)}` : ''})`, out.code === 0],
      [`script backup integrity_check ok with ${teamsN} teams (${a.ok}, ${a.teams} teams, ${a.snapshots} snapshots)`, a.ok === 'ok' && a.teams === teamsN && a.snapshots > 0],
      [`server backup integrity_check ok with ${teamsN} teams (${b.ok}, ${b.teams} teams, ${b.snapshots} snapshots)`, b.ok === 'ok' && b.teams === teamsN && b.snapshots > 0],
      [`longest loop stall during the script backup <= 250 ms (${scriptStall})`, scriptStall <= 250],
      [`longest loop stall during the server backup <= 250 ms (${ownStall})`, ownStall <= 250],
    ];
    return {
      key: `script ${r1(scriptMs)} ms: stall max ${scriptStall} ms (baseline ${baseStall}), ping p95 ${p95(scriptPings)} ms, integrity ${a.ok} | server backup ${r1(ownMs)} ms: stall max ${ownStall} ms, integrity ${b.ok}`,
      checks,
    };
  });
}

async function httpAssets(o: Opts): Promise<Result> {
  const rule = `${o.sockets} players load the client at once, no-cache headers on: 0 failed requests, every response no-store + no-cache, page load p95 < 5000 ms, loop lag p95 < 100 ms`;
  return scenario('http-assets', rule, async (c) => {
    const n = o.sockets;
    const dist = path.join(CWD, 'apps', 'client', 'dist');
    if (!fs.existsSync(path.join(dist, 'index.html'))) throw new Error('apps/client/dist is missing: run npm run build:client');
    // index.html plus every script and stylesheet a player's page pulls in; the admin and wall-display bundles are not loaded by players.
    const files = new Set<string>();
    const add = (ref: string): void => {
      if (files.has(ref) || /\/(admin|screen)-/.test(ref) || !fs.existsSync(path.join(dist, ref))) return;
      files.add(ref);
      if (ref.endsWith('.js')) for (const m of fs.readFileSync(path.join(dist, ref), 'utf8').matchAll(/["'`](?:\.\/|\/?assets\/)([\w.-]+\.(?:js|css))["'`]/g)) add(`/assets/${m[1]}`);
    };
    for (const m of fs.readFileSync(path.join(dist, 'index.html'), 'utf8').matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css))"/g)) add(m[1]);
    const list = [...files];
    const size = list.reduce((a, f) => a + fs.statSync(path.join(dist, f)).size, 0) + fs.statSync(path.join(dist, 'index.html')).size;
    // The production build in its own process: its accept queue and event loop are then not shared with 400 test clients.
    const srv = await startProd(Math.ceil(n / 4));
    c.defer(srv.stop);
    log('http-assets', `${list.length + 1} files, ${r1(size / 1024)} KiB per player, ${n} players`);
    const probe = new Probe();
    probe.start();
    const errs: Record<string, number> = {};
    const t0 = performance.now();
    const page = async () => {
      const s = performance.now();
      let bytes = 0;
      let bad = 0;
      let noCache = true;
      const get = async (u: string): Promise<void> => {
        try {
          const res = await fetch(srv.base + u);
          bytes += (await res.arrayBuffer()).byteLength;
          if (!res.ok) bad++;
          const cc = res.headers.get('cache-control') ?? '';
          if (!/no-store/.test(cc) || !/no-cache/.test(cc)) noCache = false;
        } catch (e) {
          bad++;
          tally(errs, String((e as any)?.cause?.code ?? (e as Error)?.message ?? e));
        }
      };
      await get('/');
      for (let i = 0; i < list.length; i += 4) await Promise.all(list.slice(i, i + 4).map(get));
      return { ms: performance.now() - s, bytes, bad, noCache };
    };
    const pages = await Promise.all(Array.from({ length: n }, page));
    const wall = (performance.now() - t0) / 1000;
    probe.stop();
    const bytes = pages.reduce((a, p) => a + p.bytes, 0);
    const bad = pages.reduce((a, p) => a + p.bad, 0);
    const times = pages.map((p) => p.ms);
    const lag = await serverLag(srv, probe);
    const checks: [string, boolean][] = [
      [`failed requests = 0 (${bad})`, bad === 0],
      [`every response no-store and no-cache (${pages.filter((p) => !p.noCache).length} pages missing it)`, pages.every((p) => p.noCache)],
      [`page load p95 < 5000 ms (${p95(times)})`, p95(times) < 5000],
      [`loop lag p95 < 100 ms (${lag})`, lag < 100],
    ];
    return {
      key: `${n} players x ${list.length + 1} files = ${(n * (list.length + 1)).toLocaleString()} requests, ${r1(bytes / 1048576)} MiB in ${r1(wall)} s = ${r1(bytes / 1048576 / wall)} MiB/s | page load p50/p95/max ${lat(times)} | failed ${bad}${bad ? ` ${JSON.stringify(errs)}` : ''} | server lag p95 ${lag} ms (production build)`,
      checks,
    };
  });
}

async function proxyIps(): Promise<Result> {
  const rule = 'with trust-proxy on, 700 logins from 700 forwarded addresses are never rate-limited, 700 from one address hit the 600/min limit, and one email is limited after 20 tries from any address; with trust-proxy off the same 700 collapse into one bucket';
  return scenario('proxy-ips', rule, async (c) => {
    const post = async (srv: Srv, xff: string | null, email: string, password: string, username: string): Promise<number> => {
      try {
        const res = await fetch(`${srv.base}/api/login`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', ...(xff ? { 'X-Forwarded-For': xff } : {}) },
          body: JSON.stringify({ email, password, username }),
        });
        await res.arrayBuffer();
        return res.status;
      } catch {
        return 0;
      }
    };
    const N = 700;
    const ip = (i: number): string => `10.${(i >> 8) & 255}.${i & 255}.${(i >> 16) + 1}`;
    // The first 400 requests are real players; the rest are wrong-password attempts on the same teams. All of them count against a limiter.
    const run = async (srv: Srv, addr: (i: number) => string | null): Promise<Record<string, number>> => {
      const out: Record<string, number> = {};
      await each(Array.from({ length: N }, (_, i) => i), 50, async (i) => {
        const team = (i % 100) + 1;
        tally(out, String(await post(srv, addr(i), `lead${team}@x.io`, i < 400 ? `pw-${team}` : 'wrong', `R${i}`)));
      });
      return out;
    };
    const on = await startInproc(100, { cfg: { trustProxy: true } });
    c.defer(on.stop);
    const a = await run(on, ip);
    const b = await run(on, () => '198.51.100.7');
    const email: Record<string, number> = {};
    for (let i = 0; i < 30; i++) tally(email, String(await post(on, `192.0.2.${i + 1}`, 'ghost@x.io', 'nope', `G${i}`)));
    const off = await startInproc(100, { cfg: { trustProxy: false } });
    c.defer(off.stop);
    const d = await run(off, ip);
    const n429 = (m: Record<string, number>): number => m['429'] ?? 0;
    log('proxy-ips', `trust on, 700 addresses: ${JSON.stringify(a)}; trust on, one address: ${JSON.stringify(b)}; one email from 30 addresses: ${JSON.stringify(email)}; trust off, 700 addresses: ${JSON.stringify(d)}`);
    const checks: [string, boolean][] = [
      [`trust on, 700 different addresses: 0 rate-limited (${n429(a)})`, n429(a) === 0],
      [`trust on, one address x 700: about 100 rate-limited (${n429(b)})`, n429(b) >= 95 && n429(b) <= 105],
      [`one email from 30 addresses: limited after 20 (${n429(email)} of 30 rate-limited)`, n429(email) >= 8 && n429(email) <= 12],
      [`trust off, 700 forwarded addresses: share one bucket, about 100 rate-limited (${n429(d)})`, n429(d) >= 95 && n429(d) <= 105],
    ];
    return {
      key: `trust on / 700 addresses: ${n429(a)} limited | trust on / 1 address: ${n429(b)} limited | 1 email x 30 addresses: ${n429(email)} limited | trust off / 700 addresses: ${n429(d)} limited (one shared bucket)`,
      checks,
    };
  });
}

/** Generates the dev packs (with answers) once; sim-full needs team-01.. packs and the real data/packs does not have them. */
async function simPacks(o: Opts): Promise<string> {
  if (o.simPacks) return o.simPacks;
  const dir = path.join(os.tmpdir(), `scram-simpacks-${o.simTeams}`);
  const have = fs.existsSync(dir) ? fs.readdirSync(dir).filter((d) => d.startsWith('team-')).length : 0;
  if (have >= o.simTeams) return dir;
  console.log(`[full-sim] generating ${o.simTeams} dev packs into ${dir} (about ${Math.ceil(o.simTeams * 0.75)} s) ...`);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ['scripts/py.mjs', '-m', 'scram_gen', 'dev', '--teams', String(o.simTeams), '--master-seed', '1234', '--out', dir, '--emit-answers'], { cwd: CWD, stdio: 'ignore' });
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`pack generation exited ${code}`))));
  });
  return dir;
}

async function fullSim(o: Opts): Promise<Result> {
  const rule = `${o.simTeams} teams x 4 bots at ${o.simTimeScale}x (the 4 h game in ${r1(240 / o.simTimeScale)} min): every team finishes, 0 leaks, 0 room errors, 0 stuck rooms, submit p95 < 100 ms, tick p95 within budget`;
  return scenario('full-sim', rule, async () => {
    const packs = await simPacks(o);
    const out = path.join(os.tmpdir(), `scram-fullsim-${process.pid}.json`);
    const timeout = Math.ceil((240 * 60) / o.simTimeScale) + 240;
    const args = ['scripts/sim-full.ts', '--teams', String(o.simTeams), '--time-scale', String(o.simTimeScale), '--pace', '0.8', '--timeout', String(timeout), '--packs', packs, '--json', out];
    const code = await new Promise<number | null>((resolve) => {
      const child = spawn(process.execPath, [path.join(CWD, 'node_modules', 'tsx', 'dist', 'cli.mjs'), ...args], { cwd: CWD, env: { ...process.env, LOG_LEVEL: 'warn' }, stdio: 'inherit' });
      child.on('exit', resolve);
    });
    if (!fs.existsSync(out)) throw new Error(`sim-full wrote no result (exit ${code})`);
    const r = JSON.parse(fs.readFileSync(out, 'utf8')) as { ok: boolean; key: string; failures: string[] };
    fs.rmSync(out, { force: true });
    return { key: r.key, checks: r.ok ? [['all sim-full contracts', true]] : r.failures.map((f): [string, boolean] => [f, false]) };
  });
}

// ---------------------------------------------------------------- driver

const ORDER = ['steady', 'stampede', 'reconnect-storm', 'submit-burst', 'hint-burst', 'crisis-storm', 'sabotage-storm', 'screen-viewers', 'bad-network', 'crash-recovery', 'backup-under-load', 'http-assets', 'proxy-ips'];

async function runScenario(name: string, o: Opts): Promise<Result[]> {
  switch (name) {
    case 'steady': return [await steady(o)];
    case 'stampede': return [await stampede(o, 'prod'), await stampede(o, 'inproc')];
    case 'reconnect-storm': return [await reconnectStorm(o)];
    case 'submit-burst': return [await submitBurst(o)];
    case 'hint-burst': return [await hintBurst(o)];
    case 'crisis-storm': return [await crisisStorm(o)];
    case 'sabotage-storm': return [await sabotageStorm(o)];
    case 'screen-viewers': return [await screenViewers(o)];
    case 'bad-network': return [await badNetwork(o)];
    case 'crash-recovery': return [await crashRecovery(o)];
    case 'backup-under-load': return [await backupUnderLoad(o)];
    case 'http-assets': return [await httpAssets(o)];
    case 'proxy-ips': return [await proxyIps()];
    case 'full-sim': return [await fullSim(o)];
    default: return fail(`unknown scenario "${name}". Try --help.`);
  }
}

function summary(results: Result[]): string {
  const cell = (s: string): string => s.replace(/\|/g, '/');
  const rows = results.map((r) => `| ${r.name} | ${cell(r.key)} | ${cell(r.rule)} | ${r.ok ? 'PASS' : 'FAIL'} |`);
  const fails = results.filter((r) => !r.ok);
  return [
    '| Scenario | Key numbers | Threshold | Result |',
    '| --- | --- | --- | --- |',
    ...rows,
    '',
    fails.length ? '### Failed checks\n\n' + fails.map((r) => `- **${r.name}**\n${r.failed.map((f) => `  - ${f.split('\n')[0]}`).join('\n')}`).join('\n') : 'All scenarios passed.',
  ].join('\n');
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2), ['quick']);
  helpIfAsked(args, HELP);
  process.on('unhandledRejection', (e) => console.warn(`[loadtest] unhandled rejection: ${e}`));
  const f = args.flags;
  const quick = f.quick === true;
  const o: Opts = {
    sockets: num(f.sockets, 400),
    duration: num(f.duration, quick ? 15 : 60),
    soakMinutes: num(f['soak-minutes'], 0),
    churn: num(f['churn-rate'], 0),
    quick,
    simTeams: num(f['sim-teams'], quick ? 20 : 100),
    simTimeScale: num(f['sim-time-scale'], 40),
    simPacks: typeof f['sim-packs'] === 'string' ? f['sim-packs'] : null,
  };
  const chosen = typeof f.scenario === 'string' ? f.scenario : 'steady';
  const all = chosen === 'all';
  const results: Result[] = [];
  for (const name of all ? ORDER : chosen.split(',')) results.push(...(await runScenario(name, o)));
  if (all) {
    results.push(await steady({ ...o, soakMinutes: o.soakMinutes || (quick ? 2 : 30) }));
    results.push(await fullSim(o));
  }
  const text = summary(results);
  console.log(`\n=== LOAD TEST SUMMARY ===\n\n${text}\n`);
  const file = typeof f.report === 'string' ? f.report : all ? path.join(CWD, 'docs', 'LOADTEST_REPORT.md') : null;
  if (file) {
    const machine = `${os.cpus()[0]?.model.trim()} x${os.cpus().length}, ${Math.round(os.totalmem() / 1073741824)} GB RAM, Node ${process.version}, ${os.platform()}`;
    fs.writeFileSync(file, `# SCRAM load test report\n\nRun ${new Date().toISOString()} on ${machine}${quick ? ' (quick mode)' : ''}.\n\n${text}\n`);
    console.log(`report written to ${file}`);
  }
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}

if (require.main === module) {
  main().catch((e) => fail(String(e instanceof Error ? (e.stack ?? e.message) : e)));
}
