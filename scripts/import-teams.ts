// Imports teams from a CSV straight into the database file. Works without a running server.
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../apps/server/src/base';
import { loadConfig, loadDotEnv } from '../apps/server/src/config';
import { importTeams } from '../apps/server/src/teams';
import { fail, helpIfAsked, parseArgs } from './lib';

const HELP = `
npm run import-teams -- <teams.csv> [--reset]

CSV columns: team_name, leader_email and an optional password (blank = a password is generated).
Idempotent: unchanged rows are skipped. --reset also sets new passwords for teams that already exist.
Writes data/credentials.csv (hand it to the team leaders, then keep it private).
A running server picks new teams up through POST /api/admin/import-teams or on restart.
`;

const args = parseArgs(process.argv.slice(2), ['reset']);
helpIfAsked(args, HELP);
const file = args._[0];
if (!file) fail(HELP.trim());
if (!fs.existsSync(file)) fail(`no such file: ${file}`);

loadDotEnv();
const cfg = loadConfig();
const db = openDb(cfg.dbFile);
const credentialsFile = path.join(cfg.dataDir, 'credentials.csv');
const out = importTeams(db, fs.readFileSync(file, 'utf8'), { reset: args.flags.reset === true, rounds: cfg.bcryptRounds, credentialsFile });
db.close();
for (const e of out.errors) console.error(`row ${e.row}: ${e.error}`);
console.log(`created ${out.created}, updated ${out.updated}, unchanged ${out.unchanged}, rejected ${out.errors.length}`);
console.log(`credentials: ${credentialsFile}`);
process.exit(out.errors.length ? 1 : 0);
