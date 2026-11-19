# SCRAM Sabotage Spec (MURPHY's new powers)

Status: design agreed with Ram on 2026-11-18. Implemented in two phases (see the end). **Phase 1 (Fake Victory, Humiliation Lock, Console Shuffle, Private Lies, the safety valves and the sabotage-storm load test) is done as of 2026-11-18. Phase 2 (the hold mechanic, Corner Huddle, Detained, Plate Order and Fire Floor) is done as of 2026-11-19.** What each phase changed or decided is listed under "Phase 1 notes" and "Phase 2 notes" at the end, followed by a tuning guide; the build notes are in docs/HANDOFF_SABOTAGE.md. Every number below is a DEFAULT that lives in config and will be tuned after load tests. Do not hard-code any of them.

## Rules for every sabotage
- Server-authoritative. The client only shows state and sends inputs; the server decides success and failure.
- One active sabotage per room at a time. The existing Director picks WHEN (zone cadence, telegraph, relax gaps, budget, mercy). A sabotage is a new Director event type with an entry in the Director event deck (apps/server/src/director.config.ts) and a handler in room.ts. Do not rewrite the Director's cadence.
- Sabotages are gated by zone and by number of ONLINE players (a missing or disconnected player never counts against the team). If the conditions are not met, the Director picks another event.
- Sabotage clocks stop while the team is paused, and a sabotage is cancelled if the room ends or is closed.
- State is part of the room snapshot: after a server restart an active sabotage resumes with its remaining time (or is safely cancelled if it cannot resume).
- Costs are small and per room: no global broadcasts, no per-tick work for inactive sabotages. A global cap limits how many rooms may START a sabotage in the same second (config, default 10), and a per-room random start jitter (0 to 3 s) spreads the rest.
- Every sabotage has a taunt before it starts (MURPHY intro line) and a short reaction when it ends (success or fail). Lines are short (100 characters or fewer), disgraceful, and live in data/dialogue/murphy.json under categories named sabotage_<id>_intro, sabotage_<id>_success, sabotage_<id>_fail. Placeholders: {team} {username} {time}.
- Wall display ticker may show a one-line banner for each sabotage (optional, cheap).

## Defaults table (all values in one config object, e.g. apps/server/src/sabotage.config.ts)
| id | zones | window | punishment | min online |
|---|---|---|---|---|
| fakeVictory | after Zone 2 is complete (Zones 3 and 4) | cinematic 8 s | none (cosmetic) | 1 |
| humiliationLock | 1,2,3,4 (low weight in 1) | auto-release after 90 s | none besides lost time | 1 |
| consoleShuffle | 2,3,4 | 30 s | none (annoyance) | 3 |
| privateLies | 2,3,4 | lie expires after 45 s | +3 points of instability if obeyed | 2 |
| detained | 3,4 | 30 s | +10 instability if not freed in time | 3 |
| fireFloor | 3,4 | warn 8 s, then 20 s | +2 instability per player still on the burning floor | 2 |
| cornerHuddle | 2,3,4 | Z2: 25 s, Z3 and Z4: 10 s; all online players must hold together for 3 s in a row | fail = meltdown (game over) | 2 |
| plateOrder | 1,2,3,4 | Z1 and Z2: 60 s, Z3 and Z4: 30 s | time out: +20 (Z1,Z2) or +30 (Z3,Z4) instability; each wrong step: +1 (Z1,Z2) or +2.5 (Z3,Z4) and the sequence resets | 4 (all roles) |
Note: "instability" values are percentage points of the 0 to 100 gauge.

## Phase 1 (easy, mostly UI and rules, no new world objects)

### 1. Fake Victory (once per team)
- Only after the team has completed Zone 2. It fires once per team, ever (persist a "fired" flag in the database so it never repeats after a restart).
- It triggers right after the team gets a puzzle right, but at a different moment for each team: pick a random threshold per team, such as the Nth correct submit inside Zones 3 and 4, so teams never all get it at the same time.
- Flow: a fake "SCRAM COMPLETE - REACTOR SAFE" cinematic with celebration for about 8 s, then MURPHY laughs, says it was fake, and play continues. No clock, score or instability change. Cosmetic only. Do not leak any real answer or key during the fake.

### 2. Humiliation Lock
- MURPHY locks one random online player's console. To unlock, that player must type a humiliating sentence three times, exactly (case-insensitive, trimmed). Sentences come from a configurable list ("I am a dumbo", "MURPHY is my master and I am a potato", and similar, 4 to 6 entries); a new random sentence for the player each time.
- The server validates every attempt. A mistake resets the count to 0. Auto-release after maxLockSec so one player can never block the team for long.
- Uses the existing locked_console mechanism where possible.

### 3. Console Shuffle
- For 30 s every online player's console rotates by one seat (Engineer sees the Operator console, and so on), using the existing aux-console mechanic. Only roles held by online players take part. Rotation ends on time or when the room is paused or closed, and everyone returns to their own console.
- The team has to read their panels aloud. Make sure a player can still submit answers from the borrowed console only if the existing rules allow it, and add no new leak: a role's private data must never be stored on another player's client beyond what the aux-console mechanic already sends. After the shuffle ends, the client must clear any borrowed data.

### 4. Private Lies
- MURPHY whispers one instruction to ONE random online player only, for example: "Press the EMERGENCY VENT to save your team". The target sees a fake red button in their own HUD. If they press it before the lie expires (45 s), the team gets +3 instability and MURPHY reveals the lie to everyone with a mocking line. If it expires unpressed, MURPHY says "you were smart for once" (or similar).
- The lie must be sent to that one player's socket only. Add a leak test: no other player's client ever receives the whisper or the fake button.
- Extends the existing "bad advice" reveal pattern.

## Phase 2 (hard: new world objects, synced input, floors)

### 5. Hold mechanic (shared by Corner Huddle and Detained)
- A "hold" input: the player holds the mouse button while standing inside a zone. The client sends hold:start and hold:end events. The server keeps per-player hold flags and a progress timer per sabotage. Progress only advances while every REQUIRED player is holding at once. If anyone releases, progress drains. Required total: holdSec of continuous overlap (default 3 s). This is how "at the same time" works despite network lag.
- Consoles close automatically when a hold-based sabotage starts so nobody is stuck in a puzzle overlay.

### 6. Corner Huddle (Among Us style)
- MURPHY taunts and a glowing corner zone appears in the facility. All ONLINE players must walk there and hold together (see 5) before the window ends. Fail = meltdown, game over (zones 2+; configurable per zone). Never enabled in Zone 1 by default.
- The corner must be reachable in about half of the shortest window (Zone 3 and 4 allow only 10 s). Check the walk times on both floors, and place or choose the corner so every player can get there in 5 s.
- Teams with fewer than 4 online players need only the online ones. If fewer than minOnline are present, skip this sabotage.

### 7. Detained
- One random online player is trapped in a cell for 30 s. Two teammates must walk to the cell and hold together (see 5) for holdSec to free them. If not freed in time: +10 instability, and the player is released anyway.
- A detained player cannot move or open consoles.

### 8. Plate Order
- Four plates appear (one per role) at random walkable spots chosen from a list of about 12 spots over the two floors, spread out or clustered at one place. They exist only during the sabotage (spawned by the sabotage event, removed at its end).
- One of 4 fixed sequences is drawn (for example ENG, HAC, SAF, OPR), and it is shown to ONE random online player only (the reader), never to the whole team (see the reader note in Phase 2 notes). Everyone else sees the plates and the countdown but no order, and must ask. Each role must step on its own plate in that order, then hold until the last one lands. A wrong step resets the sequence and adds the wrong-step instability. Time out adds the timeout instability. The team may retry until time runs out.

### 9. Fire Floor
- 8 s warning with a MURPHY taunt, then one floor burns for 20 s (visual effect). Everyone still standing on that floor at the end adds the per-player instability. Players may flee to the other floor, or via stairs, during the warning and the fire.
- Floors are lit or hidden by an overlay only: no change to the map data.

## Taunts (starter lines, at most 100 characters; the agent adds more variants, 5 to 6 per category)
Corner Huddle intro:
- "{time} seconds, you dumbos, before you all turn into glowing radioactive diarrhea. Corner. Now."
- "Group hug, losers! Fail and you all become glowing toilet sludge in {time}."
- "Huddle up like the cowards you are. {time} seconds till you're reactor-grade poop."
- "{time} seconds. Squeeze into the corner and hold on, or I flush the lot of you."
Plate Order intro:
- "All you're good at is standing around. Now stand in the right order, or lose your core."
- "Four plates, four idiots. Stand in the right order, or I'll enjoy the fireworks."
- "Step on your plates in order, nitwits. Even a brick could manage this."
- (added with the reader change, none of them gives the order away) "One of you knows the order. The rest of you know nothing. Now talk. {time} seconds." and three more in the same voice.
Plate Order success: "Fine. You stood correctly. I'm still unimpressed."
Plate Order fail: "Wrong order. Shocking. A rock would have done better."
Others (write in the same voice): Fake Victory reveal ("Aww, you believed me. Adorable."), Humiliation Lock intro and success, Console Shuffle intro, Private Lies whisper and reveal, Detained intro and rescue, Fire Floor warning.

## Safety valves (added so the host laptop cannot be overloaded by sabotages)
- Global start cap: at most `startCapPerSecond` (default 10) rooms may START a sabotage in the same second; the rest wait for the next second. Each room also adds a random start jitter of 0 to 3 s.
- Load shedding: the server already measures tick time and event-loop lag. If event-loop lag p95 over the last 5 s is above `loadShed.lagMs` (default 30 ms), no NEW sabotage starts anywhere until it has stayed below the limit for 10 s. The Director then picks a non-sabotage event or waits. Sabotages already running finish normally. (Built as: a 20 ms timer in the manager notes how late each beat comes, minus the shortest beat seen since boot, because an idle loop reads about 20 ms on Linux and 30 ms on Windows; the p95 is taken over every sample of the window. One long stall does not shed; a loop that is late more than 5% of the time does.)
- Runtime kill switch: `npm run admin -- sabotage off`, `sabotage on`, `sabotage status`, and `sabotage off <id>` / `sabotage on <id>` for one type, effective immediately without a restart. `sabotage cancel-all` ends every running sabotage safely (no penalty applied). Needs a matching admin HTTP route.
- Everything is event-driven. A room with no active sabotage costs nothing per tick. Active sabotages use setTimeout/deadline checks inside the room tick, never their own intervals.

## Testing and load
- Unit tests with the fake clock for every sabotage: trigger gating by zone and online count, timing, success and fail outcomes, pause and restore.
- Leak test additions: Private Lies whisper goes to one socket only, and Console Shuffle leaves no stray data after it ends.
- New loadtest scenario "sabotage-storm": start one sabotage in as many rooms as the global cap allows, with 400 and 500 simulated players, and report tick p95, event-loop lag and fan-out time. Add it to loadtest:all.
- Re-run the full simulation after each phase and check nothing regressed.

## Phases
- Phase 1 (Sonnet 5.5, max effort): sabotage config and registry plumbing, then Fake Victory, Humiliation Lock, Console Shuffle, Private Lies, their dialogue, tests, the sabotage-storm scenario, and the handoff update. **DONE 2026-11-18.**
- Phase 2 (Opus 5.5, high effort): hold mechanic, Corner Huddle, Detained, Plate Order, Fire Floor, their dialogue, tests, and a re-run of load tests at 400 and 500 players. **DONE 2026-11-19.**

## Phase 1 notes (decided or changed while building it)
- Load shedding reads the lag from its own 20 ms timer (`manager.ts`, `loadShed.sampleMs`) and the gate takes the p95 of every sample of the last 5 s (`sabotageGate.ts`). A first version took the maximum of five one-second p95 readings; in the load test it sat at 30 to 35 ms all the time and the shedder never went off. `lagMs`, `windowSec` and `calmSec` are still the defaults above.
- Fake Victory: the once-per-team flag is the `fake_victory_at` column on `team_state` (additive migration in `base.ts`, safe on an existing database). The Nth correct submit from Zone 3 on arms it (N drawn per team between `afterCorrectMin` and `afterCorrectMax`) and it fires 1.5 to 5 s later. It never fires on the submit that opens the SCRAM, and if anything else is going on it waits for the next correct submit. The Director does not deal it and stays silent while it runs.
- Humiliation Lock: the lock follows the player, not the console. A random sentence from `sentences` is drawn for each lock. A player may try once every 2 s (it shares the room's submit rate limit). Override and Field Repair do not break it; they only end the older crises.
- Console Shuffle: each online player takes the next seat among the roles that have an online player. A pause or a server restart ends it and everyone goes back to their own console.
- Private Lies: the whisper is a socket-targeted `murphy:whisper` and is never kept in the lines that every player's view carries. The Safety Officer's Forecast shows the real next event type, so it can name an upcoming `private_lies`; this was left in as counterplay.
- Not built: the optional wall-display banner for each sabotage.

## Phase 2 notes (decided or changed while building it)
- Where things live: `apps/server/src/hold.ts` (the hold timer, zones, and `Positions`), `apps/server/src/sabotageWorld.ts` (the four handlers), `packages/shared/src/facility.ts` (the map numbers, now shared so the server judges positions on the same map as the client), `apps/client/src/game/sabotageWorld.ts` and `render.ts` (drawing), `game.ts` (inputs).
- Positions. The server keeps one believed position per player, fed by presence and by a reliable `sabotage:pos` the client sends when it steps onto or off a zone or plate. A report is believed only if the player could have walked there since the last believed one (`position.maxSpeed` 120 px/s, the run speed is 74, plus `slackPx` 24), so a modified client cannot teleport into a corner or onto a plate. A player the server has never seen starts at their own console, where the client puts them; positions are kept over a disconnect, and spots outside the facility are never believed. `hold:start` carries the position too.
- Hold. `hold:start` is refused outside the zone (`not_in_zone`); walking out of the zone, dropping out or `hold:end` lets go. Progress fills while everyone needed holds and drains at `hold.drainPerSec` (2x) otherwise; it ends the sabotage once `holdSec` is filled. Who is needed can change without any input (a rescuer comes back online), so the room tick settles the hold again when that happens. Hold and position inputs have their own limit (`hold.inputsPerSec`, 8 per player per second), apart from the submit limit.
- Corner Huddle. The true room corners are more than 5 s from some spawns, so the corners are the ladder and lift shafts on either floor (`cornerHuddle.corners`); the physics test in `apps/client/test/sabotageMap.test.ts` walks every start on both floors and the worst case is about 4.1 s, under `maxWalkSec` 5 and half the 10 s window. Required = everyone online when it starts; one who drops out is no longer needed, even once back. If nobody required is left online at the end, nothing happens.
- Detained. The prisoner is put in the cell by the server (presence shows it to the team) and their own position reports are ignored; consoles, submits, hints, abilities and holds answer `detained`. Rescuers are any two online teammates (one if only one is left). A prisoner who reconnects is still in the cell.
- Plate Order. A step counts when a player gets onto their own plate, judged on the believed position; walking over someone else's plate is fine. Out of turn: wrong-step instability and the order starts over; stepping off your plate before the end starts it over for free. A role that goes offline is skipped. Spots: four per role room (`plateOrder.spots`), clustered (four in one room) or spread (one in each) by `clusterChance`.
- Fire Floor. Who is on the floor is judged on the believed position (the console floor if the server never had one). Players who dropped out do not count. There is no success to beat, only who is still there.
- Plate Order reader (changed after Phase 2). The start picks one random online player as the reader (`reader` in the run; a new draw every run). Only the reader's own `room:view` carries the order, in `sabotage.order`; it is not in the team-wide `sabotage.plates`, no broadcast, no wall-display message and no MURPHY line. Everyone else sees the plates, which are done, and the countdown, with "ASK YOUR TEAMMATE FOR THE ORDER"; the reader must say it aloud. If the reader drops out, the server picks another online player and the next view goes to them; if nobody is online the last reader stays the reader and is sent it again when they return, and the run times out as before. A reader who comes back after the hand-over gets nothing. The intro lines no longer say the order is on screen and four new ones taunt the reader. Plate positions, timings, penalties and the reset-on-wrong-step rule are unchanged. The plates that are done are still public, so an observer learns the steps already taken, never the ones to come.
- All four end on a pause or a server restart with no verdict, and their corner, cell, plates or fire go with them. The client closes an open console when a hold sabotage starts.
- The full-game leak run in `leak.test.ts` switches the four world sabotages off (its bots never walk, so a failed Corner Huddle would end the game); `sabotageWorld.test.ts` has their own leak test.

## Presence rates (added 2026-11-19, to cut presence traffic at 400 to 500 players)
- Presence is adaptive (docs/PROTOCOL.md, "Presence"; every number in `PRESENCE`, `packages/shared/src/constants.ts`): 10/s while a player moves, 5/s while reading (an overlay open) or still, only the changed fields, nothing when nothing changed, and the full state once a second as a heartbeat. The server batches only changed players and fields, once per room tick.
- While Corner Huddle, Detained, Plate Order or Fire Floor runs (`PRESENCE.fastDuring`), every player view carries `presenceFast: true` and the whole team sends at the fast rate, still or not. It rides on the views the sabotage's start and end already push; there is no broadcast of its own.
- The trust boundary is unchanged: `Positions` in `hold.ts` still measures the time between two reports as they arrive, so a slower rate only gives a longer reach, never a false speed violation (tests in `hold.test.ts` and `presence.test.ts`). Holds, plate steps and the rescue are decided by the reliable `hold:start` and `sabotage:pos` inputs, as before; Fire Floor reads the believed position at the end. Their timings do not depend on the presence rate.
- Presence carries a teammate's username, position, facing, animation and area, only to the player's own team, as before. Leak rules are unchanged.

## Tuning guide
Every number is in `apps/server/src/sabotage.config.ts`. Edit it, restart the server, and re-run the two checks below. Per-zone values are keyed by the zone players see (1 to 4).

| If at rehearsal... | Change | Notes |
| --- | --- | --- |
| A sabotage feels too frequent or too rare | its `weight` (0 turns it off for good; `npm run admin -- sabotage off <id>` turns it off at once without a restart) | The Director's cadence and budget do not change. |
| Teams cannot make the Corner Huddle | `cornerHuddle.windowSec[zone]`, or `failMode[zone]` to `'instability'` (adds `failInstability`) | Keep `maxWalkSec` at most half the shortest window; the map test fails otherwise. |
| Holds break on bad Wi-Fi | `hold.drainPerSec` lower (1 = drains as fast as it fills), or `hold.holdSec` shorter | A release now drains 2x; at 0 nothing drains. |
| Legit players get `not_in_zone` | `position.slackPx` up (24 now) | `maxSpeed` must stay above the run speed (74). Raising either makes teleport cheats a bit easier. |
| The rescue is too easy or too hard | `detained.rescuers`, `rescueReach`, `durationSec`, `instability` | `cells` must stay walkable (map test). |
| Plate Order is a coin toss | `plateOrder.windowSec`, `wrongStepInstability`, `clusterChance` (1 = always one room) | New spots must pass the map test (walkable, apart, off spawns). |
| Fire Floor is free or brutal | `fireFloor.warnSec`, `burnSec`, `perPlayer` | |
| The laptop is struggling | `startCapPerSecond` down, `loadShed.lagMs` down | The valves hold back new starts only. |
| Presence traffic is too high, or avatars look jumpy | `PRESENCE` in `packages/shared/src/constants.ts`: `slowHz`, `idleAfterMs`, `heartbeatHz`; `interpDelayMs` and `maxGlideMs` for smoothness | Client and server must be rebuilt together; keep `fastHz` within `maxInPerSec`. |

Checks after a change: `npm test` (server), `npm test -w @scram/client` (the map test), and `npx tsx scripts/loadtest.ts --scenario sabotage-storm --sockets 500`.
