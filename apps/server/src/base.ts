import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

// ---------------------------------------------------------------- logger (JSON lines; never pass passwords or tokens)

const LEVELS: Record<string, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 };
const SENSITIVE_KEY_RE = /password|token|jwt|secret|answer|keyplaintext|key_plaintext|masterseed|seed/i;
const JWT_STRING_RE = /^[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}$/;

export function sanitize(val: unknown, keyName?: string): unknown {
  if (keyName && SENSITIVE_KEY_RE.test(keyName)) {
    return '[REDACTED]';
  }
  if (val === null || val === undefined) return val;
  if (typeof val === 'string') {
    if (val.startsWith('Bearer ')) return 'Bearer [REDACTED]';
    if (JWT_STRING_RE.test(val)) return '[REDACTED]';
    return val;
  }
  if (Array.isArray(val)) {
    return val.map((item) => sanitize(item, keyName));
  }
  if (typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = sanitize(v, k);
    }
    return out;
  }
  return val;
}

export function pruneLogs(logDir: string, maxAgeDays = 7): string[] {
  if (!fs.existsSync(logDir)) return [];
  const files = fs.readdirSync(logDir);
  const now = Date.now();
  const maxAgeMs = maxAgeDays * 24 * 60 * 60 * 1000;
  const deleted: string[] = [];
  for (const f of files) {
    if (!/^server-\d{4}-\d{2}-\d{2}\.log$/.test(f)) continue;
    const p = path.join(logDir, f);
    try {
      const stat = fs.statSync(p);
      if (now - stat.mtimeMs > maxAgeMs) {
        fs.unlinkSync(p);
        deleted.push(p);
      }
    } catch {}
  }
  return deleted;
}

export function pruneBackups(dir: string, keep: number): string[] {
  if (keep <= 0 || !fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir)
    .filter((f) => f.startsWith('scram-') && f.endsWith('.db'))
    .map((f) => ({ name: f, path: path.join(dir, f), mtime: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  const deleted: string[] = [];
  for (let i = keep; i < files.length; i++) {
    try {
      fs.unlinkSync(files[i].path);
      deleted.push(files[i].path);
    } catch {}
  }
  return deleted;
}

const emit = (level: string, msg: string, fields?: Record<string, unknown>): void => {
  if (LEVELS[level] < (LEVELS[process.env.LOG_LEVEL ?? 'info'] ?? 20)) return;
  const cleanFields = fields ? (sanitize(fields) as Record<string, unknown>) : undefined;
  const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...cleanFields });
  if (level === 'error' || level === 'warn') console.error(line);
  else console.log(line);

  if (process.env.NODE_ENV === 'production' && process.env.LOG_FILE !== '0') {
    try {
      const dataDir = process.env.DATA_DIR ?? path.join(process.cwd(), 'data');
      const logDir = path.join(dataDir, 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      const today = new Date().toISOString().slice(0, 10);
      const logFile = path.join(logDir, `server-${today}.log`);
      fs.appendFileSync(logFile, line + '\n', 'utf8');
    } catch {}
  }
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
  raw?: Database.Database;
  pragma?(sql: string): unknown;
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
CREATE TABLE IF NOT EXISTS admin_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  params_json TEXT,
  ip TEXT,
  source TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS admin_audit_ts ON admin_audit(ts);
CREATE TABLE IF NOT EXISTS team_state (
  team_id INTEGER PRIMARY KEY,
  hints_used INTEGER NOT NULL DEFAULT 0,
  hints_bonus INTEGER NOT NULL DEFAULT 0,
  closed_at INTEGER
);
`;

/** Additive changes for databases created by an older build. Each step checks first, so running it twice is harmless. */
function migrate(db: Database.Database): void {
  const cols = db.prepare('PRAGMA table_info(team_state)').all() as { name: string }[];
  // Sabotage Phase 1: the fake victory happens once per team, ever (also across a reset and a restart).
  if (!cols.some((c) => c.name === 'fake_victory_at')) db.exec('ALTER TABLE team_state ADD COLUMN fake_victory_at INTEGER');
}

export function openDb(file: string, opts: { isProduction?: boolean } = {}): Db {
  const isProd = opts.isProduction ?? (process.env.NODE_ENV === 'production');
  if (file !== ':memory:') {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file)) {
      let checkDb: Database.Database | null = null;
      try {
        checkDb = new Database(file);
        const rows = checkDb.pragma('integrity_check') as { integrity_check: string }[];
        const ok = rows.length === 1 && rows[0].integrity_check === 'ok';
        if (!ok) {
          const detail = rows.map((r) => r.integrity_check).join('; ');
          if (isProd) {
            throw new Error(`Database integrity check failed (${detail}). Run 'npm run restore <latest-backup>' to restore a valid backup.`);
          } else {
            log.warn('database integrity check warning', { detail });
          }
        }
      } catch (e) {
        if (checkDb && checkDb.open) checkDb.close();
        if (isProd) {
          throw new Error(
            `Database integrity check failed (${e instanceof Error ? e.message : String(e)}). Run 'npm run restore <latest-backup>' to restore a valid backup.`,
          );
        } else {
          log.warn('database integrity check warning', { error: String(e) });
        }
      } finally {
        if (checkDb && checkDb.open) checkDb.close();
      }
    }
  }
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');
  db.exec(SCHEMA);
  migrate(db);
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
    close: () => {
      try {
        db.pragma('wal_checkpoint(TRUNCATE)');
      } catch {}
      db.close();
    },
    raw: db,
    pragma: (sql: string) => db.pragma(sql),
  };
}
