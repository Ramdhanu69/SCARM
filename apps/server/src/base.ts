import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

// ---------------------------------------------------------------- logger (JSON lines; never pass passwords or tokens)

const LEVELS: Record<string, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };
const emit = (level: string, msg: string, fields?: Record<string, unknown>): void => {
  if (LEVELS[level] < (LEVELS[process.env.LOG_LEVEL ?? 'info'] ?? 20)) return;
  const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...fields });
  if (level === 'error' || level === 'warn') console.error(line);
  else console.log(line);
};
export const log = {
  debug: (msg: string, f?: Record<string, unknown>) => emit('debug', msg, f),
  info: (msg: string, f?: Record<string, unknown>) => emit('info', msg, f),
  warn: (msg: string, f?: Record<string, unknown>) => emit('warn', msg, f),
  error: (msg: string, f?: Record<string, unknown>) => emit('error', msg, f),
};

// ---------------------------------------------------------------- clock

export interface Clock {
  /** Milliseconds, monotonic. */
  now(): number;
}

/** Wall-anchored monotonic clock. `scale` speeds time up for dev and sims. */
export function realClock(scale = 1): Clock {
  const t0 = Date.now();
  const p0 = performance.now();
  return { now: () => t0 + (performance.now() - p0) * scale };
}

export class FakeClock implements Clock {
  constructor(public t = 1_700_000_000_000) {}
  now(): number {
    return this.t;
  }
  advance(ms: number): void {
    this.t += ms;
  }
}

// ---------------------------------------------------------------- database

export interface Db {
  exec(sql: string): void;
  run(sql: string, ...params: unknown[]): void;
  get<T>(sql: string, ...params: unknown[]): T | undefined;
  all<T>(sql: string, ...params: unknown[]): T[];
  tx(fn: () => void): void;
  close(): void;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS teams (
  id INTEGER PRIMARY KEY,
  team_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  leader_email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  seed INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  team_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_team ON events(team_id, id);
CREATE TABLE IF NOT EXISTS snapshots (
  team_id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  state_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

export function openDb(file: string): Db {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.exec(SCHEMA);
  const cache = new Map<string, Database.Statement>();
  const stmt = (sql: string): Database.Statement => {
    let s = cache.get(sql);
    if (!s) cache.set(sql, (s = db.prepare(sql)));
    return s;
  };
  return {
    exec: (sql) => void db.exec(sql),
    run: (sql, ...p) => void stmt(sql).run(...p),
    get: <T>(sql: string, ...p: unknown[]) => stmt(sql).get(...p) as T | undefined,
    all: <T>(sql: string, ...p: unknown[]) => stmt(sql).all(...p) as T[],
    tx: (fn) => db.transaction(fn)(),
    close: () => void db.close(),
  };
}
