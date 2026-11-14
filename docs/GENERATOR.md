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

## 3. Difficulty Balancing & Reports

The generator balances total cognitive cost across all teams to within 10% of the target budget (138.4 points for 4 zones):
- Core puzzle: ~10 cost points (~15 min par).
- Meta puzzle: ~5 cost points (~8 min par).
- Par time: `parSeconds = clamp(90 * cost, 300, 1800)`.

Generation produces 4 automated audit reports in `data/packs/reports/`:
- `difficulty_report.json`: Cost distributions, par times, and team budget deviations.
- `quirk_report.json`: Verification of 100% quirk bite rate.
- `solvability_report.json`: Automated solver verification for every instance.
- `uniqueness_report.json`: Pairwise similarity analysis and cross-team collision checks.

---

## 4. Leak Rules Enforced by the Generator

- No console text or prompt may contain any plain answer string.
- SCRAM keys and zone fragments never appear in plain text within console blocks.
- Console strings never equal puzzle titles, concepts, prompts, or hints.
- File attachments (CSV, SQL, hexdumps) are written to `<team_dir>/files/<instanceId>/` with sanitized filenames.
