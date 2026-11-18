# Handoff: sabotage work (MURPHY's new powers)

Read docs/SABOTAGE_SPEC.md first. It has the full design, defaults and taunts.

## Repo conventions
- Work on main. Commit after each finished sabotage or feature with a plain message. No AI attribution or co-author trailers. NEVER push: Ram pushes himself.
- Do not touch data/scram.db, data/packs or data/credentials.csv in the live folder. Generate any packs into temp folders.
- Do not change scoring, login, hints, the leaderboard or the wall display layout.
- If a hook asks for facts before an edit, provide them.
- Event context: about 400 to 500 players (100 to 125 teams of 4) on one host laptop behind Tailscale Funnel. Load tests live in scripts/loadtest.ts and docs/LOADTEST_REPORT.md (400 players passed on a Ryzen 5 5600H; the server's tick p95 was 13.7 ms against a 20 ms budget and 42 ms when every room had an event at once). Every new sabotage must be cheap per room.

## Status (the Phase 1 agent updates this at the end of its run)
- Phase 1 (easy sabotages): NOT STARTED
- Phase 2 (hard sabotages): NOT STARTED

## Notes for the next agent
(Phase 1 agent: list here what you built, files touched, config keys, new Director event types, new tests, any problem you found, and anything the Phase 2 agent must know. Keep it short and exact.)
