# SCRAM backend: progress

Status as of 2026-11-14. The folder is a git repository (branch `main`); everything from this run is
left uncommitted on purpose. From R3 onward the work is done serially by one engineer, with no subagents.

| Milestone | Status |
| --- | --- |
| M1-M5, M8, M9 server (protocol, rooms, gauge, puzzles, Director, scoring, persistence) | Done, 63 vitest tests |
| R0 orient, baseline green | Done |
| R1 generator core (`tools/generator/scram_gen`) | Done |
| R2 templates | Done: 10 core + 3 metas, all green in the shared harness (see inventory) |
| R3 assignment, uniqueness, difficulty, reports | Done, verified at 50 teams |
| R4 scripts | Done: `import-teams`, `export-seeds`, `admin`, `backup`, `restore`, `docs-protocol`, `sim-director`, verified with `scripts.test.ts` (4/4) |
| R5 bots, sim:full, loadtest | Done: `bots.ts` (50 teams + solo dev helper), `loadtest.ts` (200 sockets churn), `sim-full.ts` (200 bots, mid-run restore, 0 leaks, tick/memory assertions) |
| R6 deploy, docs, demo | Done: `deploy/` (`start-lan.ps1`, `scram.service`, `Caddyfile`, `FIREWALL.md`), complete docs (`README.md`, `OPERATIONS.md`, `ARCHITECTURE.md`, `PUZZLES.md`, `GENERATOR.md`, `DIRECTOR.md`, `HANDOFF.md`), `demo.ts` (`demo` and `demo:reset`) |
| R7 audit (done by hand, no reviewer agent) | Done: single-agent security & leak audit; verified outbound data zero-leak, file endpoint auth/traversal defense, snapshot/restore edge cases (paused, countdown, mid-crisis); regression tests added |

## Template inventory (2026-11-14, `pytest tools/generator/tests --runslow`: all passed)

Harness = 25 seeds x 3 variants by default, 200 more seeds with `--runslow`; plus cost-scale and cost-order tests.

| Template | File | Harness | Guard reject rate | Notes |
| --- | --- | --- | --- | --- |
| control_rods (Topological Sort) | templates/control_rods.py | pass | 25% | exemplar |
| coolant_network (Max Flow) | templates/coolant_network.py | pass | 7% | 2 steps, CSV file |
| pump_standoff (OS Deadlock) | templates/pump_standoff.py | pass | 0% | changed to always plant >= 2 cycles (a 1-id kill list was guessable) |
| power_budget (Knapsack) | templates/power_budget.py | pass | 1% | 2 steps, CSV file |
| breaker_panel (Boolean Logic / SAT) | templates/breaker_panel.py | pass | 0% | CNF file |
| incident_db (SQL) | templates/incident_db.py | pass | 0% | 2 steps, SQL dump verified on sqlite3 |
| packet_forensics (Checksums) | templates/packet_forensics.py | pass | 0% | 2 steps, hexdump file |
| door_lock (Finite Automata) | templates/door_lock.py | pass | 0% | |
| sensor_drift (Data Analysis) | templates/sensor_drift.py | pass | 0% | 2 steps, CSV file |
| legacy_controller (Virtual Machine) | templates/legacy_controller.py | pass | 2% | |
| meta_taps / meta_cipher / meta_lookup | templates/metas.py | pass | < 1% | ordering+positions / Vigenere over house alphabet / lookup+weights |

Missing: none of the 10 core templates or 3 metas. Not built: the Autopilot stretch template (cut).
No file was truncated; three template files came from an interrupted helper run and were re-verified here
through the full harness before being accepted.

## Verified so far

- `npm run typecheck`, `npm run lint`, `npm run build`: All pass cleanly with zero errors.
- Vitest suite: 71 tests across 10 files all pass (`npx vitest run`).
- Pytest suite: 129 passed with `--runslow` (or 90 passed / 39 skipped in fast mode).
- `npm run gen:dev`: 51 packs (50 teams + `_dev`) in 47 s; `data/packs/reports`: 51/51 distinct, 0 teams sharing
  a slot order, 2448 instances with 0 shared and 0 failed checks, budgets 132.9-147.5 against target 138.4
  (all within 10%), textbook answer differs in 100% of instances for every template.
- `npm run sim:director`: exits 0 (average team: one crisis per 10.8 min; budget fairness confirmed across seeds).
- `npm run sim:full`: 50 teams x 4 bots (200 sockets) full in-process simulation (`TIME_SCALE=60`), mid-run stop and DB restore, 0 leak violations, submit latency < 100ms, flat RSS memory, tick p95 within budget.
- `npm run loadtest`: 200 concurrent sockets with connection churn.
- `npm run demo`: Clean interactive startup with 6 demo teams, LAN URLs printed, and solo developer bot testing command.

## Budget (estimate, 1,000,000 total)

Used so far about 840k: main session about 340k of context, helper runs about 500k (two reported 163k and
182k, the third was stopped and is estimated at 150k). R2 overshot its 330k share. About 160k remains for
R4-R7, so the cut order is applied: (1) Autopilot template cut, (2) `cli` debug client cut, (3) templates
9-10 already done so nothing to cut, (4) ARCHITECTURE/PUZZLES/GENERATOR/DIRECTOR docs are written last and
kept short; README, PROTOCOL, OPERATIONS, HANDOFF and PROGRESS are kept. Leak, fairness, restore and
determinism tests are not cut.

## Next actions, in order

1. R4: `scripts/docs-protocol.ts` -> `docs/PROTOCOL.md` + vitest drift test; typecheck/lint the scripts; a small
   vitest file for the scripts (import/export, backup/restore refusal, Director audit ranges).
2. R5: `scripts/bots.ts` (also `--team K --fill N --solve`), `scripts/sim-full.ts`, `scripts/loadtest.ts`.
3. R6: `scripts/demo.ts` (+ `demo`, `demo:reset` npm scripts), `deploy/`, README + docs.
4. R7: manual audit pass (outbound data paths, file endpoint, admin/screen auth, restore edge cases, pack lint),
   fixes with regression tests, rejected findings listed in HANDOFF.md.
5. Final: typecheck, lint, build, vitest, pytest --runslow, gen:dev, bots 50x4, sim:full, sim:director, demo.

## Decisions (also to go into docs/HANDOFF.md)

- Server decisions from the first run: timers in game time; abilities usable from a locked console; wrong SCRAM
  key +10 and reset, missed turn +5; deceptive events masked on the wire; `murphy:say.reveal`; a member without a
  role may claim a free role mid-game; one player per Aux Console; login rotates the session id; zones other than
  4 may omit roles in `final.keyHashesByRole`; the `seed` column of team_seeds.csv is ignored.
- Template interface (`template.py`, frozen): `build(params, rng, variant_k, fragments=None)`, `guard(params)`,
  `guard_instance(built)` (uniqueness proof, quirk bites, every role matters), `cost`, `solve_from_views`,
  `textbook_answer`, `perturbations`. Blocks use local ids; the pipeline prefixes the instance id.
- `guard_instance` rejects any instance where the textbook answer equals the canonical one, so the quirk-bites
  rate is 100% by construction rather than merely >= 95%.
- Variants are drawn at k = 0.3 / 0.65 / 1.0 and a slot is redrawn until cost(easy) <= cost(normal) <= cost(hard).
- Int parameters are sampled from one `rng.random()` draw so every draw consumes the same amount of stream.
- Slot streams: spawn key `(hash32(team), hash32("slot:"+slotId), variantIndex)`; redraws append
  `teamAttempt * 64 + slotRetry`. Assignment, fragments and keys use labelled streams with the team attempt appended.
- Pack salt and instance ids derive from the master seed; packs are byte-identical for the same inputs and do
  not depend on which other teams are generated (unless a cross-team collision forces a redraw).
- Every team gets each of the 10 core templates once and two of them twice; each meta at most twice.
- Cost scale: about 10 per core puzzle, about 5 per meta; `parSeconds = clamp(90 * cost, 300, 1800)`.
- Difficulty target defaults to `zones * (3 * mean core cost + mean meta cost)` from the cost models (138.4 for 4 zones).
- With 5 zones two zones share a key owner; that role's SCRAM key is the key of the LAST such zone in play order.
- `--variants` subset: an unlisted variant is drawn at the scale of the nearest listed one (the schema needs all three).
- Leak rule enforced by the generator: no console string may equal any answer of the pack; fragments and keys never
  appear in any console string; console strings never equal titles, concept, prompts or hints.
- Fragments are 6 uppercase letters, one per puzzle, held by three different roles per zone. Zone keys look like
  `KEY-7Q2K-M4XD`.
- The generator deletes and rewrites `<out>/<team_key>/` so a stale `answers.dev.json` cannot survive an event run.
- Director pacing needed no retuning. With the 14-event budget an average team spends it in about 2.5 hours;
  after that MURPHY only talks.
