import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FLOOR_Y, floorOf, ROLES, spawnSpot, VARIANTS, type AnswersDev, type DirectorEventType, type Floor, type Role } from '@scram/shared';
import { DIRECTOR } from '../src/director.config';
import { holdNeedMs } from '../src/hold';
import { LeakChecker } from '../src/leak';
import { RoomManager } from '../src/manager';
import { SABOTAGE } from '../src/sabotage.config';
import { harness, ZONE_ORDER, type Fixture } from './helpers';

type H = ReturnType<typeof harness>;
/** The first puzzle of the third zone in play order. */
const P3 = `${ZONE_ORDER[2].toLowerCase()}p1`;

/** Make the next Director event `type`, due in one second, and deal nothing after it. The Director must be on. */
const arm = (h: H, type: DirectorEventType, i = 0): void => {
  const d = h.room(i).s.director!;
  const e = DIRECTOR.events[type] as { durationMs?: number };
  d.next = { type, at: h.room(i).gt() + 1000, telegraphMs: 500, durationMs: e.durationMs ?? 0, points: 0, lockSeconds: 0, said: false, telegraphed: false, jitter: 0 };
  d.budget.events = 0;
};
/** A presence report: where the player's client says it stands. */
const stand = (h: H, key: string, x: number, floor: Floor, i = 0): void =>
  h.room(i).updatePresence(key, { x, y: FLOOR_Y[floor], f: 'r', a: 'idle', r: 'shaft' });
const says = (h: H, category: string): number => h.sent.filter((s) => s.event === 'murphy:say' && s.payload.category === category).length;
const sabotageId = (h: H, i = 0): string | null => h.room(i).s.sabotage?.id ?? null;

/** A game in zone `zone` (1-based) with all four roles online and the Director on. */
async function playing(zone: number, nTeams = 1) {
  const h = harness(nTeams);
  const p = await h.startGame();
  for (let n = 0; n < zone - 1; n++) h.solveZone(p.ENGINEER, n);
  h.mgr.patchSettings({ directorEnabled: true });
  return { h, p, keys: Object.values(p) };
}

// ---------------------------------------------------------------- Detained

describe('Detained', () => {
  const cells = SABOTAGE.detained.cells;
  const cell = { x: 120, floor: 'upper' as Floor };
  const door = cell.x + 10;
  beforeEach(() => {
    SABOTAGE.detained.cells = [cell];
  });
  afterEach(() => {
    SABOTAGE.detained.cells = cells;
  });

  /** Everyone stands by the cell door before it starts, then it starts. Returns the prisoner and the others. */
  async function jail(zone = 3) {
    const g = await playing(zone);
    for (const k of g.keys) stand(g.h, k, door, 'upper');
    arm(g.h, 'detained');
    g.h.run(1500);
    const run = g.h.room().s.sabotage as { id: string; target: string };
    expect(run.id).toBe('detained');
    return { ...g, target: run.target, others: g.keys.filter((k) => k !== run.target) };
  }

  it('is dealt only in zones 3 and 4 and with at least three players online', async () => {
    const two = await playing(2);
    expect((two.h.room() as any).sabotageWeights().detained).toBeUndefined();
    const three = await playing(3);
    expect((three.h.room() as any).sabotageWeights().detained).toBe(1);
    for (const k of three.keys.slice(2)) three.h.room().disconnect(k);
    expect((three.h.room() as any).sabotageWeights().detained).toBeUndefined();
  });

  it('pins the prisoner in the cell: no moving, no consoles, no abilities, no holding', async () => {
    const { h, target, others } = await jail();
    expect(says(h, 'sabotage_detained_intro')).toBe(1);
    const v = h.view(others[0]).sabotage.detained!;
    expect(v).toMatchObject({ username: h.room().member(target)!.username, x: cell.x, y: FLOOR_Y.upper, zone: { x0: cell.x - SABOTAGE.detained.rescueReach, x1: cell.x + SABOTAGE.detained.rescueReach } });
    expect(v.hold).toMatchObject({ need: 2, required: expect.any(Array) });
    expect(v.hold.required).toHaveLength(3);
    // Teammates see the prisoner in the cell; what the prisoner's client says about moving is ignored.
    h.run(250);
    stand(h, target, 400, 'lower');
    h.run(250);
    const seen = h.sent.filter((s) => s.event === 'presence:state').flatMap((s) => s.payload.p).filter((p: any) => p.u === h.room().member(target)!.username);
    expect(seen.at(-1)).toMatchObject({ x: cell.x, y: FLOOR_Y.upper });
    h.run(2250);
    expect(h.act(target, 'puzzle:submit', { puzzleId: P3, answer: 'nope' })).toMatchObject({ ok: false, error: 'detained' });
    expect(h.act(target, 'aux:open', { role: null })).toMatchObject({ ok: false, error: 'detained' });
    expect(h.act(target, 'hint:request', { puzzleId: 'z3p1' })).toMatchObject({ ok: false, error: 'detained' });
    const ability = h.view(target).abilities.find((a) => a.role === h.view(target).you.role)!.id;
    expect(h.act(target, 'ability:use', { ability })).toMatchObject({ ok: false, error: 'detained' });
    expect(h.act(target, 'hold:start', { x: cell.x, y: FLOOR_Y.upper })).toMatchObject({ ok: false, error: 'detained' });
    // The others can still work.
    expect(h.act(others[0], 'puzzle:submit', { puzzleId: P3, answer: 'nope' })).toEqual({ ok: true });
  });

  it('two teammates holding the door together for holdSec free the prisoner; one alone does not', async () => {
    const { h, target, others } = await jail();
    h.act(others[0], 'hold:start', { x: door, y: FLOOR_Y.upper });
    h.run(holdNeedMs() + 1000);
    expect(h.room().s.sabotage).not.toBeNull();
    h.act(others[1], 'hold:start', { x: door, y: FLOOR_Y.upper });
    h.run(holdNeedMs() + 300);
    expect(h.room().s.sabotage).toBeNull();
    expect(says(h, 'sabotage_detained_success')).toBe(1);
    expect(h.last('director:event')).toMatchObject({ type: 'detained', state: 'end', reason: 'cleared' });
    expect(h.view(target).sabotage.detained).toBeNull();
    h.run(2250);
    expect(h.act(target, 'puzzle:submit', { puzzleId: P3, answer: 'nope' })).toEqual({ ok: true });
  });

  it('not freed in time: the team pays the instability and the prisoner is let go', async () => {
    const { h, target } = await jail();
    const before = h.room().s.instability;
    h.run(SABOTAGE.detained.durationSec * 1000 + 500, 500);
    expect(h.room().s.sabotage).toBeNull();
    expect(says(h, 'sabotage_detained_fail')).toBe(1);
    expect(h.room().s.instability - before).toBeGreaterThanOrEqual(SABOTAGE.detained.instability);
    expect(h.room().s.instability - before).toBeLessThan(SABOTAGE.detained.instability + 1);
    h.run(2250);
    expect(h.act(target, 'puzzle:submit', { puzzleId: P3, answer: 'nope' })).toEqual({ ok: true });
  });

  it('a rescuer who drops out lets go; with one teammate left, one holder is enough', async () => {
    const { h, others } = await jail();
    h.act(others[0], 'hold:start', { x: door, y: FLOOR_Y.upper });
    h.act(others[1], 'hold:start', { x: door, y: FLOOR_Y.upper });
    h.room().disconnect(others[1]);
    expect(h.room().s.sabotage).toMatchObject({ hold: { holding: [others[0]], filling: false } });
    h.room().disconnect(others[2]);
    expect(h.view(others[0]).sabotage.detained!.hold.need).toBe(1);
    expect(h.room().s.sabotage).toMatchObject({ hold: { filling: true } });
    h.run(holdNeedMs() + 300);
    expect(says(h, 'sabotage_detained_success')).toBe(1);
  });

  it('a teammate coming back online makes one holder too few again', async () => {
    const { h, others } = await jail();
    h.room().disconnect(others[1]);
    h.room().disconnect(others[2]);
    h.act(others[0], 'hold:start', { x: door, y: FLOOR_Y.upper });
    expect(h.room().s.sabotage).toMatchObject({ hold: { filling: true } });
    h.room().connect(others[1]);
    h.run(holdNeedMs() + 500);
    expect(h.room().s.sabotage).toMatchObject({ hold: { filling: false } });
    expect(says(h, 'sabotage_detained_success')).toBe(0);
  });

  it('a prisoner who drops out and comes back is still in the cell', async () => {
    const { h, target, others } = await jail();
    h.room().disconnect(target);
    h.room().connect(target);
    stand(h, target, 400, 'lower');
    expect(h.view(others[0]).sabotage.detained).toMatchObject({ x: cell.x });
    expect(h.act(target, 'puzzle:submit', { puzzleId: P3, answer: 'nope' })).toMatchObject({ error: 'detained' });
  });

  it('a pause opens the cell with no verdict; so does a restart', async () => {
    const { h, target } = await jail();
    h.mgr.pause(true);
    expect(h.room().s.sabotage).toBeNull();
    h.mgr.pause(false);
    h.run(SABOTAGE.detained.durationSec * 1000 + 1000, 1000);
    expect(says(h, 'sabotage_detained_fail')).toBe(0);
    h.run(2250);
    expect(h.act(target, 'puzzle:submit', { puzzleId: P3, answer: 'nope' })).toEqual({ ok: true });

    const again = await jail();
    again.h.mgr.persist();
    const m2 = new RoomManager(again.h.db, again.h.clock, again.h.cfg);
    m2.init();
    const r2 = m2.byKey.get('team-1')!;
    expect(r2.s.sabotage).toBeNull();
    r2.connect(again.target);
    expect(r2.viewFor(r2.member(again.target)!).sabotage.detained).toBeNull();
  });
});

// ---------------------------------------------------------------- Plate Order

describe('Plate Order', () => {
  const c = SABOTAGE.plateOrder;
  const saved = { spots: c.spots, clusterChance: c.clusterChance };
  afterEach(() => Object.assign(c, saved));

  type PlateRun = { plates: { role: string; x: number; y: number }[]; sequence: string[]; reader: string; done: string[]; wrongs: number };
  const runOf = (h: H): PlateRun => h.room().s.sabotage as unknown as PlateRun;

  async function plates(zone = 1) {
    const g = await playing(zone);
    arm(g.h, 'plate_order');
    g.h.run(1500);
    expect(sabotageId(g.h)).toBe('plateOrder');
    const roleKey = (role: string): string => g.p[role as keyof typeof g.p];
    const plateOf = (role: string) => runOf(g.h).plates.find((p) => p.role === role)!;
    /** 30 px from a plate, toward the middle of the map (so never off it). */
    const beside = (x: number): number => x + (x > 216 ? -30 : 30);
    /** Walk up to a plate from 30 px away and report standing on it. */
    const onto = (key: string, plate: { x: number; y: number }): void => {
      (g.h.room() as any).positions.place(key, beside(plate.x), plate.y, g.h.clock.now());
      g.h.clock.advance(300);
      g.h.act(key, 'sabotage:pos', { x: plate.x, y: plate.y });
    };
    const off = (key: string, plate: { x: number; y: number }): void => {
      g.h.clock.advance(300);
      g.h.act(key, 'sabotage:pos', { x: beside(plate.x), y: plate.y });
    };
    const stepRole = (role: string): void => onto(roleKey(role), plateOf(role));
    return { ...g, roleKey, plateOf, onto, off, stepRole };
  }

  it('is dealt in every zone, only while all four roles are online', async () => {
    const g = await playing(1);
    expect((g.h.room() as any).sabotageWeights().plate_order).toBe(1);
    g.h.room().disconnect(g.p.HACKER);
    expect((g.h.room() as any).sabotageWeights().plate_order).toBeUndefined();
  });

  it('lays four plates, one per role, spread over the four rooms or clustered in one', async () => {
    c.clusterChance = 0;
    const spread = await plates();
    const r = runOf(spread.h);
    expect(r.plates.map((p) => p.role).sort()).toEqual(['ENGINEER', 'HACKER', 'OPERATOR', 'SAFETY_OFFICER']);
    const roomOf = (p: { x: number; y: number }) => c.spots.find((s) => s.x === p.x && FLOOR_Y[s.floor] === p.y)!.room;
    expect(new Set(r.plates.map(roomOf)).size).toBe(4);
    expect(c.sequences.map((s) => s.join())).toContain(r.sequence.join());
    const v = spread.h.view(spread.p.ENGINEER).sabotage.plates!;
    expect(v).toMatchObject({ plates: r.plates, done: [], wrongs: 0 });
    expect(v).not.toHaveProperty('sequence');
    expect(says(spread.h, 'sabotage_plateOrder_intro')).toBe(1);

    c.clusterChance = 1;
    const cluster = await plates();
    expect(new Set(runOf(cluster.h).plates.map(roomOf)).size).toBe(1);
  });

  it("only the reader's socket ever receives the sequence: one online player, in their own view, nowhere else", async () => {
    const g = await plates();
    const { reader, sequence } = runOf(g.h);
    expect(g.keys).toContain(reader);
    g.stepRole(sequence[0]);
    g.h.run(1000, 500);

    const views = g.h.sent.filter((s) => s.event === 'room:view');
    const withOrder = views.filter((s) => s.payload.sabotage.order !== null);
    expect(withOrder.length).toBeGreaterThan(0);
    expect(new Set(withOrder.map((s) => s.to))).toEqual(new Set([reader]));
    for (const s of withOrder) expect(s.payload.sabotage.order).toEqual(sequence);
    for (const s of views) expect(s.payload.sabotage.plates ?? {}).not.toHaveProperty('sequence');

    // The sequence is in no broadcast, no other socket's event, no wall display message and no MURPHY line.
    const mine = (s: { event: string; to: string | null }) => s.event === 'room:view' && s.to === reader;
    for (const s of g.h.sent.filter((x) => !mine(x))) expect(JSON.stringify(s.payload ?? null)).not.toContain(JSON.stringify(sequence));
    expect(JSON.stringify(g.h.screen)).not.toContain(JSON.stringify(sequence));
    for (const k of g.keys.filter((x) => x !== reader)) expect(g.h.view(k).sabotage.order).toBeNull();
    expect(g.h.view(reader).sabotage.order).toEqual(sequence);
  });

  it('when the reader drops out another online player is sent the order, and nobody else gets it', async () => {
    const g = await plates();
    const { reader: first, sequence } = runOf(g.h);
    const before = g.h.sent.length;
    g.h.room().disconnect(first);

    const second = runOf(g.h).reader;
    expect(second).not.toBe(first);
    expect(g.keys).toContain(second);
    const got = g.h.sent.slice(before).filter((s) => s.event === 'room:view' && s.payload.sabotage.order !== null);
    expect(new Set(got.map((s) => s.to))).toEqual(new Set([second]));
    expect(g.h.last('room:view', second).sabotage.order).toEqual(sequence);
    for (const k of g.keys.filter((x) => x !== second)) expect(g.h.view(k).sabotage.order).toBeNull();
    expect(g.h.room().s.sabotage).not.toBeNull();
  });

  it('a reader who comes back after the hand-over gets nothing; with nobody online the last reader is sent it again on return', async () => {
    const g = await plates();
    const { reader: first, sequence } = runOf(g.h);
    g.h.room().disconnect(first);
    const second = runOf(g.h).reader;
    g.h.room().connect(first);
    expect(runOf(g.h).reader).toBe(second);
    expect(g.h.last('room:view', first).sabotage.order).toBeNull();
    expect(g.h.last('room:view', second).sabotage.order).toEqual(sequence);

    // Everyone leaves: the last one out is still the reader and is sent the order when they return.
    const out = [...g.keys];
    for (const k of out) g.h.room().disconnect(k);
    const last = out[out.length - 1];
    expect(runOf(g.h).reader).toBe(last);
    g.h.room().connect(out[0]);
    expect(g.h.last('room:view', out[0]).sabotage.order).toBeNull();
    g.h.room().connect(last);
    expect(runOf(g.h).reader).toBe(last);
    expect(g.h.last('room:view', last).sabotage.order).toEqual(sequence);
  });

  it('every role stepping on its own plate in order beats it', async () => {
    const g = await plates();
    const seq = [...runOf(g.h).sequence];
    for (const [i, role] of seq.entries()) {
      g.stepRole(role);
      if (i < 3) expect(g.h.view(g.p.ENGINEER).sabotage.plates!.done).toEqual(seq.slice(0, i + 1));
    }
    expect(g.h.room().s.sabotage).toBeNull();
    expect(says(g.h, 'sabotage_plateOrder_success')).toBe(1);
    expect(g.h.last('director:event')).toMatchObject({ type: 'plate_order', state: 'end', reason: 'cleared' });
    expect(g.h.view(g.p.ENGINEER).sabotage.plates).toBeNull();
  });

  it('a step out of turn starts the order over and costs wrongStepInstability; a retry still wins', async () => {
    const g = await plates(3);
    const seq = [...runOf(g.h).sequence];
    g.stepRole(seq[0]);
    const before = g.h.room().s.instability;
    g.stepRole(seq[2]);
    expect(runOf(g.h)).toMatchObject({ done: [], wrongs: 1 });
    expect(g.h.room().s.instability - before).toBeGreaterThanOrEqual(c.wrongStepInstability[3]);
    expect(g.h.room().s.instability - before).toBeLessThan(c.wrongStepInstability[3] + 0.5);
    // Everyone off, then the right order.
    for (const role of [seq[0], seq[2]]) g.off(g.roleKey(role), g.plateOf(role));
    for (const role of seq) g.stepRole(role);
    expect(says(g.h, 'sabotage_plateOrder_success')).toBe(1);
  });

  it("walking over someone else's plate is not a step; leaving your plate early starts over for free", async () => {
    const g = await plates();
    const seq = [...runOf(g.h).sequence];
    g.onto(g.roleKey(seq[1]), g.plateOf(seq[0]));
    expect(runOf(g.h)).toMatchObject({ done: [], wrongs: 0 });
    g.off(g.roleKey(seq[1]), g.plateOf(seq[0]));
    g.stepRole(seq[0]);
    g.stepRole(seq[1]);
    const before = g.h.room().s.instability;
    g.off(g.roleKey(seq[0]), g.plateOf(seq[0]));
    expect(runOf(g.h)).toMatchObject({ done: [], wrongs: 0 });
    expect(g.h.room().s.instability - before).toBeLessThan(0.5);
  });

  it('a player the server never saw starts at their console, and a reconnect does not teleport anyone onto a plate', async () => {
    const g = await plates();
    // The plate farthest from its owner's console (another room, or another floor).
    const far = (r: string): number => Math.hypot(g.plateOf(r).x - spawnSpot(r as Role).x, g.plateOf(r).y - spawnSpot(r as Role).y);
    const role = [...ROLES].sort((x, y) => far(y) - far(x))[0];
    expect(far(role)).toBeGreaterThan(60);
    const key = g.roleKey(role);
    const plate = g.plateOf(role);
    (g.h.room() as any).positions.forget(key);
    // The first report claims the plate: the server starts the player at their console instead, and the plate is too far.
    g.h.act(key, 'sabotage:pos', { x: plate.x, y: plate.y });
    // A believed step would show in done (its turn) or in wrongs (out of turn).
    expect(runOf(g.h)).toMatchObject({ done: [], wrongs: 0 });
    expect((g.h.room() as any).positions.get(key)).toEqual(spawnSpot(role as Role));
    // Dropping out and back in keeps the position, so the plate is still a walk away.
    g.h.room().disconnect(key);
    g.h.room().connect(key);
    g.h.clock.advance(100);
    g.h.act(key, 'sabotage:pos', { x: plate.x, y: plate.y });
    expect(runOf(g.h)).toMatchObject({ done: [], wrongs: 0 });
  });

  it('a jump onto a plate faster than anyone can run is not believed', async () => {
    const g = await plates();
    const role = runOf(g.h).sequence[0];
    const plate = g.plateOf(role);
    // Start on the far side of the map from the plate.
    (g.h.room() as any).positions.place(g.roleKey(role), plate.x < 216 ? 420 : 12, plate.y, g.h.clock.now());
    g.h.clock.advance(100);
    g.h.act(g.roleKey(role), 'sabotage:pos', { x: plate.x, y: plate.y });
    stand(g.h, g.roleKey(role), plate.x, plate.y === FLOOR_Y.upper ? 'upper' : 'lower');
    expect(runOf(g.h).done).toEqual([]);
  });

  it('a role that drops out is skipped, also when it was the last one missing', async () => {
    const g = await plates();
    const seq = [...runOf(g.h).sequence];
    g.h.room().disconnect(g.roleKey(seq[0]));
    for (const role of seq.slice(1, 3)) g.stepRole(role);
    expect(g.h.room().s.sabotage).not.toBeNull();
    g.h.room().disconnect(g.roleKey(seq[3]));
    g.h.run(500);
    expect(g.h.room().s.sabotage).toBeNull();
    expect(says(g.h, 'sabotage_plateOrder_success')).toBe(1);
  });

  it('time running out costs timeoutInstability for the zone and play goes on', async () => {
    const g = await plates(1);
    g.stepRole(runOf(g.h).sequence[0]);
    const before = g.h.room().s.instability;
    g.h.run(c.windowSec[1] * 1000 + 500, 500);
    expect(g.h.room().s.sabotage).toBeNull();
    expect(says(g.h, 'sabotage_plateOrder_fail')).toBe(1);
    expect(g.h.room().s.instability - before).toBeGreaterThanOrEqual(c.timeoutInstability[1]);
    expect(g.h.room().s.instability - before).toBeLessThan(c.timeoutInstability[1] + 2);
    expect(g.h.room().s.phase).toBe('PLAYING');
  });

  it('a pause or a restart takes the plates away with no verdict', async () => {
    const g = await plates();
    g.h.mgr.pause(true);
    expect(g.h.room().s.sabotage).toBeNull();
    expect(g.h.view(g.p.ENGINEER).sabotage.plates).toBeNull();
    g.h.mgr.pause(false);
    g.h.run(c.windowSec[1] * 1000 + 1000, 1000);
    expect(says(g.h, 'sabotage_plateOrder_fail')).toBe(0);

    const again = await plates();
    again.h.mgr.persist();
    const m2 = new RoomManager(again.h.db, again.h.clock, again.h.cfg);
    m2.init();
    expect(m2.byKey.get('team-1')!.s.sabotage).toBeNull();
  });
});

// ---------------------------------------------------------------- Fire Floor

describe('Fire Floor', () => {
  const c = SABOTAGE.fireFloor;
  const total = (c.warnSec + c.burnSec) * 1000;
  const other = (f: Floor): Floor => (f === 'upper' ? 'lower' : 'upper');

  /** Starts with everyone standing at x 200 on the lower floor; returns the burning floor. */
  async function fire(zone = 3) {
    const g = await playing(zone);
    // Everyone walks from their console to x 200 on the lower floor (the server starts them at their console).
    for (const k of g.keys) stand(g.h, k, 200, 'lower');
    g.h.clock.advance(4000);
    for (const k of g.keys) stand(g.h, k, 200, 'lower');
    arm(g.h, 'fire_floor');
    g.h.run(1500);
    expect(sabotageId(g.h)).toBe('fireFloor');
    const floor = (g.h.room().s.sabotage as unknown as { floor: Floor }).floor;
    /** Walk from x 200 to the other floor by the ladder, believably. */
    const flee = (key: string, to: Floor): void => {
      g.h.clock.advance(2000);
      stand(g.h, key, 200, to);
    };
    return { ...g, floor, flee };
  }

  it('is dealt only in zones 3 and 4 and with at least two players online', async () => {
    const two = await playing(2);
    expect((two.h.room() as any).sabotageWeights().fire_floor).toBeUndefined();
    const three = await playing(3);
    expect((three.h.room() as any).sabotageWeights().fire_floor).toBe(1);
    for (const k of three.keys.slice(1)) three.h.room().disconnect(k);
    expect((three.h.room() as any).sabotageWeights().fire_floor).toBeUndefined();
  });

  it('warns for warnSec with a taunt, then shows the floor burning until the end', async () => {
    const { h, p, floor } = await fire();
    expect(says(h, 'sabotage_fireFloor_intro')).toBe(1);
    expect(h.last('murphy:say').text).toContain(String(c.warnSec));
    const v = h.view(p.ENGINEER).sabotage.fire!;
    expect(v.floor).toBe(floor);
    expect(v.endsAt - v.burnAt).toBe(c.burnSec * 1000);
    expect(v.burnAt - h.clock.now()).toBeGreaterThan(c.warnSec * 1000 - 1000);
    expect(v.burnAt - h.clock.now()).toBeLessThanOrEqual(c.warnSec * 1000);
  });

  it('each online player still on the burning floor at the end costs perPlayer; those who fled cost nothing', async () => {
    const { h, keys, floor, flee } = await fire();
    // Everyone starts on the lower floor. Two end up on the burning floor, two on the other.
    for (const [i, k] of keys.entries()) {
      const want = i < 2 ? floor : other(floor);
      if (want !== 'lower') flee(k, want);
    }
    const before = h.room().s.instability;
    h.run(total, 500);
    expect(h.room().s.sabotage).toBeNull();
    expect(says(h, 'sabotage_fireFloor_fail')).toBe(1);
    expect(h.room().s.instability - before).toBeGreaterThanOrEqual(2 * c.perPlayer);
    expect(h.room().s.instability - before).toBeLessThan(2 * c.perPlayer + 1);
    expect(h.room().s.phase).toBe('PLAYING');
  });

  it('nobody on the burning floor: no cost and a sulky line', async () => {
    const { h, keys, floor, flee } = await fire();
    if (floor === 'lower') for (const k of keys) flee(k, 'upper');
    const before = h.room().s.instability;
    h.run(total, 500);
    expect(says(h, 'sabotage_fireFloor_success')).toBe(1);
    expect(says(h, 'sabotage_fireFloor_fail')).toBe(0);
    expect(h.room().s.instability - before).toBeLessThan(1);
  });

  it('a player who dropped out does not count; one who comes back is where last seen; one never seen counts by the floor of their console', async () => {
    const { h, p, keys, floor, flee } = await fire();
    for (const k of keys) flee(k, other(floor));
    // The engineer drops out for good. The operator drops out and comes back: still where last seen, off the fire.
    // The server never had a position for the hacker (as for a client that never reported one).
    h.room().disconnect(p.ENGINEER);
    h.room().disconnect(p.OPERATOR);
    h.room().connect(p.OPERATOR);
    (h.room() as any).positions.forget(p.HACKER);
    const hackerFloor = floorOf(spawnSpot('HACKER').y);
    const before = h.room().s.instability;
    h.run(total, 500);
    const cost = hackerFloor === floor ? c.perPlayer : 0;
    expect(h.room().s.instability - before).toBeGreaterThanOrEqual(cost);
    expect(h.room().s.instability - before).toBeLessThan(cost + 1);
  });

  it('a pause puts the fire out with no verdict; so does a restart', async () => {
    const { h, p } = await fire();
    h.mgr.pause(true);
    expect(h.room().s.sabotage).toBeNull();
    expect(h.view(p.ENGINEER).sabotage.fire).toBeNull();
    h.mgr.pause(false);
    h.run(total + 1000, 1000);
    expect(says(h, 'sabotage_fireFloor_fail') + says(h, 'sabotage_fireFloor_success')).toBe(0);

    const again = await fire();
    again.h.mgr.persist();
    const m2 = new RoomManager(again.h.db, again.h.clock, again.h.cfg);
    m2.init();
    expect(m2.byKey.get('team-1')!.s.sabotage).toBeNull();
  });
});

// ---------------------------------------------------------------- Corner Huddle

describe('Corner Huddle', () => {
  const corners = SABOTAGE.cornerHuddle.corners;
  const failMode = { ...SABOTAGE.cornerHuddle.failMode };
  const corner = { x0: 168, x1: 200, floor: 'upper' as Floor };
  const inside = 184;
  beforeEach(() => {
    SABOTAGE.cornerHuddle.corners = [corner];
  });
  afterEach(() => {
    SABOTAGE.cornerHuddle.corners = corners;
    SABOTAGE.cornerHuddle.failMode = { ...failMode };
  });

  /** Everyone stands in the corner (or where `where` says) before it starts, then it starts. */
  async function huddle(zone = 2, where?: (key: string) => number) {
    const g = await playing(zone);
    for (const k of g.keys) stand(g.h, k, where ? where(k) : inside, 'upper');
    arm(g.h, 'corner_huddle');
    g.h.run(1500);
    expect(sabotageId(g.h)).toBe('cornerHuddle');
    return g;
  }

  it('turns presenceFast on in every player view while it runs and off when it ends, with no broadcast of its own', async () => {
    const g = await playing(2);
    for (const k of g.keys) expect(g.h.view(k).presenceFast).toBe(false);
    for (const k of g.keys) stand(g.h, k, inside, 'upper');
    const before = new Set(g.h.sent.map((s) => s.event));
    arm(g.h, 'corner_huddle');
    g.h.run(1500);
    expect(sabotageId(g.h)).toBe('cornerHuddle');
    for (const k of g.keys) expect(g.h.last('room:view', k).presenceFast).toBe(true);
    for (const k of g.keys) g.h.act(k, 'hold:start', { x: inside, y: FLOOR_Y.upper });
    g.h.run(holdNeedMs() + 300);
    expect(g.h.room().s.sabotage).toBeNull();
    for (const k of g.keys) expect(g.h.last('room:view', k).presenceFast).toBe(false);
    // The rate rides on room:view; the only new events are the sabotage's own. presence:state is the ordinary
    // per-tick batch of the positions set above, not a message for the toggle.
    const added = [...new Set(g.h.sent.map((s) => s.event))].filter((e) => !before.has(e));
    expect(added.filter((e) => e.startsWith('presence') && e !== 'presence:state')).toEqual([]);
  });

  it('a sabotage that does not judge positions leaves presenceFast off', async () => {
    const g = await playing(3);
    arm(g.h, 'humiliation_lock');
    g.h.run(1500);
    expect(sabotageId(g.h)).toBe('humiliationLock');
    for (const k of g.keys) expect(g.h.view(k).presenceFast).toBe(false);
  });

  it('is dealt only in zones 2 to 4 and with minOnline players online', async () => {
    const one = await playing(1);
    expect((one.h.room() as any).sabotageWeights().corner_huddle).toBeUndefined();
    const two = await playing(2);
    expect((two.h.room() as any).sabotageWeights().corner_huddle).toBe(1);
    for (const k of two.keys.slice(1)) two.h.room().disconnect(k);
    expect((two.h.room() as any).sabotageWeights().corner_huddle).toBeUndefined();
  });

  it('shows the glowing corner to everyone, and all online players holding together for holdSec beat it', async () => {
    const { h, keys } = await huddle();
    expect(says(h, 'sabotage_cornerHuddle_intro')).toBe(1);
    expect(h.last('murphy:say').text).toContain(String(SABOTAGE.cornerHuddle.windowSec[2]));
    for (const k of keys) {
      const v = h.view(k).sabotage.huddle!;
      expect(v.zone).toEqual({ x0: corner.x0, x1: corner.x1, y: FLOOR_Y.upper });
      expect(v.hold).toMatchObject({ need: 4, holding: [], filling: false, progressMs: 0, holdMs: holdNeedMs() });
    }
    expect(h.last('director:event')).toMatchObject({ type: 'corner_huddle', state: 'start' });

    for (const k of keys.slice(0, 3)) expect(h.act(k, 'hold:start', { x: inside, y: FLOOR_Y.upper })).toEqual({ ok: true });
    expect(h.view(keys[0]).sabotage.huddle!.hold).toMatchObject({ holding: expect.any(Array), filling: false });
    h.run(2000);
    expect(h.room().s.sabotage).not.toBeNull(); // three of four is not everyone
    h.act(keys[3], 'hold:start', { x: inside, y: FLOOR_Y.upper });
    expect(h.view(keys[0]).sabotage.huddle!.hold.filling).toBe(true);
    h.run(holdNeedMs() - 500);
    expect(h.room().s.sabotage).not.toBeNull();
    h.run(750);
    expect(h.room().s.sabotage).toBeNull();
    expect(h.last('director:event')).toMatchObject({ type: 'corner_huddle', state: 'end', reason: 'cleared' });
    expect(says(h, 'sabotage_cornerHuddle_success')).toBe(1);
    expect(h.room().s.phase).toBe('PLAYING');
    for (const k of keys) expect(h.view(k).sabotage.huddle).toBeNull();
  });

  it('refuses a hold outside the corner, and a spoofed jump into it is not believed', async () => {
    const { h, keys } = await huddle(2, () => 40);
    expect(h.act(keys[0], 'hold:start', { x: 40, y: FLOOR_Y.upper })).toMatchObject({ ok: false, error: 'not_in_zone' });
    // A client that claims to be in the corner a moment after its last report has not walked there.
    h.act(keys[0], 'sabotage:pos', { x: 41, y: FLOOR_Y.upper });
    h.clock.advance(100);
    expect(h.act(keys[0], 'hold:start', { x: inside, y: FLOOR_Y.upper })).toMatchObject({ ok: false, error: 'not_in_zone' });
    expect(h.room().s.sabotage).toMatchObject({ hold: { holding: [] } });
    // Walking there at running speed works.
    for (let x = 40; x < inside; x += 7.4) {
      h.clock.advance(100);
      h.act(keys[0], 'sabotage:pos', { x, y: FLOOR_Y.upper });
    }
    h.clock.advance(100);
    expect(h.act(keys[0], 'hold:start', { x: inside, y: FLOOR_Y.upper })).toEqual({ ok: true });
  });

  it('walking out of the corner lets go; a release drains progress and the finish moves later', async () => {
    const { h, keys } = await huddle();
    for (const k of keys) h.act(k, 'hold:start', { x: inside, y: FLOOR_Y.upper });
    h.run(2000);
    stand(h, keys[0], corner.x1 + 10, 'upper');
    expect(h.room().s.sabotage).toMatchObject({ hold: { filling: false } });
    expect(h.view(keys[1]).sabotage.huddle!.hold.holding).toHaveLength(3);
    h.run(500);
    stand(h, keys[0], inside, 'upper');
    h.act(keys[0], 'hold:start', { x: inside, y: FLOOR_Y.upper });
    // About 2 s were banked, minus the drain while one was away.
    const left = holdNeedMs() - Math.max(0, 2000 - 500 * SABOTAGE.hold.drainPerSec);
    h.run(left - 300);
    expect(h.room().s.sabotage).not.toBeNull();
    h.run(600);
    expect(h.room().s.sabotage).toBeNull();
    expect(says(h, 'sabotage_cornerHuddle_success')).toBe(1);
  });

  it('race: two players taking turns never make progress; jittery quick re-holds still finish', async () => {
    const { h, keys } = await huddle();
    const [a, b, c, d] = keys;
    for (const k of [c, d]) h.act(k, 'hold:start', { x: inside, y: FLOOR_Y.upper });
    // a and b alternate: one is always off, so it never fills.
    for (let i = 0; i < 8; i++) {
      h.act(i % 2 ? a : b, 'hold:start', { x: inside, y: FLOOR_Y.upper });
      h.act(i % 2 ? b : a, 'hold:end');
      h.run(500);
    }
    expect(h.room().s.sabotage).toMatchObject({ id: 'cornerHuddle', hold: { progress: 0 } });
    // Everyone holds; lag makes a and b drop for 100 ms every 600 ms. Still done well inside the window.
    h.act(a, 'hold:start', { x: inside, y: FLOOR_Y.upper });
    h.act(b, 'hold:start', { x: inside, y: FLOOR_Y.upper });
    for (let i = 0; i < 12 && h.room().s.sabotage; i++) {
      h.run(500, 100);
      h.act(i % 2 ? a : b, 'hold:end');
      h.run(100, 100);
      h.act(i % 2 ? a : b, 'hold:start', { x: inside, y: FLOOR_Y.upper });
    }
    expect(h.room().s.sabotage).toBeNull();
    expect(says(h, 'sabotage_cornerHuddle_success')).toBe(1);
  });

  it('a player who drops out is no longer needed; the rest finish it, and the dropout is not needed when back', async () => {
    const { h, keys } = await huddle();
    h.room().disconnect(keys[3]);
    expect(h.view(keys[0]).sabotage.huddle!.hold.need).toBe(3);
    for (const k of keys.slice(0, 3)) h.act(k, 'hold:start', { x: inside, y: FLOOR_Y.upper });
    h.run(holdNeedMs() + 300);
    expect(h.room().s.sabotage).toBeNull();
    expect(says(h, 'sabotage_cornerHuddle_success')).toBe(1);
  });

  it('a holder who drops out lets go at once', async () => {
    const { h, keys } = await huddle();
    for (const k of keys) h.act(k, 'hold:start', { x: inside, y: FLOOR_Y.upper });
    h.room().disconnect(keys[0]);
    expect(h.room().s.sabotage).toMatchObject({ hold: { holding: keys.slice(1) } });
    h.room().connect(keys[0]);
    // Back, but no longer needed: the other three still hold, so it fills.
    expect(h.view(keys[0]).sabotage.huddle!.hold).toMatchObject({ need: 3, filling: true });
  });

  it('fails into a meltdown in Zones 2 to 4 when the window runs out', async () => {
    const { h } = await huddle(3, () => 40);
    h.run(SABOTAGE.cornerHuddle.windowSec[3] * 1000 + 1000);
    expect(says(h, 'sabotage_cornerHuddle_fail')).toBe(1);
    expect(h.room().s.phase).toBe('ENDED');
    expect(h.room().s.ending).toBe('MELTDOWN_GAUGE');
    expect(h.room().s.sabotage).toBeNull();
  });

  it('a zone set to instability adds failInstability and play goes on', async () => {
    SABOTAGE.cornerHuddle.failMode = { ...failMode, 2: 'instability' };
    const { h } = await huddle(2, () => 40);
    const before = h.room().s.instability;
    h.run(SABOTAGE.cornerHuddle.windowSec[2] * 1000 + 1000);
    expect(h.room().s.phase).toBe('PLAYING');
    expect(h.room().s.instability - before).toBeGreaterThanOrEqual(SABOTAGE.cornerHuddle.failInstability);
    expect(h.room().s.instability - before).toBeLessThan(SABOTAGE.cornerHuddle.failInstability + 1);
  });

  it('a pause takes the corner away with no verdict; so does a restart', async () => {
    const { h, keys } = await huddle(3, () => 40);
    h.mgr.pause(true);
    expect(h.room().s.sabotage).toBeNull();
    expect(h.view(keys[0]).sabotage.huddle).toBeNull();
    expect(h.last('director:event')).toMatchObject({ type: 'corner_huddle', state: 'end', reason: 'cancelled' });
    h.mgr.pause(false);
    h.run(SABOTAGE.cornerHuddle.windowSec[3] * 1000 + 2000);
    expect(h.room().s.phase).toBe('PLAYING');
    expect(says(h, 'sabotage_cornerHuddle_fail')).toBe(0);

    const again = await huddle(3, () => 40);
    again.h.mgr.persist();
    const m2 = new RoomManager(again.h.db, again.h.clock, again.h.cfg);
    m2.init();
    const r2 = m2.byKey.get('team-1')!;
    expect(r2.s.sabotage).toBeNull();
    expect(r2.s.director!.active).toBeNull();
    for (let t = 0; t < 15_000; t += 1000) {
      again.h.clock.advance(1000);
      m2.tick();
    }
    expect(r2.s.phase).toBe('PLAYING');
  });

  it('hold inputs have their own limit per player and second', async () => {
    const { h, keys } = await huddle();
    const acks = Array.from({ length: SABOTAGE.hold.inputsPerSec + 2 }, (_, i) => h.act(keys[0], i % 2 ? 'hold:end' : 'hold:start', { x: inside, y: FLOOR_Y.upper }));
    expect(acks.slice(0, SABOTAGE.hold.inputsPerSec).every((a) => a.ok)).toBe(true);
    expect(acks.at(-1)).toMatchObject({ ok: false, error: 'rate_limited' });
    h.clock.advance(1000);
    expect(h.act(keys[0], 'hold:end')).toEqual({ ok: true });
  });
});

// ---------------------------------------------------------------- leaks

describe('world sabotages leak nothing', () => {
  const devAnswers = (teamKey: string, fx: Fixture): AnswersDev => ({
    teamKey,
    keys: fx.keys,
    answers: Object.fromEntries(
      Object.entries(fx.answers).flatMap(([slotId, steps]) =>
        VARIANTS.map((v) => [`${slotId}${v}`, Object.fromEntries(steps.map((a, i) => [`s${i + 1}`, a]))]),
      ),
    ),
  });
  const WORLD = ['huddle', 'detained', 'plates', 'fire'] as const;
  const FIELDS: Record<(typeof WORLD)[number], string[]> = {
    huddle: ['endsAt', 'hold', 'id', 'zone'],
    detained: ['endsAt', 'hold', 'id', 'username', 'x', 'y', 'zone'],
    plates: ['done', 'endsAt', 'id', 'plates', 'wrongs'],
    fire: ['burnAt', 'endsAt', 'floor', 'id'],
  };
  const HOLD = ['at', 'drainPerSec', 'filling', 'holdMs', 'holding', 'need', 'progressMs', 'required'];

  it.each([
    ['corner_huddle', 'huddle', 3],
    ['detained', 'detained', 3],
    ['plate_order', 'plates', 1],
    ['fire_floor', 'fire', 3],
  ] as const)('%s: the same public view for the whole team, nothing for other teams, no secrets', async (type, field, zone) => {
    const { h, keys } = await playing(zone, 2);
    await h.startGame([...ROLES], 1);
    for (const k of keys) stand(h, k, 184, 'upper');
    arm(h, type);
    h.run(1500);
    expect(h.room().s.sabotage).not.toBeNull();
    for (const k of keys) h.act(k, 'hold:start', { x: 184, y: FLOOR_Y.upper });
    h.run(1000);

    // One view for everyone: no per-player part (except the Plate Order reader's own `order`), only the documented fields, and no member keys.
    const views = keys.map((k) => h.view(k).sabotage);
    const shared = (v: (typeof views)[number]) => ({ ...v, order: null });
    for (const v of views) expect(shared(v)).toEqual(shared(views[0]));
    expect(views.filter((v) => v.order).length).toBe(type === 'plate_order' ? 1 : 0);
    const world = views[0][field] as Record<string, unknown>;
    expect(Object.keys(world).sort()).toEqual(FIELDS[field]);
    if ('hold' in world) expect(Object.keys(world.hold as object).sort()).toEqual(HOLD);
    for (const other of WORLD.filter((w) => w !== field)) expect(views[0][other]).toBeNull();
    expect(views[0].lock).toBeNull();
    expect(views[0].lie).toBeNull();

    h.run(60_000, 1000);
    expect(h.room().s.sabotage).toBeNull();

    const checker = new LeakChecker();
    h.fixtures.forEach((fx, i) => checker.addTeam(h.room(i).team.id, h.mgr.packs.get(`team-${i + 1}`)!, devAnswers(`team-${i + 1}`, fx)));
    for (const rec of h.sent) checker.checkRecord(rec);
    expect(checker.violations).toEqual([]);
    expect(checker.checked).toBeGreaterThan(50);

    // Team 2 never sees team 1's sabotage.
    const other = h.room(1).team.id;
    const theirs = h.sent.filter((r) => r.teamId === other && r.event === 'room:view');
    expect(theirs.length).toBeGreaterThan(0);
    for (const r of theirs) {
      for (const w of WORLD) expect(r.payload.sabotage[w]).toBeNull();
      expect(r.payload.sabotage.order).toBeNull();
    }
    expect(h.sent.filter((r) => r.teamId === other && r.event === 'director:event')).toEqual([]);
    // No session ids or seeds in anything sent.
    const all = JSON.stringify(h.sent);
    for (const i of [0, 1]) {
      for (const m of h.room(i).s.members) expect(all).not.toContain(m.sid);
      expect(all).not.toContain(String(h.room(i).team.seed));
    }
  });
});
