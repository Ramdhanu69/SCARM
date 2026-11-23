import { describe, expect, it } from 'vitest';
import { normalizeAnswer, ROLES, VARIANTS, type AnswersDev, type Role } from '@scram/shared';
import { LeakChecker } from '../src/leak';
import { harness, ZONE_ORDER, type Fixture } from './helpers';

const devAnswers = (teamKey: string, fx: Fixture): AnswersDev => ({
  teamKey,
  keys: fx.keys,
  answers: Object.fromEntries(
    Object.entries(fx.answers).flatMap(([slotId, steps]) =>
      VARIANTS.map((v) => [`${slotId}${v}`, Object.fromEntries(steps.map((a, i) => [`s${i + 1}`, a]))]),
    ),
  ),
});

describe('information silos (leak test)', () => {
  it('never sends role-exclusive data, answers or hashes to the wrong console over full games for several teams', async () => {
    const h = harness(3);
    h.mgr.patchSettings({ directorEnabled: true, directorIntensity: 3 });
    // Nobody here walks, holds or steps on a plate, so the world sabotages would end the games early (a failed Corner
    // Huddle is a meltdown). Their own leak test is in sabotageWorld.test.ts.
    for (const id of ['cornerHuddle', 'detained', 'plateOrder', 'fireFloor'] as const) h.mgr.setSabotage(false, id);
    const checker = new LeakChecker();
    h.fixtures.forEach((fx, i) => checker.addTeam(h.room(i).team.id, h.mgr.packs.get(`team-${i + 1}`)!, devAnswers(`team-${i + 1}`, fx)));

    // The teams' Director seeds are random, so a console lock can land on any action. An action the lock
    // refuses is repeated once the lock is gone, which keeps the run deterministic with the Director on.
    const insist = (key: string, event: 'puzzle:submit' | 'scram:insertKey', data: unknown, i: number): void => {
      do h.run(2250);
      while (h.act(key, event, data, i).error === 'console_locked');
    };
    const solveZone = (key: string, n: number, i: number): void => {
      const z = ZONE_ORDER[n].toLowerCase();
      for (const puzzleId of [`${z}p1`, `${z}p2`, `${z}m`]) for (const answer of h.fixtures[i].answers[puzzleId]) insist(key, 'puzzle:submit', { puzzleId, answer }, i);
    };

    // Team 1: four players, mistakes, hints, abilities, a full win.
    const a = await h.startGame([...ROLES], 0);
    // Team 2: two players living on Aux Consoles.
    const b = await h.startGame(['ENGINEER', 'HACKER'], 1);
    // Team 3: four players who melt down.
    const c = await h.startGame([...ROLES], 2);

    for (const n of [0, 1, 2, 3]) {
      const z = ZONE_ORDER[n].toLowerCase();
      h.run(2250);
      h.act(a.HACKER, 'puzzle:submit', { puzzleId: `${z}p1`, answer: 'wrong guess' }, 0);
      h.act(a.SAFETY_OFFICER, 'hint:request', { puzzleId: `${z}p2` }, 0);
      h.act(a.OPERATOR, 'ability:use', { ability: 'hold_the_line' }, 0);
      h.act(a.SAFETY_OFFICER, 'ability:use', { ability: 'forecast' }, 0);
      h.act(a.ENGINEER, 'ability:use', { ability: 'field_repair' }, 0);
      h.act(a.HACKER, 'ability:use', { ability: 'override' }, 0);
      solveZone(a.ENGINEER, n, 0);

      const auxRole: Role = n % 2 ? 'OPERATOR' : 'SAFETY_OFFICER';
      h.act(b.ENGINEER, 'aux:open', { role: auxRole }, 1);
      h.act(b.ENGINEER, 'ability:use', { ability: auxRole === 'OPERATOR' ? 'hold_the_line' : 'forecast' }, 1);
      solveZone(b.HACKER, n, 1);
      h.run(20000, 1000); // past the console switch cooldown
      h.act(b.ENGINEER, 'aux:open', { role: null }, 1);
      h.run(8 * 60000, 1000); // let the Director act between zones

      h.act(c.ENGINEER, 'puzzle:submit', { puzzleId: 'z3p1', answer: `bad ${n}` }, 2);
    }
    for (const role of ROLES) insist(a[role], 'scram:insertKey', { key: h.view(a[role], 0).inventory.find((i) => i.kind === 'key')!.text }, 0);
    // The four turns share one short window: no new crisis may start inside it, and a running lock ends first.
    h.mgr.patchSettings({ directorEnabled: false });
    while (h.room(0).s.director!.active?.type === 'locked_console') h.run(1000);
    for (const role of ROLES) h.act(a[role], 'scram:turn', {}, 0);
    expect(h.room(0).s.ending).toBe('WIN');
    h.room(2).s.instability = 99.9;
    h.run(2250);
    h.act(c.HACKER, 'puzzle:submit', { puzzleId: 'z3p1', answer: 'boom' }, 2);
    expect(h.room(2).s.ending).toBe('MELTDOWN_GAUGE');
    expect(h.room(0).s.director!.history.length + h.room(1).s.director!.history.length).toBeGreaterThan(2);

    for (const rec of h.sent) checker.checkRecord(rec);
    for (const s of h.screen) for (const i of [0, 1, 2]) checker.check(h.room(i).team.id, s.event, s.payload, null);
    for (const i of [0, 1, 2]) checker.check(h.room(i).team.id, 'blackbox', h.room(i).s.phase === 'ENDED' ? h.mgr.blackbox(h.room(i)) : {}, null);
    expect(checker.violations).toEqual([]);
    expect(checker.checked).toBeGreaterThan(500);

    // The instrument is not vacuous: views do carry their own console's data, including Aux Console data.
    const views = h.sent.filter((s) => s.event === 'room:view');
    const carries = (role: Role, teamId: number): boolean => views.some((s) => s.teamId === teamId && s.payload.you.console === role && JSON.stringify(s.payload.blocks).includes(`EXCLUSIVE-${role}-`));
    for (const role of ROLES) expect(carries(role, h.room(0).team.id)).toBe(true);
    expect(carries('OPERATOR', h.room(1).team.id) && carries('SAFETY_OFFICER', h.room(1).team.id)).toBe(true);
    expect(views.some((s) => s.payload.inventory.length > 0)).toBe(true);
    expect(views.some((s) => s.payload.blocks.some((b: { decoy?: string }) => b.decoy))).toBe(true);
  });

  it('keeps the honeypot decoy off the answers and off the consoles that do not see its puzzle', async () => {
    const h = harness(1);
    const fx = h.fixtures[0];
    const lp = h.mgr.packs.get('team-1')!;
    const id = h.room().team.id;
    const inst = lp.slots.get('z3p1')!.slot.variants.normal;
    const decoy = inst.answer.decoy!;
    const dev = devAnswers('team-1', fx);
    const fresh = (): LeakChecker => {
      const c = new LeakChecker();
      c.addTeam(id, lp, dev);
      return c;
    };
    // The decoy is never a real answer, of any step of any instance, and the checker would notice if it were.
    expect(fresh().violations).toEqual([]);
    for (const steps of Object.values(dev.answers)) for (const a of Object.values(steps)) expect(normalizeAnswer({ kind: 'ordered_list' }, a)).not.toBe(normalizeAnswer({ kind: 'ordered_list' }, decoy));
    const planted = new LeakChecker();
    planted.addTeam(id, lp, { ...dev, answers: { ...dev.answers, [inst.instanceId]: { s1: decoy } } });
    expect(planted.violations).toEqual([`${inst.instanceId}: the honeypot decoy equals a real answer`]);

    // A console without readings for the puzzle does not see it: the decoy may not reach it, and the server does not send it.
    inst.views.OPERATOR.blocks = [];
    const c = fresh();
    c.check(id, 'probe', { blocks: [{ decoy }] }, 'HACKER');
    expect(c.violations).toEqual([]);
    c.check(id, 'probe', { blocks: [{ decoy }] }, 'OPERATOR');
    c.check(id, 'probe', { debug: decoy }, null);
    expect(c.violations).toHaveLength(2);

    const p = await h.startGame();
    expect(h.room().s.puzzles.z3p1.variant).toBe('normal');
    const entry = (key: string) => h.view(key).blocks.find((b) => b.puzzleId === 'z3p1')!;
    expect(entry(p.HACKER).decoy).toBe(decoy);
    expect(entry(p.OPERATOR).decoy).toBeUndefined();
    const all = fresh();
    for (const rec of h.sent) all.checkRecord(rec);
    for (const key of Object.values(p)) all.check(id, 'room:view', h.view(key), h.view(key).you.console);
    expect(all.violations).toEqual([]);
  });

  it('detects planted leaks of every kind', async () => {
    const h = harness(1);
    const fx = h.fixtures[0];
    const lp = h.mgr.packs.get('team-1')!;
    const id = h.room().team.id;
    const probe = (payload: unknown, role: Role | null): number => {
      const c = new LeakChecker();
      c.addTeam(id, lp, devAnswers('team-1', fx));
      c.check(id, 'probe', payload, role);
      return c.violations.length;
    };
    const hackerBlock = lp.pack.zones[0].puzzles[0].variants.normal.views.HACKER.blocks[0];
    expect(probe({ blocks: [hackerBlock] }, 'HACKER')).toBe(0);
    expect(probe({ blocks: [hackerBlock] }, 'ENGINEER')).toBeGreaterThan(0);
    expect(probe({ note: hackerBlock.id }, null)).toBe(1);
    expect(probe({ inventory: [{ text: 'FRAGMENT-team-1-3-ONE' }] }, 'ENGINEER')).toBe(1);
    expect(probe({ debug: 'Alpha, Beta' }, 'ENGINEER')).toBe(1);
    expect(probe({ x: `hash=${lp.pack.zones[0].puzzles[0].variants.normal.answer.steps[0].hashes[0]}` }, 'ENGINEER')).toBe(1);
    expect(probe({ x: lp.pack.zones[0].keyHash }, null)).toBe(1);
    expect(probe({ file: 'data.csv' }, 'ENGINEER')).toBe(1);
  });

  it('keeps the big-screen feed free of anything puzzle-related', async () => {
    const h = harness(1);
    const p = await h.startGame();
    h.solve(p.ENGINEER, 'z3p1');
    h.run(1500);
    const snap = h.mgr.gridSnapshot();
    expect(Object.keys(snap.teams[0]).sort()).toEqual(['instability', 'phase', 'solvedCount', 'status', 'teamName', 'timeRemaining', 'zoneIndex']);
    expect(JSON.stringify([snap, h.mgr.leaderboard(), h.screen])).not.toMatch(/z3p1|Reactor|Concept|FRAGMENT|EXCLUSIVE/);
  });
});
