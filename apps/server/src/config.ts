import fs from 'node:fs';
import path from 'node:path';

export const DEV_JWT_SECRET = 'dev-jwt-secret-change-me';
export const DEV_ADMIN_TOKEN = 'dev-admin-token';
/** Hints a team gets for a whole game, over all its puzzles and players. Override with the HINTS_PER_TEAM env value. */
export const HINTS_PER_TEAM = 10;

export interface Config {
  env: string;
  port: number;
  dataDir: string;
  dbFile: string;
  packsDir: string;
  dialogueFile: string;
  clientDist: string;
  jwtSecret: string;
  adminToken: string;
  screenKey: string | null;
  corsOrigin: string | null;
  /** Public https origin behind the reverse proxy (Tailscale Funnel), without a path. */
  publicUrl: string | null;
  timeScale: number;
  allowDevPack: boolean;
  bcryptRounds: number;
  minTeamSize: number;
  maxTeamSize: number;
  hintsPerTeam: number;
  loginRateIpPerMin: number;
  loginRateEmailPerMin: number;
  adminRatePerMin: number;
  backupEveryMin: number;
  backupKeep: number;
  trustProxy: boolean;
  socketPingIntervalMs: number;
  socketPingTimeoutMs: number;
}

export function loadDotEnv(): void {
  const file = path.join(process.cwd(), '.env');
  if (fs.existsSync(file)) process.loadEnvFile(file);
}

const num = (v: string | undefined, d: number): number => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);

function publicOrigin(v: string | undefined): string | null {
  if (!v) return null;
  try {
    const u = new URL(v);
    if (u.protocol === 'https:' || u.protocol === 'http:') return u.origin;
  } catch {
    // reported below
  }
  throw new Error(`PUBLIC_URL "${v}" is not a valid http(s) URL (example: https://scram-host.tail1234.ts.net)`);
}

/** One line per bad production secret; the .env.example placeholder counts as unset. */
function secretProblem(name: string, value: string, devDefault: string): string | null {
  if (!value || value === devDefault) return `${name} is missing (the built-in development default is not allowed)`;
  if (/^replace_with/i.test(value)) return `${name} still has the example value from .env.example`;
  if (value.length < 16) return `${name} is shorter than 16 characters`;
  return null;
}

export function loadConfig(over: Partial<Config> = {}, env: NodeJS.ProcessEnv = process.env): Config {
  const dataDir = over.dataDir ?? env.DATA_DIR ?? path.join(process.cwd(), 'data');
  const publicUrl = publicOrigin(env.PUBLIC_URL);
  const cfg: Config = {
    env: env.NODE_ENV ?? 'development',
    port: num(env.PORT, 3000),
    dataDir,
    dbFile: env.DB_FILE ?? path.join(dataDir, 'scram.db'),
    packsDir: env.PACKS_DIR ?? path.join(dataDir, 'packs'),
    dialogueFile: env.DIALOGUE_FILE ?? path.join(process.cwd(), 'data', 'dialogue', 'murphy.json'),
    clientDist: path.join(process.cwd(), 'apps', 'client', 'dist'),
    jwtSecret: env.JWT_SECRET ?? DEV_JWT_SECRET,
    adminToken: env.ADMIN_TOKEN ?? DEV_ADMIN_TOKEN,
    screenKey: env.SCREEN_KEY || null,
    corsOrigin: env.CORS_ORIGIN || null,
    publicUrl,
    timeScale: num(env.TIME_SCALE, 1),
    allowDevPack: env.ALLOW_DEV_PACK === '1',
    bcryptRounds: num(env.BCRYPT_ROUNDS, 10),
    minTeamSize: num(env.MIN_TEAM_SIZE, 2),
    maxTeamSize: num(env.MAX_TEAM_SIZE, 4),
    hintsPerTeam: Math.max(0, Math.floor(num(env.HINTS_PER_TEAM, HINTS_PER_TEAM))),
    loginRateIpPerMin: num(env.LOGIN_RATE_IP_PER_MIN, 600),
    loginRateEmailPerMin: num(env.LOGIN_RATE_EMAIL_PER_MIN, 20),
    adminRatePerMin: num(env.ADMIN_RATE_PER_MIN, 300),
    backupEveryMin: num(env.BACKUP_EVERY_MIN, (env.NODE_ENV ?? 'development') === 'production' ? 10 : 0),
    backupKeep: num(env.BACKUP_KEEP, 24),
    // A public URL means a reverse proxy sits in front, so trust it unless TRUST_PROXY says otherwise.
    trustProxy: env.TRUST_PROXY ? env.TRUST_PROXY === '1' || env.TRUST_PROXY === 'true' : publicUrl !== null,
    socketPingIntervalMs: num(env.SOCKET_PING_INTERVAL_MS, 25000),
    socketPingTimeoutMs: num(env.SOCKET_PING_TIMEOUT_MS, 20000),
    ...over,
  };
  if (cfg.env === 'production') {
    const problems = [secretProblem('JWT_SECRET', cfg.jwtSecret, DEV_JWT_SECRET), secretProblem('ADMIN_TOKEN', cfg.adminToken, DEV_ADMIN_TOKEN)].filter(Boolean);
    if (problems.length) {
      throw new Error(
        `Refusing to start in production. Fix .env:\n${problems.map((p) => `  - ${p}`).join('\n')}\n` +
          `Generate a secret with: node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`,
      );
    }
    if (cfg.timeScale !== 1) throw new Error('Refusing to start in production with TIME_SCALE != 1');
  }
  return cfg;
}

/** Fixed game rules. The admin-overridable subset lives in Settings (packages/shared protocol.ts). */
export const GAME = {
  countdownMs: 5000,
  lobbyGraceMs: 30000,
  tickMs: 250,
  tickBudgetMs: 20,
  clockSyncMs: 5000,
  snapshotMs: 5000,
  gauge: {
    start: 15,
    driftBasePerMin: 0.12,
    driftLateFactor: 1.5,
    wrongBase: 1.5,
    wrongEscalation: 1.25,
    wrongCap: 6,
    wrongStreakWindowMs: 300000,
    metaWrongMult: 2,
    panicWrongMult: 2,
    wrongKeyPenalty: 10,
    scramMissPenalty: 5,
    hintCosts: [1, 2.5, 5],
    reliefPuzzle: 2,
    reliefMeta: 6,
    reliefZone: 10,
    nearMeltdown: 90,
  },
  submit: {
    perPlayerMs: 2000,
    lockoutWrongs: 5,
    lockoutWindowMs: 120000,
    lockoutBaseMs: 30000,
    lockoutCapMs: 300000,
  },
  hint: { cooldownMs: 90000, delayMs: 8000 },
  socket: { eventsPerWindow: 30, windowMs: 5000, maxPayloadBytes: 16384 },
  murphyRecent: 5,
  /**
   * The decoy answer hidden in every console (docs/HANDOFF_SABOTAGE.md, "Honeypot and records"). Submitting it is a normal
   * wrong answer plus a `honeypot_hit` event. `onHit` adds nothing visible (`flag`), a MURPHY line, or `penalty` instability.
   */
  honeypot: { enabled: true, onHit: 'flag' as 'flag' | 'flag+murphy' | 'flag+penalty', penalty: 5 },
  /** Who sees a record: the console that solved its puzzle (`role`; the whole team while that console has nobody online) or everyone. */
  records: { visibility: 'role' as 'role' | 'team' },
};
export type GameConfig = typeof GAME;
