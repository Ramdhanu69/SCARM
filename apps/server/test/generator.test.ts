import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { AnswersDevSchema, answerHashInput, keyHashInput, normalizeAnswer, PackSchema, ROLES, VARIANTS, type Normalizer } from '@scram/shared';
import { hashAnswer, hashKey, loadPack, loadTeamPack } from '../src/packs';
import { sha256Hex } from '../src/teams';
import { tmpDir } from './helpers';

const root = process.cwd();

describe('generator contracts', () => {
  it('normalizes and hashes exactly like the Python generator (shared vectors)', () => {
    const v = JSON.parse(fs.readFileSync(path.join(root, 'tools', 'generator', 'tests', 'vectors.json'), 'utf8')) as {
      salt: string; instanceId: string; stepId: string;
      answers: { normalizer: Normalizer; input: string; normalized: string; hashInput: string; hash: string }[];
      keys: { role: string; key: string; hashInput: string; hash: string }[];
    };
    expect(v.answers.length).toBeGreaterThan(80);
    expect(new Set(v.answers.map((a) => a.normalizer.kind)).size).toBe(6);
    for (const a of v.answers) {
      const at = `${JSON.stringify(a.normalizer)} ${JSON.stringify(a.input)}`;
      const normalized = normalizeAnswer(a.normalizer, a.input);
      expect(normalized, at).toBe(a.normalized);
      expect(answerHashInput(v.salt, v.instanceId, v.stepId, normalized), at).toBe(a.hashInput);
      expect(sha256Hex(a.hashInput), at).toBe(a.hash);
    }
    for (const k of v.keys) {
      expect(keyHashInput(v.salt, k.role, k.key), k.key).toBe(k.hashInput);
      expect(sha256Hex(k.hashInput), k.key).toBe(k.hash);
    }
  });

  it('keeps both pack.schema.json copies in step with the zod schema', () => {
    const json = JSON.stringify(zodToJsonSchema(PackSchema as never, { name: 'Pack', $refStrategy: 'none' }), null, 2) + '\n';
    for (const file of [path.join(root, 'packages', 'shared', 'pack.schema.json'), path.join(root, 'tools', 'generator', 'scram_gen', 'pack.schema.json')]) {
      expect(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') === json, `${file} is stale: run npm run gen:schema`).toBe(true);
    }
  });

  it('loads packs written by the Python generator and accepts their dev answers', () => {
    const out = path.join(tmpDir(), 'packs');
    const r = spawnSync(process.execPath, [path.join(root, 'scripts', 'py.mjs'), '-m', 'scram_gen', 'dev', '--teams', '2', '--master-seed', '7', '--out', out, '--emit-answers'], { cwd: root, encoding: 'utf8' });
    expect(r.status, `generator failed (Python 3.11+ with tools/generator/requirements.txt is required):
${r.stdout}
${r.stderr}`).toBe(0);
    for (const teamKey of ['team-01', 'team-02', '_dev']) {
      const lp = loadPack(path.join(out, teamKey));
      const dev = AnswersDevSchema.parse(JSON.parse(fs.readFileSync(path.join(out, teamKey, 'answers.dev.json'), 'utf8')));
      expect(lp.pack.teamKey).toBe(teamKey);
      expect(lp.zones.length).toBe(4);
      expect(lp.instances.size).toBe(48);
      for (const { instance } of lp.instances.values()) {
        for (const step of instance.answer.steps) {
          const plain = dev.answers[instance.instanceId][step.stepId];
          expect(step.hashes).toContain(hashAnswer(lp.pack.salt, instance.instanceId, step.stepId, normalizeAnswer(step.normalizer, plain)));
          expect(step.hashes).not.toContain(hashAnswer(lp.pack.salt, instance.instanceId, step.stepId, normalizeAnswer(step.normalizer, `${plain}9`)));
        }
      }
      for (const role of ROLES) expect(hashKey(lp.pack.salt, role, dev.keys[role])).toBe(lp.pack.final.keyHashesByRole[role]);
      for (const zone of lp.zones) {
        expect(new Set(VARIANTS.map((v) => zone.meta.variants[v].fragment.text)).size).toBe(1);
        expect(hashKey(lp.pack.salt, zone.keyOwnerRole, zone.meta.variants.normal.fragment.text)).toBe(zone.keyHash);
      }
    }
    // A team without its own pack falls back to the shared dev pack only when allowed.
    expect(loadTeamPack(out, 'team-99', true)?.pack.teamKey).toBe('_dev');
    expect(loadTeamPack(out, 'team-99', false)).toBeNull();
  }, 120000);
});
