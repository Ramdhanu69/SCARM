// In-process full simulation: 50 teams x 4 bots with TIME_SCALE=60 against data/packs/,
// LeakChecker hooked into every outbound payload, mid-run server stop + DB snapshot restore,
// and assertion of all R5 contracts.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { io, type Socket } from 'socket.io-client';
import { ROLES, type AnswersDev, type PlayerView } from '@scram/shared';
import { createApp } from '../apps/server/src/app';
type ServerApp = ReturnType<typeof createApp>;
import { openDb } from '../apps/server/src/base';
import { loadConfig } from '../apps/server/src/config';
import { LeakChecker } from '../apps/server/src/leak';
import { loadPack } from '../apps/server/src/packs';
import { importTeams, type TeamRow } from '../apps/server/src/teams';
import { fail, helpIfAsked, num, parseArgs, percentile, sleep, table } from './lib';

const HELP = `
npm run sim:full -- [options]

Options:
  --teams <n>          Number of teams (default: 50)
  --time-scale <n>     Game time acceleration factor (default: 60)
  --timeout <s>        Maximum run duration in seconds (default: 60)
  --packs <dir>        Dev packs with answers.dev.json, team-01.. (default: data/packs)
  --pace <f>           Spread each team's solving over this fraction of the game clock, e.g. 0.8 = finish at about
                       80% of the 4 h (default: 0 = solve as fast as the bots can)
  --json <file>        Also write the result as JSON (used by npm run loadtest)
`;

interface BotSession {
  teamKey: string;
  roleIndex: number;
  username: string;
  token: string;
  socket: Socket | null;
  lastRev: number;
  view: PlayerView | null;
  presenceTimer?: NodeJS.Timeout;
}

export async function runFullSimulation(opts: {
  teams?: number;
  timeScale?: number;
  timeoutSec?: number;
  packsDir?: string;
  pace?: number;
  jsonFile?: string;
}): Promise<boolean> {
  const numTeams = opts.teams ?? 50;
  const timeScale = opts.timeScale ?? 60;
  const timeoutSec = opts.timeoutSec ?? 60;
  const pace = opts.pace ?? 0;

  process.env.TIME_SCALE = String(timeScale);
  process.env.ALLOW_DEV_PACK = '1';
  process.env.BCRYPT_ROUNDS = '4';
  process.env.JWT_SECRET = 'sim-full-fixed-jwt-secret-key-12345';

  // The server logs errors through console.error as JSON lines: count them, a room that threw is a room that hit an error.
  let serverErrors = 0;
  const logError = console.error.bind(console);
  console.error = (...a: unknown[]): void => {
    if (typeof a[0] === 'string' && a[0].includes('"level":"error"')) serverErrors++;
    logError(...a);
  };

  const packsDir = opts.packsDir ?? path.join(process.cwd(), 'data', 'packs');
  if (!fs.existsSync(packsDir)) {
    fail(`packs directory missing at ${packsDir}: run npm run gen:dev first`);
  }

  const tmpDir = path.join(process.cwd(), 'data', 'sim-full-tmp');
  fs.rmSync(tmpDir, { recursive: true, force: true });
  fs.mkdirSync(tmpDir, { recursive: true });

  const dbFile = path.join(tmpDir, 'scram.db');
  let db = openDb(dbFile);

  // 1. Import teams
  const teamRows = Array.from({ length: numTeams }, (_, i) => {
    const key = `team-${String(i + 1).padStart(2, '0')}`;
    return { name: `Team ${String(i + 1).padStart(2, '0')}`, email: `${key}@example.test`, pass: `pw-${key}`, key };
  });
  const csv = 'team_name,leader_email,password\n' + teamRows.map((t) => `${t.name},${t.email},${t.pass}`).join('\n') + '\n';
  importTeams(db, csv, { rounds: 4, credentialsFile: null });

  // 2. Setup LeakChecker & LoadedPacks
  const checker = new LeakChecker();
  const devAnswersByTeam = new Map<string, AnswersDev>();
  for (const t of teamRows) {
    const row = db.get<TeamRow>('SELECT id FROM teams WHERE team_key = ?', t.key);
    if (!row) fail(`team ${t.key} not in db`);
    const lp = loadPack(path.join(packsDir, t.key));
    const devPath = path.join(packsDir, t.key, 'answers.dev.json');
    if (!fs.existsSync(devPath)) fail(`answers.dev.json missing for ${t.key}`);
    const dev = JSON.parse(fs.readFileSync(devPath, 'utf8')) as AnswersDev;
    devAnswersByTeam.set(t.key, dev);
    checker.addTeam(row.id, lp, dev);
  }

  const rss0 = process.memoryUsage().rss;
  const submitLatencies: number[] = [];

  // 3. Start in-process server
  const cfg = loadConfig({
    dbFile,
    packsDir,
    dataDir: tmpDir,
    timeScale,
    allowDevPack: true,
    bcryptRounds: 4,
    jwtSecret: 'sim-full-fixed-jwt-secret-key-12345',
  });

  let app: ServerApp = createApp({
    cfg,
    db,
    tap: (rec) => checker.checkRecord(rec),
  });
  let port = await app.listen(0);
  let base = `http://127.0.0.1:${port}`;

  console.log(`[sim:full] server started on ${base} (timeScale=${timeScale}, teams=${numTeams})`);

  // Helper to connect a bot socket
  const connectBot = (b: BotSession): Promise<void> =>
    new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error(`Timeout connecting bot socket for ${b.username}`));
        }
      }, 10000);

      const s = io(`${base}/play`, {
        auth: { token: b.token },
        transports: ['websocket'],
        reconnection: false,
        forceNew: true,
        multiplex: false,
      });
      b.socket = s;

      s.on('session:ready', () => {
        b.lastRev = -1;
      });

      s.on('connect', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          if (b.presenceTimer) clearInterval(b.presenceTimer);
          b.presenceTimer = setInterval(() => {
            if (!s.connected) return;
            s.emit('presence:update', {
              x: Math.round(Math.random() * 200 - 100),
              y: Math.round(Math.random() * 200 - 100),
              facing: Math.random() > 0.5 ? 'r' : 'l',
              anim: 'run',
              area: 'corridor',
            });
          }, 100);
          resolve();
        }
      });
      s.on('connect_error', (e) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          console.error(`[sim:full] connect error ${b.username}:`, e);
          reject(e);
        }
      });

      s.on('room:view', (view: PlayerView) => {
        if (view.rev <= b.lastRev) return;
        b.lastRev = view.rev;
        b.view = view;

        // In LOBBY: claim role and mark ready
        if (view.phase === 'LOBBY') {
          const role = ROLES[b.roleIndex];
          if (view.you.role === null) {
            s.emit('lobby:claimRole', { role });
          } else {
            const member = view.members.find((m) => m.username === b.username);
            if (!member?.ready) {
              s.emit('lobby:ready', { ready: true });
            }
          }
        }

        // In PLAYING: SCRAM key insertion & turn
        if (view.phase === 'PLAYING' && view.scram.ready) {
          const role = view.you.role;
          const dev = devAnswersByTeam.get(b.teamKey);
          if (role && dev && !view.scram.keysInserted.includes(role)) {
            const key = dev.keys[role];
            if (key) s.emit('scram:insertKey', { key });
          }
          if (
            view.scram.keysInserted.length === view.scram.requiredKeys.length &&
            role &&
            !view.scram.turned.includes(role)
          ) {
            s.emit('scram:turn', {});
          }
        }

        // Auto-override console lock
        if (view.consoleLocked) {
          const override = view.abilities.find((a) => a.id === 'override' && a.usable && a.usesLeft > 0);
          if (override) s.emit('ability:use', { ability: 'override' });
        }
      });
    });

  // 4. Log in and connect all 50 x 4 bots immediately per team before next team
  const bots: BotSession[] = [];
  for (const t of teamRows) {
    const teamBots = await Promise.all(
      Array.from({ length: 4 }, async (_, r) => {
        const username = `Bot-${t.key}-${r + 1}`;
        const res = await fetch(`${base}/api/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: t.email, password: t.pass, username }),
        });
        const data = (await res.json()) as any;
        if (!res.ok || !data.token) fail(`login failed for ${username}: ${JSON.stringify(data)}`);
        const bot: BotSession = {
          teamKey: t.key,
          roleIndex: r,
          username,
          token: data.token,
          socket: null,
          lastRev: -1,
          view: null,
        };
        await connectBot(bot);
        return bot;
      }),
    );
    bots.push(...teamBots);
  }

  const initialConnected = bots.filter((b) => b.socket?.connected).length;
  if (initialConnected < numTeams * 4) {
    fail(`[sim:full] failed to connect all bot sockets: only ${initialConnected}/${numTeams * 4} connected`);
  }
  console.log(`[sim:full] connected all ${initialConnected} bot sockets`);

  // 5. Open lobby & enable director
  app.mgr.patchSettings({ lobbyOpen: true, directorEnabled: true, directorIntensity: 1 });
  // These bots never walk, hold or step on plates, so the world sabotages would melt teams down (a failed Corner Huddle
  // is a meltdown from Zone 2). sabotage-storm in scripts/loadtest.ts runs them with bots that walk.
  for (const id of ['cornerHuddle', 'detained', 'plateOrder', 'fireFloor'] as const) app.mgr.setSabotage(false, id);

  // Wait for countdown -> PLAYING
  await sleep(1500);

  // Background solver: submit answers concurrently across teams
  let roomErrors = 0;
  let solvingActive = true;
  const runSolverLoop = async () => {
    while (solvingActive) {
      for (const t of teamRows) {
        if (!solvingActive) break;
        const leaderBot = bots.find((b) => b.teamKey === t.key && b.roleIndex === 0);
        if (!leaderBot || !leaderBot.socket?.connected) continue;

        const view = leaderBot.view;
        if (!view || view.phase !== 'PLAYING' || view.scram.ready) continue;

        const dev = devAnswersByTeam.get(t.key);
        if (!dev) continue;

        if (pace > 0) {
          // Even spread: a team may be at most one puzzle ahead of solving everything by `pace` x the game clock.
          const slots = view.zones.flatMap((z) => [...z.puzzles, z.meta]);
          const done = slots.filter((s) => s.status === 'solved').length;
          const room = app.mgr.byKey.get(t.key);
          if (room && done >= Math.floor((room.gt() / (pace * app.mgr.settings.timerMinutes * 60000)) * slots.length) + 1) continue;
        }

        const activeZone = view.zones.find((z) => z.status === 'open');
        if (!activeZone) continue;

        const serverNow = view.clock?.serverNow ?? Date.now();

        // Check core puzzles
        let submitted = false;
        for (const puzzle of activeZone.puzzles) {
          if (puzzle.status !== 'open' || puzzle.lockedUntil > serverNow) continue;
          const step = puzzle.steps.find((st) => !st.solved);
          if (!step) continue;

          const block = view.blocks.find((blk) => blk.puzzleId === puzzle.id);
          const instId = block?.instanceId;
          const answer = instId ? dev.answers[instId]?.[step.id] : undefined;
          if (answer !== undefined) {
            const t0 = performance.now();
            leaderBot.socket.emit('puzzle:submit', { puzzleId: puzzle.id, stepId: step.id, answer }, (ack: { error?: string }) => {
              submitLatencies.push(performance.now() - t0);
              if (ack?.error === 'internal') roomErrors++;
            });
            submitted = true;
            break;
          }
        }

        // Check zone meta
        if (!submitted && activeZone.meta && activeZone.meta.status === 'open') {
          const meta = activeZone.meta;
          if (meta.lockedUntil <= serverNow) {
            const step = meta.steps.find((st) => !st.solved);
            if (step) {
              const block = view.blocks.find((blk) => blk.puzzleId === meta.id);
              const instId = block?.instanceId;
              const answer = instId ? dev.answers[instId]?.[step.id] : undefined;
              if (answer !== undefined) {
                const t0 = performance.now();
                leaderBot.socket.emit('puzzle:submit', { puzzleId: meta.id, stepId: step.id, answer }, (ack: { error?: string }) => {
                  submitLatencies.push(performance.now() - t0);
                  if (ack?.error === 'internal') roomErrors++;
                });
              }
            }
          }
        }
      }
      await sleep(100);
    }
  };

  let solverPromise = runSolverLoop();

  // 6. Let simulation run for 6 seconds, then perform MID-RUN SERVER STOP + RESTORE
  console.log('[sim:full] running simulation before mid-run snapshot restore...');
  await sleep(6000);

  console.log('[sim:full] >>> PERFORMING MID-RUN SERVER STOP + SNAPSHOT RESTORE <<<');
  solvingActive = false;
  await solverPromise;

  app.mgr.persist(true);

  const backupDbFile = path.join(tmpDir, 'backup-midrun.db');
  db.exec(`VACUUM INTO '${backupDbFile.replace(/'/g, "''")}'`);

  // Disconnect sockets and stop server
  for (const b of bots) {
    if (b.presenceTimer) clearInterval(b.presenceTimer);
    if (b.socket) {
      b.socket.removeAllListeners();
      b.socket.disconnect();
      b.socket = null;
    }
  }
  await app.close();
  db.close();

  // Restore DB from backup
  fs.copyFileSync(backupDbFile, dbFile);
  db = openDb(dbFile);

  // Restart server
  app = createApp({
    cfg,
    db,
    tap: (rec) => checker.checkRecord(rec),
  });
  port = await app.listen(0);
  base = `http://127.0.0.1:${port}`;
  console.log(`[sim:full] server restored and restarted on ${base}`);

  // Reconnect all 200 bot sockets to restored server
  // In groups, like the first connect: 400 sockets at once against a server that shares this process got ECONNREFUSED.
  for (let i = 0; i < bots.length; i += 20) await Promise.all(bots.slice(i, i + 20).map(connectBot));
  const restoredConnected = bots.filter((b) => b.socket?.connected).length;
  if (restoredConnected < numTeams * 4) {
    fail(`[sim:full] failed to reconnect all bot sockets after restore: only ${restoredConnected}/${numTeams * 4} connected`);
  }
  console.log(`[sim:full] reconnected all ${restoredConnected} bot sockets to restored server`);

  // Resume solver loop
  solvingActive = true;
  solverPromise = runSolverLoop();

  // Let simulation continue to completion or timeout
  const startAt = Date.now();
  while (Date.now() - startAt < (timeoutSec - 10) * 1000) {
    let finishedCount = 0;
    for (const r of app.mgr.rooms.values()) {
      if (r.s.phase === 'ENDED') finishedCount++;
    }
    if (finishedCount >= numTeams) {
      console.log(`[sim:full] all ${numTeams} teams finished!`);
      break;
    }
    await sleep(1000);
  }

  solvingActive = false;
  await solverPromise;
  // Read before app.close(): the board reads each room's closed flag from the database.
  const leaderboard = app.mgr.leaderboard();
  const finalRows = leaderboard.rows;

  // Disconnect sockets and close app
  for (const b of bots) {
    if (b.presenceTimer) clearInterval(b.presenceTimer);
    if (b.socket) {
      b.socket.removeAllListeners();
      b.socket.disconnect();
    }
  }
  await app.close();
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });

  const rssEnd = process.memoryUsage().rss;
  const rssGrowthMb = Math.round(((rssEnd - rss0) / (1024 * 1024)) * 10) / 10;
  const p95Submit = Math.round(percentile(submitLatencies, 95) * 10) / 10;
  const tickSummary = app.mgr.tickSummary();

  // 7. Perform All Assertions
  const failures: string[] = [];

  // A. Zero leak violations
  if (checker.violations.length > 0) {
    failures.push(`LeakChecker: ${checker.violations.length} leak violations found: ${checker.violations.slice(0, 5).join('; ')}`);
  }
  if (checker.checked < 500) {
    failures.push(`LeakChecker: checked only ${checker.checked} payloads (expected > 500)`);
  }

  // B. Director budget fairness
  for (const r of app.mgr.rooms.values()) {
    const b = r.s.director?.budget;
    if (b) {
      if (b.points < 0 || b.lockSeconds < 0 || b.events < 0) {
        failures.push(`Director budget overspent for ${r.team.key}: ${JSON.stringify(b)}`);
        break;
      }
    }
  }

  // C. Accurate leaderboard ranking
  if (leaderboard.rows.length !== numTeams) {
    failures.push(`Leaderboard: expected ${numTeams} rows, got ${leaderboard.rows.length}`);
  }
  for (let i = 0; i < leaderboard.rows.length; i++) {
    const row = leaderboard.rows[i];
    if (row.rank !== i + 1) {
      failures.push(`Leaderboard: expected row ${i} to have rank ${i + 1}, got ${row.rank}`);
      break;
    }
  }

  // D. p95 submit latency < 100ms
  if (submitLatencies.length === 0) {
    failures.push('Submit count: 0 answers submitted (expected > 0)');
  } else if (p95Submit >= 100) {
    failures.push(`Submit latency p95: ${p95Submit} ms >= 100 ms`);
  }

  // E. Flat RSS memory (growth < 400 MB)
  if (rssGrowthMb > 400) {
    failures.push(`RSS memory growth: ${rssGrowthMb} MB > 400 MB`);
  }

  // F. Tick p95 within budget
  if (tickSummary.p95Ms > app.mgr.game.tickBudgetMs) {
    failures.push(`Tick p95: ${tickSummary.p95Ms} ms > budget ${app.mgr.game.tickBudgetMs} ms`);
  }

  // G. No stuck rooms: every team's game has ended by the deadline
  const stuck = finalRows.filter((r) => r.phase !== 'ENDED');
  if (stuck.length > 0) {
    failures.push(`${stuck.length} room(s) stuck, not ENDED at the deadline: ${stuck.slice(0, 5).map((r) => `${r.teamName} (${r.phase}, ${r.solved}/${r.total})`).join(', ')}`);
  }

  // H. No room errors: no server-side error log line and no `internal` ack
  if (serverErrors + roomErrors > 0) {
    failures.push(`Room errors: ${serverErrors} server error log line(s), ${roomErrors} internal ack(s)`);
  }

  const wins = finalRows.filter((r) => r.ending === 'WIN').length;
  const meltdowns = finalRows.filter((r) => r.ending?.startsWith('MELTDOWN')).length;
  const solvedAll = finalRows.map((r) => r.solved).sort((a, b) => a - b);
  const total = finalRows[0]?.total ?? 0;

  console.log('\n[sim:full] === PER-TEAM COMPLETION ===');
  console.log(
    table([
      ['Team', 'Phase', 'Ending', 'Solved', 'Instability', 'Time left (min)'],
      ...[...finalRows]
        .sort((a, b) => a.teamName.localeCompare(b.teamName))
        .map((r) => [r.teamName, r.phase, r.ending ?? '-', `${r.solved}/${r.total}`, String(Math.round(r.instability * 10) / 10), String(Math.round(r.timeRemainingMs / 600) / 100)]),
    ]),
  );

  console.log('\n[sim:full] === SIMULATION RESULTS ===');
  console.log(
    table([
      ['Metric', 'Value', 'Contract'],
      ['Teams Simulated', String(numTeams), String(numTeams)],
      ['Bot Sockets', String(bots.length), String(numTeams * 4)],
      ['Teams Won / Meltdown / Stuck', `${wins} / ${meltdowns} / ${stuck.length}`, `stuck = 0`],
      ['Solved (min / median / max)', `${solvedAll[0]} / ${solvedAll[Math.floor(solvedAll.length / 2)]} / ${solvedAll[solvedAll.length - 1]} of ${total}`, '-'],
      ['Room Errors', `${serverErrors + roomErrors}`, '0'],
      ['Payloads Checked', String(checker.checked), '> 500'],
      ['Leak Violations', String(checker.violations.length), '0'],
      ['Leaderboard Rows', String(leaderboard.rows.length), String(numTeams)],
      ['Submit Latency p95', `${p95Submit} ms (${submitLatencies.length} submits)`, '< 100 ms'],
      ['RSS Growth', `${rssGrowthMb} MB`, '< 400 MB'],
      ['Tick p95', `${tickSummary.p95Ms} ms`, `< ${app.mgr.game.tickBudgetMs} ms`],
      ['Tick Max', `${tickSummary.maxMs} ms`, '-'],
    ]),
  );

  if (opts.jsonFile) {
    const key =
      `${numTeams} teams x 4 bots at ${timeScale}x${pace > 0 ? ` (solving paced to ${pace * 100}% of the clock)` : ''} | ended ${finalRows.length - stuck.length}/${numTeams}: ${wins} won, ${meltdowns} meltdown, ${stuck.length} stuck | ` +
      `solved min/median/max ${solvedAll[0]}/${solvedAll[Math.floor(solvedAll.length / 2)]}/${solvedAll[solvedAll.length - 1]} of ${total} | submit p95 ${p95Submit} ms over ${submitLatencies.length} submits | ` +
      `room errors ${serverErrors + roomErrors} | leaks ${checker.violations.length} | tick p95/max ${tickSummary.p95Ms}/${tickSummary.maxMs} ms | RSS +${rssGrowthMb} MB`;
    fs.writeFileSync(opts.jsonFile, JSON.stringify({ ok: failures.length === 0, key, failures }));
  }

  if (failures.length > 0) {
    for (const f of failures) console.error(`FAIL: ${f}`);
    return false;
  }

  console.log('\n[sim:full] ALL CONTRACTS PASSED (0 leaks, fairness, ranking, latency, flat RSS, tick budget, no stuck rooms, no room errors)');
  return true;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  helpIfAsked(args, HELP);
  const ok = await runFullSimulation({
    teams: typeof args.flags.teams === 'string' ? num(args.flags.teams, 50) : 50,
    timeScale: typeof (args.flags['time-scale'] ?? args.flags.timeScale) === 'string' ? num(args.flags['time-scale'] ?? args.flags.timeScale, 60) : 60,
    timeoutSec: typeof args.flags.timeout === 'string' ? num(args.flags.timeout, 60) : 60,
    packsDir: typeof args.flags.packs === 'string' ? args.flags.packs : undefined,
    pace: typeof args.flags.pace === 'string' ? num(args.flags.pace, 0) : 0,
    jsonFile: typeof args.flags.json === 'string' ? args.flags.json : undefined,
  });
  if (!ok) fail('[sim:full] FAILED');
  process.exit(0);
}

if (require.main === module) {
  main().catch((e) => fail(String(e)));
}
