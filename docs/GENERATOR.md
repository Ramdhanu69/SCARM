# SCRAM Puzzle Generator (`scram_gen`)

The SCRAM generator (`tools/generator/scram_gen`) is an offline Python 3.11 engine that generates balanced, leak-proof, deterministic puzzle packs for up to 50 teams.

---

## 1. Deterministic Seeding Hierarchy

Packs are 100% reproducible: the same `master_seed` and `team_seeds.csv` produce bit-identical JSON files across runs and platforms.

```
                  ┌───────────────────────┐
                  │   SCRAM_MASTER_SEED   │
                  └───────────┬───────────┘
                              │
               ┌──────────────┴──────────────┐
               ▼                             ▼
        Team PRNG Stream              Pack Salt (32 bytes)
    (hash(master, team_key))                 │
               │                             │
    ┌──────────┴──────────┐                  ▼
    ▼                     ▼             Instance IDs
Slot Streams         Zone Keys       (sha256(salt, ...))
(team, slot, k)
```

1. **Team PRNG Stream**: Independent sub-stream keyed by `(hash32(teamKey), hash32(slotId), variantIndex)`.
2. **Redraw Discipline**: If a puzzle fails a validity guard, the stream appends `teamAttempt * 64 + slotRetry` so one team's redraw never impacts other teams.
3. **No Cross-Team Collisions**: Each team receives an independent shuffle of templates and variants. Across 50 teams, 0 teams share an identical slot order.

---

## 2. Guard Contracts & Uniqueness Proofs

Every candidate puzzle must pass strict programmatic guards before being accepted into a pack:

1. **Uniqueness Proof**: The puzzle algorithm executes candidate perturbations and verifies that the canonical answer is the *strictly unique* solution.
2. **Quirk Bites (100%)**: The generator computes both the canonical answer and the "textbook/naive" answer. If `canonical == textbook`, the instance is rejected. 100% of generated puzzles require understanding the reactor quirk.
3. **Every Role Matters**: The solver harness verifies that removing any single role's console view makes the puzzle mathematically unsolvable.
4. **Variant Monotonicity**: Puzzles are generated across 3 variants (`easy`, `normal`, `hard`). A slot is rejected and redrawn unless:
   `cost(easy) <= cost(normal) <= cost(hard)`

---

## 3. Profiles and Difficulty Balancing

The generator provides two difficulty profiles selectable via `--profile {gentle,standard}` (default: `gentle`):

### Gentle Profile (Default for Events)
Calibrated specifically for a general college crowd so students do not stall on early puzzles. Puzzles are compact, supplemental distractor blocks are minimized to 1–2 per puzzle, and each puzzle contains at most one non-obvious twist stated in plain words in the Safety Officer's rule:
- **Core puzzle target**: 4.0 to 5.0 cost points (par 6 to 8 minutes).
- **Meta puzzle target**: 2.0 to 3.0 cost points (par 3 to 4 minutes).
- **Total team budget target**: 63.58 points across 4 zones (~95 min total par time).
- **Par calculation**: `parSeconds = clamp(90 * cost, 180, 1800)`.
- **Variant shift**: `gentle-normal` corresponds roughly to the old `standard-easy`, `gentle-easy` is simpler still, and `gentle-hard` corresponds roughly to the old `standard-normal`.

### Standard Profile (`--profile standard`)
The original high-complexity profile intended for competitive puzzle veterans:
- **Core puzzle target**: ~10 cost points (~15 min par).
- **Meta puzzle target**: ~5 cost points (~8 min par).
- **Total team budget target**: 138.4 points across 4 zones (~196 min total par time).
- **Par calculation**: `parSeconds = clamp(90 * cost, 300, 1800)`.

### Automated Audit Reports
Every generator run writes 4 automated verification reports to `data/packs/reports/`:
- `difficulty_report.json`: Cost distributions, par times, and team budget deviations (balanced within ±10% across all 50 teams).
- `quirk_report.json`: Verification of 100% quirk bite rate across all 13 templates.
- `solvability_report.json`: Automated solver verification for every instance (2,448 instances across 51 packs).
- `uniqueness_report.json`: Pairwise similarity analysis and cross-team collision checks (0 shared slot orders).

---

## 4. Template Difficulty Classification & Zone Ordering

To provide a smooth learning curve and ensure teams do not drop out or stall on the first room, templates are stratified into three difficulty tiers based on cognitive load, input space, and algorithmic complexity:

### Difficulty Tiers & Justification

| Tier | Templates | Rationale & Cognitive Model |
| --- | --- | --- |
| **Tier 1: Approachable** | `control_rods`<br>`sensor_drift`<br>`power_budget`<br>`breaker_panel` | **Direct visual/arithmetic reasoning**: Concepts are intuitive on first inspection. Topological order is a clean dependency chain; sensor drift is simple slope/reading comparison; power budget is basic bounded addition; breaker panel is basic boolean gate checks. Roles can divide work and solve within minutes without pencil-and-paper tracing. |
| **Tier 2: Intermediate** | `pump_standoff`<br>`door_lock` | **Graph state & transition tracking**: Pump standoff requires tracking multi-node wait-for cycles. Door lock requires tracing state transitions and alphabet tokens across finite automata. Noticeable step up in coordination, but straightforward once the state graph is drawn. |
| **Tier 3: Hardest** | `packet_forensics`<br>`legacy_controller`<br>`incident_db`<br>`coolant_network` | **Algorithmic execution & data manipulation**: Involves low-level bit operations (CRC-8, hex reconstruction), simulated virtual machine bytecode execution (stack/accumulator operations across multiple iterations), SQL gaps-and-islands queries, or network flow tracking (max flow / min cut). High potential for calculation slip-ups; best positioned in later zones when teams have established team communication. |

### Zone Assignment Rules
1. **Zone 1 Gatekeeper Rule**: The first zone a team plays (`zoneOrder[0]`) **must strictly select 3 templates exclusively from the Tier 1 Approachable pool** (`control_rods`, `sensor_drift`, `power_budget`, `breaker_panel`). Hardest templates are completely banned from Zone 1.
2. **Later Zones Partitioning**: Zones 2, 3, and 4 partition the remaining templates (the remaining Approachable template + Tier 2 Intermediate + Tier 3 Hardest), ensuring balanced progression throughout the event.
3. **Uniqueness Guarantee**: Despite the Zone 1 approachable constraint, permutations across the pool and variant assignments guarantee that **0 teams share an identical slot order** across all 50 teams.

---

## 5. Leak Rules Enforced by the Generator

- No console text or prompt may contain any plain answer string.
- SCRAM keys and zone fragments never appear in plain text within console blocks.
- Console strings never equal puzzle titles, concepts, prompts, or hints.
- File attachments (CSV, SQL, hexdumps) are written to `<team_dir>/files/<instanceId>/` with sanitized filenames.
- Outbound responses are subject to role-based filtering: removing any one role's console view makes the puzzle mathematically unsolvable.
