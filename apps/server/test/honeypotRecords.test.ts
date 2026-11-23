import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GAME } from '../src/config';
import { RoomManager } from '../src/manager';
import { loadPack } from '../src/packs';
import { decoyOf, harness, tmpDir, writePack } from './helpers';

const events = (h: ReturnType<typeof harness>, kind: string): Record<string, unknown>[] => {
  h.mgr.persist();
  return h.db.all<{ payload: string }>('SELECT payload FROM events WHERE kind = ? ORDER BY id', kind).map((r) => JSON.parse(r.payload));
};

describe('honeypot', () => {
  it('treats the decoy as a normal wrong answer and flags it once, for the operators only', async () => {
    const h = harness();
    const p = await h.startGame();
    const decoy = decoyOf(`z3p1${h.room().s.puzzles.z3p1.variant}`);
    expect(h.view(p.HACKER).blocks.find((b) => b.puzzleId === 'z3p1')!.decoy).toBe(decoy);

    h.run(2250);
    const before = h.room().s.instability;
    h.act(p.HACKER, 'puzzle:submit', { puzzleId: 'z3p1', answer: ` ${decoy}  ` }); // normalized like a real answer
    expect(h.last('puzzle:result', p.HACKER)).toMatchObject({ ok: false, penalty: GAME.gauge.wrongBase });
    expect(h.room().s.instability).toBeCloseTo(before + GAME.gauge.wrongBase);
    expect(h.room().s.puzzles.z3p1.status).toBe('open');
    expect(events(h, 'honeypot_hit')).toEqual([expect.objectContaining({ puzzleId: 'z3p1', stepId: 's1', role: 'HACKER', by: 'playerd' })]);
    expect(events(h, 'submit_wrong')).toHaveLength(1);

    // A plain wrong answer is not flagged.
    h.run(2250);
    h.act(p.HACKER, 'puzzle:submit', { puzzleId: 'z3p1', answer: 'gamma' });
    expect(events(h, 'honeypot_hit')).toHaveLength(1);
    expect(events(h, 'submit_wrong')).toHaveLength(2);

    expect(h.mgr.blackbox(h.room()).timeline.some((e) => e.kind === 'honeypot_hit')).toBe(false);
    expect(h.mgr.blackbox(h.room(), true).timeline.filter((e) => e.kind === 'honeypot_hit')).toHaveLength(1);
  });

  it('adds the configured penalty with flag+penalty', async () => {
    const h = harness(1, {}, { ...GAME, honeypot: { ...GAME.honeypot, onHit: 'flag+penalty', penalty: 5 } });
    const p = await h.startGame();
    h.run(2250);
    h.act(p.ENGINEER, 'puzzle:submit', { puzzleId: 'z3p1', answer: decoyOf(`z3p1${h.room().s.puzzles.z3p1.variant}`) });
    expect(h.last('puzzle:result', p.ENGINEER)).toMatchObject({ ok: false, penalty: GAME.gauge.wrongBase + 5 });
    expect(events(h, 'honeypot_hit')).toHaveLength(1);
  });

  it('sends no decoy and flags nothing when switched off', async () => {
    const h = harness(1, {}, { ...GAME, honeypot: { ...GAME.honeypot, enabled: false } });
    const p = await h.startGame();
    expect(h.view(p.HACKER).blocks.every((b) => b.decoy === undefined)).toBe(true);
    h.run(2250);
    h.act(p.ENGINEER, 'puzzle:submit', { puzzleId: 'z3p1', answer: decoyOf(`z3p1${h.room().s.puzzles.z3p1.variant}`) });
    expect(events(h, 'honeypot_hit')).toEqual([]);
  });
});

describe('records and the Manual', () => {
  const entry = { name: 'Record Z3-1', value: 2 };

  it('unlocks a record once, on the console that solved its puzzle', async () => {
    const h = harness();
    const p = await h.startGame();
    for (const key of Object.values(p)) expect(h.view(key).manual).toEqual([]);
    h.solve(p.ENGINEER, 'z3p1');
    expect(h.room().s.records).toEqual([{ puzzleId: 'z3p1', role: 'ENGINEER' }]);
    expect(h.view(p.ENGINEER).manual).toEqual([entry]);
    for (const role of ['OPERATOR', 'SAFETY_OFFICER', 'HACKER']) expect(h.view(p[role]).manual).toEqual([]);

    // The puzzle is solved; submitting it again changes nothing.
    h.solve(p.ENGINEER, 'z3p1');
    expect(h.room().s.records).toHaveLength(1);
    // Metas unlock no record, and neither do the puzzles of the zone played fourth (Z2).
    h.solve(p.HACKER, 'z3p2');
    h.solve(p.HACKER, 'z3m');
    expect(h.room().s.records.map((r) => r.puzzleId)).toEqual(['z3p1', 'z3p2']);
    expect(h.view(p.HACKER).manual).toEqual([{ name: 'Record Z3-2', value: 3 }]);
    for (const n of [1, 2]) h.solveZone(p.OPERATOR, n);
    h.solve(p.OPERATOR, 'z2p1');
    expect(h.room().s.records.map((r) => r.puzzleId)).toEqual(['z3p1', 'z3p2', 'z1p1', 'z1p2', 'z4p1', 'z4p2']);
    expect(h.view(p.OPERATOR).manual).toHaveLength(4);
  });

  it('shows the record to the whole team while its console has nobody online', async () => {
    const h = harness();
    const p = await h.startGame();
    h.solve(p.ENGINEER, 'z3p1');
    h.room().disconnect(p.ENGINEER);
    for (const role of ['OPERATOR', 'SAFETY_OFFICER', 'HACKER']) expect(h.view(p[role]).manual).toEqual([entry]);
    h.room().connect(p.ENGINEER);
    expect(h.view(p.ENGINEER).manual).toEqual([entry]);
    expect(h.view(p.HACKER).manual).toEqual([]);
  });

  it('shows every record to everyone with records.visibility team', async () => {
    const h = harness(1, {}, { ...GAME, records: { visibility: 'team' } });
    const p = await h.startGame();
    h.solve(p.ENGINEER, 'z3p1');
    for (const key of Object.values(p)) expect(h.view(key).manual).toEqual([entry]);
  });

  it('keeps the Manual over a restart and a reconnect', async () => {
    const h = harness();
    const p = await h.startGame();
    h.solve(p.ENGINEER, 'z3p1');
    h.mgr.persist();
    const m2 = new RoomManager(h.db, h.clock, h.cfg);
    m2.init();
    const r2 = m2.byKey.get('team-1')!;
    expect(r2.s.records).toEqual([{ puzzleId: 'z3p1', role: 'ENGINEER' }]);
    for (const key of Object.values(p)) r2.connect(key);
    expect(r2.viewFor(r2.member(p.ENGINEER)!).manual).toEqual([entry]);
    expect(r2.viewFor(r2.member(p.HACKER)!).manual).toEqual([]);
  });
});

describe('pack schema version', () => {
  it('refuses a pack from before the honeypot and the records', () => {
    const dir = tmpDir();
    writePack(dir, 'old-team');
    const file = path.join(dir, 'old-team', 'pack.json');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), schemaVersion: 1 }));
    expect(() => loadPack(path.join(dir, 'old-team'))).toThrow(/schema version 1.*regenerate/);
  });
});
