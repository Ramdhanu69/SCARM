# SCRAM load test report

Run 2026-11-17 on AMD Ryzen 5 5600H (12 threads), 15 GB RAM, Node v22.15.1, Windows 11. 400 players = 100 teams x 4.
The table comes from `npm run loadtest:all`. The full-sim row is a separate re-run after a harness fix (see Notes). Everything below the table was written by hand: running `loadtest:all` again overwrites this file.

**12 of 15 rows PASS, 3 FAIL.** Every correctness check passed in every row (scores, penalties, hint budget, state restored, no lost teams). The 3 FAILs are latency or tick-budget numbers.

| Scenario | Key numbers | Threshold | Result |
| --- | --- | --- | --- |
| steady | sockets 400/400 / ping p50/p95/max 13.3/25.6/39.3 ms / lag p95 16.1 ms (max 37.3) / errors 0 / server tick p95 13.66 ms / actions {"hint:ok":75,"wrong:ok":23,"hint:hint_pending":19,"hint:cooldown":56} | >=99% of sockets connected, 0 errors, ping p95 < 100 ms, event-loop lag p95 < 100 ms | PASS |
| stampede (production build) | connected 400/400 / login p50/p95/max 3.1/140/307.2 ms / failed logins 0, failed connects 0 / all ready after 30.0 s / server lag p95 59.1 ms | 400 players log in and connect inside 30 s: >=99% connected, 0 failed logins, login p95 < 2000 ms, all ready within 35 s, loop lag p95 < 100 ms | PASS |
| stampede (in-process) | connected 400/400 / login p50/p95/max 3.5/135.1/217.9 ms / failed logins 0, failed connects 0 / all ready after 30.0 s / server lag p95 56.9 ms | same as above | PASS |
| reconnect-storm | reconnected 400/400 / all 100 teams playable 10.0 s after the drop / teams with lost state 0 / roles lost 0 / server sockets 400 | every socket dropped silently at once and back within 10 s: >=99% reconnected, every team playable within 15 s, no state lost (phase, solved, hints, roles), server holds exactly the live sockets | PASS |
| submit-burst | 100 teams x 5 rounds (production build) / submit p50/p95/max 39.3/117.6/127.2 ms / wrong-count mismatches 0, solved mismatches 0, penalty mismatches 0 / max instability deviation 0.004 | 5 rounds, every team submits in the same second (half right, half wrong): all acks, solved and wrong counts exact, every penalty equal to the gauge formula, instability within 0.1 of the model, submit p95 < 100 ms | FAIL |
| hint-burst | 100 teams x 7 rounds x 4 players / outcomes {"granted":500,"hint_pending":1500,"no_team_hints":800} / max hints used 10/10 / double-counted 0 / request latency p50/p95/max 139.7/355.6/393 ms | all 4 players of every team ask for a hint in the same instant, 7 rounds: at most 1 granted per team per round, used never above the budget of 10, granted + 5 pre-spent == used == recorded hint requests | PASS |
| crisis-storm | Director event: 100/100 rooms, fan-out spread 68.4 ms / meltdown: 100/100 rooms, spread 59.5 ms (first 131, last 190.5 ms after trigger) / lag p95 20.8 ms (max 100) / tick p95/max 42.2/51.46 ms | a Director event forced into every room at once, then a meltdown in every room: >=95% of rooms hit by each, >=99% of players told, first-to-last delivery spread < 1000 ms, loop lag p95 < 100 ms, tick p95 within its 20 ms budget | FAIL |
| screen-viewers | players 400/400, screens 30, admins 5 / screen grid 1/s, leaderboard 1/s, admin state 1/s / reorders in 45 s: 40 / player ping p50/p95/max 2.6/16.2/30.8 ms / lag p95 19.7 ms / errors 0 | 400 players + 30 /screen + 5 /admin clients: all connected, every viewer gets >= 0.8 updates/s, leaderboard reorders seen and identical on every screen, ping p95 < 100 ms, loop lag p95 < 100 ms, 0 errors | PASS |
| bad-network | normal ping p50/p95/max 6.3/19.3/31.1 ms / slow ping while impaired 1104.8/1481.4/1616.6 ms / slow recovered 1.4/3.4/3.5 ms / slow connected 40/40, caught up 40/40 / lag p95 16.2 ms | 10% of players get +300..800 ms and lose 15% of messages: the other 90% keep ping p95 < 100 ms and loop lag p95 < 100 ms; every slow client stays connected, gets the next room update, and is back under 100 ms ping once the network recovers | PASS |
| crash-recovery | reconnected 400/400 / server up 3.7 s after kill, every team playable 5.2 s / teams not restored 0 (phase, solved, hint budget, gauge, clock) / roles lost 0 / unauthorized 0 / 100 teams keep their wrong-answer count | production build killed (SIGKILL) with all players connected, restarted on the same database, everyone reconnects with the old token: >=99% reconnected, no unauthorized, every team playable within 60 s of the kill, phase/solved/hints/gauge/clock restored | PASS |
| backup-under-load | script 423.2 ms: stall max 24 ms (baseline 37.1), ping p95 5.7 ms, integrity ok / server backup 13.7 ms: stall max 7.2 ms, integrity ok | npm run backup (a separate process) and the server's own /api/admin/backup run while the players are active: both files open and pass PRAGMA integrity_check with every team, longest event-loop stall <= 250 ms | PASS |
| http-assets | 400 players x 7 files = 2,800 requests, 128.1 MiB in 2.5 s = 51.7 MiB/s / page load p50/p95/max 2323.2/2447.6/2450.1 ms / failed 0 / server lag p95 86.1 ms (production build) | 400 players load the client at once, no-cache headers on: 0 failed requests, every response no-store + no-cache, page load p95 < 5000 ms, loop lag p95 < 100 ms | PASS |
| proxy-ips | trust on / 700 addresses: 0 limited / trust on / 1 address: 100 limited / 1 email x 30 addresses: 10 limited / trust off / 700 addresses: 100 limited (one shared bucket) | with trust-proxy on, 700 logins from 700 forwarded addresses are never rate-limited, 700 from one address hit the 600/min limit, and one email is limited after 20 tries from any address; with trust-proxy off the same 700 collapse into one bucket | PASS |
| soak 30 min | sockets 400/400 / ping p50/p95/max 18.9/44.5/128.7 ms / lag p95 18.3 ms (max 96.6) / errors 0 / server tick p95 17.21 ms / heap minute 5->end 99.5->101.6 MB (+2.1%) / handles 801->801, timers 804->801 | >=99% of sockets connected, 0 errors, ping p95 < 100 ms, event-loop lag p95 < 100 ms, live heap growth after minute 5 <= 25% | PASS |
| full-sim (100 teams) | 100 teams x 4 bots at 40x (4 h game in about 6 min, solving paced to 80% of the clock) / ended 100/100: 100 won, 0 meltdown, 0 stuck / solved 16/16 on all teams / submit p95 620.2 ms over 3,533 submits / room errors 0 / leaks 0 (659,326 payloads) / tick p95/max 19.12/47.26 ms / RSS +87.6 MB | 100 teams x 4 bots: every team finishes, 0 leaks, 0 room errors, 0 stuck rooms, submit p95 < 100 ms, tick p95 within budget | FAIL |

## Failed checks and likely cause

**submit-burst: submit p95 117.6 ms (limit 100), max 127.2 ms.**
Only the latency failed. Scoring was exact: 0 mismatches in wrong counts, solved counts and penalties, and instability within 0.004 of the model. An earlier standalone run of the same scenario gave p95 90.1 ms (max 102.5), which passed, so the result sits on the line and varies run to run (90 to 118 ms). With the server in the test process it was worse (p95 145.2 ms). Likely cause (not profiled): 400 submits land in the same instant on one thread and queue. p50 is 39 to 49 ms, so the batch drains in about 100 to 130 ms, roughly 0.3 ms per submit. I did not measure which part of the handler dominates (database write or the view fan-out). Nothing at the event makes 400 teams submit within one millisecond, so this is a worst case.

**crisis-storm: tick p95 42.2 ms (the server's own budget is 20 ms), max 51.5 ms.**
Everything players see passed: 100/100 rooms got the Director event and the meltdown, 400/400 players were told, fan-out spread was 68 ms and 60 ms, loop lag p95 was 20.8 ms. Likely cause: the test forces an event into all 100 rooms in the same tick, so that one tick does 100 rooms of event work plus the broadcasts. The Director normally spreads this out, so this is a synthetic worst case. The relevant fact is the thin headroom in normal play (see risk 1).

**full-sim: submit p95 620.2 ms (limit 100).**
All other checks passed. 100/100 teams ended, 100 WIN, 0 meltdown, 0 stuck, every team 16/16, 0 room errors, 0 leaks. Per team: time left 51.6 to 59.9 min of 240 (median 58.9, so teams finished at about 75 to 78% of the clock as paced); final instability median 0.3, p95 20.5, max 59.5. Likely cause, **not verified**: the 40x time scale makes the server tick every 25 ms instead of every 250 ms (`manager.ts:224`, `every = max(25, tickMs / timeScale)`), so 100 rooms are ticked 10x as often as at the event, on the same event loop as the 400 in-process bots and the payload leak checker. Evidence for: the same sim gave p95 17 to 36 ms at 10 and 20 teams, and the production-build submit-burst at normal speed gives p95 90 to 118 ms for 400 simultaneous submits. Evidence missing: a 100-team control run at normal time scale (the 4 h game cannot be run in 10 minutes that way). Treat 620 ms as an unresolved result, not as a proven server problem. To settle it, run the bots in their own process. Also, `tickSummary` takes p95 from the last 1,000 to 2,000 ticks (`manager.ts:272-281`), so the sim's 19.12 ms covers only the end of the run; 269 ticks over 20 ms were logged during the whole run (median 21.7 ms, max 58.9 ms).

## The three biggest risks for 400 players on one laptop

1. **One thread with thin headroom.** Game ticks, database writes, socket fan-out, static files and logins share one event loop. Tick p95 against the 20 ms budget was 13.7 ms in the 60 s steady run and 17.2 ms in the 30-minute soak, 42 ms when every room had a crisis at once. A synchronised submit burst gave p95 90 to 118 ms, and 400 page loads at once gave server lag p95 of 54 to 86 ms against a limit of 100. Everything passes today with 0 errors, but the margins are 15 to 50%, not 2x.
2. **Everyone arriving or refreshing in the same second.** Spread over 30 s it is easy (login p95 140 ms, 0 failures). All 400 fetching the client at once took 128 MiB in 2.5 s and page load p95 2.4 s on the production build. When the same burst hit a server sharing a process with the 400 clients, 1,785 of 2,800 requests were refused (`ECONNREFUSED`, run twice with the same result), and one bot reconnect was refused in the first full-sim attempt. I did not find out why (listen backlog or a busy loop), only that the separate-process server did not do it. The no-cache headers mean every refresh re-downloads about 344 KiB per player, so the venue Wi-Fi is the limit in practice. Real Wi-Fi was not tested.
3. **A crash needs a manual restart, and the last few seconds are not covered.** Recovery was fast: server healthy 3.7 s after SIGKILL, every team playable in 5.2 s, state restored for 100/100 teams. But the test restarted the process itself, and nothing in `package.json` restarts a dead server. The test also waited 7 s after the last change before the kill, and snapshots are every 5 s, so changes in the last 5 s before a crash were not shown to survive. The laptop itself (sleep, battery, Wi-Fi, a forced update reboot) is a single point of failure, and backups go into the same data directory on the same disk.

## Notes

- **Thresholds I chose** (not in your brief): stampede login p95 < 2000 ms and all sockets ready within window + 5 s; reconnect-storm every team playable within window + 5 s; event fan-out spread < 1000 ms; backup stall <= 250 ms; page load p95 < 5000 ms; screen and admin update rate >= 0.8/s; submit p95 < 100 ms (same as the sim contract); crash recovery within 60 s. The 20 ms tick budget is the server's own (`GAME.tickBudgetMs`), and heap +25% and ping/lag < 100 ms are yours.
- **Harness fix after the all-run:** the first full-sim attempt crashed in the harness, not the server: its mid-run restore reconnected all 400 bots at once and one got `ECONNREFUSED`. `sim-full.ts` now reconnects in groups of 20 (the same as the first connect). The row above is from the re-run.
- **In-process vs production build:** steady, reconnect-storm, hint-burst, crisis-storm, screen-viewers, bad-network, backup-under-load and the full sim run the server in the test process with the clients, so their latencies are pessimistic. stampede (first row), submit-burst, http-assets and crash-recovery use the built server (`npm run build`) as a child process on a temp port and database. Production-child lag comes from the server's own `/api/admin/metrics`, which is cumulative since boot.
- **Forced events:** Director and meltdown are triggered through in-process test hooks (`room.s.director.next`, `room.s.instability = 100`), not an admin route. hint-burst pre-spends 5 of the 10 hints directly in the temp database (a zone only has two hintable puzzles) and runs at 60x so the 90 s cooldown passes in 1.5 s.
- **Soak:** heap is measured after a forced garbage collection, in the test process, so it includes the 400 client sockets as well as the server.
- **Options removed from `loadtest.ts`:** `--server <url>` (test an external server) and `--presence` (presence at 10 Hz is now always on). `--churn-rate` now defaults to 0 (it was 10, and the old code read `flags.churnRate`, so the option was ignored). Churn smoke run: 40 sockets, 3 per second, 26 deliberate reconnects, 0 counted errors.
- **Not run:** a real venue network, a real browser client, and a 4 h run at normal speed.

## Sabotage storm (Phase 1 sabotages), 400 and 500 players

Run 2026-11-18 on the same laptop and Node as above, with the server in the test process with the clients (pessimistic). This section was appended by hand. `loadtest:all` runs the scenario at 400 players and overwrites this file.

```
npx tsx scripts/loadtest.ts --scenario sabotage-storm --sockets 400
npx tsx scripts/loadtest.ts --scenario sabotage-storm --sockets 500
```

**What it does.** Every room solves Zones 1 and 2 through the sockets, so every sabotage is legal there. The Director is switched on and a test hook (`room.s.director.next`, as in crisis-storm) makes every room due a sabotage in the same second: a quarter of the rooms get a Humiliation Lock, a quarter a Console Shuffle, a quarter Private Lies, and the last quarter are armed for Fake Victory and answer one puzzle. The Director's own jitter (0 to 3 s) and the start cap (10 a second) have to spread the starts out. The simulated players do what MURPHY asks: a locked player types the sentence three times, half of the whispered players press the fake button.

All 5 runs PASS: 2 at 400 players, 3 at 500 players.

| | 400 players, 100 rooms (2 runs) | 500 players, 125 rooms (3 runs) |
| --- | --- | --- |
| Rooms that started their sabotage | 100/100 both times | 125/125 every time |
| Last start, after the trigger | 14.5 to 15.1 s | 16.6 to 16.8 s |
| Most starts in any one second (cap 10) | 10 | 10 |
| Load shedder | never on; the lag it saw peaked at 15.7 to 18.8 ms (limit 30) | never on; peaked at 16.1 to 17 ms |
| Players told of a public sabotage | 300/300 both times | 376/376 every time |
| Fan-out time inside a room (first to last player told), max | 1.2 to 1.7 ms | 0.6 to 0.9 ms |
| Test sees it start, player has it, p95 | 13.5 to 17.5 ms | 15 to 18.5 ms |
| Whispers | one player in each Private Lies room, nobody else | same |
| Consoles back on their own seat after the shuffle | 100/100 | 124/124 |
| Errors | 0 | 0 |
| Event-loop lag p95 (max) | 12.8 to 13.6 ms (29.6 to 41.8) | 13.5 to 14.3 ms (35.9 to 56.9) |
| Server tick p95 (max), budget 20 ms | 12.28 to 13.92 ms (17.4 to 29.5) | 14.65 to 18.2 ms (20.6 to 29.0) |
| Same size, steady play, no sabotages: tick p95 / lag p95 | 12.28 / 13.1 ms | 17.19 / 16.0 ms |

**Reading.**
- The valves hold. The cap kept starts at 10 a second in every run, which spreads 100 rooms over 15 s and 125 over 17 s. The shedder never came on, and no sabotage started while it was on.
- What players see is right. Every player in a room with a public sabotage was told, within 2 ms of the rest of their team (that is the fan-out time; it is measured per room because the start cap spreads the rooms themselves over 15 s, so a server-wide first-to-last number would only measure the cap). Each whisper reached one player and nobody else (the scenario checks every player in every room). Every shuffled player was back on their own console afterwards.
- The cost is small: tick p95 in the storm was at most 1.7 ms above steady play at the same size. The tight number is the base load, not the sabotages. At 500 players steady play alone takes 17.2 ms of the 20 ms tick budget, and two of the three storm runs were at 18.1 and 18.2. Risk 1 above gets worse with 125 teams, so anything Phase 2 adds should stay event-driven and cost nothing per tick.
- "Test sees it start, player has it" starts from a 25 ms poll in the test, so read it as plus or minus 25 ms.

**What failed first, and what I changed.** My first runs at 400 players failed: 0 of 100 rooms started their sabotage. The load shedder came on right after the trigger and never went off in the 180 s the test waited, while the loop's own lag was normal (p95 about 13 ms). There were two causes, both mine.
1. The shedder took the maximum of the last five one-second p95 readings, not the p95 of the 5 s window the spec asks for. In the test process each tick, plus the 400 clients reading its broadcast, stalls the loop for about 30 ms, so that number sat at 30 to 35 ms all the time and was never below the 30 ms limit for the 10 s it needs to switch off. Fix (e4c37be): the manager reads the lag from its own 20 ms timer and the gate takes the p95 of every sample of the 5 s window. One long stall is one sample among about 250 and does not shed; a loop that is late more than 5% of the time does. The limits did not change (30 ms, 5 s, 10 s). Two unit tests pin this down.
2. My first test hook switched off the Director's jitter and put the event closer than the 6 s lead of its line, so every room spoke in the same tick (one tick took 201 ms). The hook now leaves the jitter to the Director and puts the event 7 s ahead, like a scheduled one.

**What it does not show.**
- Load shedding under real overload. The shedder never came on in these runs, so that path is covered by unit tests (the gate and the Director) only.
- The storm is a synthetic worst case. The Director spaces events 8 to 12 minutes apart in each room, so real peaks are far lower.
- Real browsers. The cinematic, the overlays and the typing are simulated sockets; their cost is on the players' own devices.

## Core scenarios after Phase 1

Re-run on 2026-11-18 on the final code, to check nothing regressed. All PASS except full-sim, which fails the one check it already failed before (note under the table).

| Scenario | After Phase 1 | Report above |
| --- | --- | --- |
| steady 60 s, 400 players | tick p95 12.28 ms, lag p95 13.1 ms, ping p95 16.7 ms, errors 0 | 13.66 / 16.1 / 25.6 |
| steady 60 s, 500 players | tick p95 17.19 ms, lag p95 16.0 ms, ping p95 22.3 ms, errors 0 | not run |
| soak 4 min, 400 players | tick p95 11.65 ms, lag p95 13.2 ms, heap -1.8% from minute 2, handles 801 to 801 | 30 min soak: 17.21 / 18.3, heap +2.1% |
| stampede | 400/400 connected, 0 failed logins | login p95 140 / 135 ms (one run) |
| full-sim, 100 teams x 4 bots at 40x | 100/100 won, 0 stuck, 16/16 on every team, room errors 0, leaks 0 (724,208 payloads), tick p95/max 8.21 / 32.78 ms, RSS +120.1 MB, submit p95 280.5 ms over 2,451 submits: FAIL on that one check | same FAIL, submit p95 620.2 ms; tick 19.12 / 47.26 ms; RSS +87.6 MB |

Stampede login p95 on this laptop varies a lot between identical runs (the same build gave 130 to 417 ms), so I compared with the commit before the sabotage work (985cacf), runs interleaved. Production build, rebuilt from each commit, 3 runs each: 176 to 388 ms before, 130 to 417 ms after. In-process, 8 runs each: 137 to 352 ms before (median 186), 142 to 360 ms after (median 245). The ranges overlap, 8 runs cannot tell a difference of that size from noise, and the production build, which is what the event runs, shows none.

The full-sim run fails only its submit latency check, as it did before Phase 1: 280.5 ms now, 620.2 ms in the table at the top, limit 100. That number is the bots' own round trip to a server in the same process as all 400 of them, so it moves a lot between runs, and I did not try to fix it here. Every other contract passes. The Director is on in this simulation (intensity 1), so the sabotages are in its deck, but the script does not count which events ran: this run shows they cause no leaks, errors or stuck rooms, not how many fired.

## Sabotage storm with all eight sabotages, and core scenarios after Phase 2

Run 2026-11-19 on the same laptop (Ryzen 5 5600H, 12 threads, Node v22.15.1, Windows 11), server in the test process with the clients (pessimistic). Appended by hand; `loadtest:all` overwrites this file.

```
npx tsx scripts/loadtest.ts --scenario sabotage-storm --sockets 400
npx tsx scripts/loadtest.ts --scenario sabotage-storm --sockets 500
```

**What changed in the scenario.** Every room is due a sabotage in the same second, now an eighth each of all eight: Humiliation Lock, Console Shuffle, Private Lies, Fake Victory, Corner Huddle, Detained, Plate Order and Fire Floor. The bots send presence at 10 Hz from a position they walk (70 px/s, under the server's 120 px/s limit), so the server's speed check is exercised for real. They walk into the huddle corner or to the cell (two rescuers) and send `hold:start`, drop a hold for a beat now and then like a laggy client (`hold:end` then `hold:start` again), wait beside their plate until it is their turn, then step on and stay, and four in five flee a burning floor. Arriving somewhere is also reported with `sabotage:pos`, as the client does. New check: at least 90% of the huddles, cells and plate orders must be beaten by the bots.

Four runs, all PASS: two at 400 players and two at 500. The second run of each is on the final code, after the position fix in the review below.

| | 400 players, 100 rooms | 500 players, 125 rooms |
| --- | --- | --- |
| Rooms that started their sabotage | 100/100 both runs | 125/125 both runs |
| Last start after the trigger, most starts in one second (cap 10) | 15.8 to 16.0 s, 10 | 17.3 to 17.7 s, 10 |
| Load shedder | never on; the lag it saw peaked at 15.6 to 15.8 ms (limit 30) | never on; peaked at 16.5 to 17.3 ms |
| Players told of a public sabotage | 348/348 | 436/436 |
| Fan-out inside a room (first to last player told), max | 0.5 to 1.8 ms | 1.6 ms |
| Start to delivery, p50 / p95 | 4.4 to 4.9 / 14 to 16.1 ms | 7 to 7.7 / 19.9 to 20.6 ms |
| Corner Huddle, Detained, Plate Order beaten | 12/12, 12/12, 12/12 | 16/16, 15/15, 15/15 |
| Fire Floor ran its course, rooms melted | 12/12, 0 | 15/15, 0 |
| Hold and position inputs (final run) | 161 `sabotage:pos`, 102 `hold:start`, 30 jitter releases, 0 refused | 200, 133, 39, 0 refused (1 `no_sabotage`: a step reported just after the end) |
| Errors | 0 | 0 |
| Event-loop lag p95 (max) | 13.6 ms (27.9 to 30.9) | 14 to 14.9 ms (32.1 to 45.5) |
| Server tick p95 (max), budget 20 ms | 13.05 to 14.03 ms (20.8 to 21.4) | 16.31 to 17.18 ms (22.1 to 28.1) |

**Core scenarios re-run after Phase 2** (2026-11-19, before the final position fix, which adds one map lookup per position report):

| Scenario | After Phase 2 | After Phase 1 |
| --- | --- | --- |
| steady 60 s, 400 players | PASS: tick p95 10.97 ms, lag p95 12.6 ms, ping p95 22 ms, errors 0 | 12.28 / 13.1 / 16.7 |
| steady 60 s, 500 players | PASS: tick p95 16.91 ms, lag p95 14.8 ms, ping p95 29.1 ms, errors 0 | 17.19 / 16.0 / 22.3 |
| soak 4 min, 400 players | PASS: tick p95 11.51 ms, lag p95 12.9 ms, heap -1.7% from minute 2, handles 801 to 801, timers 805 to 822 | 11.65 / 13.2, heap -1.8% |
| stampede, production build / in-process | PASS: 400/400, login p95 128.2 / 202 ms, server lag p95 55.6 / 12.5 ms | PASS |
| submit-burst | PASS: submit p95 50.1 ms, 0 mismatches | FAIL in the first table (117.6 ms) |
| crisis-storm | FAIL on tick p95 only: 37.6 ms (max 40.7) against 20; every event and meltdown delivered | the same check failed before Phase 2: 42.2 ms in the first table |
| full-sim, 100 teams x 4 bots at 40x | FAIL on submit p95 only: 236 ms over 2,487 submits; 100/100 won, 0 stuck, 16/16 on every team, room errors 0, leaks 0, tick p95/max 9.9 / 57.7 ms | the same single check failed after Phase 1 (280.5 ms) |

**Reading.**
- The four world sabotages cost almost nothing on the server. They have no timers of their own. Hold progress is a deadline checked in the room tick, and only the room running the sabotage does that work. A position report costs one distance check, plus a zone or plate check when a sabotage is running. At the same size, storm tick p95 was within about 1 ms of steady play (13 to 14 vs 11 to 12.3 ms at 400; 16.3 to 17.2 vs 16.9 to 17.2 ms at 500).
- Players see the right thing. Every player in a room with a public sabotage was told, within 2 ms of the rest of the team. All 82 huddles, cells and plate orders were beaten by bots that hold with simulated lag jitter. No hold or step was refused for a believable position.
- The timer count in the soak went from 805 to 822. The server adds no timers for sabotages, so this is most likely calls still in flight in the clients that share the process. The pass rule is on heap and handles; both were flat.
- full-sim's bots never walk or hold. With the world sabotages on, the first run ended 64 won and 36 meltdowns, because a failed Corner Huddle is a meltdown from Zone 2 (still room errors 0, leaks 0). The script now switches the four world sabotages off, like the full-game leak test; sabotage-storm covers them with bots that walk. The row above is that run.
- crisis-storm still fails its tick budget when every room gets an event in the same tick. That was already so before Phase 2, and the sabotage start cap (10 a second) exists so that sabotages never do this.

**What the laptop can and cannot take.**
- It can: 400 players, and 500 in these runs, with all eight sabotages, including the worst case of every room due one in the same second, with 0 errors and the shedder never needed.
- It cannot promise a margin at 500. Steady play alone takes 17 ms of the 20 ms tick budget at 500 players, and the storm peaked at 28 ms. One background job (an antivirus scan, a browser on the host) could push it over. At 400 the margin is about 30%.
- It cannot take a crisis in every room in the same tick (crisis-storm, 37.6 ms). Real play spreads the Director's events 8 to 12 minutes apart per room, so this is a synthetic worst case.
- Not shown: real browsers (the world drawing adds at most about 200 small rectangles a frame on the players' own devices, during a fire), a real venue Wi-Fi, and load shedding under real overload (it never came on).

## Adaptive presence, before and after

Added 2026-11-19 by hand; `loadtest:all` overwrites this file. Presence now goes out only when something changed, as changed fields only, at 10/s while moving or during a world sabotage, 5/s otherwise, plus a 1/s full-state heartbeat when still (docs/PROTOCOL.md, "Presence"; numbers in `PRESENCE`, `packages/shared/src/constants.ts`). The bots in `scripts/loadtest.ts` use the browser's own sender: each wanders by its console 3 s of every 10 and stands still the rest; in sabotage-storm they walk to corners, cells and plates as before.

Every scenario row now ends with `presence out N msg/s, K KiB/s over S s`: the `presence:state` packets the server sent, counted at the bots from the raw socket.io packets (exact text size; packets dropped as volatile are not counted), over the time presence flowed. full-sim says n/a: its bots run in `sim-full.ts`.

**Before** is worked out from the old code, not measured: the reports above never counted presence. Every old bot sent a full state 10 times a second with a random spot, so every room changed in every 250 ms tick: 4 batches a second of 4 players (about 382 bytes each) to 4 sockets = 16 messages and about 6 KiB a second per room. In the other direction the bots sent 10 messages a second each (88 bytes), which the new rows do not measure.

| Scenario | Server presence out, before (computed) | Server presence out, after | Tick p95 / lag p95, before (last measured) | Tick p95 / lag p95, after |
| --- | --- | --- | --- | --- |
| steady 60 s, 400 players | 1,600 msg/s, 596.9 KiB/s | to be filled after the run | 10.97 / 12.6 ms | to be filled after the run |
| steady 60 s, 500 players | 2,000 msg/s, 746.1 KiB/s | to be filled after the run | 16.91 / 14.8 ms | to be filled after the run |
| sabotage-storm, 400 players | 1,600 msg/s, 596.9 KiB/s | to be filled after the run | 13.05 to 14.03 / 13.6 ms | to be filled after the run |
| sabotage-storm, 500 players | 2,000 msg/s, 746.1 KiB/s | to be filled after the run | 16.31 to 17.18 / 14 to 14.9 ms | to be filled after the run |
| Bots to server (not measured by the script) | 4,000 msg/s, 343.8 KiB/s at 400; 5,000 msg/s, 429.7 KiB/s at 500 | to be filled after the run | | |

```
npx tsx scripts/loadtest.ts --scenario steady --sockets 400
npx tsx scripts/loadtest.ts --scenario steady --sockets 500
npx tsx scripts/loadtest.ts --scenario sabotage-storm --sockets 400
npx tsx scripts/loadtest.ts --scenario sabotage-storm --sockets 500
```

Also check in the sabotage-storm rows that the huddles, cells and plate orders are still beaten (at least 90%) with 0 refused hold and position inputs: the world bots now report their position only when it changes, plus the heartbeat, and fast for the whole room while a world sabotage runs.
