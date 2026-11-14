// Writes the pack JSON Schema generated from the zod schema. The Python generator validates against it.
// `--check` writes nothing and exits 1 when either committed copy has drifted from the zod schema.
import fs from 'node:fs';
import path from 'node:path';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { PackSchema } from '@scram/shared';

const json = JSON.stringify(zodToJsonSchema(PackSchema as never, { name: 'Pack', $refStrategy: 'none' }), null, 2) + '\n';
const check = process.argv.includes('--check');
let drift = false;
for (const file of [
  path.join(process.cwd(), 'packages', 'shared', 'pack.schema.json'),
  path.join(process.cwd(), 'tools', 'generator', 'scram_gen', 'pack.schema.json'),
]) {
  const rel = path.relative(process.cwd(), file);
  if (check) {
    const same = fs.existsSync(file) && fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') === json;
    console.log(`${same ? 'ok   ' : 'DRIFT'} ${rel}`);
    drift ||= !same;
    continue;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, json);
  console.log(`wrote ${rel}`);
}
if (drift) {
  console.error('pack.schema.json is stale: run `npm run gen:schema`');
  process.exit(1);
}
