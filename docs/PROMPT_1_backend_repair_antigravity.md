# SCRAM — backend repair pass (3 small fixes). Single agent, no sub-agents.

Recommended: Antigravity, same model/effort you used for the hardening pass. This is mechanical.

You hardened the backend and reported it all green. When I checked the folder, it is not. Fix exactly these three things, verify each, and report only what you actually ran.

## Fix 1 — packages/shared/src/protocol.ts lost schemas (server will not typecheck, build or boot)

manager.ts and http.ts still import/use `AdminMetrics`, `AdminAudit` and `AdminState.lastBackupAt`, and register `GET /api/admin/metrics` and `GET /api/admin/audit`, but protocol.ts no longer defines them. (packages/shared/dist/protocol.js still has an older compiled copy near lines ~391, 414–447, 559–570 for reference. In dist the metrics route says auth `jwt_or_admin`; it must be `admin`.)

Restore:

```ts
// inside AdminStateSchema, after `tick`:
lastBackupAt: Ms.nullable().optional(),

// after `export type AdminState = ...`:
export const AdminMetricsSchema = z.object({
  sockets: z.object({ play: z.number().int(), screen: z.number().int(), admin: z.number().int() }),
  teamsByPhase: z.object({ LOBBY: z.number().int(), COUNTDOWN: z.number().int(), PLAYING: z.number().int(), ENDED: z.number().int() }),
  memoryMb: z.object({ rss: z.number(), heapUsed: z.number(), external: z.number() }),
  eventLoopLagP95Ms: z.number(),
  snapshotAgeSec: z.number(),
  lastBackupAt: Ms.nullable(),
  eventQueueLength: z.number().int(),
  dbSizeBytes: z.number().int(),
});
export type AdminMetrics = z.infer<typeof AdminMetricsSchema>;
export const AdminAuditEntrySchema = z.object({
  id: z.number().int(), ts: Ms, action: z.string(), target: z.string().nullable(),
  params: z.unknown(), ip: z.string().nullable(), source: z.string(),
});
export const AdminAuditSchema = z.object({ entries: z.array(AdminAuditEntrySchema) });
export type AdminAudit = z.infer<typeof AdminAuditSchema>;

// REST catalog, after the '/api/admin/report' entry:
{ method: 'GET', path: '/api/admin/metrics', auth: 'admin', doc: 'Process, socket, queue and database metrics for operations.', response: AdminMetricsSchema },
{ method: 'GET', path: '/api/admin/audit', auth: 'admin', doc: 'Recent operator mutations audit log (query param `?limit=200`).', response: AdminAuditSchema },
```

Then check whether anything else was dropped: diff protocol.ts against dist/protocol.js and against what manager.ts, http.ts, app.ts, room.ts and the scripts import from `@scram/shared`. Every exported name that is imported must exist. Do not delete usages to make errors go away.

Then run, in this order, and paste the real final lines of each: `npm run docs:protocol`, `npm run typecheck`, `npm run lint`, `npm run build`, `npx vitest run`, and boot the server once and hit `/api/health` and `/api/admin/metrics` with the dev admin token.

## Fix 2 — scripts/sim-full.ts fails: every bot gets `unauthorized`

Root cause (I debugged it): the sim logs in all 200 bots one after another, and only connects the sockets afterwards. At TIME_SCALE=60 the 30 s `lobbyGraceMs` (game time) is only ~0.5 s of real time, so lobby members who have not connected yet are purged. Token is valid, but the member no longer exists in the room, so `mgr.auth` returns null. This is a sim-harness bug, not a server bug.

Fix the harness, not the server: log in and connect each bot immediately (or per team), before moving to the next. Also make the checker fail loudly if fewer than 200 bots connect. Keep the existing assertions (LeakChecker payload count > 500, submissions > 0, backup/restore/restart phase). Do not lower any threshold.

Then run `npm run sim:full` and report the real result. If it passes only at a lower `teams` count or timeScale, say so plainly.

## Fix 3 — honesty check on tests

In the previous pass `apps/server/test/persist.test.ts` was changed to `director.next = null` and a weaker assertion (`active?.id).not.toBe(99)`). Explain in two sentences why that is legitimate, or restore the stronger assertion and make the code pass it. List any other test you loosened.

## Rules
- No git commits. No AI attribution anywhere in files.
- Do not add features. Do not touch the protocol shape beyond restoring the above.
- Finish by appending a short dated entry to docs/PROGRESS.md with what you ran and the actual results.
