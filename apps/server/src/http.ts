import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { REST, type Ack, type RestDef } from '@scram/shared';
import { log } from './base';
import type { Config } from './config';
import type { RoomManager } from './manager';
import type { Room, MemberState } from './room';
import { safeEqual } from './teams';

/** Test/sim hook that sees every outbound payload (leak checks). */
export type Tap = (rec: { channel: 'play' | 'screen' | 'admin' | 'rest'; teamId?: number; to?: string | null; event: string; payload: unknown; console?: string | null }) => void;

type Authed = { room: Room; member: MemberState } | null;

const bearer = (req: Request): string | null => {
  const h = req.headers.authorization;
  return h && h.startsWith('Bearer ') ? h.slice(7) : null;
};

export function lanUrls(port: number): string[] {
  const urls: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) urls.push(`http://${a.address}:${port}`);
  }
  return urls;
}

export function buildHttp(
  mgr: RoomManager,
  cfg: Config,
  getPort: () => number,
  tap?: Tap,
  getSockets?: () => { play: number; screen: number; admin: number },
): express.Express {
  const app = express();
  if (cfg.trustProxy) {
    // Only a proxy on this machine (Tailscale Funnel, Caddy) may set X-Forwarded-For. `true` would let any LAN client
    // spoof its IP and walk around the per-IP rate limits.
    app.set('trust proxy', 'loopback');
  }
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; connect-src 'self' ws: wss:; frame-ancestors 'none'",
    );
    if (cfg.corsOrigin) {
      res.setHeader('Access-Control-Allow-Origin', cfg.corsOrigin);
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
      if (req.method === 'OPTIONS') return void res.sendStatus(204);
    }
    next();
  });
  app.use(express.json({ limit: '100kb' }));

  const limiter = (limit: number, keyGenerator?: (req: Request) => string) =>
    rateLimit({ windowMs: 60000, limit, standardHeaders: true, legacyHeaders: false, message: { error: 'rate_limited' }, ...(keyGenerator ? { keyGenerator } : {}) });
  const loginLimits = [
    limiter(cfg.loginRateIpPerMin),
    limiter(cfg.loginRateEmailPerMin, (req) => `email:${String(req.body?.email ?? '').trim().toLowerCase()}`),
  ];
  const adminLimit = limiter(cfg.adminRatePerMin);
  const isAdmin = (req: Request): boolean => {
    const t = bearer(req);
    return t !== null && safeEqual(t, cfg.adminToken);
  };

  // Every route is declared in the shared REST catalog, so the generated PROTOCOL.md cannot drift from the server.
  const registered = new Set<RestDef>();
  type Handler = (ctx: { req: Request; res: Response; body: any; auth: Authed; admin: boolean }) => unknown;
  const route = (method: RestDef['method'], routePath: string, handler: Handler, ...pre: RequestHandler[]): void => {
    const def = REST.find((r) => r.method === method && r.path === routePath);
    if (!def) throw new Error(`route ${method} ${routePath} is not in the REST catalog`);
    registered.add(def);
    const run: RequestHandler = async (req, res, next) => {
      try {
        const admin = (def.auth === 'admin' || def.auth === 'jwt_or_admin') && isAdmin(req);
        const auth = def.auth === 'jwt' || (def.auth === 'jwt_or_admin' && !admin) ? mgr.auth(bearer(req)) : null;
        if ((def.auth === 'admin' && !admin) || (def.auth === 'jwt' && !auth) || (def.auth === 'jwt_or_admin' && !admin && !auth)) {
          return void res.status(401).json({ error: 'unauthorized' });
        }
        let body: unknown;
        if (def.body) {
          const parsed = def.body.safeParse(req.body ?? {});
          if (!parsed.success) return void res.status(400).json({ error: 'bad_request', issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) });
          body = parsed.data;
        }
        const out = await handler({ req, res, body, auth, admin });
        if (out !== undefined && !res.headersSent) {
          tap?.({ channel: 'rest', event: `${method} ${routePath}`, payload: out, teamId: auth?.room.team.id, to: auth?.member.key });
          res.json(out);
        }
      } catch (e) {
        next(e);
      }
    };
    const m = method.toLowerCase() as 'get' | 'post' | 'put';
    app[m](routePath, ...(def.auth === 'admin' ? [adminLimit] : []), ...pre, run);
  };
  const ack = (res: Response, r: Ack): unknown => (r.ok ? { ok: true } : void res.status(r.error === 'unknown_team' ? 404 : 409).json({ error: r.error }));

  route('POST', '/api/login', async ({ res, body }) => {
    const r = await mgr.login(body.email, body.password, body.username);
    if (!r.ok) return void res.status(r.status).json({ error: r.error });
    return { token: r.token, teamKey: r.teamKey, teamName: r.teamName, username: r.username };
  }, ...loginLimits);

  route('GET', '/api/me', ({ auth }) => ({
    teamKey: auth!.room.team.key, teamName: auth!.room.team.name, username: auth!.member.username, role: auth!.member.role, phase: auth!.room.s.phase,
  }));

  route('GET', '/api/files/:instanceId/:name', ({ req, res, auth }) => {
    const f = auth!.room.fileFor(auth!.member.key, req.params.instanceId, req.params.name);
    if (!f || !fs.existsSync(f.file)) return void res.status(404).json({ error: 'not_found' });
    res.setHeader('Content-Type', f.mime);
    res.setHeader('Content-Disposition', `attachment; filename="${f.name}"`);
    fs.createReadStream(f.file).pipe(res);
  });

  route('GET', '/api/leaderboard', () => mgr.leaderboard());

  route('GET', '/api/blackbox/:teamKey', ({ req, res, auth, admin }) => {
    const room = mgr.byKey.get(req.params.teamKey);
    if (!room || (!admin && auth!.room !== room)) return void res.status(admin ? 404 : 403).json({ error: admin ? 'unknown_team' : 'forbidden' });
    if (room.s.phase !== 'ENDED') return void res.status(409).json({ error: 'game_not_ended' });
    return mgr.blackbox(room, admin);
  });

  route('GET', '/api/join-info', () => ({ port: getPort(), urls: lanUrls(getPort()) }));
  route('GET', '/api/health', () => mgr.health());

  route('GET', '/api/admin/state', () => mgr.adminState());
  route('POST', '/api/admin/gate', ({ req, body }) => {
    mgr.patchSettings({ lobbyOpen: body.open });
    mgr.logAdminAudit('gate', null, body, req.ip, 'rest');
    return { ok: true };
  });
  route('POST', '/api/admin/pause', ({ req, res, body }) => {
    mgr.logAdminAudit('pause', body.team ?? 'all', body, req.ip, 'rest');
    return ack(res, mgr.pause(body.paused, body.team));
  });
  route('POST', '/api/admin/teams/:teamKey/time', ({ req, res, body }) => {
    mgr.logAdminAudit('time', req.params.teamKey, body, req.ip, 'rest');
    return ack(res, mgr.teamOp(req.params.teamKey, (r) => r.addTime(body.minutes)));
  });
  route('POST', '/api/admin/teams/:teamKey/force-start', ({ req, res }) => {
    mgr.logAdminAudit('force-start', req.params.teamKey, null, req.ip, 'rest');
    return ack(res, mgr.teamOp(req.params.teamKey, (r) => r.forceStart()));
  });
  route('POST', '/api/admin/teams/:teamKey/reset', ({ req, res }) => {
    mgr.logAdminAudit('reset', req.params.teamKey, null, req.ip, 'rest');
    return ack(res, mgr.teamOp(req.params.teamKey, (r) => r.reset()));
  });
  route('POST', '/api/admin/teams/:teamKey/force-end', ({ req, res }) => {
    mgr.logAdminAudit('force-end', req.params.teamKey, null, req.ip, 'rest');
    return ack(res, mgr.teamOp(req.params.teamKey, (r) => r.forceEnd()));
  });
  route('POST', '/api/admin/teams/:teamKey/kick', ({ req, res, body }) => {
    mgr.logAdminAudit('kick', req.params.teamKey, body, req.ip, 'rest');
    return ack(
      res,
      mgr.teamOp(req.params.teamKey, (r) =>
        r.removeMember(String(body.username).toLowerCase(), 'kicked_by_admin') ? { ok: true } : { ok: false, error: 'unknown_player' },
      ),
    );
  });
  route('POST', '/api/admin/teams/:teamKey/closed', ({ req, res, body }) => {
    mgr.logAdminAudit('closed', req.params.teamKey, body, req.ip, 'rest');
    return ack(res, mgr.teamOp(req.params.teamKey, (r) => r.setClosed(body.closed)));
  });
  route('POST', '/api/admin/teams/:teamKey/hints', ({ req, res, body }) => {
    mgr.logAdminAudit('hints', req.params.teamKey, body, req.ip, 'rest');
    const r = mgr.addHints(req.params.teamKey, body.add);
    return r.ok ? r : ack(res, r);
  });
  route('POST', '/api/admin/director', ({ req, body }) => {
    mgr.patchSettings({
      ...(body.enabled !== undefined ? { directorEnabled: body.enabled } : {}),
      ...(body.intensity !== undefined ? { directorIntensity: body.intensity } : {}),
    });
    mgr.logAdminAudit('director', null, body, req.ip, 'rest');
    return { ok: true };
  });
  route('GET', '/api/admin/sabotage', () => mgr.sabotageStatus());
  route('POST', '/api/admin/sabotage', ({ req, body }) => {
    const cancelled = body.action === 'cancel-all' ? mgr.cancelSabotages(body.id) : 0;
    if (body.action !== 'cancel-all') mgr.setSabotage(body.action === 'on', body.id);
    mgr.logAdminAudit('sabotage', body.id ?? null, { ...body, cancelled }, req.ip, 'rest');
    return { ok: true, cancelled };
  });
  route('POST', '/api/admin/announce', ({ req, body }) => {
    mgr.announce(body.message);
    mgr.logAdminAudit('announce', null, body, req.ip, 'rest');
    return { ok: true };
  });
  route('GET', '/api/admin/settings', () => mgr.settings);
  route('PUT', '/api/admin/settings', ({ req, body }) => {
    const updated = mgr.patchSettings(body);
    mgr.logAdminAudit('settings', null, body, req.ip, 'rest');
    return updated;
  });
  route('POST', '/api/admin/import-teams', ({ req, body }) => {
    const outcome = mgr.importCsv(body.csv, body.reset);
    mgr.logAdminAudit('import-teams', null, { reset: body.reset, created: outcome.created, updated: outcome.updated }, req.ip, 'rest');
    return outcome;
  });
  route('POST', '/api/admin/dialogue/reload', ({ req, res }) => {
    try {
      const lines = mgr.reloadDialogue();
      mgr.logAdminAudit('dialogue/reload', null, { lines }, req.ip, 'rest');
      return { ok: true, lines };
    } catch (e) {
      return void res.status(400).json({ error: 'invalid_dialogue', detail: String(e).slice(0, 500) });
    }
  });
  route('POST', '/api/admin/backup', ({ req }) => {
    const file = mgr.backup();
    mgr.logAdminAudit('backup', null, { file }, req.ip, 'rest');
    return { ok: true, file };
  });
  route('GET', '/api/admin/report', ({ req, res }) => {
    if (req.query.format !== 'csv') return { teams: mgr.report() };
    res.type('text/csv').send(mgr.reportCsv());
  });
  route('GET', '/api/admin/metrics', () => {
    const sockets = getSockets ? getSockets() : { play: 0, screen: 0, admin: 0 };
    return mgr.metrics(sockets);
  });
  route('GET', '/api/admin/audit', ({ req }) => {
    const limit = Number(req.query.limit) || 200;
    return mgr.getAdminAudit(limit);
  });

  const missing = REST.filter((r) => !registered.has(r));
  if (missing.length) throw new Error(`REST catalog routes without a handler: ${missing.map((r) => r.path).join(', ')}`);

  // Liveness probe for the proxy and the start script: no auth, nothing but the flag.
  app.get('/healthz', (_req, res) => void res.json({ ok: true }));

  app.use('/api', (_req, res) => void res.status(404).json({ error: 'not_found' }));
  if (fs.existsSync(cfg.clientDist)) {
    // Only the built client is served. Every other path (.env, data/, the database) falls through to index.html.
    app.use(express.static(cfg.clientDist));
    app.get('*', (_req, res) => void res.sendFile(path.join(cfg.clientDist, 'index.html')));
  }
  app.use((e: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status = (e as { status?: number }).status;
    if (status === 400 || status === 413) return void res.status(status).json({ error: status === 413 ? 'payload_too_large' : 'bad_json' });
    log.error('request failed', { error: e instanceof Error ? (e.stack ?? e.message) : String(e) });
    res.status(500).json({ error: 'internal' });
  });
  return app;
}
