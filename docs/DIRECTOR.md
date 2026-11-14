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
