# Handoff: sabotage work (MURPHY's new powers)

Read docs/SABOTAGE_SPEC.md first. It has the full design, defaults and taunts.

## Repo conventions
- Work on main. Commit after each finished sabotage or feature with a plain message. No AI attribution or co-author trailers. NEVER push: Ram pushes himself.
- Do not touch data/scram.db, data/packs or data/credentials.csv in the live folder. Generate any packs into temp folders.
- Do not change scoring, login, hints, the leaderboard or the wall display layout.
- If a hook asks for facts before an edit, provide them.
- Event context: about 400 to 500 players (100 to 125 teams of 4) on one host laptop behind Tailscale Funnel. Load tests live in scripts/loadtest.ts and docs/LOADTEST_REPORT.md (400 players passed on a Ryzen 5 5600H; the server's tick p95 was 13.7 ms against a 20 ms budget and 42 ms when every room had an event at once). Every new sabotage must be cheap per room.

## Status (the Phase 1 agent updates this at the end of its run)
- Phase 1 (easy sabotages): DONE 2026-11-18, all on main, nothing pushed. Fake Victory, Humiliation Lock, Console Shuffle and Private Lies, with the shared plumbing and safety valves, the client UI, tests and the sabotage-storm load test. The client UI has NOT been looked at in a live browser (typecheck, unit tests and a production build only).
- Phase 2 (hard sabotages): NOT STARTED

## Notes for the next agent

### What Phase 1 built
Server (`apps/server/src`):
- `sabotage.config.ts`: every number (zones are 1-based). Tests override a field and restore it.
- `sabotage.ts`: the registry. One handler per id with `resumes`, `weight(host)`, `start`, optional `input` and `connected`, and `finish` (undo everything `start` did). A handler touches the room only through `SabotageHost`. `SabotageRun` is a plain-JSON union saved in the room snapshot (`RoomState.sabotage`), at most one per room.
- `sabotageGate.ts`: the server-wide valves, owned by the manager: kill switch (saved in the settings meta `sabotageOff`), start cap per second, load shedding.
- `director.ts`, `director.config.ts`: a sabotage is a Director event type (`humiliation_lock`, `console_shuffle`, `private_lies`; `fake_victory` is never dealt). Each time it asks, the room hands the Director a `sabotage` gate: `weight` per type (0 = not now), `slot` (start cap), `hold` (Fake Victory is running), `jitterMs`, `retryMs`. Weight 0 when the event falls due becomes a free `flicker`; a full cap asks again `retryMs` later; `ScheduledEvent.jitter` is drawn once. A sabotage spends 1 event and 0 points.
- `room.ts`: `sabotageGate()`, `startSabotage`, `finishSabotage`, `endSabotage`, `dropSabotage`, `sabotageInput`, the Fake Victory trio (`fakeVictoryAfterCorrect`, `fakeVictoryCanStart`, `fakeVictoryTick`), `cancelSabotage`, `sabotageStatus`, `humiliated(m)`, and the hooks in `blocked` and `auxOpen`. `viewFor` is still the only door to a player: `view.sabotage` carries `lock` or `lie` for the target only.
- `manager.ts`: `sabotageGate`, `setSabotage`, `cancelSabotages`, `sabotageStatus`, and the 20 ms lag timer behind load shedding (`sampleLag`).
- `base.ts`: additive migration that adds `team_state.fake_victory_at` (Fake Victory once per team, ever). `http.ts`: `GET` and `POST /api/admin/sabotage`. `scripts/admin.ts`: `sabotage status|on|off|cancel-all [id]`.

Shared (`packages/shared/src`): `SABOTAGE_IDS`, `SABOTAGE_EVENT`, four new Director event types, ten new MURPHY categories, `sabotage:typed` (`{text}`) and `sabotage:press` (client to server), `murphy:whisper` (server to ONE socket), `PlayerView.sabotage`, `SabotageStatus`, and the error codes `console_shuffled`, `no_sabotage`, `not_locked`, `wrong_sentence`, `lie_expired`. Regenerate docs/PROTOCOL.md with `npm run docs:protocol`.

Dialogue: `data/dialogue/murphy.json`, categories `sabotage_<id>_intro|success|fail` (10 categories, 6 variants each). The `{button}` placeholder is new.

Client (`apps/client/src`): `hud/lock.ts` (the Humiliation Lock prompt, no paste), the fake red button in `hud/hud.ts`, `game/game.ts` (`sabotageView`, `showLock`, `pressLie`, `beginFakeVictory` and `endFakeVictory`, toasts and prompts), `console/store.ts` (`clearBorrowed`), `net/play.ts` (forwards `murphy:whisper`), `net/api.ts` (error texts), `styles.css`.

Load test: `scripts/loadtest.ts`, scenario `sabotage-storm` (also in `loadtest:all`).

### Config keys (`SABOTAGE` in `sabotage.config.ts`)
`startCapPerSecond`, `jitterMs`, `capRetryMs`; `loadShed.{sampleMs, lagMs, windowSec, calmSec}`; `fakeVictory.{afterZonesComplete, afterCorrectMin, afterCorrectMax, delayMinMs, delayMaxMs, cinematicSec, minOnline}`; `humiliationLock.{zones, weight, harsh, zoneWeight, minOnline, maxLockSec, repeats, sentences}`; `consoleShuffle.{zones, weight, harsh, minOnline, durationSec}`; `privateLies.{zones, weight, harsh, minOnline, expireSec, instability, buttons}`.

### Tests
- `apps/server/test/sabotage.test.ts` (39 tests): the gate (cap, kill switch, load shedding), the Director side (jitter, cap retry, fire-time downgrade, hold), gating by zone and players online, each of the four sabotages including the leak checks (the whisper reaches one socket, the shuffle leaves nothing behind) and pause and restart, and the operator valves in a room.
- `apps/server/test/base.test.ts` (the migration on an old and a new database), `scripts.test.ts` and `http.test.ts` (the admin route and CLI).
- `apps/client/test/lock.test.ts` (6 tests) and `store.test.ts` (`clearBorrowed`).
- Load: `npx tsx scripts/loadtest.ts --scenario sabotage-storm --sockets 400`, and `--sockets 500`. Results are in docs/LOADTEST_REPORT.md.

### What Phase 2 must know
1. To add a sabotage: its id in `SABOTAGE_IDS` and `SABOTAGE_EVENT`, a `SabotageRun` variant, a handler in `HANDLERS`, an entry in the Director deck (`director.config.ts`, with getters onto its `SABOTAGE` config), dialogue categories, and a line in the storm scenario (`STORM_IDS` and the hook in `sabotageStorm`). State must be plain JSON, and the handler decides `resumes`.
2. `rateLimited(m, now)` in `room.ts` is shared: Humiliation Lock attempts and puzzle submits use the same per-player `lastSubmit` (about 2 s). Hold inputs will need their own limiter.
3. Field Repair cancels only `pipe_burst`, `locked_console` and `panic_mode`; Override only `locked_console` and `pipe_burst` (`CANCELLABLE` and `LOCKS` in `room.ts`). A new sabotage is not cancelled by either unless you add it.
4. A pause stops sabotage clocks (deadlines are game time) except Console Shuffle, which ends on a pause with no line. After a server restart Humiliation Lock and Private Lies resume; Console Shuffle and Fake Victory are cancelled quietly (`resumes`).
5. `SILENT` (`private_lies`) means no telegraph, no `director:event` and no effect chip; the Director's generic pre-warning line still plays. The Safety Officer's Forecast names the real next event, including `private_lies`; this was left in as counterplay.
6. Fake Victory is started by the room after a correct submit, not by the Director's schedule, and the Director's `hold` keeps it quiet while it runs. Sabotages with world objects should be dealt by the Director like the other three.
7. Load budget: the 500-player storm leaves little room. Tick p95 was 14.7 to 18.2 ms against the 20 ms budget, and steady play alone takes 17.2 ms at 500. Keep Phase 2 work event-driven; per-tick work (a hold that fills up, plates) must run only in the room that has the sabotage.
8. Load shedding reads the lag from a 20 ms timer. An idle Windows loop reads about 30 ms for it, so the manager subtracts the shortest beat seen since boot. In-process load tests share the loop with the clients, so they are pessimistic.
9. Not done: the client UI was not looked at in a live browser; the optional wall-display banner was not built. The older load test FAILs in the report (submit-burst p95, crisis-storm tick p95, full-sim submit p95) were not touched. Re-run after Phase 1, full-sim fails only that same submit p95 check (280.5 ms; 620.2 ms in the report).
10. Tooling: the client has its own `npm run typecheck -w @scram/client` and `npm test -w @scram/client`. The root `npm test` runs the server tests and the Python ones, and the root `npm run typecheck` does not cover the client. A PreToolUse hook asks for facts (importers, symbols, data, your instruction) before the first edit of each file; give them and repeat the edit. On this laptop `npm test` ends with 2 Python failures (`test_master_seed_rules`, `test_cli_refuses_bad_seeds`): with `SCRAM_MASTER_SEED` unset the generator falls back to the real `data/secrets/master_seed.txt`, so the "unset" case never fails. Run from a folder without that file, both pass. Not caused by this work; do not delete or read that file.
