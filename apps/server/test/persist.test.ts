import { describe, expect, it } from 'vitest';
import { RoomManager } from '../src/manager';
import { harness } from './helpers';

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

describe('snapshot and restore', () => {
  it('restores a mid-game room: clock, gauge, puzzles, lockouts, abilities, fragments, hints, settings, sessions', async () => {
    const h = harness();
    h.mgr.patchSettings({ directorEnabled: true, auxSwitchSeconds: 33 });
    const p = await h.startGame();
    const token = await h.mgr.login('lead1@x.io', 'pw-1', 'playerb');
    h.room().connect('playerb');
    h.solve(p.ENGINEER, 'z3p1');
    for (let i = 0; i < 5; i++) {
      h.run(2250);
      h.act(p.HACKER, 'puzzle:submit', { puzzleId: 'z3p2', answer: 'nope' });
    }
    h.act(p.OPERATOR, 'ability:use', { ability: 'hold_the_line' });
    h.act(p.ENGINEER, 'hint:request', { puzzleId: 'z3p2' });
    h.run(20 * 60000, 1000);
    h.mgr.persist();
    const before = clone(h.room().s);
    const gt = h.room().gt();
    const left = h.room().summary().timeRemainingMs;
    expect(before.director!.counter).toBeGreaterThan(0);

    h.clock.advance(10 * 60000); // the server was down for ten minutes
    const m2 = new RoomManager(h.db, h.clock, h.cfg);
    m2.init();
    const r2 = m2.byKey.get('team-1')!;
    expect(r2.gt()).toBe(gt);
    expect(r2.summary().timeRemainingMs).toBe(left);
    const after = clone(r2.s);
    for (const s of [before, after]) {
      s.startedAt = s.pausedTotal = 0;
      for (const m of s.members) m.disconnectedAt = null;
    }
    expect(after).toEqual(before);
    expect(after).toMatchObject({ phase: 'PLAYING', zoneIdx: 0 });
    expect(after.puzzles.z3p1.status).toBe('solved');
    expect(after.puzzles.z3p2.lockouts).toBe(1);
    expect(after.abilities.hold_the_line.usesLeft).toBe(2);
    expect(after.inventory).toHaveLength(1);
    expect(after.puzzles.z3p2.hints).toHaveLength(1);
    expect(m2.settings).toMatchObject({ lobbyOpen: true, directorEnabled: true, auxSwitchSeconds: 33 });
    expect(token.ok && m2.auth(token.token)?.member.role).toBe('OPERATOR');
    expect(r2.online.size).toBe(0);

    // Game time keeps flowing from the restored point.
    h.clock.advance(1000);
    m2.tick();
    expect(r2.gt()).toBe(gt + 1000);
    expect(r2.s.instability).toBeGreaterThan(before.instability);
  });

  it('continues the Director with the same RNG stream after a restore', async () => {
    const h = harness();
    h.mgr.patchSettings({ directorEnabled: true, directorIntensity: 3 });
    await h.startGame();
    h.run(15 * 60000, 1000);
    h.mgr.persist();
    const m2 = new RoomManager(h.db, h.clock, h.cfg);
    m2.init();
    const a = h.room();
    const b = m2.byKey.get('team-1')!;
    expect(b.s.director).toEqual(a.s.director);
    // Sabotages are dealt by who is online, so the restored room gets the same players back (the seed is random per run).
    for (const m of a.s.members) b.connect(m.key);
    for (let t = 0; t < 90 * 60000; t += 1000) {
      h.clock.advance(1000);
      h.mgr.tick();
      m2.tick();
    }
    expect(a.s.director!.history.length).toBeGreaterThan(3);
    expect(b.s.director).toEqual(a.s.director);
    expect(b.s.instability).toBeCloseTo(a.s.instability, 9);
    expect(b.s.murphy.recent.map((l) => l.id)).toEqual(a.s.murphy.recent.map((l) => l.id));
  });

  it('keeps a paused game paused across a restart and returns COUNTDOWN rooms to the lobby', async () => {
    const h = harness(2);
    await h.startGame();
    h.mgr.pause(true);
    const gt = h.room().gt();
    const b = await h.join('bb', 'ENGINEER', 1);
    const c = await h.join('cc', 'HACKER', 1);
    h.act(b, 'lobby:ready', { ready: true }, 1);
    h.act(c, 'lobby:ready', { ready: true }, 1);
    expect(h.room(1).s.phase).toBe('COUNTDOWN');
    h.mgr.persist();
    h.clock.advance(3600000);
    const m2 = new RoomManager(h.db, h.clock, h.cfg);
    m2.init();
    expect(m2.byKey.get('team-1')!.paused).toBe(true);
    expect(m2.byKey.get('team-1')!.gt()).toBe(gt);
    m2.pause(false);
    h.clock.advance(500);
    expect(m2.byKey.get('team-1')!.gt()).toBe(gt + 500);
    expect(m2.byKey.get('team-2')!.s).toMatchObject({ phase: 'LOBBY', countdownEndsAt: null });
  });

  it('restores mid-crisis without truncating event duration, keeping role locks intact', async () => {
    const h = harness();
    h.mgr.patchSettings({ directorEnabled: true });
    const p = await h.startGame();
    h.run(5 * 60000, 1000);
    const g0 = h.room().gt();
    // The Director never holds a pending event while a crisis is active; clear the one scheduled during the first 5 minutes.
    h.room().s.director!.next = null;
    h.room().s.director!.active = {
      id: 99,
      type: 'locked_console',
      startedAt: g0,
      endsAt: g0 + 60000,
      targetRole: 'ENGINEER',
      targetPuzzleId: null,
      magnitude: 0,
    };
    expect(h.view(p.ENGINEER).consoleLocked).toBe(true);
    h.mgr.persist();

    // 15 minutes of server downtime
    h.clock.advance(15 * 60000);
    const m2 = new RoomManager(h.db, h.clock, h.cfg);
    m2.init();
    const r2 = m2.byKey.get('team-1')!;
    r2.connect(p.ENGINEER);
    expect(r2.gt()).toBe(g0);
    expect(r2.s.director?.active).toMatchObject({ id: 99, type: 'locked_console' });
    expect(r2.viewFor(r2.member(p.ENGINEER)!).consoleLocked).toBe(true);

    // Advance 30s in game time: crisis still running
    h.clock.advance(30000);
    m2.tick();
    expect(r2.gt()).toBe(g0 + 30000);
    expect(r2.s.director?.active).not.toBeNull();
    expect(r2.viewFor(r2.member(p.ENGINEER)!).consoleLocked).toBe(true);

    // Advance remaining 30.1s in game time: crisis expires cleanly
    h.clock.advance(30100);
    m2.tick();
    expect(r2.gt()).toBe(g0 + 60100);
    expect(r2.viewFor(r2.member(p.ENGINEER)!).consoleLocked).toBe(false);
    expect(r2.s.director?.active).toBeNull();
  });
});

describe('Black Box', () => {
  it('records an append-only event log and builds the end-of-game report', async () => {
    const h = harness();
    const p = await h.startGame();
    h.solve(p.ENGINEER, 'z3p1');
    h.run(2250);
    h.act(p.HACKER, 'puzzle:submit', { puzzleId: 'z3p2', answer: 'nope' });
    h.act(p.ENGINEER, 'hint:request', { puzzleId: 'z3p2' });
    h.run(9000);
    h.act(p.OPERATOR, 'ability:use', { ability: 'hold_the_line' });
    h.mgr.teamOp('team-1', (r) => r.forceEnd());
    const bb = h.mgr.blackbox(h.room());
    expect(bb).toMatchObject({
      teamKey: 'team-1',
      ending: 'ADMIN_ABORT',
      wrongByPuzzle: { z3p2: 1 },
      hints: [{ puzzleId: 'z3p2', tier: 0, badAdvice: false }],
      concepts: [{ puzzleId: 'z3p1', concept: 'Concept z3p1', by: 'playera' }],
      final: { ending: 'ADMIN_ABORT', solved: 1, wrongs: 1, hints: 1 },
    });
    expect(bb.timeline[0].kind).toBe('game_start');
    expect(bb.timeline.map((e) => e.kind)).toEqual(expect.arrayContaining(['submit_ok', 'puzzle_solved', 'submit_wrong', 'hint_request', 'hint_delivered', 'ability', 'murphy', 'game_end']));
    expect(bb.murphyLines.at(-1)).toMatchObject({ category: 'defeat' });
    const rows = h.db.all<{ kind: string }>('SELECT kind FROM events ORDER BY id');
    expect(rows.length).toBe(bb.timeline.length + rows.findIndex((r) => r.kind === 'game_start'));
    expect(h.mgr.reportCsv().split('\n')[1]).toMatch(/^1,team-1,Team 1,ENDED,ADMIN_ABORT,1,/);
  });
});
