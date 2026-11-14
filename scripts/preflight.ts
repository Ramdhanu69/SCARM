// Preflight event readiness check. Exits 0 if ready for event, 1 if any check fails.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';
import Database from 'better-sqlite3';
import { loadConfig, loadDotEnv } from '../apps/server/src/config';
import { helpIfAsked, num, parseArgs, table } from './lib';

const HELP = `
npm run preflight -- [--expect <n>]

Runs read-only event readiness checks across environment, secrets, database, packs, and disk.
Options:
  --expect <n>   Expected team pack count (default: 50)
`;

interface CheckResult {
  name: string;
  ok: boolean;
  message: string;
}

export async function runPreflight(expectPacks = 50): Promise<{ ok: boolean; checks: CheckResult[] }> {
  loadDotEnv();
  const cfg = loadConfig();
  const checks: CheckResult[] = [];

  // 1. Node version >= 22
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  checks.push({
    name: 'Node Version',
    ok: nodeMajor >= 22,
    message: `v${process.versions.node} (>= 22 required)`,
  });

  // 2. Python version >= 3.11
  let pyOk = false;
  let pyMsg = 'Python not found';
  try {
    const py = spawnSync('node', ['scripts/py.mjs', '--version'], { encoding: 'utf8' });
    if (py.status === 0) {
      const match = (py.stdout || py.stderr).match(/Python (\d+)\.(\d+)/);
      if (match) {
        const major = Number(match[1]);
        const minor = Number(match[2]);
        pyOk = major === 3 && minor >= 11;
        pyMsg = `Python ${major}.${minor} (>= 3.11 required)`;
      }
    }
  } catch {}
  checks.push({ name: 'Python Version', ok: pyOk, message: pyMsg });

  // 3. NODE_ENV === 'production'
  checks.push({
    name: 'NODE_ENV',
    ok: cfg.env === 'production',
    message: cfg.env === 'production' ? 'production' : `Current: '${cfg.env}' (must be 'production')`,
  });

  // 4. Strong JWT_SECRET
  const jwt = cfg.jwtSecret;
  const jwtOk = typeof jwt === 'string' && !jwt.startsWith('dev-') && jwt.length >= 32;
  checks.push({
    name: 'JWT_SECRET',
    ok: jwtOk,
    message: jwtOk ? 'Strong secret configured' : 'Missing, weak, or dev default (< 32 chars)',
  });

  // 5. Strong ADMIN_TOKEN
  const adminTok = cfg.adminToken;
  const adminOk = typeof adminTok === 'string' && !adminTok.startsWith('dev-') && adminTok.length >= 32;
  checks.push({
    name: 'ADMIN_TOKEN',
    ok: adminOk,
    message: adminOk ? 'Strong token configured' : 'Missing, weak, or dev default (< 32 chars)',
  });

  // 6. TIME_SCALE === 1
  checks.push({
    name: 'TIME_SCALE',
    ok: cfg.timeScale === 1,
    message: cfg.timeScale === 1 ? '1 (real-time)' : `Current: ${cfg.timeScale} (must be 1 in production)`,
  });

  // 7. Server Port Availability or Active Healthy Server
  let portOk = false;
  let portMsg = '';
  try {
    const server = net.createServer();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(cfg.port, '0.0.0.0', () => {
        server.close(() => resolve());
      });
    });
    portOk = true;
    portMsg = `Port ${cfg.port} is available`;
  } catch (err: any) {
    if (err.code === 'EADDRINUSE') {
      try {
        const res = await fetch(`http://localhost:${cfg.port}/api/health`);
        const h: any = await res.json();
        if (h.ok) {
          portOk = true;
          portMsg = `Port ${cfg.port} in use by active healthy SCRAM server (rooms: ${h.rooms})`;
        } else {
          portMsg = `Port ${cfg.port} in use by unresponsive process`;
        }
      } catch {
        portMsg = `Port ${cfg.port} in use by another process`;
      }
    } else {
      portMsg = err.message;
    }
  }
  checks.push({ name: 'Server Port', ok: portOk, message: portMsg });

  // 8. Database and Integrity
  let dbOk = false;
  let dbMsg = '';
  if (!fs.existsSync(cfg.dbFile)) {
    dbMsg = `Database file not found at ${cfg.dbFile}`;
  } else {
    try {
      const db = new Database(cfg.dbFile, { readonly: true });
      const check = db.pragma('integrity_check', { simple: true });
      db.close();
      if (check === 'ok') {
        dbOk = true;
        dbMsg = 'scram.db exists and passed PRAGMA integrity_check';
      } else {
        dbMsg = `PRAGMA integrity_check failed: ${check}`;
      }
    } catch (e: any) {
      dbMsg = `Failed opening database: ${e.message}`;
    }
  }
  checks.push({ name: 'Database Integrity', ok: dbOk, message: dbMsg });

  // 9. Packs directory & expect count
  let packsOk = false;
  let packsMsg = '';
  if (!fs.existsSync(cfg.packsDir)) {
    packsMsg = `Packs directory not found at ${cfg.packsDir}`;
  } else {
    const entries = fs.readdirSync(cfg.packsDir, { withFileTypes: true });
    const packDirs = entries.filter((e) => e.isDirectory() && e.name !== 'reports');
    const hasDev = packDirs.some((d) => d.name === '_dev');
    if (hasDev) {
      packsMsg = `Found prohibited '_dev' pack in ${cfg.packsDir}`;
    } else if (packDirs.length !== expectPacks) {
      packsMsg = `Found ${packDirs.length} packs (expected exactly ${expectPacks})`;
    } else {
      packsOk = true;
      packsMsg = `Found exactly ${packDirs.length} event packs (no _dev pack)`;
    }
  }
  checks.push({ name: 'Pack Count & Cleanliness', ok: packsOk, message: packsMsg });

  // 10. No answers.dev.json in packs
  let answersOk = true;
  let answersMsg = 'Zero answers.dev.json files detected';
  if (fs.existsSync(cfg.packsDir)) {
    const checkAnswers = (dir: string) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) checkAnswers(full);
        else if (ent.name === 'answers.dev.json') {
          answersOk = false;
          answersMsg = `Found answers sidecar: ${path.relative(cfg.packsDir, full)}`;
          return;
        }
      }
    };
    checkAnswers(cfg.packsDir);
  }
  checks.push({ name: 'Answer Leak Guard', ok: answersOk, message: answersMsg });

  // 11. Reports verification
  let reportsOk = false;
  let reportsMsg = '';
  const diffReportPath = path.join(cfg.packsDir, 'reports', 'difficulty_report.json');
  if (!fs.existsSync(diffReportPath)) {
    reportsMsg = 'reports/difficulty_report.json not found';
  } else {
    try {
      const rep = JSON.parse(fs.readFileSync(diffReportPath, 'utf8'));
      if (rep.mode && rep.mode !== 'event') {
        reportsMsg = `difficulty_report mode is '${rep.mode}' (must be 'event')`;
      } else {
        reportsOk = true;
        reportsMsg = `Valid report (mode: '${rep.mode ?? 'event'}', withinTolerance: ${rep.withinTolerance}/${Object.keys(rep.teams || {}).length})`;
      }
    } catch (e: any) {
      reportsMsg = `Unreadable report: ${e.message}`;
    }
  }
  checks.push({ name: 'Event Report Verification', ok: reportsOk, message: reportsMsg });

  // 12. Credentials file
  let credsOk = false;
  let credsMsg = '';
  const credsPath = path.join(cfg.dataDir, 'credentials.csv');
  if (!fs.existsSync(credsPath)) {
    credsMsg = `credentials.csv not found at ${credsPath}`;
  } else {
    const lines = fs.readFileSync(credsPath, 'utf8').split('\n').filter((l) => l.trim().length > 0);
    const count = lines.length - 1; // subtract header
    if (count !== expectPacks) {
      credsMsg = `Found ${count} credentials rows (expected ${expectPacks})`;
    } else {
      credsOk = true;
      credsMsg = `Found credentials for all ${count} teams`;
    }
  }
  checks.push({ name: 'Credentials Distribution', ok: credsOk, message: credsMsg });

  // 13. Disk free space >= 1 GB
  let diskOk = false;
  let diskMsg = '';
  try {
    const stats = fs.statfsSync(cfg.dataDir);
    const freeBytes = stats.bfree * stats.bsize;
    const freeGb = freeBytes / (1024 * 1024 * 1024);
    diskOk = freeGb >= 1.0;
    diskMsg = `${freeGb.toFixed(2)} GB free on data volume (>= 1.0 GB required)`;
  } catch (e: any) {
    diskOk = true;
    diskMsg = `Disk check skipped (${e.message})`;
  }
  checks.push({ name: 'Disk Space', ok: diskOk, message: diskMsg });

  // 14. Windows Firewall Rule Check
  let fwOk = true;
  let fwMsg = 'Skipped (non-Windows)';
  if (process.platform === 'win32') {
    try {
      const netsh = spawnSync('netsh', ['advfirewall', 'firewall', 'show', 'rule', 'name=SCRAM Server'], { encoding: 'utf8' });
      if (netsh.status === 0 && netsh.stdout.includes('SCRAM Server')) {
        fwOk = true;
        fwMsg = "Inbound firewall rule 'SCRAM Server' active";
      } else {
        fwOk = false;
        fwMsg = "Firewall rule 'SCRAM Server' not found (run deploy/FIREWALL.md command)";
      }
    } catch {
      fwOk = false;
      fwMsg = 'Unable to query firewall rules';
    }
  }
  checks.push({ name: 'Firewall Rule', ok: fwOk, message: fwMsg });

  const allOk = checks.every((c) => c.ok);
  return { ok: allOk, checks };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  helpIfAsked(args, HELP);
  const expectPacks = typeof args.flags.expect === 'string' ? num(args.flags.expect, 50) : 50;

  console.log(`\nRunning SCRAM Preflight Checks (expecting ${expectPacks} teams)...\n`);
  const res = await runPreflight(expectPacks);

  const rows = res.checks.map((c) => [c.ok ? '[PASS]' : '[FAIL]', c.name, c.message]);
  console.log(table([['Status', 'Check', 'Details'], ...rows]));

  if (!res.ok) {
    console.error('\n[PREFLIGHT FAILED] Resolve the failing checks before launching the event.\n');
    process.exit(1);
  }

  console.log('\n[PREFLIGHT PASSED] All systems green for event startup.\n');
  process.exit(0);
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
