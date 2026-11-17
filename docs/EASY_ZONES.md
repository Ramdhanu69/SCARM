# Easy Zones: the guided relay design (Zone 1 and Zone 2)

Why: after a full day of playtesting, first-time players could not finish Zone 1. The puzzles were dense
(jargon, hidden traps, multi-step maths). Zone 1 and Zone 2 are redesigned from scratch to be easy and
guided. Zone 3 and Zone 4 are untouched (same templates, same difficulty, same bytes; see "Zone 3 and 4
stay identical" below).

"Zone 1" here means the **first zone a team plays** and "Zone 2" the second, whatever its internal id
(`Z1`..`Z4`, which is shuffled per team). Zone 3 and Zone 4 are the third and fourth zone played.

## Principles

1. **Guided relay.** Every console starts with a block called **Your job**: one job in plain words, and who to
   tell (`Your job: ... Tell the Hacker: ...`). The answer comes from a short chain of handoffs. One console's
   result is the key the next console needs. No console can solve alone; every role is essential.
2. **Small numbers, no hidden traps.** Two-digit readings and draws, a handful of rows, no rounding, no ties. No
   misleading hint is ever shown in these zones (the fourth hint string every instance must carry is a true,
   generic nudge). Every console also tells you, in its "Your job" block, what to do and whom to tell.
3. **One small step per console.** A step is one lookup, one comparison or one small addition. Not used here:
   windows or medians, CRC, SAT, knapsack, wraparound, rotation, keyed ciphers. (The Zone 2 meta swaps letters
   with a plain look-up table; there is no key to apply.)
4. **Zone 1 ramps by handoffs, Zone 2 adds one stated trap rule.**

| Slot | Zone 1 | Zone 2 |
|---|---|---|
| P1 | 2 handoffs | 3 handoffs + one stated trap rule |
| P2 | 3 handoffs | 3 to 4 handoffs + one stated trap rule |
| P3 | 3 handoffs + one extra rule | 4 handoffs + one stated trap rule |
| Meta | plain recipe: order, positions, direction | plain recipe: order, positions, letter swap table |

A **handoff** is a round of the relay: one or two consoles tell their finding to a console that needs it for its
next step. The count is the longest chain. Two consoles feeding one console at the same time are one handoff.
The **trap rule** is printed on the console that needs it, in capital letters where it matters
(`A pump marked OFFLINE is not waiting for anyone. Ignore its row.`), and the instances are built so that
ignoring it gives a wrong answer. It is a rule to remember, never a hidden fact.

Every answer is a **start-up code K**, a three-digit number from 101 to 199 (never the format example 123) found in
one console's code table. The code table has at least 6 codes, and K appears once on one console only, so a guess from
one console's table alone has a chance of at most 1 in 6, and no reading, limit, draw or count on any console can
be mistaken for it. (The two metas are the exception: their answer is a short word built from fragments.)

## The templates

All eight use one answer step (`s1`, a whole number). Roles never change between instances, so the console
briefing in the client can name them. Zone 1 and Zone 2 always have the same three puzzle types in the same
order (P1, P2, P3) so every team meets the same ramp; the numbers, names, tables and codes are drawn per team.

### Zone 1

**P1 `gauge_check` "Gauge Check (find the gauge outside its limits)"** (Sensor Drift, lite). 2 handoffs.
- Operator: the readings of the first group of gauges. *Tell the Safety Officer: every reading in your table.*
- Hacker: the readings of the second group. *Tell the Safety Officer: every reading in your table.*
- Safety Officer: the allowed lowest and highest value of every gauge. Exactly one reading is outside its
  limits. *Tell the Engineer: the name of that gauge.*
- Engineer: the start-up check, the loop in service (A or B) and a table gauge / Loop A code / Loop B code.
  K is the code of the faulty gauge in the column of the loop in service.
- Chain: Operator + Hacker -> Safety Officer -> Engineer.
- Example: Safety Officer limits Steam pressure 40-60, Tank level 20-50, Pump A speed 30-55, Feed water flow 25-45,
  Oil pressure 35-65. Readings: Steam 47, Tank 33, Pump A 41 (Operator), Feed water 52, Oil 50 (Hacker).
  Feed water flow, 52 is above 45, is the faulty gauge. Loop B is in service, its code is 147, so K = 147.

**P2 `rod_order` "Rod Order (insert the rods in the right order)"** (Control Rods relay). 3 handoffs.
- Engineer: the start-up check asks for the code of the rod that goes in Nth place. *Tell the Safety Officer: N.*
- Operator: which rods are IN and which are OUT. *Tell the Safety Officer: which rods are OUT.*
- Safety Officer: insertion rules ("R58 goes in before R27"). A rule counts only when BOTH its rods are OUT. With
  the rules that count the OUT rods have one order. *Tell the Hacker: the rod in place N.*
- Hacker: a code for every rod. *Tell the Engineer: the code of that rod.*
- Chain: (Engineer + Operator) -> Safety Officer -> Hacker -> Engineer.
- Example: rods R14 IN, R27 OUT, R33 OUT, R41 IN, R58 OUT. Rules: R58 before R27, R27 before R33 (count);
  R14 before R41, R33 before R41, R14 before R58 (ignored). Order R58, R27, R33. Place 2 is R27, its code is 164,
  so K = 164.

**P3 `power_cut` "Power Cut (find the first load to switch off)"** (Power Budget, lite). 3 handoffs + one extra rule.
- Engineer: the backup budget in kW; K is the code of the FIRST load that has to be cut. *Tell the Operator: the budget.*
- Safety Officer: the priority list. Extra rule: loads marked PROTECTED are switched on first, then the others
  by priority number. *Tell the Operator: the loads, one by one, in that order.*
- Operator: the kW draw of each load. Keep a running total in the order you hear. The first load that would take
  the total above the budget is cut, and so is every load after it. *Tell the Hacker: that first cut load.*
- Hacker: a code for every load. *Tell the Engineer: its code.*
- Chain: (Engineer + Safety Officer) -> Operator -> Hacker -> Engineer.
- Example: budget 78 kW. Draws: Feed pump 30, Control lights 10, Alarm panel 5, Fan A 20, Heater 25, Radio 5.
  Priority 1 Feed pump, 2 Alarm panel, 3 Control lights, 4 Fan A, 5 Heater, 6 Radio (PROTECTED).
  Order: Radio, Feed pump, Alarm panel, Control lights, Fan A, Heater. Totals 5, 35, 40, 50, 70, 95. The Heater
  is the first load above 78, so K is the Heater's code. (No total ever equals the budget, so there is no tie.)

**Meta `meta_key_join` "Zone Key Join (build the zone key from three fragments)".** The three fragments the zone's
puzzles released sit in item lists. Three consoles each hold one step of the recipe (which console holds which
step changes per team; the console without a fragment always holds a step, and every console is essential):
(1) the order of the fragments by holder, (2) which letter positions to keep from every fragment, (3) whether
positions are counted from the LEFT or the RIGHT end. The answer is the kept letters, fragment after fragment, as
one word. The order is never the order in which the puzzles were solved, so skipping step (1) gives a wrong word.
Example: fragments Operator BRWLPD, Hacker HNVCJS, Engineer QXKZTM, order Operator-Hacker-Engineer, positions 2 and
5 from the left: RP NJ XT, so `RPNJXT`.

### Zone 2

**P1 `pump_circle` "Pump Circle (find the pumps that wait for each other)"** (Pump Standoff, lite). 3 handoffs + trap.
- Hacker: which pumps are ONLINE or OFFLINE. Trap rule: a pump marked OFFLINE is not waiting for anyone. *Tell the
  Operator: which pump is OFFLINE.*
- Operator: who each pump waits for. Exactly one circle of three online pumps wait for each other (A waits for B,
  B for C, C for A); a second circle contains the OFFLINE pump and is not real. *Tell the Safety Officer: the
  three pumps of the real circle.*
- Safety Officer: the restart rule (restart the LOWEST or the HIGHEST numbered pump of the circle). *Tell the
  Engineer: the pump to restart.*
- Engineer: a restart code for every pump. K is the code of that pump.
- Chain: Hacker -> Operator -> Safety Officer -> Engineer.
- Example: circle 12 -> 27 -> 44 -> 12 (all online); decoy circle 10 -> 52 -> 63 -> 10 with 52 OFFLINE; 31 waits for 12.
  Rule LOWEST: restart 12, its code is 157, so K = 157. (Ignoring the OFFLINE note gives pump 10 and a wrong code.)

**P2 `door_state` "Door Log (follow the door through its events)"** (Door Lock, lite). 3 to 4 handoffs + trap.
- Hacker: which card readers are ONLINE. Trap rule: ignore every log line from an OFFLINE reader. *Tell the Operator:
  which reader is OFFLINE.*
- Operator: the door's event log (time, reader, event) and the door number. *Tell the Safety Officer: the events
  that count, in order. Tell the Engineer: the door number.*
- Safety Officer: the door rules, a table with the four states LOCKED, ARMED, OPEN, ALARM and what each event does
  in each state, and the starting state. *Tell the Engineer: the final state.*
- Engineer: a code for each final state and door. K is the code of the final state for the door in the log.
- Chain: Hacker -> Operator -> Safety Officer -> Engineer (the Operator also tells the Engineer the door).
- Example: start LOCKED. Valid events CARD, CODE, CARD, TIMER (two lines from OFFLINE reader 3 are ignored).
  LOCKED -CARD-> ARMED -CODE-> OPEN -CARD-> OPEN -TIMER-> LOCKED. Final state LOCKED, door 2, code 161, K = 161.

**P3 `alarm_count` "Alarm Count (count the alarms in one area)"** (Incident Count, lite). 4 handoffs + trap.
- Engineer: K is the code for how many different alarms came from one area. *Tell the Hacker: the area.*
- Hacker: which area each sensor is in. *Tell the Operator: the sensors in that area.*
- Operator: the alarm log (time, sensor, alarm number; an alarm number can repeat). *Tell the Safety Officer: the
  alarm numbers on the rows of those sensors, repeats included.*
- Safety Officer: the counting rule (trap): count each different alarm number ONCE. *Tell the Engineer: how many.*
- Engineer: a table count -> code.
- Chain: Engineer -> Hacker -> Operator -> Safety Officer -> Engineer.
- Example: area Pump room, sensors S-11, S-17, S-23. Their rows carry alarms 302, 305, 302, 310, 305. Three different
  numbers, so the count is 3 (counting rows would give 5). The table gives K for 3.

**Meta `meta_key_swap` "Zone Key Swap (build the zone key and swap its letters)".** Like `meta_key_join`, but step (3) is a
swap table (all 26 letters, each one becomes a different letter, so no letter stays put) instead of a direction,
and positions always count from the left. Skipping the swap gives a wrong word, because no letter maps to itself.

## Guards (all enforced by the generator)

Per instance, in addition to the existing checks (reference solver, uniqueness, per-role sensitivity,
essential-only and Aux views, plaintext, determinism, lint):
- **Unique answer.** The structure proves exactly one faulty gauge, one legal order, one cut load, one real circle,
  one final state, one count.
- **Every role essential.** A perturbation of each of the four consoles alone changes the answer.
- **Not guessable from one console.** The answer appears on one console only, inside a table of at least 6 codes.
- **The stated rule bites.** The answer a solver gets by ignoring the stated rule (or the stated choice) differs.
- **Zone budget.** The sum of the zone's four par times stays inside the zone's time target (see below).
- **Monotonic ramp.** Normal-variant cost never goes down from P1 to P2 to P3 inside a zone.

## Cost model, par times and budgets

`par = clamp(round(cost x 90 s), 180 s, 1800 s)`. Par is a time target for a first-time team of four: it also
drives the Director's mercy and adaptive variant, never the score.

| Template | Cost (gentle) | Normal mean | Par |
|---|---|---|---|
| `gauge_check` | 1.4 + 0.28 gauges (4..7) | 2.80 | 4:12 |
| `rod_order` | 1.5 + 0.35 OUT rods (3..6) + 0.12 rules that do not count (2..5) | 3.25 | 4:53 |
| `power_cut` | 1.4 + 0.34 loads (6..9) | 3.77 | 5:40 |
| `meta_key_join` | 1.3 + 0.2 kept letters (2..5) | 1.90 | 3:00 (floor) |
| **Zone 1** | | **11.73** | **17.8 min** (target 15 to 20) |
| `pump_circle` | 2.2 + 0.33 pumps (6..9) | 4.51 | 6:46 |
| `door_state` | 2.9 + 0.38 events that count (4..7) + 0.15 lines of the OFFLINE reader (1..4) | 5.10 | 7:39 |
| `alarm_count` | 3.1 + 0.26 log rows (9..12) | 5.71 | 8:34 |
| `meta_key_swap` | 2.3 + 0.25 kept letters (2..5) | 3.06 | 4:36 |
| **Zone 2** | | **18.39** | **27.6 min** (target 25 to 30) |

The three variants of a template differ by at most 3 steps of one parameter, so easy, normal and hard are all
easy: they are close (hard costs 0.2 to 0.6 more than easy). The normal-variant mean of every template has its own
band (`cost_band` on the template, tested in `test_cost_scale`).

**Zone budget.** The sum of a zone's four par times must stay inside the time target of the zone: 15 to 20 minutes
for Zone 1 and 25 to 30 minutes for Zone 2 (`ZONE_PAR_MINUTES` in `easy.py`). The parameter ranges are chosen so
that even the largest possible draw fits (`test_easy_zones.py` proves it for both zones), so the budget never forces
a redraw. `lint_pack` re-checks it on every generated pack. **Ramp.** The normal-variant cost never goes down from P1
to P2 to P3; `build_slot` redraws a slot (a retry of that slot only) when it would, and `lint_pack` re-checks it.
**Team target.** `difficulty.target` is the expected cost of the two easy zones plus the expected cost of one
old zone (15.89) for each remaining zone: 61.87 for four zones (the old generator used 63.58).

Note: the par times of the old templates are unchanged, so on paper Zone 2 (about 27.6 min) is a little longer than
Zone 3 or Zone 4 (about 24 min each). That follows from the brief: Zone 2 has a time target of 25 to 30 minutes
and Zone 3 and Zone 4 must not change.

## Where it lives

- `tools/generator/scram_gen/easy.py`: shared base class (`Relay`), the zone table (`EASY_ZONES`), the par windows
  (`ZONE_PAR_MINUTES`), helpers.
- `tools/generator/scram_gen/templates/easy_*.py`: the eight templates (`easy_metas.py` holds the two metas).
- `assign.py` (`apply_easy_zones`), `packwriter.py` (target, par window, ramp, `easy_zone_errors`),
  `templates/__init__.py` (`EASY`), `__main__.py` (`--classic-zones`).
- Tests: `tools/generator/tests/test_easy_zones.py` (guards, naive solver, par windows, ramp) and
  `tools/generator/tests/test_legacy_zones.py` (Zone 3 and 4 byte identity).
- Client: `apps/client/src/console/guide.ts` (briefing and checklist text for the new puzzle types).
- Walk-through with generated examples: `docs/PUZZLE_GUIDE.md`, `npm run examples`.

## Zone 3 and 4 stay identical

The old `assign` is called unchanged with the legacy template list and the same random stream, so the whole plan
(zone order, templates, metas, key owners, fragment holders) is the old plan; only the templates and metas of the
first two zones played are replaced afterwards, without drawing any random number. Slot streams, fragments and keys
are keyed by slot id and team, not by position. Test: `test_legacy_zones.py` compares the zones played third and
fourth against SHA-256 fingerprints produced by the generator as it was before this change (commit `5c81fa8`,
dev seed 1234); it also checks that `--classic-zones` (old layout) reproduces the whole old pack byte for byte.
The only way a team's Zone 3 and 4 can differ from the old pack is a team-wide redraw: in the old generator
0 of 101 packs needed one, and the new rules (same ±10% window around the new target) make one equally rare.
