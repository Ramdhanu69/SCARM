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
- Phase 2 (hard sabotages): DONE 2026-11-19, all on main, nothing pushed. The hold mechanic, Corner Huddle, Detained, Plate Order and Fire Floor, with server-checked positions, the client UI, tests, the leak test and sabotage-storm with all eight at 400 and 500 players. The client UI has NOT been looked at in a live browser either (typecheck, unit tests, a physics test of the walk times and a production build only).

- Plate Order reader change: DONE 2026-11-19, on main, nothing pushed, nothing run (the owner runs the tests, typecheck and load tests). The required sequence now goes to ONE random online player (the reader), not the team. See "Plate Order reader" below.

### Plate Order reader (after Phase 2)
- `sabotageWorld.ts`: `PlateOrderRun.reader` (a member key) is drawn in `start` with the Director's RNG, a new draw every run. `view` no longer returns `sequence`; `disconnected` hands `reader` to a random other online player when the reader drops out, and keeps it if nobody is online.
- `room.ts` `viewFor`: `sabotage.order` is the sequence for the reader's own view and `null` for everyone else, the same per-player door as `lock` and `lie`. A reconnect needs no extra code: `connect()` commits and the reader's view carries it again. The order is in no broadcast, the screen feed or a MURPHY line, and `sabotage.plates` has no `sequence` any more.
- Client: `worldFrame` builds the banner from `sabotage.order`: the reader sees `ENG > HAC > ...  TELL YOUR TEAM`, everyone else `ASK YOUR TEAMMATE FOR THE ORDER`, and no plate is marked as next for them. The `done` plates stay public, so an observer learns the steps already taken, never the ones to come.
- Dialogue: `sabotage_plateOrder_intro` has 10 variants: `_4` was reworded (it said "follow the order on screen") and `_7` to `_10` taunt the reader. All use only `{time}` and `{team}`.
- Tests: `sabotageWorld.test.ts` (the updated Plate Order and leak tests, plus three new ones: only the reader's socket gets the sequence, the reader drops out, the reader comes back), `apps/client/test/sabotageWorld.test.ts` (banner for the reader and for others). `scripts/loadtest.ts` plate bots now read the order from whichever teammate's view has it.
- Not done: no test or typecheck was run for this change, and the client banner was not looked at in a live browser.

### What Phase 2 built
Server (`apps/server/src`):
- `hold.ts`: the shared hold timer (`newHold`, `holdMark`, `holdSet`, `holdProgress`, `holdDoneAt`), zones on a floor (`floorZone`, `inZone`) and `Positions`, the one position per player the server believes (walking speed check).
- `sabotageWorld.ts`: `holdHooks` (hold inputs, walking out, dropping out, the finish line), then the handlers `cornerHuddle`, `detained`, `plateOrder`, `fireFloor`. Each puts its world object (corner, cell, plates, floor) in its `SabotageRun`, so it exists only while the run does. All four have `resumes: false` and `endsOnPause: true`.
- `sabotage.ts`: new optional handler hooks `endsOnPause`, `moved` (a believed position changed), `disconnected`, `tick` (runs before the Director's tick, only in the room with a sabotage), `pinned` (the prisoner), `blocks` (the error for a blocked console action) and `view` (`view(h, run, g, now)`); the host has `isOnline`, `pos` and `place`.
- `room.ts`: `positions`, `holdInputs` (the hold and position limiter), `offerPos`, `place`, the `hold:start`, `hold:end` and `sabotage:pos` inputs in `sabotageInput`, `blocked`, `auxOpen` and `abilityUse` asking `sabotageBlocks`, presence ignored for a pinned player, and the sabotage tick before the Director's.
- `director.ts`: deals any sabotage the room allows right now.

Shared: `facility.ts` (`FACILITY`, `FLOOR_Y`, `floorOf`, `spawnSpot`; the client's `FAC` is this object), the four ids and events, twelve dialogue categories, `hold:start`, `hold:end`, `sabotage:pos`, and `PlayerView.sabotage.{huddle, detained, plates, fire}` (the same for the whole team; the Plate Order sequence is not in it, see below). Error codes `not_in_zone` and `detained`.

Client: `game/sabotageWorld.ts` (view to markers, zones, banner), `game/render.ts` (`worldUnder`, `cell`, `worldBanner`), `game/game.ts` (`worldInput`: hold with E or the mouse, `sabotage:pos` on stepping onto or off a marker; the prisoner is moved into the cell and frozen; a hold sabotage closes the console; toasts), `net/api.ts` (error texts), `hud/hud.ts` (labels).

### Config keys added
`hold.{holdSec, drainPerSec, inputsPerSec}`; `position.{maxSpeed, slackPx, floorSlackPx}`; `cornerHuddle.{zones, weight, harsh, minOnline, windowSec, failMode, failInstability, maxWalkSec, corners}`; `detained.{zones, weight, harsh, minOnline, durationSec, instability, rescuers, rescueReach, cells}`; `plateOrder.{zones, weight, harsh, minOnline, windowSec, timeoutInstability, wrongStepInstability, clusterChance, plateHalfW, sequences, spots}`; `fireFloor.{zones, weight, harsh, minOnline, warnSec, burnSec, perPlayer}`. The tuning guide is at the end of docs/SABOTAGE_SPEC.md.

### Phase 2 tests
- `apps/server/test/hold.test.ts`: the hold timer and `Positions`.
- `apps/server/test/sabotageWorld.test.ts`: each of the four (gating, timing, success, fail, spoofed positions, hold races and jitter, dropouts, pause, restart), and the leak test for all four.
- `apps/client/test/sabotageMap.test.ts`: the client physics walks to every corner, cell and plate spot from every start on both floors; plates are walkable, apart and off the spawns.
- The Phase 1 tests read the id lists from `SABOTAGE_IDS`; `leak.test.ts` (the full-game run) switches the four world sabotages off because its bots never walk.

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

### What the next agent must know (after Phase 2)
1. Positions are the trust boundary. Only `Positions` in `hold.ts` decides where a player is, using the walking speed check. A player the server never saw starts at their console. Positions are kept over a disconnect, and spots off the map are refused. Never read a position straight from a client payload.
2. A world sabotage ends on a pause or a restart and takes its object with it (`endsOnPause`, `resumes: false`). Nothing about it is saved except the run, and a restart drops the run.
3. Load: the eight-sabotage storm passes at 400 and 500 players (docs/LOADTEST_REPORT.md, last section). At 500, steady play takes 17 of the 20 ms tick budget. Keep any new work per room and event-driven.
4. Anything that plays a whole game without walking (full-sim bots, the full-game leak test) meets Corner Huddle, and a failed huddle is a meltdown from Zone 2. Switch the world sabotages off for such runs (`setSabotage(false, id)`, or `npm run admin -- sabotage off cornerHuddle`), or make the bots walk as `worldBots` in `scripts/loadtest.ts` does.
5. Not done: no live browser check of the world UI (layout of the banner against the HUD, how E-to-hold feels, the fire overlay on slow phones), no wall-display banner, and the older crisis-storm tick FAIL is unchanged.

## Presence rates

### How presence worked before this change (read from the code on 2026-11-19)
- **Who sends.** Every player's browser. `game.ts` calls `PlayClient.sendPresence` every frame; `PresenceSender(100)` in `net/sync.ts` lets one `presence:update` out at most every 100 ms (10 Hz), and only when the state changed after rounding x and y to whole pixels. The message is always the full state, `{x, y, facing, anim, area}` (`vx`, `vy` are in the schema but never sent). It is a volatile emit with no ack, so it may be dropped. A player who stands still sends nothing at all. The rate was the same whatever the player was doing (moving, reading, console open, a sabotage running).
- **What the server does with it.** `app.ts` has its own bucket of 20 presence messages per socket per second, parses the message (strict zod), and calls `room.updatePresence`: ignored for a Detained prisoner, otherwise `offerPos` (the `Positions` walking-speed check in `hold.ts`, skipped in the lobby) and the full state is stored and marked dirty.
- **What the server broadcasts.** The room tick (`GAME.tickMs`, 250 ms) runs `tickPresence`: at most one batch per 100 ms, so in practice one per tick (4 per second). Every 2 s the batch holds the full state of every player; in between, the full state of each dirty player, and an `offline` entry once for a player who left. One volatile `presence:state` emit to the team room, which socket.io encodes once and writes to every socket of the team, the sender included. So a room with movement gets 4 batches a second, times 4 recipients = 16 messages a second.
- **Online and disconnect detection** does not use presence at all: it is the socket itself (`room.connect` and `room.disconnect` on the socket.io connect and disconnect; socket.io pings every 25 s and gives up after 20 s, `SOCKET_PING_INTERVAL_MS` and `SOCKET_PING_TIMEOUT_MS`).
- **Message size** (socket.io packet text, measured with `JSON.stringify` on typical values): one `presence:update` 88 bytes; one player in a `presence:state` batch about 80 bytes (`{"username":"P12-1","x":-42,"y":117,"facing":"r","anim":"run","area":"corridor"}`); a batch of 4 players 382 bytes, of 1 player 139 bytes.
- **Rendering.** `PresenceBuffer` draws other players 100 ms in the past (`INTERP_DELAY_MS`) and glides at most over the last 250 ms before a sample. Batches come 250 ms apart, so most of the time the newest sample is already in the past: avatars stop, then jump on.
- **Load-test bots** (`drive` in `scripts/loadtest.ts`) sent a full state every 100 ms each, with a random position and facing, so every message counted as a change: 10 messages a second per bot in, and every room dirty in every tick. Worked out from the code (the reports never measured it): at 400 players 4,000 messages a second in (352 KB/s) and 1,600 out (611 KB/s); at 500 players 5,000 in (440 KB/s) and 2,000 out (764 KB/s).
