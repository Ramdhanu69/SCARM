import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { ERROR_CODES, PROTOCOL_FILE, renderProtocol } from '../../../scripts/docs-protocol';
import { auditDirector } from '../../../scripts/sim-director';

const ROOT = path.join(__dirname, '..', '..', '..');
const TSX = path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');

describe('docs/PROTOCOL.md', () => {
  it('matches the shared schemas (run `npm run docs:protocol` after changing the protocol)', () => {
    expect(fs.readFileSync(PROTOCOL_FILE, 'utf8').replace(/\r\n/g, '\n')).toBe(renderProtocol());
  });

  it('documents every error code the server can send', () => {
    const src = path.join(ROOT, 'apps', 'server', 'src');
    const codes = new Set<string>();
    for (const f of ['app.ts', 'http.ts', 'manager.ts', 'room.ts']) {
      const text = fs.readFileSync(path.join(src, f), 'utf8');
      for (const m of text.matchAll(/(?:\berr\(|\breply\(|error:\s*|return\s*|result\(false,\s*[^)]*,\s*)\'([a-z_]+)\'/g)) codes.add(m[1]);
    }
    for (const c of ['wrong_key', 'rate_limited', 'locked_out', 'console_locked', 'no_uses', 'unauthorized']) expect(codes).toContain(c);
    expect([...codes].filter((c) => !(c in ERROR_CODES))).toEqual([]);
  });
});

describe('command-line scripts', () => {
  const run = (script: string, args: string[], env: Record<string, string>) =>
    spawnSync(process.execPath, [TSX, path.join('scripts', script), ...args], { cwd: ROOT, env: { ...process.env, ...env }, encoding: 'utf8' });
  const runAsync = (script: string, args: string[], env: Record<string, string>): Promise<{ status: number | null; stdout: string; stderr: string }> =>
    new Promise((resolve) => {
      const cp = spawn(process.execPath, [TSX, path.join('scripts', script), ...args], { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      cp.stdout?.on('data', (d) => { stdout += d.toString(); });
      cp.stderr?.on('data', (d) => { stderr += d.toString(); });
      cp.on('close', (status) => resolve({ status, stdout, stderr }));
    });
  const teamCount = (file: string): number => {
    const db = new Database(file, { readonly: true });
    const n = (db.prepare('SELECT COUNT(*) AS n FROM teams').get() as { n: number }).n;
    db.close();
    return n;
  };

  it('import, export seeds, backup, and a restore that refuses while the server port is busy', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scram-scripts-'));
    const busy = net.createServer();
    await new Promise<void>((r) => busy.listen(0, '0.0.0.0', r));
    const dbFile = path.join(dir, 'scram.db');
    // Every path is pinned to the temp directory: the scripts load the repository's .env, and a DB_FILE there
    // would otherwise point this test (which imports, backs up and restores) at the real database.
    const env = {
      DATA_DIR: dir, DB_FILE: dbFile, PACKS_DIR: path.join(dir, 'packs'), NODE_ENV: 'development',
      PORT: String((busy.address() as net.AddressInfo).port), BCRYPT_ROUNDS: '4',
    };
    try {
      const csv = path.join(dir, 'teams.csv');
      fs.writeFileSync(csv, 'team_name,leader_email,password\nRed Pandas,red@example.test,\nBlue Jays,blue@example.test,hunter2-blue\n');

      const first = run('import-teams.ts', [csv], env);
      expect(first.status, first.stderr).toBe(0);
      expect(first.stdout).toContain('created 2');
      const creds = fs.readFileSync(path.join(dir, 'credentials.csv'), 'utf8');
      expect(creds).toContain('red@example.test');
      expect(run('import-teams.ts', [csv], env).stdout).toContain('unchanged 2');
      // An idempotent re-import must not wipe the generated password the leaders were already given.
      expect(fs.readFileSync(path.join(dir, 'credentials.csv'), 'utf8')).toBe(creds);

      expect(run('export-seeds.ts', [], env).status).toBe(0);
      const seeds = fs.readFileSync(path.join(dir, 'team_seeds.csv'), 'utf8').trim().split(/\r?\n/);
      expect(seeds[0]).toBe('team_key,seed');
      expect(seeds.slice(1).map((l) => l.split(',')[0]).sort()).toEqual(['blue-jays', 'red-pandas']);

      const backup = run('backup.ts', [], env);
      expect(backup.status, backup.stderr).toBe(0);
      const backupFile = backup.stdout.trim().split(/\r?\n/).pop()!;
      expect(teamCount(backupFile)).toBe(2);

      fs.writeFileSync(csv, 'team_name,leader_email,password\nGreen Owls,green@example.test,\n');
      expect(run('import-teams.ts', [csv], env).status).toBe(0);
      expect(teamCount(dbFile)).toBe(3);

      const refused = run('restore.ts', [backupFile], env);
      expect(refused.status).not.toBe(0);
      expect(refused.stderr).toContain('in use');
      expect(teamCount(dbFile)).toBe(3);

      const notADb = path.join(dir, 'junk.db');
      fs.writeFileSync(notADb, 'not a database');
      await new Promise((r) => busy.close(r));
      expect(run('restore.ts', [notADb], env).status).not.toBe(0);
      expect(teamCount(dbFile)).toBe(3);

      const restored = run('restore.ts', [backupFile], env);
      expect(restored.status, restored.stderr).toBe(0);
      expect(teamCount(dbFile)).toBe(2);
      const kept = fs.readdirSync(path.join(dir, 'backups')).filter((f) => f.startsWith('pre-restore-'));
      expect(kept).toHaveLength(1);
      expect(teamCount(path.join(dir, 'backups', kept[0]))).toBe(3);
    } finally {
      busy.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 180000);

  it('Director audit: every archetype stays inside the same budget and lock limits', () => {
    const audit = auditDirector(24, 240, 1);
    expect(audit.failures).toEqual([]);
    expect(audit.rows.length).toBeGreaterThan(1);
  });

  it('admin CLI commands: status, who, audit, export-all against a running server', async () => {
    const { createApp } = await import('../src/app');
    const { importTeams } = await import('../src/teams');
    const { teamsCsv, writePack } = await import('./helpers');

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scram-admin-cli-'));
    try {
      const packsDir = path.join(dir, 'packs');
      fs.mkdirSync(packsDir, { recursive: true });
      writePack(packsDir, 'team-1');
      writePack(packsDir, 'team-2');

      const app = createApp({
        cfg: {
          port: 0,
          dbFile: ':memory:',
          packsDir,
          dataDir: dir,
          adminToken: 'test-admin-cli-token',
        },
      });
      importTeams(app.db, teamsCsv(2), { rounds: 4, credentialsFile: null });
      app.mgr.syncTeams();

      const port = await app.listen(0);
      const env = {
        SERVER_URL: `http://localhost:${port}`,
        ADMIN_TOKEN: 'test-admin-cli-token',
      };

      try {
        // 1. status
        const statusRes = await runAsync('admin.ts', ['status'], env);
        expect(statusRes.status, statusRes.stderr).toBe(0);
        expect(statusRes.stdout).toContain('team-1');
        expect(statusRes.stdout).toContain('team-2');

        // 2. who
        const whoRes = await runAsync('admin.ts', ['who', 'team-1'], env);
        expect(whoRes.status, whoRes.stderr).toBe(0);
        expect(whoRes.stdout).toContain('Team: Team 1 (team-1)');

        // 3. audit (record action by calling gate)
        const gateRes = await runAsync('admin.ts', ['gate', 'open'], env);
        expect(gateRes.status, gateRes.stderr).toBe(0);
        const auditRes = await runAsync('admin.ts', ['audit', '--limit', '10'], env);
        expect(auditRes.status, auditRes.stderr).toBe(0);
        expect(auditRes.stdout).toContain('gate');

        // 4. export-all
        const exportRes = await runAsync('admin.ts', ['export-all'], env);
        expect(exportRes.status, exportRes.stderr).toBe(0);
        expect(exportRes.stdout).toContain('Export complete');

        const exportsBase = path.join(process.cwd(), 'data', 'exports');
        expect(fs.existsSync(exportsBase)).toBe(true);

        // 5. sabotage kill switch
        const offRes = await runAsync('admin.ts', ['sabotage', 'off', 'privateLies'], env);
        expect(offRes.status, offRes.stderr).toBe(0);
        const sabRes = await runAsync('admin.ts', ['sabotage', 'status'], env);
        expect(sabRes.status, sabRes.stderr).toBe(0);
        expect(sabRes.stdout).toContain('privateLies OFF');
        expect(sabRes.stdout).toContain('humiliationLock on');
        expect(sabRes.stdout).toContain('none running');
        expect((await runAsync('admin.ts', ['sabotage', 'off', 'nope'], env)).status).not.toBe(0);
        const cancelRes = await runAsync('admin.ts', ['sabotage', 'cancel-all'], env);
        expect(cancelRes.status, cancelRes.stderr).toBe(0);
        expect(cancelRes.stdout).toContain('"cancelled": 0');
      } finally {
        await app.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    }
  });
});
