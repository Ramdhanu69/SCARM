import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { slugify } from '@scram/shared';
import type { Db } from './base';

export interface TeamRow {
  id: number;
  team_key: string;
  name: string;
  leader_email: string;
  password_hash: string;
  seed: number;
  created_at: number;
}

// ---------------------------------------------------------------- CSV

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const src = text.replace(/^﻿/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

const csvField = (v: string | number): string => {
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const toCsv = (rows: (string | number)[][]): string => rows.map((r) => r.map(csvField).join(',')).join('\n') + '\n';

// ---------------------------------------------------------------- import

const WORDS = [
  'amber', 'anchor', 'atlas', 'birch', 'breeze', 'candle', 'canyon', 'cedar', 'cobalt', 'comet', 'coral', 'crane',
  'delta', 'ember', 'falcon', 'fern', 'flint', 'garnet', 'glacier', 'harbor', 'hazel', 'indigo', 'iris', 'jasper',
  'juniper', 'kestrel', 'lagoon', 'lantern', 'maple', 'meadow', 'nectar', 'nimbus', 'onyx', 'orbit', 'otter', 'pebble',
  'pepper', 'quartz', 'quill', 'raven', 'river', 'saffron', 'sierra', 'spruce', 'tango', 'thistle', 'topaz', 'tundra',
  'umber', 'valley', 'velvet', 'walnut', 'willow', 'yarrow', 'zephyr', 'zinc',
];
export const generatePassword = (): string =>
  `${WORDS[crypto.randomInt(WORDS.length)]}-${WORDS[crypto.randomInt(WORDS.length)]}-${String(crypto.randomInt(100)).padStart(2, '0')}`;

const EMAIL_RE = /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/;

export interface ImportOutcome {
  created: number;
  updated: number;
  unchanged: number;
  errors: { row: number; error: string }[];
}

/**
 * Idempotent CSV import. Existing teams keep their password unless `reset`.
 * Plaintext passwords are written only to the credentials file; the database stores bcrypt hashes.
 */
export function importTeams(
  db: Db,
  csv: string,
  opts: { reset?: boolean; rounds: number; credentialsFile: string | null },
): ImportOutcome {
  const out: ImportOutcome = { created: 0, updated: 0, unchanged: 0, errors: [] };
  const rows = parseCsv(csv);
  const header = (rows[0] ?? []).map((h) => h.trim().toLowerCase());
  const iName = header.indexOf('team_name');
  const iEmail = header.indexOf('leader_email');
  const iPass = header.indexOf('password');
  if (iName < 0 || iEmail < 0) {
    out.errors.push({ row: 1, error: 'header must contain team_name and leader_email' });
    return out;
  }
  const seenKeys = new Set<string>();
  const seenEmails = new Set<string>();
  const valid: { key: string; name: string; email: string; password: string }[] = [];
  rows.slice(1).forEach((r, i) => {
    const rowNo = i + 2;
    const name = (r[iName] ?? '').trim();
    const email = (r[iEmail] ?? '').trim().toLowerCase();
    const password = iPass >= 0 ? (r[iPass] ?? '').trim() : '';
    const key = slugify(name);
    const fail = (error: string) => void out.errors.push({ row: rowNo, error });
    if (!name) return fail('empty team_name');
    if (!key) return fail('team_name has no letters or digits');
    if (!EMAIL_RE.test(email) || email.length > 254) return fail(`malformed leader_email "${email}"`);
    if (seenKeys.has(key)) return fail(`duplicate team_name "${name}"`);
    if (seenEmails.has(email)) return fail(`duplicate leader_email "${email}"`);
    const owner = db.get<TeamRow>('SELECT * FROM teams WHERE leader_email = ?', email);
    if (owner && owner.team_key !== key) return fail(`leader_email "${email}" already belongs to team "${owner.name}"`);
    seenKeys.add(key);
    seenEmails.add(email);
    valid.push({ key, name, email, password });
  });

  const creds = new Map<string, string[]>();
  const file = opts.credentialsFile;
  if (file && fs.existsSync(file)) {
    for (const r of parseCsv(fs.readFileSync(file, 'utf8')).slice(1)) creds.set(r[0], r);
  }
  db.tx(() => {
    for (const v of valid) {
      const existing = db.get<TeamRow>('SELECT * FROM teams WHERE team_key = ?', v.key);
      if (!existing) {
        const password = v.password || generatePassword();
        db.run(
          'INSERT INTO teams (team_key, name, leader_email, password_hash, seed, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          v.key, v.name, v.email, bcrypt.hashSync(password, opts.rounds), crypto.randomInt(2 ** 32), Date.now(),
        );
        creds.set(v.key, [v.key, v.name, v.email, password]);
        out.created++;
      } else if (opts.reset) {
        const password = v.password || generatePassword();
        db.run('UPDATE teams SET name = ?, leader_email = ?, password_hash = ? WHERE id = ?', v.name, v.email, bcrypt.hashSync(password, opts.rounds), existing.id);
        creds.set(v.key, [v.key, v.name, v.email, password]);
        out.updated++;
      } else if (existing.name !== v.name || existing.leader_email !== v.email) {
        db.run('UPDATE teams SET name = ?, leader_email = ? WHERE id = ?', v.name, v.email, existing.id);
        creds.set(v.key, [v.key, v.name, v.email, creds.get(v.key)?.[3] ?? '(unchanged)']);
        out.updated++;
      } else out.unchanged++;
    }
  });
  if (file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, toCsv([['team_key', 'team_name', 'leader_email', 'password'], ...creds.values()]));
  }
  return out;
}

export function exportSeeds(db: Db, file: string): number {
  const rows = db.all<TeamRow>('SELECT * FROM teams ORDER BY team_key');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, toCsv([['team_key', 'seed'], ...rows.map((t) => [t.team_key, t.seed])]));
  return rows.length;
}

// ---------------------------------------------------------------- sessions and tokens

export interface Session {
  teamId: number;
  teamKey: string;
  username: string;
  sid: string;
}

export const signSession = (s: Session, secret: string): string =>
  jwt.sign({ tid: s.teamId, tk: s.teamKey, u: s.username, sid: s.sid }, secret, { algorithm: 'HS256', expiresIn: '24h' });

export function verifySession(token: unknown, secret: string): Session | null {
  if (typeof token !== 'string' || token.length > 2048) return null;
  try {
    const p = jwt.verify(token, secret, { algorithms: ['HS256'] }) as Record<string, unknown>;
    if (typeof p.tid !== 'number' || typeof p.tk !== 'string' || typeof p.u !== 'string' || typeof p.sid !== 'string') return null;
    return { teamId: p.tid, teamKey: p.tk, username: p.u, sid: p.sid };
  } catch {
    return null;
  }
}

const sha = (s: string): Buffer => crypto.createHash('sha256').update(s).digest();
/** Constant-time string compare (hashing first removes the length side channel). */
export const safeEqual = (a: string, b: string): boolean => crypto.timingSafeEqual(sha(a), sha(b));
export const sha256Hex = (s: string): string => crypto.createHash('sha256').update(s).digest('hex');

// One bcrypt compare per team is enough for a whole lab logging in at once: remember what already verified.
const verified = new Map<string, string>();
export async function verifyPassword(team: TeamRow, password: string, secret: string): Promise<boolean> {
  const mac = crypto.createHmac('sha256', secret).update(`${team.password_hash}:${password}`).digest('hex');
  if (verified.get(team.password_hash) === mac) return true;
  const ok = await bcrypt.compare(password, team.password_hash);
  if (ok) verified.set(team.password_hash, mac);
  return ok;
}
