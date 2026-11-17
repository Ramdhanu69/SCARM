import { describe, expect, it } from 'vitest';
import { LeaderboardSchema, ROLES, SCREEN_S2C } from '@scram/shared';
import { RoomManager } from '../src/manager';
import { harness } from './helpers';

describe('wall display feed', () => {
  it('marks which teams have started, so the wall can leave lobby teams out of its board', async () => {
    const h = harness(3);
    await h.startGame([...ROLES], 0);
    await h.join('Waiter', 'ENGINEER', 2);
    const board = h.mgr.leaderboard();
    expect(LeaderboardSchema.parse(board)).toEqual(board);
    const phase = Object.fromEntries(board.rows.map((r) => [r.teamName, r.phase]));
    expect(phase).toEqual({ 'Team 1': 'PLAYING', 'Team 2': 'LOBBY', 'Team 3': 'LOBBY' });

    h.mgr.teamOp('team-1', (r) => r.forceEnd());
    expect(h.mgr.leaderboard().rows.find((r) => r.teamName === 'Team 1')!.phase).toBe('ENDED');
    h.mgr.teamOp('team-1', (r) => r.reset());
    expect(h.mgr.leaderboard().rows.find((r) => r.teamName === 'Team 1')!.phase).toBe('LOBBY');
  });

  it('reports solved out of total and the time of the last solve, and nothing about the puzzles themselves', async () => {
    const h = harness(2);
    const p = await h.startGame([...ROLES], 0);
    const row = () => h.mgr.leaderboard().rows.find((r) => r.teamName === 'Team 1')!;
    // The fixture pack has two puzzles and a meta in each of four zones.
    expect(row()).toMatchObject({ solved: 0, total: 12, lastSolveMs: null });
    h.solve(p.ENGINEER, 'z3p1');
    const first = row();
    expect(first).toMatchObject({ solved: 1, total: 12 });
    expect(first.lastSolveMs).toBe(h.room().s.stats.lastSolveGt);
    h.solve(p.ENGINEER, 'z3p2');
    expect(row().solved).toBe(2);
    expect(row().lastSolveMs!).toBeGreaterThan(first.lastSolveMs!);
    expect(h.mgr.leaderboard().rows.find((r) => r.teamName === 'Team 2')).toMatchObject({ phase: 'LOBBY', solved: 0, total: 12, lastSolveMs: null });

    const keys = new Set(h.mgr.leaderboard().rows.flatMap((r) => Object.keys(r)));
    expect([...keys].sort()).toEqual(['ending', 'instability', 'lastSolveMs', 'phase', 'rank', 'solved', 'teamName', 'timeRemainingMs', 'total']);
    expect(JSON.stringify(h.mgr.leaderboard())).not.toMatch(/alpha|beta|KEY-|salt|hint|pw-|lead\d@/i);
  });

  it('keeps a frozen board frozen across a restart, and retakes one saved in an older shape', async () => {
    const h = harness(1);
    const p = await h.startGame([...ROLES], 0);
    h.solve(p.ENGINEER, 'z3p1');
    h.mgr.patchSettings({ leaderboardFrozen: true });
    h.solve(p.ENGINEER, 'z3p2');
    expect(h.mgr.leaderboard()).toMatchObject({ frozen: true, rows: [{ solved: 1, total: 12 }] });

    const restart = (): RoomManager => {
      h.mgr.persist();
      const again = new RoomManager(h.db, h.clock, h.cfg);
      again.init();
      return again;
    };
    expect(restart().leaderboard()).toMatchObject({ frozen: true, rows: [{ solved: 1, total: 12 }] });

    // What a build before the wall redesign stored: no phase, total or lastSolveMs.
    const old = { frozen: true, updatedAt: 1, rows: [{ rank: 1, teamName: 'Team 1', ending: null, solved: 1, instability: 15, timeRemainingMs: 1 }] };
    h.db.run('UPDATE settings SET value = ? WHERE key = ?', JSON.stringify(old), 'frozenBoard');
    const board = restart().leaderboard();
    expect(LeaderboardSchema.safeParse(board).success).toBe(true);
    expect(board).toMatchObject({ frozen: true, rows: [{ phase: 'PLAYING', solved: 2, total: 12 }] });
  });

  it("carries each team's own time left on the grid, and no event-wide clock", async () => {
    const h = harness(2);
    h.mgr.patchSettings({ timerMinutes: 60 });
    await h.startGame([...ROLES], 0);
    h.run(60000, 1000);
    const snap = h.mgr.gridSnapshot();
    expect(SCREEN_S2C['grid:snapshot'].schema.parse(snap)).toEqual(snap);
    expect(Object.keys(snap).sort()).toEqual(['serverNow', 'teams']);
    const [started, waiting] = snap.teams;
    expect(started).toMatchObject({ teamName: 'Team 1', status: 'playing', timeRemaining: 3600000 - 60000 - 250 });
    expect(waiting).toMatchObject({ teamName: 'Team 2', status: 'lobby', phase: 'LOBBY' });
  });
});
