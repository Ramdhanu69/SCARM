import { describe, expect, it } from 'vitest';
import { RoomManager } from '../src/manager';
import { harness } from './helpers';

const TEAM = 'team-1';

describe('room closure', () => {
  it('closes by itself when the game ends, and the result stays on the board', async () => {
    const h = harness();
    const p = await h.startGame();
    expect(h.view(p.ENGINEER).lobby.closed).toBe(false);

    h.mgr.teamOp(TEAM, (r) => r.forceEnd());
    expect(h.view(p.ENGINEER)).toMatchObject({ phase: 'ENDED', ending: 'ADMIN_ABORT', lobby: { closed: true } });
    expect(h.mgr.leaderboard().rows[0]).toMatchObject({ phase: 'ENDED', ending: 'ADMIN_ABORT' });
    expect(h.mgr.adminState().teams[0]).toMatchObject({ phase: 'ENDED', closed: true });
  });

  it('keeps a closed team from getting ready or starting, also after a reset', async () => {
    const h = harness();
    const p = await h.startGame();
    h.mgr.teamOp(TEAM, (r) => r.forceEnd());
    expect(h.mgr.teamOp(TEAM, (r) => r.reset())).toEqual({ ok: true });
    expect(h.room().s.phase).toBe('LOBBY');
    expect(h.view(p.ENGINEER).lobby.closed).toBe(true); // a reset does not reopen

    expect(h.act(p.ENGINEER, 'lobby:ready', { ready: true })).toEqual({ ok: false, error: 'room_closed' });
    expect(h.act(p.ENGINEER, 'lobby:ready', { ready: false })).toEqual({ ok: true });
    expect(h.mgr.teamOp(TEAM, (r) => r.forceStart())).toEqual({ ok: false, error: 'room_closed' });
    h.run(10000);
    expect(h.room().s.phase).toBe('LOBBY');
  });

  it('opens again only when an operator reopens it', async () => {
    const h = harness();
    const p = await h.startGame();
    h.mgr.teamOp(TEAM, (r) => r.forceEnd());
    h.mgr.teamOp(TEAM, (r) => r.reset());

    expect(h.mgr.teamOp(TEAM, (r) => r.setClosed(false))).toEqual({ ok: true });
    expect(h.view(p.ENGINEER).lobby.closed).toBe(false);
    for (const key of Object.values(p)) expect(h.act(key, 'lobby:ready', { ready: true })).toEqual({ ok: true });
    h.run(5250);
    expect(h.room().s.phase).toBe('PLAYING');
  });

  it('stays closed over a server restart, until reopened', async () => {
    const h = harness();
    const p = await h.startGame();
    h.mgr.teamOp(TEAM, (r) => r.forceEnd());
    h.mgr.persist();

    const m2 = new RoomManager(h.db, h.clock, h.cfg);
    m2.init();
    const r2 = m2.byKey.get(TEAM)!;
    expect(r2.viewFor(r2.member(p.ENGINEER)!).lobby.closed).toBe(true);
    expect(m2.adminState().teams[0]).toMatchObject({ phase: 'ENDED', closed: true });

    m2.teamOp(TEAM, (r) => r.setClosed(false));
    const m3 = new RoomManager(h.db, h.clock, h.cfg);
    m3.init();
    expect(m3.adminState().teams[0].closed).toBe(false);
  });

  it('lets an operator close a team by hand: a countdown is cancelled, a running game goes on', async () => {
    const lobby = harness();
    const keys = [await lobby.join('playera', 'ENGINEER'), await lobby.join('playerb', 'HACKER')];
    lobby.mgr.patchSettings({ lobbyOpen: true });
    for (const key of keys) lobby.act(key, 'lobby:ready', { ready: true });
    expect(lobby.room().s.phase).toBe('COUNTDOWN');
    lobby.mgr.teamOp(TEAM, (r) => r.setClosed(true));
    expect(lobby.room().s.phase).toBe('LOBBY');
    lobby.run(10000);
    expect(lobby.room().s.phase).toBe('LOBBY');

    const h = harness();
    const p = await h.startGame();
    h.mgr.teamOp(TEAM, (r) => r.setClosed(true));
    expect(h.room().s.phase).toBe('PLAYING');
    expect(h.view(p.ENGINEER).lobby.closed).toBe(true);
  });
});
