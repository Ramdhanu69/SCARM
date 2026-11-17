import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { io, type Socket } from 'socket.io-client';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/base';
import { DEV_ADMIN_TOKEN } from '../src/config';
import { importTeams } from '../src/teams';
import { teamsCsv, writePack } from './helpers';

const ROOT = path.join(__dirname, '..', '..', '..');
const TSX = path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');

interface RunningServer {
  proc: ChildProcess;
  port: number;
  url: string;
}

function launchServer(dir: string, timeScale = 10): Promise<RunningServer> {
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      DATA_DIR: dir,
      // Pinned so the repository's .env cannot point the drill at the real database or swap the admin token.
      DB_FILE: path.join(dir, 'scram.db'),
      PACKS_DIR: path.join(dir, 'packs'),
      ADMIN_TOKEN: DEV_ADMIN_TOKEN,
      PORT: '0',
      NODE_ENV: 'development',
      TIME_SCALE: String(timeScale),
      LOG_LEVEL: 'warn',
      ALLOW_DEV_PACK: '1',
    };

    const proc = spawn(process.execPath, [TSX, path.join(ROOT, 'apps', 'server', 'src', 'main.ts')], {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let resolved = false;
    let output = '';

    const onData = (chunk: Buffer) => {
      const text = chunk.toString();
      output += text;
      const m = output.match(/SCRAM server listening on 0\.0\.0\.0:(\d+)/);
      if (m && !resolved) {
        resolved = true;
        const port = Number(m[1]);
        resolve({ proc, port, url: `http://localhost:${port}` });
      }
    };

    proc.stdout?.on('data', onData);
    proc.stderr?.on('data', onData);

    proc.on('error', (err) => {
      if (!resolved) reject(err);
    });

    proc.on('exit', (code) => {
      if (!resolved) reject(new Error(`Server exited prematurely with code ${code}. Output:\n${output}`));
    });

    setTimeout(() => {
      if (!resolved) {
        proc.kill();
        reject(new Error(`Server startup timed out after 15s. Output:\n${output}`));
      }
    }, 15000);
  });
}

function once<T>(emitter: { once: (ev: string, fn: (arg: T) => void) => void }, event: string, timeoutMs = 8000): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout waiting for ${event}`)), timeoutMs);
    emitter.once(event, (arg: T) => {
      clearTimeout(t);
      resolve(arg);
    });
  });
}

function connectPlay(url: string, token: string): { socket: Socket; ready: Promise<any>; firstView: Promise<any> } {
  const socket = io(`${url}/play`, { auth: { token }, reconnection: false, transports: ['websocket'] });
  const ready = once(socket, 'session:ready');
  const firstView = once(socket, 'room:view');
  return { socket, ready, firstView };
}

describe('Crash drill: mid-game process kill and state resumption', () => {
  it('resumes game state, clocks, gauge, and playability after hard crash', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scram-crash-drill-'));
    const dbFile = path.join(tmp, 'scram.db');
    const db = openDb(dbFile);
    importTeams(db, teamsCsv(2), { rounds: 4, credentialsFile: null });
    db.close();

    const packsDir = path.join(tmp, 'packs');
    writePack(packsDir, 'team-1');
    writePack(packsDir, 'team-2');

    let server1: RunningServer | null = null;
    let server2: RunningServer | null = null;
    let s1: Socket | null = null;
    let s2: Socket | null = null;

    try {
      // 1. Launch Server 1
      server1 = await launchServer(tmp, 10);

      // Login team 1 leader
      const loginRes = await fetch(`${server1.url}/api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'lead1@x.io', password: 'pw-1', username: 'Asha' }),
      });
      const loginData: any = await loginRes.json();
      expect(loginData.token).toBeDefined();

      // Connect socket
      console.log('[drill] connecting to server 1...');
      const c1 = connectPlay(server1.url, loginData.token);
      s1 = c1.socket;
      await c1.ready;
      await c1.firstView;
      console.log('[drill] server 1 connected and firstView received');

      // Claim role and force start via admin
      await new Promise<void>((r) => s1!.emit('lobby:claimRole', { role: 'ENGINEER' }, () => r()));
      const viewPromise = once(s1, 'room:view');
      const forceStart = await fetch(`${server1.url}/api/admin/teams/team-1/force-start`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${DEV_ADMIN_TOKEN}` },
      });
      expect(forceStart.status).toBe(200);

      // Wait for PLAYING view
      const view1: any = await viewPromise;
      expect(view1.phase).toBe('PLAYING');
      const initialGauge = view1.clock.instability;
      const initialRemaining = view1.clock.endsAt - view1.clock.serverNow;
      console.log('[drill] team-1 in PLAYING phase, initial gauge:', initialGauge);

      // Snapshots fire every GAME.snapshotMs (5000ms) counted from server boot, not from game start, so a fixed
      // sleep can land anywhere in the cadence. Wait for the first PLAYING snapshot and kill right after it.
      const startedAt = Date.now();
      const readDb = new Database(dbFile, { readonly: true });
      try {
        for (;;) {
          const row = readDb
            .prepare('SELECT state_json FROM snapshots WHERE team_id = (SELECT id FROM teams WHERE team_key = ?)')
            .get('team-1') as { state_json: string } | undefined;
          if (row && JSON.parse(row.state_json).phase === 'PLAYING') break;
          if (Date.now() - startedAt > 12000) throw new Error('no PLAYING snapshot within 12s');
          await new Promise((r) => setTimeout(r, 50));
        }
      } finally {
        readDb.close();
      }
      const elapsedMs = Date.now() - startedAt;

      console.log('[drill] killing server 1...');
      // 2. Hard Kill Server 1 (kill -9)
      s1.disconnect();
      s1 = null;
      server1.proc.kill();
      await new Promise((r) => setTimeout(r, 1000));

      console.log('[drill] launching server 2...');
      // 3. Launch Server 2 on the exact same database
      server2 = await launchServer(tmp, 10);
      console.log('[drill] server 2 launched on port', server2.port);

      // Login team 1 leader again on new server
      const loginRes2 = await fetch(`${server2.url}/api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'lead1@x.io', password: 'pw-1', username: 'Asha' }),
      });
      const loginData2: any = await loginRes2.json();
      expect(loginData2.token).toBeDefined();

      console.log('[drill] connecting to server 2...');
      // Connect socket to Server 2
      const c2 = connectPlay(server2.url, loginData2.token);
      s2 = c2.socket;
      await c2.ready;
      console.log('[drill] server 2 session:ready received, waiting for firstView...');
      const resumedView: any = await c2.firstView;
      console.log('[drill] server 2 firstView received, phase:', resumedView.phase);

      // 4. Assertions on resumed state
      expect(resumedView.phase).toBe('PLAYING');
      // Gauge must be within 1.0 point of where it was
      expect(Math.abs(resumedView.clock.instability - initialGauge)).toBeLessThanOrEqual(1.0);
      // Clock remaining time picked up with at most 2s game loss relative to snapshot
      const resumedRemaining = resumedView.clock.endsAt - resumedView.clock.serverNow;
      const expectedRemaining = initialRemaining - elapsedMs * 10;
      expect(Math.abs(resumedRemaining - expectedRemaining)).toBeLessThanOrEqual(2000 * 10);

      // Verify gameplay continues: submit answer to the first open puzzle
      const openPuzzle = resumedView.zones[0].puzzles[0];
      const resultPromise = once(s2, 'puzzle:result');
      const ackResult = await new Promise<any>((r) =>
        s2!.emit('puzzle:submit', { puzzleId: openPuzzle.id, stepId: openPuzzle.steps[0].id, answer: 'wrong-guess' }, r),
      );
      expect(ackResult.ok).toBe(true);
      const puzzleResult: any = await resultPromise;
      expect(puzzleResult.puzzleId).toBe(openPuzzle.id);
    } finally {
      if (s1) s1.disconnect();
      if (s2) s2.disconnect();
      if (server1?.proc && !server1.proc.killed) {
        server1.proc.kill();
        await new Promise((r) => server1!.proc.on('exit', r));
      }
      if (server2?.proc && !server2.proc.killed) {
        server2.proc.kill();
        await new Promise((r) => server2!.proc.on('exit', r));
      }
      await new Promise((r) => setTimeout(r, 500));
      try {
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch {}
    }
  }, 35000);
});
