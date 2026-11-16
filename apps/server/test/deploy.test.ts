import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { io as connect, type Socket } from 'socket.io-client';
import { createApp } from '../src/app';
import { openDb } from '../src/base';
import { DEV_ADMIN_TOKEN, loadConfig, type Config } from '../src/config';
import { testConfig, tmpDir } from './helpers';

const PUBLIC = 'https://scram-host.tail1234.ts.net';
const SECRET = 'TOP-SECRET-MARKER';
const NO_CACHE = { 'cache-control': 'no-store, no-cache, must-revalidate', pragma: 'no-cache', expires: '0' };

// A fake checkout: the built client sits three levels below files that must never be served.
const dir = tmpDir();
const dist = path.join(dir, 'apps', 'client', 'dist');
fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });
fs.mkdirSync(path.join(dir, 'data', 'packs', 'team-1'), { recursive: true });
fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>SCRAM</title>');
fs.writeFileSync(path.join(dist, 'assets', 'app-abc123.js'), 'console.log(1)');
for (const f of ['.env', 'data/credentials.csv', 'data/scram.db', 'data/scram.db-wal', 'data/packs/team-1/pack.json', 'data/packs/team-1/answers.dev.json']) {
  fs.writeFileSync(path.join(dir, f), SECRET);
}

const apps: ReturnType<typeof createApp>[] = [];
const sockets: Socket[] = [];
async function start(over: Partial<Config>): Promise<string> {
  const app = createApp({ cfg: testConfig(dir, { clientDist: dist, ...over }), db: openDb(':memory:') });
  apps.push(app);
  return `http://127.0.0.1:${await app.listen(0)}`;
}

/** Plain http so dot segments and encoded slashes reach the server exactly as written. */
const raw = (base: string, p: string, headers: http.OutgoingHttpHeaders = {}) =>
  new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const u = new URL(base);
    http
      .get({ host: u.hostname, port: u.port, path: p, headers }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      })
      .on('error', reject);
  });

let proxied = '';
let direct = '';
beforeAll(async () => {
  proxied = await start({ publicUrl: PUBLIC, trustProxy: true, loginRateIpPerMin: 2, screenKey: 'screen-key', adminToken: DEV_ADMIN_TOKEN });
  direct = await start({ trustProxy: false, loginRateIpPerMin: 2 });
});
afterAll(async () => {
  for (const s of sockets) s.disconnect();
  for (const a of apps) await a.close();
});

describe('configuration', () => {
  const strong = { NODE_ENV: 'production', JWT_SECRET: 'a'.repeat(32), ADMIN_TOKEN: 'b'.repeat(32) };
  const example = 'replace_with_at_least_32_random_hex_characters_here';

  it('refuses a production start with missing, example or weak secrets and says which', () => {
    expect(() => loadConfig({}, { NODE_ENV: 'production' })).toThrow(/JWT_SECRET is missing[\s\S]*ADMIN_TOKEN is missing/);
    expect(() => loadConfig({}, { ...strong, JWT_SECRET: example })).toThrow(/JWT_SECRET still has the example value/);
    expect(() => loadConfig({}, { ...strong, ADMIN_TOKEN: example })).toThrow(/ADMIN_TOKEN still has the example value/);
    expect(() => loadConfig({}, { ...strong, ADMIN_TOKEN: 'dev-admin-token' })).toThrow(/ADMIN_TOKEN is missing/);
    expect(() => loadConfig({}, { ...strong, ADMIN_TOKEN: 'short' })).toThrow(/ADMIN_TOKEN is shorter than 16/);
    expect(loadConfig({}, strong).env).toBe('production');
  });

  it('reads PUBLIC_URL as an origin and trusts the proxy only when it is set', () => {
    expect(loadConfig({}, { PUBLIC_URL: `${PUBLIC}/some/path/` }).publicUrl).toBe(PUBLIC);
    expect(loadConfig({}, { PUBLIC_URL: PUBLIC }).trustProxy).toBe(true);
    expect(loadConfig({}, { PUBLIC_URL: PUBLIC, TRUST_PROXY: '0' }).trustProxy).toBe(false);
    expect(loadConfig({}, { TRUST_PROXY: '1' }).trustProxy).toBe(true);
    expect(loadConfig({}, {})).toMatchObject({ publicUrl: null, trustProxy: false });
    expect(() => loadConfig({}, { PUBLIC_URL: 'scram-host' })).toThrow(/PUBLIC_URL/);
    expect(() => loadConfig({}, { PUBLIC_URL: 'ftp://scram-host' })).toThrow(/PUBLIC_URL/);
  });
});

describe('no caching', () => {
  it('sends the no-cache headers on static files, the SPA routes and every /api response', async () => {
    const paths = ['/', '/index.html', '/assets/app-abc123.js', '/play', '/screen', '/admin', '/healthz', '/api/health', '/api/leaderboard', '/api/me', '/api/nope', '/api/admin/state'];
    for (const p of paths) expect((await raw(proxied, p)).headers, p).toMatchObject(NO_CACHE);
  });
});

describe('health and exposure', () => {
  it('answers /healthz without auth and with nothing but the flag', async () => {
    const r = await raw(proxied, '/healthz');
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)).toEqual({ ok: true });
  });

  it('serves only the built client: database, credentials, packs, answers and .env are not reachable', async () => {
    expect((await raw(proxied, '/assets/app-abc123.js')).body).toBe('console.log(1)'); // the static root really is dist
    const attempts = [
      '/.env', '/data/credentials.csv', '/data/scram.db', '/data/scram.db-wal', '/data/packs/team-1/pack.json', '/data/packs/team-1/answers.dev.json',
      '/../../../.env', '/assets/../../../../.env', '/..%2f..%2f..%2f.env', '/%2e%2e/%2e%2e/%2e%2e/.env', '/..%5c..%5c..%5c.env', '/api/../.env',
    ];
    for (const p of attempts) expect((await raw(proxied, p)).body, p).not.toContain(SECRET);
  });

  it('keeps admin routes and the /admin, /screen and /play sockets behind their tokens', async () => {
    expect((await raw(proxied, '/api/admin/state')).status).toBe(401);
    expect((await raw(proxied, '/api/admin/state', { authorization: 'Bearer wrong' })).status).toBe(401);
    const once = <T>(s: Socket, event: string) => new Promise<T>((resolve) => s.once(event, resolve));
    for (const transports of [['polling'], ['websocket']]) {
      const open = (ns: string, auth: object) => {
        const s = connect(`${proxied}/${ns}`, { auth, transports, reconnection: false });
        sockets.push(s);
        return s;
      };
      // Listeners go on before any await, or a fast rejection fires unseen.
      const denied = [open('admin', {}), open('admin', { token: 'nope' }), open('screen', {}), open('play', { token: 'nope' })].map((s) => once<Error>(s, 'connect_error'));
      for (const e of await Promise.all(denied)) expect(e.message, transports.join()).toBe('unauthorized');
      expect(await once(open('admin', { token: DEV_ADMIN_TOKEN }), 'admin:state')).toBeTruthy();
      expect(await once(open('screen', { key: 'screen-key' }), 'grid:snapshot')).toBeTruthy();
    }
  });
});

describe('behind the proxy', () => {
  const tryLogin = async (base: string, forwardedFor: string, n: number) =>
    (
      await fetch(`${base}/api/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': forwardedFor },
        body: JSON.stringify({ email: `nobody${n}@x.io`, password: 'pw', username: 'nobody' }),
      })
    ).status;

  it('rate-limits each forwarded client on its own, and ignores a spoofed first hop', async () => {
    expect([await tryLogin(proxied, '203.0.113.1', 1), await tryLogin(proxied, '203.0.113.1', 2), await tryLogin(proxied, '203.0.113.1', 3)]).toEqual([401, 401, 429]);
    expect(await tryLogin(proxied, '203.0.113.2', 4)).toBe(401); // a different player is not throttled
    expect(await tryLogin(proxied, '198.51.100.7, 203.0.113.1', 5)).toBe(429); // the proxy appends the real client last
  });

  it('without proxy trust, X-Forwarded-For is ignored so a direct client cannot dodge the limit', async () => {
    // express-rate-limit prints a stack trace to warn about exactly this setup; the test provokes it on purpose.
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect([await tryLogin(direct, '203.0.113.1', 1), await tryLogin(direct, '203.0.113.2', 2), await tryLogin(direct, '203.0.113.3', 3)]).toEqual([401, 401, 429]);
    } finally {
      quiet.mockRestore();
    }
  });

  it('allows the public origin on Socket.IO and offers both transports', async () => {
    const poll = '/socket.io/?EIO=4&transport=polling';
    const ok = await raw(proxied, poll, { origin: PUBLIC });
    expect(ok.status).toBe(200);
    expect(ok.headers['access-control-allow-origin']).toBe(PUBLIC);
    expect(ok.body).toContain('"upgrades":["websocket"]');
    expect((await raw(proxied, poll, { origin: 'https://evil.example' })).headers['access-control-allow-origin']).toBeUndefined();
  });
});
