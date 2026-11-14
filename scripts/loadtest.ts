// Load test: 200 concurrent sockets with churn (disconnect/reconnect), ping/pong telemetry, and latency stats.
import fs from 'node:fs';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import process from 'node:process';
import { io, type Socket } from 'socket.io-client';
import { createApp } from '../apps/server/src/app';
type ServerApp = ReturnType<typeof createApp>;
import { openDb } from '../apps/server/src/base';
import { testConfig, teamsCsv, tmpDir, writePack } from '../apps/server/test/helpers';
import { importTeams } from '../apps/server/src/teams';
import { fail, helpIfAsked, num, parseArgs, percentile, sleep, table } from './lib';

const HELP = `
npm run loadtest -- [options]

Options:
  --server <url>       Server URL (if omitted, spins up an in-process test server)
  --sockets <n>        Number of concurrent sockets (default: 200)
  --duration <s>       Duration in seconds (default: 15)
  --churn-rate <n>     Sockets disconnected and reconnected per second (default: 10)
  --presence           Send presence updates at 10 Hz from every connected socket
`;

interface ClientSession {
  id: number;
  username: string;
  token: string;
  socket: Socket | null;
  connected: boolean;
  reconnects: number;
  errors: number;
}

export async function runLoadTest(opts: {
  server?: string;
  sockets?: number;
  duration?: number;
  churnRate?: number;
  presence?: boolean;
}): Promise<{ ok: boolean; connected: number; p95PingMs: number; reconnects: number; errors: number }> {
  let app: ServerApp | null = null;
  let base = opts.server;
  let tmp: string | null = null;

  if (!base) {
    tmp = tmpDir();
    const cfg = testConfig(tmp, { screenKey: 'screen-loadtest' });
    const db = openDb(':memory:');
    const teamsCount = Math.max(1, Math.ceil((opts.sockets ?? 200) / 4));
    importTeams(db, teamsCsv(teamsCount), { rounds: 4, credentialsFile: null });
    for (let i = 1; i <= teamsCount; i++) writePack(cfg.packsDir, `team-${i}`);
    app = createApp({ cfg, db });
    const port = await app.listen(0);
    base = `http://127.0.0.1:${port}`;
  }

  const numSockets = opts.sockets ?? 200;
  const durationSec = opts.duration ?? 15;
  const churnPerSec = opts.churnRate ?? 10;
  const pingLatencies: number[] = [];
  const sessions: ClientSession[] = [];

  console.log(`[loadtest] starting 200-socket load test against ${base}...`);

  // 1. Log in all sessions
  const teamsCount = Math.max(1, Math.ceil(numSockets / 4));
  for (let i = 0; i < numSockets; i++) {
    const teamNum = (i % teamsCount) + 1;
    const username = `LoadUser-${i + 1}`;
    const email = `lead${teamNum}@x.io`;
    const password = `pw-${teamNum}`;

    let token = '';
    try {
      const res = await fetch(`${base}/api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, username }),
      });
      const data = (await res.json()) as any;
      if (!res.ok || !data.token) {
        console.warn(`[loadtest] login error for ${username}: ${JSON.stringify(data)}`);
        continue;
      }
      token = data.token;
    } catch (e) {
      console.warn(`[loadtest] login network error: ${e}`);
      continue;
    }

    sessions.push({
      id: i,
      username,
      token,
      socket: null,
      connected: false,
      reconnects: 0,
      errors: 0,
    });
  }

  // 2. Connect all sockets
  const connectSession = (s: ClientSession): Promise<void> =>
    new Promise((resolve) => {
      const sock = io(`${base}/play`, {
        auth: { token: s.token },
        transports: ['websocket'],
        reconnection: false,
      });
      s.socket = sock;

      sock.on('connect', () => {
        s.connected = true;
        resolve();
      });

      sock.on('connect_error', () => {
        s.errors++;
        s.connected = false;
        resolve();
      });

      sock.on('disconnect', () => {
        s.connected = false;
      });
    });

  await Promise.all(sessions.map((s) => connectSession(s)));
  const initialConnected = sessions.filter((s) => s.connected).length;
  console.log(`[loadtest] connected ${initialConnected}/${sessions.length} sockets`);

  // 3. Ping loop, churn loop, and presence loop for durationSec
  let running = true;
  const lag = monitorEventLoopDelay({ resolution: 20 });
  lag.enable();
  const cpuStart = process.cpuUsage();

  let presenceInterval: NodeJS.Timeout | null = null;
  if (opts.presence) {
    presenceInterval = setInterval(() => {
      if (!running) return;
      for (const sess of sessions) {
        if (sess.connected && sess.socket?.connected) {
          sess.socket.emit('presence:update', {
            x: Math.round(Math.random() * 200 - 100),
            y: Math.round(Math.random() * 200 - 100),
            facing: Math.random() > 0.5 ? 'r' : 'l',
            anim: 'run',
            area: 'corridor',
          });
        }
      }
    }, 100);
  }

  const pingInterval = setInterval(async () => {
    if (!running) return;
    const active = sessions.filter((s) => s.connected && s.socket?.connected);
    const sample = active.slice(0, 30);
    for (const sess of sample) {
      const t0 = performance.now();
      sess.socket?.emit('ping', {}, () => {
        pingLatencies.push(performance.now() - t0);
      });
    }
  }, 500);

  // Churn: disconnect and reconnect randomly
  const churnInterval = setInterval(async () => {
    if (!running) return;
    const count = Math.max(1, Math.round(churnPerSec / 2));
    for (let c = 0; c < count; c++) {
      const target = sessions[Math.floor(Math.random() * sessions.length)];
      if (!target) continue;
      if (target.socket?.connected) {
        target.socket.disconnect();
        target.connected = false;
        target.reconnects++;
        setTimeout(() => {
          if (running) connectSession(target);
        }, 150);
      }
    }
  }, 500);

  await sleep(durationSec * 1000);
  running = false;
  lag.disable();
  const cpuDiff = process.cpuUsage(cpuStart);
  const cpuPct = Math.round(((cpuDiff.user + cpuDiff.system) / 1000 / (durationSec * 1000)) * 100);
  const p95Lag = Math.round((lag.percentile(95) / 1e6) * 10) / 10;

  clearInterval(pingInterval);
  clearInterval(churnInterval);
  if (presenceInterval) clearInterval(presenceInterval);

  // 4. Teardown
  for (const s of sessions) {
    if (s.socket) s.socket.disconnect();
  }
  if (app) await app.close();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });

  const totalReconnects = sessions.reduce((acc, s) => acc + s.reconnects, 0);
  const totalErrors = sessions.reduce((acc, s) => acc + s.errors, 0);
  const p95 = Math.round(percentile(pingLatencies, 95) * 10) / 10;
  const p50 = Math.round(percentile(pingLatencies, 50) * 10) / 10;

  console.log(`\n[loadtest] results over ${durationSec}s (presence: ${opts.presence ? 'ON' : 'OFF'}):`);
  console.log(
    table([
      ['Metric', 'Value'],
      ['Sockets', String(sessions.length)],
      ['Initial Connected', String(initialConnected)],
      ['Churn Reconnects', String(totalReconnects)],
      ['Socket Errors', String(totalErrors)],
      ['Ping Samples', String(pingLatencies.length)],
      ['Ping p50', `${p50} ms`],
      ['Ping p95', `${p95} ms`],
      ['Event Loop Lag p95', `${p95Lag} ms`],
      ['Process CPU', `${cpuPct} %`],
    ]),
  );

  const ok = initialConnected >= Math.floor(sessions.length * 0.95) && totalErrors === 0 && p95 < 100;
  return { ok, connected: initialConnected, p95PingMs: p95, reconnects: totalReconnects, errors: totalErrors };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2), ['presence']);
  helpIfAsked(args, HELP);
  const res = await runLoadTest({
    server: typeof args.flags.server === 'string' ? args.flags.server : undefined,
    sockets: typeof args.flags.sockets === 'string' ? num(args.flags.sockets, 200) : 200,
    duration: typeof args.flags.duration === 'string' ? num(args.flags.duration, 15) : 15,
    churnRate: typeof args.flags.churnRate === 'string' ? num(args.flags.churnRate, 10) : 10,
    presence: args.flags.presence === true,
  });
  if (!res.ok) fail('[loadtest] FAILED assertions');
  console.log('[loadtest] PASSED all load & churn contracts');
}

if (require.main === module) {
  main().catch((e) => fail(String(e)));
}
