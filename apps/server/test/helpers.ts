import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeAnswer, ROLES, type Block, type Instance, type Pack, type PlayC2SEvent, type PlayerView, type Role, type Slot, type Variant } from '@scram/shared';
import { FakeClock, openDb } from '../src/base';
import { GAME, loadConfig, type Config, type GameConfig } from '../src/config';
import { RoomManager } from '../src/manager';
import { hashAnswer, hashKey } from '../src/packs';
import { importTeams } from '../src/teams';

export interface Fixture {
  pack: Pack;
  /** Plaintext step answers per slot (identical across variants in the fixture). */
  answers: Record<string, string[]>;
  keys: Record<Role, string>;
  fileSha: string;
}

export const ZONE_ORDER = ['Z3', 'Z1', 'Z4', 'Z2'];

/** The fixture's honeypot decoy of an instance: 16 digits of 0 and 1, like the generator's, and unique per instance. */
export const decoyOf = (instanceId: string): string => `1${[...crypto.createHash('sha256').update(instanceId).digest()].slice(0, 15).map((b) => b & 1).join('')}`;
/** The fixture's records: the core puzzles of the zones played first to third (Z3, Z1, Z4) unlock one each. */
export const RECORD_SLOTS: Record<string, { name: string; value: number }> = Object.fromEntries(
  ZONE_ORDER.slice(0, 3).flatMap((z, zi) => [1, 2].map((p) => [`${z.toLowerCase()}p${p}`, { name: `Record ${z}-${p}`, value: zi * 2 + p + 1 }])),
);

/** A tiny hand-built pack with known answers and role-exclusive strings, written to `<packsDir>/<teamKey>`. */
export function writePack(packsDir: string, teamKey: string): Fixture {
  const salt = `salt-${teamKey}-0000`;
  const dir = path.join(packsDir, teamKey);
  fs.mkdirSync(path.join(dir, 'files'), { recursive: true });
  const body = Buffer.from(`t,value\n0,${teamKey}\n`);
  const fileSha = crypto.createHash('sha256').update(body).digest('hex');
  fs.writeFileSync(path.join(dir, 'files', fileSha), body);
  const answers: Record<string, string[]> = {};
  const keys = {} as Record<Role, string>;

  const instance = (slotId: string, variant: Variant, steps: string[], fragment: Instance['fragment']): Instance => {
    const instanceId = `${slotId}${variant}`;
    const views = Object.fromEntries(
      ROLES.map((role) => {
        const blocks: Block[] = [
          { id: `${instanceId}:${role}.ess`, kind: 'text', title: 'Essential', tier: 'essential', data: { text: `EXCLUSIVE-${role}-${instanceId}-essential` } },
          ...[0, 1, 2, 3, 4].map(
            (i): Block => ({
              id: `${instanceId}:${role}.sup${i}`, kind: 'keyvalue', title: `Extra ${i}`, tier: 'supplemental',
              data: { entries: [{ key: 'note', value: `EXCLUSIVE-${role}-${instanceId}-sup${i}` }] },
            }),
          ),
        ];
        if (role === 'HACKER') {
          blocks.push({ id: `${instanceId}:${role}.file`, kind: 'file_link', title: 'Dataset', tier: 'essential', data: { name: 'data.csv', size: body.length, sha256: fileSha, mime: 'text/csv' } });
        }
        return [role, { blocks }];
      }),
    ) as Instance['views'];
    return {
      instanceId,
      requiredRoles: ['ENGINEER', 'HACKER'],
      views,
      files: [{ name: 'data.csv', sha256: fileSha, size: body.length, mime: 'text/csv', roles: ['HACKER'] }],
      answer: {
        type: steps.length > 1 ? 'multistep' : 'single',
        steps: steps.map((a, i) => ({
          stepId: `s${i + 1}`, prompt: `Step ${i + 1}`, normalizer: { kind: 'ordered_list' as const },
          hashes: [hashAnswer(salt, instanceId, `s${i + 1}`, normalizeAnswer({ kind: 'ordered_list' }, a))],
        })),
        decoy: decoyOf(instanceId),
      },
      fragment,
      hints: ['hint one', 'hint two', 'hint three'],
      misleadingHint: 'misleading hint',
      sensitivityReport: [],
    };
  };
  const slot = (slotId: string, steps: string[], fragment: Instance['fragment']): Slot => {
    answers[slotId] = steps;
    return {
      slotId, templateId: 'fixture', titles: { reactor: `Reactor ${slotId}`, cs: `CS ${slotId}` }, concept: `Concept ${slotId}`,
      parSeconds: 600, difficulty: 10,
      variants: { easy: instance(slotId, 'easy', steps, fragment), normal: instance(slotId, 'normal', steps, fragment), hard: instance(slotId, 'hard', steps, fragment) },
      ...(RECORD_SLOTS[slotId] ? { record: RECORD_SLOTS[slotId] } : {}),
    };
  };
  const zones = [1, 2, 3, 4].map((i) => {
    const owner = ROLES[i - 1];
    keys[owner] = `KEY-${teamKey}-${i}`;
    return {
      id: `Z${i}`,
      name: `Zone ${i}`,
      puzzles: [
        slot(`z${i}p1`, ['alpha, beta'], { role: ROLES[i % 4], text: `FRAGMENT-${teamKey}-${i}-ONE` }),
        slot(`z${i}p2`, [`${i}7`, 'x9, y8'], { role: ROLES[(i + 1) % 4], text: `FRAGMENT-${teamKey}-${i}-TWO` }),
      ],
      meta: slot(`z${i}m`, [`meta${i}`], { role: owner, text: keys[owner] }),
      keyOwnerRole: owner,
      keyHash: hashKey(salt, owner, keys[owner]),
    };
  });
  const pack: Pack = {
    schemaVersion: 2, teamKey, zoneOrder: ZONE_ORDER, zones,
    final: { keyHashesByRole: Object.fromEntries(ROLES.map((r) => [r, hashKey(salt, r, keys[r])])) },
    difficulty: { target: 120, total: 120 }, uniquenessHash: crypto.createHash('sha256').update(teamKey).digest('hex'), salt,
  };
  fs.writeFileSync(path.join(dir, 'pack.json'), JSON.stringify(pack));
  return { pack, answers, keys, fileSha };
}

export interface Sent {
  teamId: number;
  to: string | null;
  event: string;
  payload: any;
}

export const tmpDir = (): string => fs.mkdtempSync(path.join(os.tmpdir(), 'scram-test-'));

export const testConfig = (dir: string, over: Partial<Config> = {}): Config =>
  loadConfig(
    {
      dataDir: dir, dbFile: ':memory:', packsDir: path.join(dir, 'packs'), env: 'test', bcryptRounds: 4,
      dialogueFile: path.join(process.cwd(), 'data', 'dialogue', 'murphy.json'), ...over,
    },
    {},
  );

export const teamsCsv = (n: number): string =>
  'team_name,leader_email,password\n' + Array.from({ length: n }, (_, i) => `Team ${i + 1},lead${i + 1}@x.io,pw-${i + 1}`).join('\n');

/** In-process manager on a fake clock with a captured transport. The Director is off unless a test turns it on. `game` replaces the fixed game rules (GAME). */
export function harness(nTeams = 1, over: Partial<Config> = {}, game: GameConfig = GAME) {
  const dir = tmpDir();
  const cfg = testConfig(dir, over);
  const db = openDb(':memory:');
  const clock = new FakeClock();
  importTeams(db, teamsCsv(nTeams), { rounds: 4, credentialsFile: null });
  const fixtures = Array.from({ length: nTeams }, (_, i) => writePack(cfg.packsDir, `team-${i + 1}`));
  const sent: Sent[] = [];
  const kicked: { key: string; reason: string }[] = [];
  const screen: { event: string; payload: any }[] = [];
  const mgr = new RoomManager(db, clock, cfg, game);
  mgr.transport = {
    send: (teamId, to, event, payload) => void sent.push({ teamId, to, event, payload }),
    presence: (teamId, payload) => void sent.push({ teamId, to: null, event: 'presence:state', payload }),
    kick: (_teamId, key, reason) => void kicked.push({ key, reason }),
    screen: (event, payload) => void screen.push({ event, payload }),
    admin() {},
  };
  mgr.init();
  mgr.patchSettings({ directorEnabled: false });
  const room = (i = 0) => mgr.byKey.get(`team-${i + 1}`)!;
  const h = {
    dir, cfg, db, clock, mgr, sent, kicked, screen, fixtures, room,
    act: (key: string, event: PlayC2SEvent, data: unknown = {}, i = 0) => room(i).handle(key, event, data),
    /** Advance fake time, ticking the scheduler every `step` ms. */
    run(ms: number, step = 250): void {
      for (let t = 0; t < ms; t += step) {
        clock.advance(Math.min(step, ms - t));
        mgr.tick();
      }
    },
    async join(username: string, role?: Role, i = 0): Promise<string> {
      const r = await mgr.login(`lead${i + 1}@x.io`, `pw-${i + 1}`, username);
      if (!r.ok) throw new Error(r.error);
      const key = username.toLowerCase();
      room(i).connect(key);
      if (role) h.act(key, 'lobby:claimRole', { role }, i);
      return key;
    },
    /** Log in `roles.length` players (a, b, c, d), ready up and run the countdown. Returns member keys by role. */
    async startGame(roles: Role[] = [...ROLES], i = 0): Promise<Record<string, string>> {
      const byRole: Record<string, string> = {};
      for (const [n, role] of roles.entries()) byRole[role] = await h.join(`player${'abcd'[n]}`, role, i);
      mgr.patchSettings({ lobbyOpen: true });
      for (const key of Object.values(byRole)) h.act(key, 'lobby:ready', { ready: true }, i);
      h.run(5250);
      return byRole;
    },
    view: (key: string, i = 0): PlayerView => room(i).viewFor(room(i).member(key)!),
    last: (event: string, to?: string | null): any => [...sent].reverse().find((s) => s.event === event && (to === undefined || s.to === to))?.payload,
    /** Submit every step of a slot correctly, spacing submissions past the per-player rate limit. */
    solve(key: string, slotId: string, i = 0): void {
      for (const answer of fixtures[i].answers[slotId]) {
        h.run(2250);
        h.act(key, 'puzzle:submit', { puzzleId: slotId, answer }, i);
      }
    },
    /** Solve both puzzles and the meta of the zone at play-order index `n`. */
    solveZone(key: string, n: number, i = 0): void {
      const z = ZONE_ORDER[n].toLowerCase();
      for (const slotId of [`${z}p1`, `${z}p2`, `${z}m`]) h.solve(key, slotId, i);
    },
  };
  return h;
}
