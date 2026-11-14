import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDb, pruneBackups, pruneLogs, sanitize } from '../src/base';
import { DEV_ADMIN_TOKEN } from '../src/config';
import { createApp } from '../src/app';
import { teamsCsv, writePack } from './helpers';
import { importTeams } from '../src/teams';

describe('Resilience: logging, pruning and database integrity', () => {
  it('sanitizes passwords, tokens, JWTs, answers, and keys from log payloads', () => {
    const raw = {
      username: 'Asha',
      teamName: 'Team 01',
      password: 'super-secret-password',
      adminToken: 'admin-token-123',
      jwt: 'raw-jwt-token',
      secret: 'my-jwt-secret',
      answer: '42, 19',
      keyPlaintext: 'SCRAM-KEY-ABCD',
      auth: { token: 'bearer-xyz' },
      list: [{ password: 'nested-pass' }, { normal: 123 }],
      bearerHeader: 'Bearer my-auth-token',
      jwtString: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
    };

    const clean = sanitize(raw) as any;

    expect(clean.username).toBe('Asha');
    expect(clean.teamName).toBe('Team 01');
    expect(clean.password).toBe('[REDACTED]');
    expect(clean.adminToken).toBe('[REDACTED]');
    expect(clean.jwt).toBe('[REDACTED]');
    expect(clean.secret).toBe('[REDACTED]');
    expect(clean.answer).toBe('[REDACTED]');
    expect(clean.keyPlaintext).toBe('[REDACTED]');
    expect(clean.auth.token).toBe('[REDACTED]');
    expect(clean.list[0].password).toBe('[REDACTED]');
    expect(clean.list[1].normal).toBe(123);
    expect(clean.bearerHeader).toBe('Bearer [REDACTED]');
    expect(clean.jwtString).toBe('[REDACTED]');
  });

  it('prunes log files older than retention days', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scram-log-test-'));
    try {
      const oldLog = path.join(tmp, 'server-2020-01-01.log');
      const newLog = path.join(tmp, 'server-2026-11-14.log');
      fs.writeFileSync(oldLog, 'old log content\n');
      fs.writeFileSync(newLog, 'new log content\n');

      // Set old mtime to 30 days ago
      const pastTime = (Date.now() - 30 * 86400 * 1000) / 1000;
      fs.utimesSync(oldLog, pastTime, pastTime);

      const deleted = pruneLogs(tmp, 7);
      expect(deleted).toContain(oldLog);
      expect(fs.existsSync(oldLog)).toBe(false);
      expect(fs.existsSync(newLog)).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('prunes backup files keeping only the latest N copies', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scram-backup-test-'));
    try {
      const files: string[] = [];
      for (let i = 0; i < 5; i++) {
        const p = path.join(tmp, `scram-backup-2026-11-1${i}.db`);
        fs.writeFileSync(p, 'dummy');
        const t = (Date.now() - (10 - i) * 60000) / 1000;
        fs.utimesSync(p, t, t);
        files.push(p);
      }
      const deleted = pruneBackups(tmp, 3);
      expect(deleted.length).toBe(2);
      expect(fs.existsSync(files[0])).toBe(false); // oldest deleted
      expect(fs.existsSync(files[1])).toBe(false);
      expect(fs.existsSync(files[2])).toBe(true);  // latest 3 kept
      expect(fs.existsSync(files[3])).toBe(true);
      expect(fs.existsSync(files[4])).toBe(true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('refuses to start in production if database integrity check fails', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scram-corrupt-db-'));
    const dbFile = path.join(tmp, 'corrupt.db');
    try {
      // Create a corrupt SQLite file (non-sqlite garbage)
      fs.writeFileSync(dbFile, 'SQLite format 3\0THIS_IS_CORRUPT_DATA_NOT_A_VALID_PAGE_TABLE_HEADER');
      expect(() => openDb(dbFile, { isProduction: true })).toThrow(/integrity check failed/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('serves admin metrics and audit logs', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scram-metrics-test-'));
    try {
      writePack(tmp, 'team-1');
      const app = createApp({ cfg: { dataDir: tmp, dbFile: path.join(tmp, 'scram.db'), packsDir: tmp, env: 'development' } });
      importTeams(app.db, teamsCsv(1), { rounds: 4, credentialsFile: null });
      app.mgr.syncTeams();
      const port = await app.listen(0);

      // Mutate settings to generate audit entries
      const gateRes = await fetch(`http://localhost:${port}/api/admin/gate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${DEV_ADMIN_TOKEN}` },
        body: JSON.stringify({ open: true }),
      });
      expect(gateRes.status).toBe(200);

      // Verify metrics
      const metricsRes = await fetch(`http://localhost:${port}/api/admin/metrics`, {
        headers: { Authorization: `Bearer ${DEV_ADMIN_TOKEN}` },
      });
      expect(metricsRes.status).toBe(200);
      const metrics: any = await metricsRes.json();
      expect(metrics).toMatchObject({
        sockets: { play: 0, screen: 0, admin: 0 },
        teamsByPhase: { LOBBY: 1, COUNTDOWN: 0, PLAYING: 0, ENDED: 0 },
      });
      expect(typeof metrics.memoryMb.rss).toBe('number');
      expect(typeof metrics.dbSizeBytes).toBe('number');

      // Verify audit
      const auditRes = await fetch(`http://localhost:${port}/api/admin/audit?limit=10`, {
        headers: { Authorization: `Bearer ${DEV_ADMIN_TOKEN}` },
      });
      expect(auditRes.status).toBe(200);
      const audit: any = await auditRes.json();
      expect(audit.entries.length).toBeGreaterThanOrEqual(1);
      expect(audit.entries[0]).toMatchObject({
        action: 'gate',
        source: 'rest',
        params: { open: true },
      });

      await app.close();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('refuses to start in production mode if dev packs or answers.dev.json are present', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scram-prod-guard-'));
    try {
      const packsDir = path.join(tmp, 'packs');
      fs.mkdirSync(packsDir, { recursive: true });

      // 1. _dev directory present
      const devDir = path.join(packsDir, '_dev');
      fs.mkdirSync(devDir);
      expect(() => {
        createApp({
          cfg: {
            env: 'production',
            jwtSecret: 'test-secret-at-least-32-chars-long-1234567890',
            adminToken: 'test-admin-token-123',
            packsDir,
            dbFile: ':memory:',
          },
        });
      }).toThrow(/REFUSING TO RUN PRODUCTION EVENT: dev packs\/answers detected/);
      fs.rmdirSync(devDir);

      // 2. answers.dev.json present in a team pack
      const teamDir = path.join(packsDir, 'team-01');
      fs.mkdirSync(teamDir);
      const devAnswers = path.join(teamDir, 'answers.dev.json');
      fs.writeFileSync(devAnswers, '{}');
      expect(() => {
        createApp({
          cfg: {
            env: 'production',
            jwtSecret: 'test-secret-at-least-32-chars-long-1234567890',
            adminToken: 'test-admin-token-123',
            packsDir,
            dbFile: ':memory:',
          },
        });
      }).toThrow(/REFUSING TO RUN PRODUCTION EVENT: dev packs\/answers detected/);
      fs.unlinkSync(devAnswers);

      // 3. Clean packs - starts without throwing
      const app = createApp({
        cfg: {
          env: 'production',
          jwtSecret: 'test-secret-at-least-32-chars-long-1234567890',
          adminToken: 'test-admin-token-123',
          packsDir,
          dbFile: ':memory:',
        },
      });
      expect(app.cfg.env).toBe('production');
      app.close();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
