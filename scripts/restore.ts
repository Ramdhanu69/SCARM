// Replaces the database with a backup. Refuses while the server is running.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import Database from 'better-sqlite3';
import { loadConfig, loadDotEnv } from '../apps/server/src/config';
import { fail, helpIfAsked, parseArgs } from './lib';

const HELP = `
npm run restore -- <backup.db>

Stops with an error while something listens on the server port (stop the server first).
The current database is kept as data/backups/pre-restore-<timestamp>.db before the backup is put in place.
`;

const portInUse = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(true));
    probe.once('listening', () => probe.close(() => resolve(false)));
    probe.listen(port, '0.0.0.0');
  });

async function main(): Promise<void> {
  const args = parseArgs();
  helpIfAsked(args, HELP);
  const source = args._[0];
  if (!source) fail(HELP.trim());
  if (!fs.existsSync(source)) fail(`no such file: ${source}`);
  loadDotEnv();
  const cfg = loadConfig();
  if (await portInUse(cfg.port)) fail(`port ${cfg.port} is in use: stop the SCRAM server before restoring`);

  // Reject anything that is not a SCRAM database before touching the live file.
  let teams = 0;
  try {
    const check = new Database(source, { readonly: true, fileMustExist: true });
    teams = (check.prepare('SELECT COUNT(*) AS n FROM teams').get() as { n: number }).n;
    check.prepare('SELECT COUNT(*) FROM snapshots').get();
    check.close();
  } catch (e) {
    fail(`${source} is not a SCRAM database: ${e instanceof Error ? e.message : String(e)}`);
  }

  fs.mkdirSync(path.dirname(cfg.dbFile), { recursive: true });
  const staged = `${cfg.dbFile}.restore`;
  fs.copyFileSync(source, staged);
  if (fs.existsSync(cfg.dbFile)) {
    const dir = path.join(cfg.dataDir, 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const keep = path.join(dir, `pre-restore-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
    const live = new Database(cfg.dbFile);
    live.exec(`VACUUM INTO '${keep.replace(/'/g, "''")}'`);
    live.close();
    console.log(`previous database kept as ${keep}`);
  }
  // A leftover write-ahead log belongs to the old database and must not be replayed onto the new one.
  for (const suffix of ['-wal', '-shm']) fs.rmSync(cfg.dbFile + suffix, { force: true });
  fs.renameSync(staged, cfg.dbFile);
  console.log(`restored ${teams} team(s) from ${source} into ${cfg.dbFile}`);
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
