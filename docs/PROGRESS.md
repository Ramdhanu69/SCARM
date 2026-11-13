# SCRAM backend: progress

Status as of 2026-11-13. Nothing is committed to git (the folder is not a git repository yet).

| Milestone | Status |
| --- | --- |
| M0 plan, frozen interfaces | Done (pack schema in `packages/shared/src/pack.ts`; template interface below) |
| M1 monorepo, shared protocol, config, logger, Clock, Db | Done |
| M2 auth, team import, Room/RoomManager, lobby, countdown, reconnect | Done, tested |
| M3 persistence, snapshot/restore, settings, admin REST | Done, tested. Admin CLI script NOT written |
| M4 clock/pause, gauge, abilities, Aux Console, viewFor, leak checker | Done, tested |
| M5 puzzle engine, hints, zones/meta/final SCRAM, files endpoint | Done, tested against a hand-built fixture pack |
| M6 Python generator core | NOT STARTED (only `tools/generator/scram_gen/pack.schema.json` exists) |
| M7 templates (>= 8) + 3 metas | NOT STARTED |
| M8 Director + dialogue plumbing | Done, tested. `scripts/sim-director.ts` NOT written (logic is in `apps/server/src/directorSim.ts`) |
| M9 scoring, /screen feed, Black Box, admin features | Done, tested. `scripts/docs-protocol.ts` and docs/PROTOCOL.md NOT written |
| M10 bots, sim:full, loadtest, deploy files, docs | NOT STARTED |

Verified at this point: `npm run typecheck` clean, `npx vitest run` 63/63 passing (7 files), `npm run lint` clean.
Not verified: `npm run build` / `npm start` (never run), anything involving Python.

## Next actions, in order

1. `tools/generator/scram_gen`: registry (ParamSpec.range_at), sampler, guard (sample_valid), seeds
   (`SeedSequence(entropy=master, spawn_key=(hash32(team_key),))`), normalize.py (must match
   `packages/shared/src/normalize.ts`), pack writer, assignment + uniqueness + difficulty budget, CLI
   (`generate`, `dev`, `report`, `selftest`), pytest.
2. Templates 1-10 and 3 metas, each with solve_from_views, guard, cost, hints, perturbations.
3. Scripts named in package.json but missing: import-teams, export-seeds, admin, bots, sim-director,
   sim-full, loadtest, cli, backup, restore, docs-protocol.
4. deploy/ files and docs (README, ARCHITECTURE, PROTOCOL generated, PUZZLES, GENERATOR, DIRECTOR,
   OPERATIONS, HANDOFF).
5. Final verification run from section 15 of the brief.

## Frozen interfaces

- Answer hash: `sha256("{salt}:{instanceId}:{stepId}:{normalized}")`; key hash:
  `sha256("{salt}:key:{ROLE}:{lowercased, whitespace-collapsed key}")` (`packs.ts`, `normalize.ts`).
- Block ids are unique per pack: `"{instanceId}:{localId}"`. instanceId matches `^[a-z0-9]{6,32}$`.
- Files live at `data/packs/<team_key>/files/<sha256>`; dev pack fallback key is `_dev` (ALLOW_DEV_PACK=1).
- A meta instance's `fragment` is the zone key, delivered to `keyOwnerRole`; fragments must be identical
  across the easy/normal/hard variants of a slot so the meta stays consistent.
- Template (Python, planned): `id, concept, titles, roles_used, param_specs, build(params, rng) -> Instance,
  solve_from_views(views, files) -> list[str], guard(instance) -> list[str], cost(params) -> float,
  hints(instance) -> (3 hints, misleading), perturbations(instance)` for the sensitivity check.

## Decisions made so far (to be moved into docs/HANDOFF.md)

- All in-game timers are stored in game time (ms since start, pauses excluded), so pause/restore shift nothing.
  Server downtime is not charged to teams.
- Abilities stay usable from a locked console (Override is the counter to a lock). Override with nothing
  locked is refused and costs no use.
- Wrong SCRAM key +10 and reset; missed turn window +5 and reset.
- Deceptive Director events are masked on the wire (fake_alarm shows as aftershock, bad_mother_advice as
  flicker); Forecast and the Black Box show the true type.
- `murphy:say` has one extra optional field, `reveal`; steps carry a `prompt`; `system:notice` carries team notices.
- A member without a role may claim a free role mid-game; release is lobby only.
- One player per Aux Console at a time. Locked puzzles show `title: null`.
- Login rotates the session id: a second login with the same username invalidates the old token and kicks
  the old socket. Default login limits: 600/min per IP, 20/min per email (env-configurable).
- Zones other than 4: `final.keyHashesByRole` may omit roles; only listed roles insert a key.
- The generator will ignore the `seed` column for derivation (the spec formula uses only master seed and team_key).
- No subagents used; templates are to be written inline.
