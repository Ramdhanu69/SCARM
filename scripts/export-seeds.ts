// Writes data/team_seeds.csv (team_key, seed): the team list the pack generator reads.
import path from 'node:path';
import { openDb } from '../apps/server/src/base';
import { loadConfig, loadDotEnv } from '../apps/server/src/config';
import { exportSeeds } from '../apps/server/src/teams';
import { helpIfAsked, parseArgs } from './lib';

const HELP = `
npm run export-seeds

Writes data/team_seeds.csv with one row per imported team. Feed it to \`npm run gen:event\`.
The generator keys every team by team_key and the master seed; the seed column is informational.
`;

helpIfAsked(parseArgs(), HELP);
loadDotEnv();
const cfg = loadConfig();
const db = openDb(cfg.dbFile);
const file = path.join(cfg.dataDir, 'team_seeds.csv');
const n = exportSeeds(db, file);
db.close();
console.log(`wrote ${n} team(s) to ${file}`);
