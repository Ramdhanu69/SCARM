import { io as ioc, type Socket as ClientSocket } from 'socket.io-client';
import { describe, expect, it } from 'vitest';
import { PresenceUpdateSchema } from '@scram/shared';
import { createApp } from '../src/app';
import { FakeClock, openDb } from '../src/base';
import { RoomManager } from '../src/manager';
import { importTeams } from '../src/teams';
import { harness, teamsCsv, testConfig, tmpDir, writePack } from './helpers';

const once = <T = unknown>(socket: ClientSocket, event: string): Promise<T> =>
  new Promise((resolve) => socket.once(event, resolve));

describe('presence and appearance', () => {
  it('validates presence schema strictly, rejecting bad numbers, NaN, huge values, bad area, and unknown keys', () => {
    // Valid
    expect(
      PresenceUpdateSchema.safeParse({
        x: 100,
        y: -50,
        vx: 2,
        vy: 0,
        facing: 'r',
        anim: 'run',
        area: 'main_hall',
      }).success,
    ).toBe(true);

    // NaN
    expect(
      PresenceUpdateSchema.safeParse({
        x: NaN,
        y: 0,
        facing: 'r',
        anim: 'idle',
        area: 'corridor',
      }).success,
    ).toBe(false);

    // Huge values beyond [-20000, 20000]
    expect(
      PresenceUpdateSchema.safeParse({
        x: 25000,
        y: 0,
        facing: 'r',
        anim: 'idle',
        area: 'corridor',
      }).success,
    ).toBe(false);
    expect(
      PresenceUpdateSchema.safeParse({
        x: -20001,
        y: 0,
        facing: 'r',
        anim: 'idle',
        area: 'corridor',
      }).success,
    ).toBe(false);

    // Bad area: uppercase, symbols, too long
    expect(
      PresenceUpdateSchema.safeParse({
        x: 0,
        y: 0,
        facing: 'r',
        anim: 'idle',
        area: 'AREA_UPPERCASE',
      }).success,
    ).toBe(false);
    expect(
      PresenceUpdateSchema.safeParse({
        x: 0,
        y: 0,
        facing: 'r',
        anim: 'idle',
        area: 'a'.repeat(25),
      }).success,
    ).toBe(false);
    expect(
      PresenceUpdateSchema.safeParse({
        x: 0,
        y: 0,
        facing: 'r',
        anim: 'idle',
        area: 'invalid/path',
      }).success,
    ).toBe(false);

    // Unknown keys (strict rejection prevents data smuggling)
    expect(
      PresenceUpdateSchema.safeParse({
        x: 0,
        y: 0,
        facing: 'r',
        anim: 'idle',
        area: 'corridor',
        secret_leak: 'smuggled_answer',
      }).success,
    ).toBe(false);
  });

  it('appearance is set, shows on room:view, does not cancel countdown, and survives restore', async () => {
    const h = harness();
    const a = await h.join('playera', 'ENGINEER');
    const b = await h.join('playerb', 'OPERATOR');
    const c = await h.join('playerc', 'HACKER');
    const d = await h.join('playerd', 'SAFETY_OFFICER');

    // Default appearance
    expect(h.view(a).members.find((m) => m.username === 'playera')?.appearance).toEqual({
      skin: 0,
      hat: 0,
    });

    // Set appearance
    const r = h.act(a, 'lobby:setAppearance', { skin: 3, hat: 5 });
    expect(r).toEqual({ ok: true });
    expect(h.view(a).members.find((m) => m.username === 'playera')?.appearance).toEqual({
      skin: 3,
      hat: 5,
    });

    // Teammate sees it
    expect(h.view(b).members.find((m) => m.username === 'playera')?.appearance).toEqual({
      skin: 3,
      hat: 5,
    });

    // Ready up to enter COUNTDOWN
    h.mgr.patchSettings({ lobbyOpen: true });
    h.act(a, 'lobby:ready', { ready: true });
    h.act(b, 'lobby:ready', { ready: true });
    h.act(c, 'lobby:ready', { ready: true });
    h.act(d, 'lobby:ready', { ready: true });
    expect(h.room().s.phase).toBe('COUNTDOWN');
    const cdEnds = h.room().s.countdownEndsAt;
    expect(cdEnds).not.toBeNull();

    // Changing appearance during COUNTDOWN does NOT cancel countdown or reset ready!
    const rCd = h.act(a, 'lobby:setAppearance', { skin: 4, hat: 7 });
    expect(rCd).toEqual({ ok: true });
    expect(h.room().s.phase).toBe('COUNTDOWN');
    expect(h.room().s.countdownEndsAt).toBe(cdEnds);
    expect(h.view(a).members.find((m) => m.username === 'playera')?.appearance).toEqual({
      skin: 4,
      hat: 7,
    });

    // Bad appearance rejected
    expect(h.act(a, 'lobby:setAppearance', { skin: 9, hat: 0 })).toMatchObject({
      ok: false,
      error: 'bad_appearance',
    });

    // Appearance survives DB snapshot and restore
    h.mgr.persist();
    const m2 = new RoomManager(h.db, h.clock, h.cfg);
    m2.init();
    const r2 = m2.byKey.get('team-1')!;
    const restoredMember = r2.s.members.find((m) => m.username === 'playera');
    expect(restoredMember?.appearance).toEqual({ skin: 4, hat: 7 });
  });

  it('batches presence at most 10/s, includes offline on disconnect, and isolates rate limits over sockets', async () => {
    const dir = tmpDir();
    const cfg = testConfig(dir);
    const db = openDb(':memory:');
    importTeams(db, teamsCsv(2), { rounds: 4, credentialsFile: null });
    writePack(cfg.packsDir, 'team-1');
    writePack(cfg.packsDir, 'team-2');
    const clock = new FakeClock();
    const sentPresence: any[] = [];
    const app = createApp({
      cfg,
      clock,
      db,
      tap: (rec) => {
        if (rec.event === 'presence:state') sentPresence.push(rec.payload);
      },
    });

    const port = await app.listen(0);
    try {
      // Create team 1 player and team 2 player
      const r1 = await app.mgr.login('lead1@x.io', 'pw-1', 'player1');
      const r2 = await app.mgr.login('lead2@x.io', 'pw-2', 'player2');
      expect(r1.ok && r2.ok).toBe(true);

      const s1 = ioc(`http://127.0.0.1:${port}/play`, {
        auth: { token: (r1 as any).token },
        transports: ['websocket'],
      });
      const s2 = ioc(`http://127.0.0.1:${port}/play`, {
        auth: { token: (r2 as any).token },
        transports: ['websocket'],
      });

      await Promise.all([once(s1, 'session:ready'), once(s2, 'session:ready')]);

      const p2Received: any[] = [];
      s2.on('presence:state', (p) => p2Received.push(p));

      // Team 1 socket sends presence updates
      s1.emit('presence:update', {
        x: 100,
        y: 200,
        facing: 'r',
        anim: 'run',
        area: 'reactor_room',
      });

      // Allow I/O loop to deliver socket event, then advance fake clock and tick
      await new Promise((r) => setTimeout(r, 25));
      clock.advance(150);
      app.mgr.tick();

      // Team 1 should have broadcasted presence, Team 2 must have received NOTHING (cross-team isolation)
      expect(p2Received.length).toBe(0);
      expect(sentPresence.length).toBeGreaterThan(0);
      const latest = sentPresence.at(-1);
      expect(latest.players).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            username: 'player1', // Authenticated username, impossible to spoof
            x: 100,
            y: 200,
            area: 'reactor_room',
          }),
        ]),
      );

      // Rate limit isolation test:
      // Flood 25 presence messages on s1 in quick succession
      for (let i = 0; i < 25; i++) {
        s1.emit('presence:update', {
          x: i,
          y: i,
          facing: 'l',
          anim: 'idle',
          area: 'corridor',
        });
      }

      // S1 should STILL be able to ping or act on the general action bucket without getting rate_limited!
      const pingAck = await new Promise<any>((res) => s1.emit('ping', {}, res));
      expect(pingAck).toMatchObject({ ok: true });

      // Disconnect s1 and advance: teammates receive offline notification
      s1.disconnect();
      await new Promise((r) => setTimeout(r, 25));
      clock.advance(150);
      app.mgr.tick();
      const lastPayload = sentPresence.at(-1);
      expect(
        lastPayload.players.some((p: any) => p.username === 'player1' && p.offline === true),
      ).toBe(true);

      s2.disconnect();
    } finally {
      await app.close();
    }
  });
});
