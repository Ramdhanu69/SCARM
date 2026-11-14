// Demo environment runner: imports 6 demo teams, ensures packs exist,
// opens the lobby gate, starts the server with ALLOW_DEV_PACK=1, and prints
// connection URLs plus the exact bot command for frontend developer testing.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { createApp } from '../apps/server/src/app';
import { openDb } from '../apps/server/src/base';
import { DEV_ADMIN_TOKEN, loadConfig, loadDotEnv } from '../apps/server/src/config';
import { importTeams } from '../apps/server/src/teams';
import { fail, helpIfAsked, num, parseArgs } from './lib';

const HELP = `
npm run demo -- [options]

Options:
  --reset              Wipe existing database and restore fresh demo teams
  --port <port>        Server port (default: 3000)
  --time-scale <n>     Game time acceleration factor (default: 1 or DEMO_TIME_SCALE)
`;

export const DEMO_PASSWORD = 'scram-demo-2026';

export function getLanIps(): string[] {
  const ips: string[] = [];
  const interfaces = os.networkInterfaces();
  for (const netInterface of Object.values(interfaces)) {
    if (!netInterface) continue;
    for (const addr of netInterface) {
      if (addr.family === 'IPv4' && !addr.internal) {
        ips.push(addr.address);
      }
    }
  }
  return ips;
}

export function setupDemoPacks(packsDir: string): void {
  fs.mkdirSync(packsDir, { recursive: true });
  for (let i = 1; i <= 6; i++) {
    const demoDir = path.join(packsDir, `demo-${i}`);
    if (!fs.existsSync(demoDir)) {
      const srcTeam = path.join(packsDir, `team-${String(i).padStart(2, '0')}`);
      const srcDir = fs.existsSync(srcTeam) ? srcTeam : path.join(packsDir, '_dev');
      if (fs.existsSync(srcDir)) {
        fs.cpSync(srcDir, demoDir, { recursive: true });
        const packFile = path.join(demoDir, 'pack.json');
        if (fs.existsSync(packFile)) {
          const pack = JSON.parse(fs.readFileSync(packFile, 'utf8'));
          pack.teamKey = `demo-${i}`;
          fs.writeFileSync(packFile, JSON.stringify(pack, null, 2));
        }
        const ansFile = path.join(demoDir, 'answers.dev.json');
        if (fs.existsSync(ansFile)) {
          const ans = JSON.parse(fs.readFileSync(ansFile, 'utf8'));
          ans.teamKey = `demo-${i}`;
          fs.writeFileSync(ansFile, JSON.stringify(ans, null, 2));
        }
      }
    }
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2), ['reset']);
  helpIfAsked(args, HELP);
  loadDotEnv();

  process.env.ALLOW_DEV_PACK = '1';
  const timeScale = num(args.flags['time-scale'] ?? process.env.DEMO_TIME_SCALE, 1);
  process.env.TIME_SCALE = String(timeScale);

  const cfg = loadConfig();
  const dbFile = cfg.dbFile;

  if (args.flags.reset) {
    console.log('[demo] --reset requested: resetting database...');
    if (fs.existsSync(dbFile)) fs.unlinkSync(dbFile);
    const wal = `${dbFile}-wal`;
    const shm = `${dbFile}-shm`;
    if (fs.existsSync(wal)) fs.unlinkSync(wal);
    if (fs.existsSync(shm)) fs.unlinkSync(shm);
  }

  // 1. Ensure packs exist for demo-1..6
  setupDemoPacks(cfg.packsDir);

  // 2. Import 6 demo teams
  const db = openDb(dbFile);
  const demoTeams = Array.from({ length: 6 }, (_, i) => ({
    name: `Demo Team ${i + 1}`,
    email: `demo-${i + 1}@demo.test`,
    pass: DEMO_PASSWORD,
  }));
  const csv = 'team_name,leader_email,password\n' + demoTeams.map((t) => `${t.name},${t.email},${t.pass}`).join('\n') + '\n';
  const credsFile = path.join(cfg.dataDir, 'credentials.csv');
  importTeams(db, csv, { reset: true, rounds: 4, credentialsFile: credsFile });

  // 3. Start server with createApp
  const port = num(args.flags.port ?? process.env.PORT, cfg.port);
  const app = createApp({
    cfg: {
      ...cfg,
      port,
      timeScale,
      allowDevPack: true,
      bcryptRounds: 4,
    },
    db,
  });

  await app.listen(port);

  // 4. Open lobby gate
  app.mgr.patchSettings({ lobbyOpen: true, directorEnabled: true });

  const adminToken = process.env.ADMIN_TOKEN ?? DEV_ADMIN_TOKEN;
  const lanIps = getLanIps();
  const primaryLan = lanIps[0] ?? '127.0.0.1';

  console.log('\n========================================================');
  console.log('       SCRAM REACTOR EVENT SERVER — DEMO MODE          ');
  console.log('========================================================\n');
  console.log(`Time Scale:      ${timeScale}x`);
  console.log(`Lobby Gate:      OPEN (teams can ready up and start)`);
  console.log(`Localhost URL:   http://localhost:${port}`);
  if (lanIps.length > 0) {
    console.log(`LAN URL:         http://${primaryLan}:${port}`);
  }
  console.log(`Big Screen:      http://${primaryLan}:${port}/screen`);
  console.log(`Admin Console:   http://${primaryLan}:${port}/admin  (Token: ${adminToken})`);
  console.log('\n--- DEMO TEAMS (1..6) ---');
  console.log(`Password:        ${DEMO_PASSWORD}`);
  for (let i = 1; i <= 6; i++) {
    console.log(`  Team ${i}:       demo-${i}@demo.test  (key: demo-${i})`);
  }
  console.log('\n--- FRONTEND DEV HELPER COMMAND ---');
  console.log('To test the UI solo as a player on Team 1 with 3 auto-solving bots:');
  console.log('  npm run bots -- --team demo-1 --fill 3 --solve\n');
  console.log('Server is running. Press Ctrl+C to stop.\n');
}

if (require.main === module) {
  main().catch((e) => fail(String(e)));
}
