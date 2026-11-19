# The Director & MURPHY AI

## Overview

The Director is SCRAM's dynamic game master and crisis engine, voiced by the rogue facility AI **MURPHY**. It maintains tension, balances team pacing, and injects cooperative crises while strictly adhering to mathematical fairness contracts.

---

## 1. Budget Fairness Contract

Every team in the event is allocated an identical crisis budget:
- **Crisis Points**: 60 points max
- **Console Lock Budget**: 240 seconds max
- **Crisis Event Count**: 14 events max

Once a team exhausts its budget (typically after ~2.5 hours of gameplay), the Director ceases spawning mechanical crises. MURPHY continues to converse with the team using ambient dialogue.

---

## 2. Telegraphing & Warning Timing

No crisis ever hits a team without fair advance warning:

```
[MURPHY Dialogue]  ───>  [Director Telegraph Alert]  ───>  [Crisis Starts]  ───>  [Relax Gap]
(Avatar speaks)          (HUD countdown: 8-12s ahead)     (Duration: 30-60s)     (Min 90s gap)
```

1. **MURPHY Speech**: MURPHY announces impending failures with distinct typed microcopy and avatar expressions.
2. **Telegraph Alert**: `director:telegraph` event alerts the team 8–12 seconds before any effect begins.
3. **Relax Gap**: After a crisis ends, teams receive a guaranteed relax period (minimum 90 seconds) before another crisis can trigger. Crises never overlap.

---

## 3. Crisis Archetypes

| Crisis Type | Target / Impact | Counterplay / Ability |
| --- | --- | --- |
| `console_lock` | Locks 1 player's terminal for 30–60s | Hacker `override` cancels immediately; or team uses Aux Console |
| `sensor_noise` | Scrambles operator gauges and readouts | Safety Officer `forecast` or manual cross-check |
| `drift_spike` | Temporarily accelerates instability drift | Operator `hold_the_line` freezes drift for 45s |
| `scramble` | Shuffles puzzle block order on console | Team visual communication and coordination |
| `panic_mode` | Flashing alarms, siren UI, rapid clock tick | Engineer `field_repair` relieves gauge pressure |

---

## 4. Adaptive Pacing & Mercy Deferrals

The Director monitors real-time solving velocity, mistake streaks, and time remaining:
- **Fast Teams**: Director maintains rhythm (crisis every ~8–10 minutes) to keep adrenaline high.
- **Average Teams**: Paced at 1 crisis every 10–12 minutes.
- **Struggling / Stuck Teams**: When a team has accumulated wrong answers or is close to meltdown, the Director engages **Mercy Deferrals**. Planned crises are withheld or deferred until the team stabilizes. A stuck team is never punished harder than an average team.

---

## 5. Sabotages

Eight of MURPHY's tricks are Director events too. The design and the defaults are in `docs/SABOTAGE_SPEC.md`; every number is in `apps/server/src/sabotage.config.ts`. The Director still decides **when**; the handler for the sabotage in `apps/server/src/sabotage.ts` (Phase 1) or `apps/server/src/sabotageWorld.ts` (the four with world objects) decides **what** happens to the room.

| Event type | What it does | Zones | Players online | Counterplay |
| --- | --- | --- | --- | --- |
| `humiliation_lock` | Locks one random online player's console until they type MURPHY's sentence 3 times in a row. Auto-release after 90 s. | 1 to 4 (rare in 1) | 1 | Type it. A wrong try starts the count over. Override and Field Repair do not break it. |
| `console_shuffle` | Every online player's console rotates one seat for 30 s. | 2 to 4 | 3 | Read the panels out loud. Ends by itself. |
| `private_lies` | One random online player is whispered a lie and gets a fake red button. Nothing about it reaches anyone else: no telegraph, no `director:event`, and the whisper is not in the shared lines (the Director's usual warning line still comes first). | 2 to 4 | 2 | Do not press it: +3 instability, and MURPHY tells the team. The lie expires after 45 s. |
| `fake_victory` | A fake "SCRAM COMPLETE" cinematic for 8 s, then MURPHY laughs. Cosmetic. Once per team, ever. | after Zone 2 is complete | 1 | None. |
| `corner_huddle` | A glowing corner appears by the ladder or the lift. Every player online when it starts must stand in it and hold, all at once, for 3 s. Window 25 s in Zone 2, 10 s in Zones 3 and 4. | 2 to 4 | 2 | Walk there and hold E (or the mouse) together. Fail is a meltdown (per zone in `failMode`; `instability` adds 25 instead). |
| `detained` | One random online player is locked in a cell for 30 s: cannot move, open a console, submit or use an ability. | 3 and 4 | 3 | Two teammates hold at the cell door together for 3 s. Not freed: +10 instability, and the prisoner is let go. |
| `plate_order` | Four plates, one per role, spread over the four rooms or clustered in one, and one of 4 fixed orders shown to one random online player only (the reader, who must tell the rest). Window 60 s (Zones 1 and 2) or 30 s. | 1 to 4 | 4 (all roles) | Step on your own plate in turn and stay on it. Out of turn: +1 or +2.5 and the order starts over. Time out: +20 or +30. |
| `fire_floor` | 8 s warning, then one floor burns for 20 s (an overlay only). | 3 and 4 | 2 | Leave the floor by the ladder or the lift. +2 instability for each online player still on it at the end. |

How they differ from the crises above:
- A sabotage spends one event from the budget and no points and no lock seconds, so the fairness contract in section 1 is unchanged.
- The weight comes from the zone and from the players online (a player who is away never counts against the team). If it is 0 when the event falls due (wrong zone, too few players, kill switch, load shedding) the free `flicker` takes its place. `fake_victory` is never dealt: the room starts it after the Nth correct submit of Zone 3 or 4 (N drawn per team, 2 to 6), and it waits for the next correct submit if anything else is going on. While it runs the Director says and starts nothing.
- Valves, shared by the whole server: at most `startCapPerSecond` (10) rooms start a sabotage in the same second (a blocked room asks again 1 s later), each room waits a random 0 to 3 s before its line and telegraph, and no new sabotage starts while the event-loop lag p95 over 5 s is above 30 ms, until it has stayed below for 10 s.
- One sabotage at a time per room. A pause stops their clocks, except the shuffle and the four world sabotages, which end (everyone goes back to their own console, and the corner, cell, plates or fire go away). A server restart cancels the world sabotages too. Cancelled sabotages (pause, room closed, game over, `sabotage cancel-all`) cost nothing and say nothing.
- When an event falls due the Director chooses among the sabotages the room allows right now (zone, players online, kill switch, load shedding), so a room with four players in Zone 3 can be dealt any of the eight except Fake Victory.
- Operator: `npm run admin -- sabotage status`, `on`, `off` and `cancel-all`, each with an optional sabotage id.
