import { describe, expect, it } from 'vitest';
import { GAME } from '../src/config';
import { RoomManager } from '../src/manager';
import { harness } from './helpers';

// No team cooldown and a short delay: only the team budget decides whether a request is let through.
const FAST = { ...GAME, hint: { cooldownMs: 0, delayMs: 1000 } };
const TEAM = 1;

describe('team hint budget', () => {
  it('is one budget for the whole team, over every puzzle and every player', async () => {
    const h = harness(1, { hintsPerTeam: 3 }, FAST);
    const p = await h.startGame();
    for (const key of Object.values(p)) expect(h.view(key).hints).toMatchObject({ teamLeft: 3, teamLimit: 3 });

    expect(h.act(p.ENGINEER, 'hint:request', { puzzleId: 'z3p1' })).toEqual({ ok: true });
    expect(h.act(p.OPERATOR, 'hint:request', { puzzleId: 'z3p2' })).toEqual({ ok: true });
    h.run(1000);
    expect(h.act(p.HACKER, 'hint:request', { puzzleId: 'z3p1' })).toEqual({ ok: true });
    h.run(1000);

    for (const key of Object.values(p)) expect(h.view(key).hints).toMatchObject({ teamLeft: 0, teamLimit: 3 });
    expect(h.mgr.hintState(TEAM)).toEqual({ used: 3, limit: 3 });
    // z3p2 still has two of its own three tiers, but the team has nothing left to spend on them.
    expect(h.room().s.puzzles.z3p2.hints).toHaveLength(1);
    expect(h.act(p.ENGINEER, 'hint:request', { puzzleId: 'z3p2' })).toMatchObject({ error: 'no_team_hints' });
  });

  it('lets exactly one of two simultaneous requests have the last hint', async () => {
    const h = harness(1, { hintsPerTeam: 1 }, FAST);
    const p = await h.startGame();
    // Same moment, two players, two puzzles.
    const acks = [h.act(p.ENGINEER, 'hint:request', { puzzleId: 'z3p1' }), h.act(p.OPERATOR, 'hint:request', { puzzleId: 'z3p2' })];
    expect(acks.filter((a) => a.ok)).toHaveLength(1);
    expect(acks.filter((a) => !a.ok)).toEqual([{ ok: false, error: 'no_team_hints' }]);
    expect(h.mgr.hintState(TEAM)).toEqual({ used: 1, limit: 1 });
    expect(h.room().s.pendingHints).toHaveLength(1);
    expect(h.room().s.stats.hints).toBe(1);
  });

  it('spends the last hint with one conditional update, even when every request already saw it free', async () => {
    const h = harness(1, { hintsPerTeam: 2 }, FAST);
    await h.startGame();
    h.mgr.takeHint(TEAM);
    // All three requests read "1 left" before any of them writes: the check they ran is not what protects the budget.
    const seen = [h.mgr.hintState(TEAM), h.mgr.hintState(TEAM), h.mgr.hintState(TEAM)];
    expect(seen.every((s) => s.used < s.limit)).toBe(true);
    const takes = seen.map(() => h.mgr.takeHint(TEAM));
    expect(takes).toEqual([true, false, false]);
    expect(h.mgr.hintState(TEAM)).toEqual({ used: 2, limit: 2 });
  });

  it('survives a restart: the used hints are in the database, so a restart does not buy any back', async () => {
    const h = harness(1, { hintsPerTeam: 2 }, FAST);
    const p = await h.startGame();
    h.act(p.ENGINEER, 'hint:request', { puzzleId: 'z3p1' });
    h.run(1000);
    h.mgr.persist();

    const m2 = new RoomManager(h.db, h.clock, h.cfg, FAST);
    m2.init();
    const r2 = m2.byKey.get('team-1')!;
    expect(m2.hintState(TEAM)).toEqual({ used: 1, limit: 2 });
    expect(r2.viewFor(r2.member(p.ENGINEER)!).hints).toMatchObject({ teamLeft: 1, teamLimit: 2 });
    expect(r2.handle(p.OPERATOR, 'hint:request', { puzzleId: 'z3p2' })).toEqual({ ok: true });
    m2.persist();

    const m3 = new RoomManager(h.db, h.clock, h.cfg, FAST);
    m3.init();
    const r3 = m3.byKey.get('team-1')!;
    expect(m3.hintState(TEAM)).toEqual({ used: 2, limit: 2 });
    expect(r3.handle(p.ENGINEER, 'hint:request', { puzzleId: 'z3p1' })).toMatchObject({ error: 'no_team_hints' });
  });

  it('refuses at 0 and charges nothing for the refusal', async () => {
    const h = harness(1, { hintsPerTeam: 1 }, FAST);
    const p = await h.startGame();
    expect(h.act(p.ENGINEER, 'hint:request', { puzzleId: 'z3p1' })).toEqual({ ok: true });
    h.run(1000);
    const gauge = h.room().s.instability;
    expect(h.act(p.OPERATOR, 'hint:request', { puzzleId: 'z3p2' })).toEqual({ ok: false, error: 'no_team_hints' });
    expect(h.room().s.instability).toBe(gauge);
    expect(h.room().s.pendingHints).toEqual([]);
    expect(h.room().s.stats.hints).toBe(1);
    expect(h.mgr.hintState(TEAM).used).toBe(1);

    // A budget of 0 refuses the very first request.
    const none = harness(1, { hintsPerTeam: 0 }, FAST);
    const q = await none.startGame();
    expect(none.view(q.ENGINEER).hints).toMatchObject({ teamLeft: 0, teamLimit: 0 });
    expect(none.act(q.ENGINEER, 'hint:request', { puzzleId: 'z3p1' })).toEqual({ ok: false, error: 'no_team_hints' });
    expect(none.mgr.hintState(TEAM)).toEqual({ used: 0, limit: 0 });
  });

  it('shows the budget to the operators, lets them add hints, and gives the used ones back on a reset', async () => {
    const h = harness(1, { hintsPerTeam: 1 }, FAST);
    const p = await h.startGame();
    h.act(p.ENGINEER, 'hint:request', { puzzleId: 'z3p1' });
    expect(h.mgr.adminState().teams[0]).toMatchObject({ hintsUsed: 1, hintsLimit: 1 });

    expect(h.mgr.addHints('nope', 1)).toEqual({ ok: false, error: 'unknown_team' });
    expect(h.mgr.addHints('team-1', 2)).toEqual({ ok: true, hintsUsed: 1, hintsLimit: 3 });
    expect(h.last('system:notice')).toMatchObject({ code: 'hints_granted' });
    expect(h.view(p.ENGINEER).hints).toMatchObject({ teamLeft: 2, teamLimit: 3 });
    expect(h.mgr.adminState().teams[0]).toMatchObject({ hintsUsed: 1, hintsLimit: 3 });

    expect(h.mgr.teamOp('team-1', (r) => r.reset())).toEqual({ ok: true });
    expect(h.mgr.hintState(TEAM)).toEqual({ used: 0, limit: 3 }); // a new game: the used hints come back, the added ones stay
  });
});
