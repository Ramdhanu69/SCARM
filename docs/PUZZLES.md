# SCRAM Puzzle System & Mechanics

## 1. Role Specialization

Every team consists of 4 roles. Each role sees a unique perspective on puzzles and holds unique console abilities:

| Role | Console Specialty | Team Ability |
| --- | --- | --- |
| **ENGINEER** | Physical schematics, piping, graphs, mechanical state | `field_repair`: Cancels an active Director crisis, or reduces reactor instability by 4 points |
| **OPERATOR** | Electrical power budgets, sensor streams, telemetry | `hold_the_line`: Freezes instability drift for 60s |
| **HACKER** | Binary memory dumps, SAT panels, legacy assembly | `override`: Clears an active console lockout, raising an alarm penalty (+3 instability) |
| **SAFETY_OFFICER** | Incident database logs, FA automata, lock sequences | `forecast`: Reveals upcoming Director crisis telemetry (240s horizon) |

If a team has fewer than 4 players, unclaimed roles can be operated through the **Aux Console** feature (subject to console switch cooldowns).

---

## 2. Difficulty Calibration: The Gentle Profile

Event packs are generated using the **Gentle Profile** (default in `scram_gen`), calibrated for a general college crowd so students can ramp up smoothly without stalling on the opening puzzles:

- **Core Puzzle Target**: 4.0 to 5.0 cost points (par 6 to 8 minutes).
- **Zone Meta Target**: 2.0 to 3.0 cost points (par 3 to 4 minutes).
- **Total Team Event Target**: ~63.58 cost points across 4 zones (~95 minutes total par).
- **Reduced Distractor Footprint**: Supplemental distractor blocks are minimized to 1–2 per puzzle (from 4–8 noisy blocks), preventing cognitive overload.
- **Explicit Quirk Communication**: Each puzzle features at most one non-obvious twist, explicitly stated in plain words in the Safety Officer's reference manual.
- **Approachability Ordering**: Zone 1 exclusively selects from the most approachable archetypes (`control_rods`, `sensor_drift`, `power_budget`, `breaker_panel`). The hardest archetypes are reserved for later zones.

---

## 3. Core Puzzle Templates (10 Archetypes)

Each zone contains 3 core puzzles and 1 zone meta puzzle.

### Tier 1: Approachable Archetypes (Eligible for Zone 1)

1. **control_rods (Topological Sort)**:
   - *Theme*: Directed acyclic graph of control rod dependencies.
   - *Gentle Scale*: 5–8 rods, 3–6 log entries.
   - *Twist / Quirk*: Priority interlock override: rods flagged with priority inversion take precedence over nominal topological rank, stated plainly in Safety Officer documentation.
   - *Target Cost*: 4.0 to 4.7 points (par ~6 to 7 min).

2. **sensor_drift (Data Analysis / Time Series)**:
   - *Theme*: Multi-channel telemetry time series with calibration offsets.
   - *Gentle Scale*: 4–7 sensors, 8–12 sample ticks.
   - *Twist / Quirk*: Non-linear drift rate: faulty sensors diverge at $\ge 3.0$ units/tick after warm-up calibration, while noisy but healthy sensors fluctuate within $\pm 1.0$.
   - *Target Cost*: 4.0 to 4.9 points (par ~6 to 7.5 min).

3. **power_budget (0/1 Knapsack)**:
   - *Theme*: Subsystem bus power allocation under peak megawatt caps.
   - *Gentle Scale*: 5–8 subsystem loads, 1–4 dynamic modifiers.
   - *Twist / Quirk*: Reactive surge impedance: coupling penalty applies when inductive subsystems run concurrently, as clearly stated in Safety rules.
   - *Target Cost*: 3.9 to 4.8 points (par ~6 to 7.5 min).

4. **breaker_panel (Boolean Logic / SAT)**:
   - *Theme*: Logic switch array satisfying interlock clauses.
   - *Gentle Scale*: 5–8 switch breakers, 3–6 logic clauses.
   - *Twist / Quirk*: Ground fault trip: activating odd-numbered auxiliary breakers requires an even master ground line.
   - *Target Cost*: 3.9 to 4.8 points (par ~6 to 7.5 min).

### Tier 2: Intermediate Archetypes

5. **pump_standoff (Resource Allocation / Deadlock Detection)**:
   - *Theme*: Multi-pump mutex allocation and wait-for dependency graphs.
   - *Gentle Scale*: 6–9 processes, 2–5 cross-held locks.
   - *Twist / Quirk*: Preemption priority: terminating the designated sentinel pump breaks cycle deadlocks without triggering emergency trip alarms.
   - *Target Cost*: 4.0 to 4.8 points (par ~6 to 7.5 min).

6. **door_lock (Finite State Automata)**:
   - *Theme*: State transition diagrams accepting secure sequence codes.
   - *Gentle Scale*: 8–11 states, 4–7 transition tokens.
   - *Twist / Quirk*: Trap state avoidance: certain transition tokens recycle to a reset state unless prefaced by an escape token.
   - *Target Cost*: 3.7 to 4.4 points (par ~5.5 to 6.5 min).

### Tier 3: Hardest Archetypes (Later Zones Only)

7. **coolant_network (Max Flow / Min Cut)**:
   - *Theme*: Pipe hydraulic network with directional flow valves.
   - *Gentle Scale*: 4–7 junctions, 2–5 bypass valves.
   - *Twist / Quirk*: Thermal choke capacity: high-temperature return loops restrict maximum throughput to 80% of rated nominal capacity.
   - *Target Cost*: 3.6 to 4.7 points (par ~5.5 to 7 min).

8. **incident_db (SQL Forensics)**:
   - *Theme*: SQLite incident logs and sensor anomaly tables.
   - *Gentle Scale*: 5–8 sensor channels, 8–11 incident time slots.
   - *Twist / Quirk*: Clock skew offset: maintenance logs recorded during UTC daylight shift carry a +60s timestamp divergence.
   - *Target Cost*: 3.9 to 4.4 points (par ~6 to 6.5 min).

9. **packet_forensics (Checksums & Hex)**:
   - *Theme*: Corrupted telemetry frames and binary buffer analysis.
   - *Gentle Scale*: 4–7 packets, 10–14 payload bytes.
   - *Twist / Quirk*: CRC-8 generator polynomial variation or inverted parity header.
   - *Target Cost*: 4.5 to 5.4 points (par ~7 to 8 min).

10. **legacy_controller (Virtual Machine)**:
    - *Theme*: Custom stack/register bytecode disassembly and trace.
    - *Gentle Scale*: 4–7 instructions in loop body, 2–5 execution iterations.
    - *Twist / Quirk*: Two's complement wraparound or arithmetic shift register quirk.
    - *Target Cost*: 3.5 to 4.2 points (par ~5.5 to 6.5 min).

---

## 4. Zone Meta Puzzles (3 Meta Types)

Solving a core puzzle awards an encrypted 6-letter **Fragment** to one of the team's role inventories. The 3 fragments in each zone are combined to solve the zone meta:

1. **meta_taps (Position Offsets & Stride)**:
   - Extracts characters by following index stride patterns across fragment strings.
   - *Gentle Scale*: 4–7 taps.
   - *Target Cost*: 1.9 to 2.5 points (par ~3 to 4 min).

2. **meta_cipher (House-Alphabet Vigenère)**:
   - Decodes transmission codes using fragments as polyalphabetic keystreams over a 26-symbol alphabet.
   - *Gentle Scale*: 3–6 key characters.
   - *Target Cost*: 2.0 to 2.9 points (par ~3 to 4.5 min).

3. **meta_lookup (Substitution & Component Weights)**:
   - Cross-references fragment tokens with subsystem component weight tables to produce an authorization coordinate.
   - *Gentle Scale*: 3–6 component weights.
   - *Target Cost*: 2.2 to 3.1 points (par ~3.5 to 4.5 min).

---

## 5. The Final SCRAM Sequence

1. Solving a zone meta awards a zone key (e.g. `KEY-7Q2K-M4XD`) to the zone's key owner role.
2. When all zones are cleared, `view.scram.ready` activates.
3. All 4 roles must insert their respective keys into the console (`scram:insertKey`).
4. Once all 4 keys are inserted, the synchronized turn window opens: default 5 seconds (`scramWindowMs`), plus 4 seconds per missing human player (`scramWindowPerMissingMs`).
5. All 4 keys must be turned via `scram:turn` within this window to trigger emergency shutdown and secure a **WIN**. If the window expires before all keys turn, reactor instability increases (+5) and keys reset.

---

## 6. Records and the Manual (zones that connect)

1. **Collect (Zones 1 to 3).** Every core puzzle solved in the first three zones a team plays unlocks one named **record**, a small number such as "Coolant Constant: 7". Nothing in Zones 1 and 2 depends on records, so they stay exactly as easy as before. Metas unlock no record.
2. **The Manual.** Each console has a small **Manual** tab (right-hand side of the console) listing the records it sees, name and value, and a short "New Manual entry" toast appears when one unlocks. A record is shown on the console that solved its puzzle only, but on every console while that console has nobody online. Operators can show every record to everyone (`GAME.records.visibility = 'team'`).
3. **Use (Zones 3 and 4).** A Zone 3 or 4 puzzle whose answer is a whole number names one record from an earlier zone in its answer prompt and says what to do with it, for example: "Then add the Coolant Constant from your team's Manual to that number and enter the sum (format: 57)." The puzzle itself is the usual template; only the final number changes (plus or minus the record). Zone 3 uses records of Zones 1 and 2, Zone 4 those of Zones 1 to 3. Puzzles answered with bits, lists or codes (breaker panel, control rods, door lock, pump standoff) use no record. Because the record usually sits on a teammate's console, the team has to talk: "who has the Coolant Constant?"
4. **Metas are not chained.** Each zone's meta still needs only its own fragments; making it also need the previous meta answer was left out (see docs/HANDOFF_SABOTAGE.md).

## 7. Honeypot

Every puzzle's console carries a hidden decoy answer, invisible to people but copied along when someone selects the whole console text and pastes it into an AI helper. It is never correct. Submitting it counts as an ordinary wrong answer and quietly flags the team for the operators (no visible reaction by default).
