import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { io as connect, type Socket } from 'socket.io-client';
import { PackSchema, PLAY_C2S, PROTOCOL_VERSION, REST } from '@scram/shared';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { createApp } from '../src/app';
import { openDb } from '../src/base';
import { DEV_ADMIN_TOKEN, loadConfig } from '../src/config';
import { countLines, loadDialogue } from '../src/dialogue';
import { importTeams } from '../src/teams';
import { teamsCsv, testConfig, tmpDir, writePack } from './helpers';

const dir = tmpDir();
const cfg = testConfig(dir, { screenKey: 'screen-key-for-tests' });
const db = openDb(':memory:');
importTeams(db, teamsCsv(2), { rounds: 4, credentialsFile: null });
writePack(cfg.packsDir, 'team-1');
writePack(cfg.packsDir, 'team-2');
const app = createApp({ cfg, db });
let base = '';
const sockets: Socket[] = [];

const call = async (method: string, url: string, opts: { token?: string; body?: unknown; raw?: string } = {}) => {
  const res = await fetch(base + url, {
    method,
    headers: { ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}), 'Content-Type': 'application/json' },
    body: method === 'GET' ? undefined : (opts.raw ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body))),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, text, headers: res.headers };
};
const admin = (method: string, url: string, body?: unknown) => call(method, url, { token: DEV_ADMIN_TOKEN, body });
const login = async (team: number, username: string): Promise<string> =>
  (await call('POST', '/api/login', { body: { email: `lead${team}@x.io`, password: `pw-${team}`, username } })).json.token;
const play = (token: string): Socket => {
  const s = connect(`${base}/play`, { auth: { token }, transports: ['websocket'], reconnection: false });
  sockets.push(s);
  return s;
};
const once = <T = any>(s: Socket, event: string): Promise<T> => new Promise((resolve) => s.once(event, resolve));
const emit = (s: Socket, event: string, data: unknown = {}): Promise<any> => new Promise((resolve) => s.emit(event, data, resolve));

beforeAll(async () => {
  base = `http://127.0.0.1:${await app.listen(0)}`;
});
afterAll(async () => {
  for (const s of sockets) s.disconnect();
  await app.close();
});

describe('REST surface', () => {
  it('serves health, join-info and the leaderboard with security headers', async () => {
    const h = await call('GET', '/api/health');
    expect(h.json).toMatchObject({ ok: true, rooms: 2 });
    expect(h.headers.get('x-content-type-options')).toBe('nosniff');
    expect(h.headers.get('x-frame-options')).toBe('DENY');
    expect(h.headers.get('content-security-policy')).toContain("default-src 'self'");
    expect(h.headers.get('x-powered-by')).toBeNull();
    expect(h.headers.get('access-control-allow-origin')).toBeNull();
    expect((await call('GET', '/api/join-info')).json.urls).toBeInstanceOf(Array);
    expect((await call('GET', '/api/leaderboard')).json.rows).toHaveLength(2);
    expect((await call('GET', '/api/nope')).status).toBe(404);
  });

  it('validates request bodies and caps their size', async () => {
    const bad = await call('POST', '/api/login', { body: { email: 'lead1@x.io', password: 'pw-1', username: 'x' } });
    expect(bad).toMatchObject({ status: 400, json: { error: 'bad_request' } });
    expect((await call('POST', '/api/login', { body: { email: 'lead1@x.io', password: 'pw-1', username: 'bad<name>' } })).status).toBe(400);
    expect((await call('POST', '/api/login', { raw: '{not json' })).status).toBe(400);
    expect((await call('POST', '/api/login', { raw: JSON.stringify({ pad: 'x'.repeat(120000) }) })).status).toBe(413);
    expect((await call('POST', '/api/login', { body: { email: 'lead1@x.io', password: 'nope', username: 'Asha' } })).status).toBe(401);
  });

  it('authenticates players with the session token', async () => {
    const token = await login(1, 'Asha');
    expect((await call('GET', '/api/me', { token })).json).toEqual({ teamKey: 'team-1', teamName: 'Team 1', username: 'Asha', role: null, phase: 'LOBBY' });
    expect((await call('GET', '/api/me')).status).toBe(401);
    expect((await call('GET', '/api/me', { token: `${token}x` })).status).toBe(401);
    expect((await call('GET', '/api/me', { token: DEV_ADMIN_TOKEN })).status).toBe(401);
  });

  it('guards every admin route with the admin token', async () => {
    const player = await login(1, 'Asha');
    for (const r of REST.filter((x) => x.auth === 'admin')) {
      const url = r.path.replace(':teamKey', 'team-1');
      expect((await call(r.method, url, { body: {} })).status, r.path).toBe(401);
      expect((await call(r.method, url, { token: player, body: {} })).status, r.path).toBe(401);
      expect((await call(r.method, url, { token: 'wrong-token', body: {} })).status, r.path).toBe(401);
    }
    expect((await admin('GET', '/api/admin/state')).json.teams).toHaveLength(2);
    expect((await admin('POST', '/api/admin/gate', { open: 'yes' })).status).toBe(400);
    expect((await admin('PUT', '/api/admin/settings', { timerMinutes: -5 })).status).toBe(400);
    expect((await admin('PUT', '/api/admin/settings', { nope: 1 })).status).toBe(400);
    expect((await admin('PUT', '/api/admin/settings', { timerMinutes: 90, abilities: { forecast: { uses: 9 } } })).json).toMatchObject({
      timerMinutes: 90, abilities: { forecast: { uses: 9, cooldownSeconds: 180 } },
    });
    expect((await admin('POST', '/api/admin/director', { enabled: false, intensity: 2 })).json).toEqual({ ok: true });
    expect((await admin('GET', '/api/admin/settings')).json).toMatchObject({ directorEnabled: false, directorIntensity: 2 });
    expect((await admin('GET', '/api/admin/sabotage')).json).toMatchObject({
      enabled: { fakeVictory: true, humiliationLock: true, consoleShuffle: true, privateLies: true }, shedding: expect.any(Boolean), running: [],
    });
    expect((await admin('POST', '/api/admin/sabotage', { action: 'maybe' })).status).toBe(400);
    expect((await admin('POST', '/api/admin/sabotage', { action: 'off', id: 'nope' })).status).toBe(400);
    expect((await admin('POST', '/api/admin/sabotage', { action: 'off', id: 'privateLies' })).json).toEqual({ ok: true, cancelled: 0 });
    expect((await admin('GET', '/api/admin/sabotage')).json.enabled).toMatchObject({ privateLies: false, consoleShuffle: true });
    expect((await admin('POST', '/api/admin/sabotage', { action: 'on' })).json).toEqual({ ok: true, cancelled: 0 });
    expect((await admin('GET', '/api/admin/sabotage')).json.enabled.privateLies).toBe(true);
    expect((await admin('POST', '/api/admin/sabotage', { action: 'cancel-all', id: 'consoleShuffle' })).json).toEqual({ ok: true, cancelled: 0 });
    expect((await admin('POST', '/api/admin/teams/nope/reset')).status).toBe(404);
    expect((await admin('POST', '/api/admin/teams/nope/hints', { add: 1 })).status).toBe(404);
    expect((await admin('POST', '/api/admin/teams/team-2/hints', { add: 0 })).status).toBe(400);
    expect((await admin('POST', '/api/admin/teams/team-2/hints', { add: 2 })).json).toEqual({ ok: true, hintsUsed: 0, hintsLimit: cfg.hintsPerTeam + 2 });
    expect((await admin('POST', '/api/admin/teams/nope/closed', { closed: true })).status).toBe(404);
    expect((await admin('POST', '/api/admin/teams/team-2/closed', { closed: 'yes' })).status).toBe(400);
    expect((await admin('POST', '/api/admin/teams/team-2/closed', { closed: true })).json).toEqual({ ok: true });
    expect((await admin('GET', '/api/admin/state')).json.teams.find((t: any) => t.teamKey === 'team-2')).toMatchObject({ closed: true });
    expect((await admin('POST', '/api/admin/teams/team-2/closed', { closed: false })).json).toEqual({ ok: true });
    expect((await admin('POST', '/api/admin/dialogue/reload')).json).toMatchObject({ ok: true, lines: countLines(loadDialogue(cfg.dialogueFile)) });
    const imported = await admin('POST', '/api/admin/import-teams', { csv: 'team_name,leader_email\nTeam 3,lead3@x.io\nTeam 1,lead1@x.io\n,bad' });
    expect(imported.json).toMatchObject({ created: 1, unchanged: 1, errors: [{ row: 4 }] });
    expect((await admin('GET', '/api/admin/state')).json.teams.find((t: any) => t.teamKey === 'team-3')).toMatchObject({ hasPack: false, phase: 'LOBBY' });
    expect((await admin('POST', '/api/admin/teams/team-3/force-start')).json).toEqual({ error: 'no_pack' });
    const backup = await admin('POST', '/api/admin/backup');
    expect(fs.existsSync(backup.json.file)).toBe(true);
    expect((await call('GET', '/api/admin/report?format=csv', { token: DEV_ADMIN_TOKEN })).text.split('\n')[0]).toContain('rank,teamKey');
  });

  it('refuses weak production settings', () => {
    expect(() => loadConfig({ env: 'production' }, {})).toThrow(/JWT_SECRET/);
    const strong = { env: 'production', jwtSecret: 'a'.repeat(32), adminToken: 'b'.repeat(32) };
    expect(() => loadConfig({ ...strong, timeScale: 60 }, {})).toThrow(/TIME_SCALE/);
    expect(loadConfig(strong, {}).timeScale).toBe(1);
  });

  it('publishes a pack JSON Schema that matches the zod schema', () => {
    const file = path.join(process.cwd(), 'tools', 'generator', 'scram_gen', 'pack.schema.json');
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(JSON.parse(JSON.stringify(zodToJsonSchema(PackSchema as never, { name: 'Pack', $refStrategy: 'none' }))));
  });
});

describe('sockets, files and the Black Box over the wire', () => {
  let engineer = '';
  let hacker = '';
  let other = '';

  it('rejects sockets without a valid token and kicks the old socket on takeover', async () => {
    const anon = connect(`${base}/play`, { auth: { token: 'nope' }, transports: ['websocket'], reconnection: false });
    sockets.push(anon);
    expect((await once<Error>(anon, 'connect_error')).message).toBe('unauthorized');

    const first = play(await login(1, 'Eve'));
    expect(await once(first, 'session:ready')).toMatchObject({ username: 'Eve', teamKey: 'team-1', protocolVersion: PROTOCOL_VERSION });
    const kicked = once(first, 'kicked');
    const second = play(await login(1, 'eve'));
    expect(await kicked).toEqual({ reason: 'logged_in_elsewhere' });
    await once(second, 'room:view');
    expect((await emit(second, 'ping')).serverNow).toBeGreaterThan(0);
    expect(await emit(second, 'lobby:claimRole', { role: 'WIZARD' })).toEqual({ ok: false, error: 'bad_payload' });
    expect(await emit(second, 'puzzle:submit', { puzzleId: 'z3p1', answer: 'x'.repeat(600) })).toEqual({ ok: false, error: 'bad_payload' });
    await admin('POST', '/api/admin/teams/team-1/kick', { username: 'Eve' });
    expect((await admin('GET', '/api/admin/state')).json.teams[0].members.map((m: any) => m.username)).toEqual(['Asha']);
  });

  it('rate-limits events per socket', async () => {
    const s = play(await login(2, 'Spammer'));
    await once(s, 'room:view');
    const acks = await Promise.all(Array.from({ length: 40 }, () => emit(s, 'ping')));
    expect(acks.filter((a) => a.error === 'rate_limited').length).toBe(10);
    await admin('POST', '/api/admin/teams/team-2/kick', { username: 'Spammer' });
  });

  it('streams the screen and admin namespaces to authorised clients only', async () => {
    const noKey = connect(`${base}/screen`, { transports: ['websocket'], reconnection: false });
    const screen = connect(`${base}/screen`, { auth: { key: 'screen-key-for-tests' }, transports: ['websocket'], reconnection: false });
    const noAdmin = connect(`${base}/admin`, { auth: { token: 'nope' }, transports: ['websocket'], reconnection: false });
    const adm = connect(`${base}/admin`, { auth: { token: DEV_ADMIN_TOKEN }, transports: ['websocket'], reconnection: false });
    sockets.push(noKey, screen, noAdmin, adm);
    const waits = [once<Error>(noKey, 'connect_error'), once<Error>(noAdmin, 'connect_error'), once(screen, 'grid:snapshot'), once(adm, 'admin:state')] as const;
    expect((await waits[0]).message).toBe('unauthorized');
    expect((await waits[1]).message).toBe('unauthorized');
    expect((await waits[2]).teams).toHaveLength(3);
    expect((await waits[3]).settings.timerMinutes).toBe(90);
    expect((await once(screen, 'leaderboard')).rows).toHaveLength(3); // pushed by the scheduler
  });

  it('serves puzzle files only to the right console of an unlocked puzzle, and never follows path tricks', async () => {
    engineer = await login(1, 'Asha');
    hacker = await login(1, 'Ravi');
    other = await login(2, 'Mallory');
    const [se, sh] = [play(engineer), play(hacker)];
    await Promise.all([once(se, 'room:view'), once(sh, 'room:view')]);
    await emit(se, 'lobby:claimRole', { role: 'ENGINEER' });
    await emit(sh, 'lobby:claimRole', { role: 'HACKER' });
    expect((await call('GET', '/api/files/z3p1normal/data.csv', { token: hacker })).status).toBe(404); // not started
    const viewed = once(sh, 'room:view');
    expect((await admin('POST', '/api/admin/teams/team-1/force-start')).json).toEqual({ ok: true });
    await viewed;

    const ok = await call('GET', '/api/files/z3p1normal/data.csv', { token: hacker });
    expect(ok.status).toBe(200);
    expect(ok.text).toBe('t,value\n0,team-1\n');
    expect(ok.headers.get('content-disposition')).toContain('data.csv');
    expect(ok.headers.get('cache-control')).toBe('no-store, no-cache, must-revalidate');
    const denied = [
      call('GET', '/api/files/z3p1normal/data.csv'),
      call('GET', '/api/files/z3p1normal/data.csv', { token: engineer }),
      call('GET', '/api/files/z3p1normal/data.csv', { token: other }),
      call('GET', '/api/files/z3p1easy/data.csv', { token: hacker }),
      call('GET', '/api/files/z1p1normal/data.csv', { token: hacker }),
      call('GET', '/api/files/z3p1normal/pack.json', { token: hacker }),
      call('GET', '/api/files/z3p1normal/..%2F..%2Fpack.json', { token: hacker }),
      call('GET', '/api/files/z3p1normal/%2e%2e%2f%2e%2e%2fpack.json', { token: hacker }),
      call('GET', '/api/files/z3p1normal/..%5C..%5Cpack.json', { token: hacker }),
      call('GET', '/api/files/..%2F..%2Fteam-2/pack.json', { token: hacker }),
      call('GET', '/api/files/z3p1normal/files%2F..%2F..%2Fpack.json', { token: hacker }),
      call('GET', '/api/files/z3p1normal/../../pack.json', { token: hacker }),
    ];
    for (const r of await Promise.all(denied)) {
      expect([401, 404]).toContain(r.status);
      expect(r.text).not.toContain('schemaVersion');
    }
  });

  it('plays over real sockets: results go to the submitter, views are versioned', async () => {
    const s = play(await login(1, 'Asha'));
    const first = await once(s, 'room:view');
    expect(first.phase).toBe('PLAYING');
    const result = once(s, 'puzzle:result');
    const next = once(s, 'room:view');
    expect(await emit(s, 'puzzle:submit', { puzzleId: 'z3p1', answer: 'alpha, beta' })).toEqual({ ok: true });
    expect(await result).toMatchObject({ puzzleId: 'z3p1', ok: true, penalty: 0 });
    expect((await next).rev).toBeGreaterThan(first.rev);
    for (const event of Object.keys(PLAY_C2S)) expect(typeof (await emit(s, event, { junk: true })).ok, event).toBe('boolean');
  });

  it('exposes the Black Box only after the end, to the team itself or admin', async () => {
    expect((await call('GET', '/api/blackbox/team-1', { token: engineer })).status).toBe(401); // token rotated by the later login
    const mine = await login(1, 'Ravi');
    expect((await call('GET', '/api/blackbox/team-1', { token: mine })).status).toBe(409);
    expect((await admin('POST', '/api/admin/teams/team-1/force-end')).json).toEqual({ ok: true });
    expect((await call('GET', '/api/blackbox/team-1', { token: mine })).json).toMatchObject({ teamKey: 'team-1', ending: 'ADMIN_ABORT', concepts: [{ puzzleId: 'z3p1' }] });
    expect((await call('GET', '/api/blackbox/team-1', { token: other })).status).toBe(403);
    expect((await call('GET', '/api/blackbox/team-1')).status).toBe(401);
    expect((await admin('GET', '/api/blackbox/team-1')).status).toBe(200);
    expect((await admin('GET', '/api/blackbox/nope')).status).toBe(404);
  });
});
