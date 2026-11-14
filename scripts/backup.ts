// Consistent copy of the database (VACUUM INTO). Safe while the server is running.
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { pruneBackups } from '../apps/server/src/base';
import { loadConfig, loadDotEnv } from '../apps/server/src/config';
import { fail, helpIfAsked, num, parseArgs } from './lib';

const HELP = `
npm run backup -- [--keep <n>]

Writes data/backups/scram-<timestamp>.db. Safe at any time, including mid-game: the server snapshots every
5 seconds, and this copies a consistent image of the database without stopping it.
Options:
  --keep <n>   Prune older backups so at most n remain (default: 24)

Restore with: npm run restore -- <file>
`;

const args = parseArgs();
helpIfAsked(args, HELP);
loadDotEnv();
const cfg = loadConfig();
if (!fs.existsSync(cfg.dbFile)) fail(`no database at ${cfg.dbFile}`);
const dir = path.join(cfg.dataDir, 'backups');
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, `scram-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
const db = new Database(cfg.dbFile, { fileMustExist: true });
db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
db.close();

const keep = typeof args.flags.keep === 'string' ? num(args.flags.keep, 24) : 24;
pruneBackups(dir, keep);
console.log(file);
