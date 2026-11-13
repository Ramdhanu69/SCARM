// Writes the pack JSON Schema generated from the zod schema. The Python generator validates against it.
import fs from 'node:fs';
import path from 'node:path';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { PackSchema } from '@scram/shared';

const json = JSON.stringify(zodToJsonSchema(PackSchema as never, { name: 'Pack', $refStrategy: 'none' }), null, 2) + '\n';
for (const file of [
  path.join(process.cwd(), 'packages', 'shared', 'pack.schema.json'),
  path.join(process.cwd(), 'tools', 'generator', 'scram_gen', 'pack.schema.json'),
]) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, json);
  console.log(`wrote ${path.relative(process.cwd(), file)}`);
}
