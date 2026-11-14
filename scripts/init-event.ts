// Initializes the event configuration (.env) and optionally generates a master seed.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { helpIfAsked, parseArgs } from './lib';

const HELP = `
npm run init-event -- [options]

Initializes event-day secrets and environment configuration.

Options:
  --gen-seed       Generate a 128-bit random master seed in data/secrets/master_seed.txt
  --force          Overwrite existing values in .env
  --help           Show this message
`;

export function generateRandomHex(bytes: number): string {
  return crypto.randomBytes(bytes).toString('hex');
}

export function initEvent(opts: { genSeed?: boolean; force?: boolean } = {}): {
  envCreated: boolean;
  envUpdated: boolean;
  seedPath: string | null;
  seedHex: string | null;
} {
  const root = process.cwd();
  const envPath = path.join(root, '.env');
  const defaults: Record<string, string> = {
    NODE_ENV: 'production',
    PORT: '3000',
    TIME_SCALE: '1',
    JWT_SECRET: generateRandomHex(24),  // 48 hex chars
    ADMIN_TOKEN: generateRandomHex(16), // 32 hex chars
    SCREEN_KEY: generateRandomHex(8),   // 16 hex chars
  };

  let envCreated = false;
  let envUpdated = false;

  if (!fs.existsSync(envPath) || opts.force) {
    const lines = Object.entries(defaults).map(([k, v]) => `${k}=${v}`);
    fs.writeFileSync(envPath, lines.join('\n') + '\n', 'utf8');
    envCreated = true;
  } else {
    // Fill in only missing values
    const currentText = fs.readFileSync(envPath, 'utf8');
    const currentKeys = new Set(
      currentText
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('#') && l.includes('='))
        .map((l) => l.split('=')[0].trim()),
    );

    const additions: string[] = [];
    for (const [k, v] of Object.entries(defaults)) {
      if (!currentKeys.has(k)) {
        additions.push(`${k}=${v}`);
      }
    }
    if (additions.length > 0) {
      fs.appendFileSync(envPath, additions.join('\n') + '\n', 'utf8');
      envUpdated = true;
    }
  }

  let seedPath: string | null = null;
  let seedHex: string | null = null;

  if (opts.genSeed) {
    const secretsDir = path.join(root, 'data', 'secrets');
    fs.mkdirSync(secretsDir, { recursive: true });
    seedPath = path.join(secretsDir, 'master_seed.txt');
    seedHex = generateRandomHex(16); // 128 bits = 32 hex chars
    fs.writeFileSync(seedPath, seedHex + '\n', { encoding: 'utf8', mode: 0o600 });
    try {
      fs.chmodSync(seedPath, 0o600);
    } catch {}
  }

  return { envCreated, envUpdated, seedPath, seedHex };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2), ['gen-seed', 'force']);
  helpIfAsked(args, HELP);

  const res = initEvent({
    genSeed: args.flags['gen-seed'] === true,
    force: args.flags.force === true,
  });

  console.log('\n[init-event] Event initialization summary:');
  if (res.envCreated) {
    console.log('  Created new .env with cryptographically random secrets:');
    console.log('    - JWT_SECRET (48 hex chars / 192-bit)');
    console.log('    - ADMIN_TOKEN (32 hex chars / 128-bit)');
    console.log('    - SCREEN_KEY (16 hex chars / 64-bit)');
    console.log('    - NODE_ENV=production, TIME_SCALE=1, PORT=3000');
  } else if (res.envUpdated) {
    console.log('  Updated existing .env (filled in missing keys; preserved existing ones)');
  } else {
    console.log('  Existing .env is already complete (no changes made; pass --force to overwrite)');
  }

  if (res.seedPath && res.seedHex) {
    console.log(`\n  Generated 128-bit master seed in: ${res.seedPath}`);
    console.log('  To load this master seed for pack generation:');
    console.log(`    PowerShell:  $env:SCRAM_MASTER_SEED = Get-Content "${res.seedPath}"`);
    console.log(`    Bash:        export SCRAM_MASTER_SEED=$(cat "${res.seedPath}")`);
  }

  console.log(`
+-----------------------------------------------------------------------+
|  OPERATOR CHECKPOINT: STANDBY LAPTOP USB DRIVE BACKUP                 |
|                                                                       |
|  Copy the following files immediately to an offline USB drive:        |
|    1. .env                                                            |
|    2. data/secrets/master_seed.txt (if generated)                     |
|                                                                       |
|  The standby laptop must have identical secrets to restore a hot      |
|  database backup or regenerate packs without player disruption.       |
+-----------------------------------------------------------------------+
`);
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
