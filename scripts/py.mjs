// Runs Python with the generator on PYTHONPATH; tries `python` then `python3` so npm scripts work on Windows and Linux.
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const env = { ...process.env, PYTHONPATH: path.join(process.cwd(), 'tools', 'generator') };
for (const exe of ['python', 'python3']) {
  const r = spawnSync(exe, process.argv.slice(2), { stdio: 'inherit', env });
  if (r.error && r.error.code === 'ENOENT') continue;
  process.exit(r.status ?? 1);
}
console.error('Python 3.11+ not found on PATH');
process.exit(1);
