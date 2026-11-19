import { io as ioc, type Socket as ClientSocket } from 'socket.io-client';
import { describe, expect, it } from 'vitest';
import { FACILITY, PRESENCE, PresenceUpdateSchema, spawnSpot } from '@scram/shared';
import { createApp } from '../src/app';
import { FakeClock, openDb } from '../src/base';
import { RoomManager } from '../src/manager';
import { importTeams } from '../src/teams';
import { harness, teamsCsv, testConfig, tmpDir, writePack } from './helpers';

const once = <T = unknown>(socket: ClientSocket, event: string): Promise<T> =>
  new Promise((resolve) => socket.once(event, resolve));

describe('presence and appearance', () => {
  it('validates presence schema strictly: whole pixels, optional fields, rejecting NaN, huge values, bad area, and unknown keys', () => {
    const ok = (v: unknown): boolean => PresenceUpdateSchema.safeParse(v).success;
    // A full state, a change of one field, and nothing at all are all valid.
    expect(ok({ x: 100, y: -50, f: 'r', a: 'run', r: 'main_hall' })).toBe(true);
    expect(ok({ x: 101 })).toBe(true);
    expect(ok({})).toBe(true);
    // Coordinates are whole pixels.
    expect(ok({ x: 10.5 })).toBe(false);
    // NaN, and huge values beyond [-20000, 20000]
    expect(ok({ x: NaN })).toBe(false);
    expect(ok({ x: 25000 })).toBe(false);
    expect(ok({ y: -20001 })).toBe(false);
    // Bad area: uppercase, too long, symbols
    expect(ok({ r: 'AREA_UPPERCASE' })).toBe(false);
    expect(ok({ r: 'a'.repeat(25) })).toBe(false);
    expect(ok({ r: 'invalid/path' })).toBe(false);
    expect(ok({ f: 'up' })).toBe(false);
    expect(ok({ a: 'dance' })).toBe(false);
    // Unknown keys (strict rejection prevents data smuggling), the old long names included.
    expect(ok({ x: 0, secret_leak: 'smuggled_answer' })).toBe(false);
    expect(ok({ x: 0, y: 0, facing: 'r', anim: 'idle', area: 'corridor' })).toBe(false);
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

  it('batches presence once per tick, includes offline on disconnect, and isolates rate limits over sockets', async () => {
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
      s1.emit('presence:update', { x: 100, y: 200, f: 'r', a: 'run', r: 'reactor_room' });

      // Allow I/O loop to deliver socket event, then advance fake clock and tick
      await new Promise((r) => setTimeout(r, 25));
      clock.advance(150);
      app.mgr.tick();

      // Team 1 should have broadcasted presence, Team 2 must have received NOTHING (cross-team isolation)
      expect(p2Received.length).toBe(0);
      expect(sentPresence.length).toBeGreaterThan(0);
      const latest = sentPresence.at(-1);
      expect(latest.p).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            u: 'player1', // Authenticated username, impossible to spoof
            x: 100,
            y: 200,
            r: 'reactor_room',
          }),
        ]),
      );

      // Rate limit isolation test:
      // Flood more presence messages than the limit on s1 in quick succession
      for (let i = 0; i < PRESENCE.maxInPerSec + 5; i++) {
        s1.emit('presence:update', { x: i, y: i, f: 'l', a: 'idle', r: 'corridor' });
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
        lastPayload.p.some((p: any) => p.u === 'player1' && p.o === true),
      ).toBe(true);

      s2.disconnect();
    } finally {
      await app.close();
    }
  });
});

describe('presence deltas and batches in the room', () => {
  type H = ReturnType<typeof harness>;
  const batches = (h: H, from: number): any[] => h.sent.slice(from).filter((s) => s.event === 'presence:state').map((s) => s.payload);
  const full = (x: number) => ({ x, y: 20, f: 'r' as const, a: 'idle' as const, r: 'lobby' });

  it('coalesces many inputs into one batch per tick with only the changed players and fields, everyone in full every fullEveryMs', async () => {
    const h = harness();
    const a = await h.join('playera');
    const b = await h.join('playerb');
    h.room().updatePresence(a, full(10));
    h.room().updatePresence(b, full(50));
    h.run(250);
    let n = h.sent.length;
    // Three inputs from one player before the next tick: one batch, that player only, x only.
    for (const x of [11, 12, 13]) h.room().updatePresence(a, { x });
    h.run(250);
    expect(batches(h, n)).toEqual([{ t: expect.any(Number), p: [{ u: 'playera', x: 13 }] }]);
    // Nothing changed: no batch at all, until the full refresh.
    n = h.sent.length;
    h.run(250);
    expect(batches(h, n)).toEqual([]);
    h.run(PRESENCE.fullEveryMs);
    const refresh = batches(h, n);
    expect(refresh).toHaveLength(1);
    expect(refresh[0].p).toEqual(expect.arrayContaining([{ u: 'playera', ...full(13) }, { u: 'playerb', ...full(50) }]));
  });

  it('a heartbeat that changes nothing tells the team nothing; a change is laid over the last full state', async () => {
    const h = harness();
    const a = await h.join('playera');
    h.room().updatePresence(a, full(10));
    h.run(250);
    let n = h.sent.length;
    h.room().updatePresence(a, full(10));
    h.run(250);
    expect(batches(h, n)).toEqual([]);
    n = h.sent.length;
    h.room().updatePresence(a, { a: 'run' });
    h.room().updatePresence(a, { f: 'l' });
    h.run(250);
    expect(batches(h, n).map((x) => x.p)).toEqual([[{ u: 'playera', f: 'l', a: 'run' }]]);
  });

  it('a change with no full state under it is ignored until the next full one', async () => {
    const h = harness();
    const a = await h.join('playera');
    const n = h.sent.length;
    h.room().updatePresence(a, { x: 40 });
    h.run(250);
    expect(batches(h, n)).toEqual([]);
    h.room().updatePresence(a, full(41));
    h.run(250);
    expect(batches(h, n).flatMap((x) => x.p)).toEqual([{ u: 'playera', ...full(41) }]);
  });

  it('a walk sent as changes at the slow rate, or as heartbeats alone, is believed all the way (no false speed violation)', async () => {
    for (const everyMs of [1000 / PRESENCE.slowHz, 1000 / PRESENCE.heartbeatHz]) {
      const h = harness();
      const p = await h.startGame();
      const key = p.ENGINEER;
      const home = spawnSpot('ENGINEER');
      const dir = home.x < FACILITY.W / 2 ? 1 : -1;
      let x = Math.round(home.x);
      h.room().updatePresence(key, { x, y: home.y, f: 'r', a: 'idle', r: 'shaft' });
      // 75 px/s for 2 s, faster than the run speed (74), in whole pixels.
      for (let t = 0; t < 2000; t += everyMs) {
        h.clock.advance(everyMs);
        x += dir * Math.round((75 * everyMs) / 1000);
        h.room().updatePresence(key, everyMs < 1000 ? { x, a: 'run' } : { x, y: home.y, f: 'r', a: 'run', r: 'shaft' });
      }
      expect((h.room() as any).positions.get(key)).toEqual({ x, y: home.y });
    }
  });
});
