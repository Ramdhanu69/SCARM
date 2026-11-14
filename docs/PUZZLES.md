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

## 2. Core Puzzle Templates (10 Archetypes)

Each zone contains 3 core puzzles and 1 zone meta puzzle.

1. **control_rods (Topological Sort)**:
   - Directed acyclic graph of control rod dependencies.
   - Quirk: Deadlock cycles or inverted priority interlocks.
2. **coolant_network (Max Flow / Min Cut)**:
   - Pipe network with node capacities and directional valves.
   - Role files: CSV pipe flow tables.
3. **pump_standoff (OS Deadlock Detection)**:
   - Resource allocation graph with pumps and mutex locks.
   - Identifies cycle-breaking termination sets.
4. **power_budget (0/1 Knapsack)**:
   - Power distribution bus with critical vs auxiliary sub-systems.
   - Optimization under peak megawatt thresholds.
5. **breaker_panel (Boolean Logic / SAT)**:
   - Logic gate array and CNF constraints.
   - Identifies consistent switch assignments.
6. **incident_db (SQL Forensics)**:
   - SQLite incident logs and sensor anomaly tables.
   - Extracts correlated timestamps or culprit IDs.
7. **packet_forensics (Checksums & Hex)**:
   - Corrupted telemetry packets and hexdump buffers.
   - Recomputes CRC/checksums and reconstructs headers.
8. **door_lock (Finite State Automata)**:
   - Transition diagrams with alphabet tokens and trap states.
   - Computes minimum accepted input strings.
9. **sensor_drift (Data Analysis / Time Series)**:
   - Multi-channel sensor CSV readings with calibration offsets.
   - Isolates malfunctioning sensors by slope divergence.
10. **legacy_controller (Virtual Machine)**:
    - Custom stack/register bytecode disassembly.
    - Traces execution to find terminating register values.

---

## 3. Zone Meta Puzzles (3 Meta Types)

Solving a core puzzle awards an encrypted 6-letter **Fragment** to one of the team's role inventories. The 3 fragments in each zone are combined to solve the zone meta:

1. **meta_taps**: Position indices and ordering offsets.
2. **meta_cipher**: Custom-alphabet Vigenère cipher keyed by fragments.
3. **meta_lookup**: Weighted substitution matrix over component identifiers.

---

## 4. The Final SCRAM Sequence

1. Solving a zone meta awards a zone key (e.g. `KEY-7Q2K-M4XD`) to the zone's key owner role.
2. When all zones are cleared, `view.scram.ready` activates.
3. All 4 roles must insert their respective keys into the console (`scram:insertKey`).
4. Once all 4 keys are inserted, the synchronized turn window opens: default 5 seconds (`scramWindowMs`), plus 4 seconds per missing human player (`scramWindowPerMissingMs`).
5. All 4 keys must be turned via `scram:turn` within this window to trigger emergency shutdown and secure a **WIN**. If the window expires before all keys turn, reactor instability increases (+5) and keys reset.
