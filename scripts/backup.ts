// Consistent copy of the database (VACUUM INTO). Safe while the server is running.
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { loadConfig, loadDotEnv } from '../apps/server/src/config';
import { fail, helpIfAsked, parseArgs } from './lib';

const HELP = `
npm run backup

Writes data/backups/scram-<timestamp>.db. Safe at any time, including mid-game: the server snapshots every
5 seconds, and this copies a consistent image of the database without stopping it.
Restore with: npm run restore -- <file>
`;

helpIfAsked(parseArgs(), HELP);
loadDotEnv();
const cfg = loadConfig();
if (!fs.existsSync(cfg.dbFile)) fail(`no database at ${cfg.dbFile}`);
const dir = path.join(cfg.dataDir, 'backups');
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, `scram-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
const db = new Database(cfg.dbFile, { fileMustExist: true });
db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
db.close();
console.log(file);
