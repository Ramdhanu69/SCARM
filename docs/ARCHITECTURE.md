# SCRAM Architecture

## Overview

SCRAM is organized as an npm monorepo with an event-driven architecture designed to support 50 concurrent teams (200 active Socket.IO connections) with ultra-low latency (<20ms tick budget).

```
├── apps/
│   ├── client/           # Svelte/Tailwind frontend client (served at /)
│   └── server/           # Express + Socket.IO backend and room actor engine
├── packages/
│   └── shared/           # Zod schemas, protocols, constants, normalizers, types
├── tools/
│   └── generator/        # Python 3.11 puzzle pack generator (scram_gen)
├── scripts/              # Operator, simulation, bot, and dev utilities
└── data/                 # SQLite db, puzzle packs, backups, dialogue
```

---

## 1. Actor Model & Room State Machine

Each of the 50 teams runs in an isolated `Room` actor inside `RoomManager`.

```
                    ┌─────────────────────────┐
                    │      RoomManager        │
                    │   tick() every 1000ms   │
                    └───────────┬─────────────┘
                                │
        ┌───────────────────────┼───────────────────────┐
        ▼                       ▼                       ▼
  Room (Team 1)           Room (Team 2)          Room (Team 50)
  - Instability Gauge     - Instability Gauge    - Instability Gauge
  - Director State        - Director State       - Director State
  - Puzzle States         - Puzzle States        - Puzzle States
  - Siloed Views          - Siloed Views         - Siloed Views
```

### The Mutation Cycle
1. Incoming socket events (`puzzle:submit`, `ability:use`, etc.) execute on the main Node.js event loop serially per room.
2. Every mutation concludes with `commit(now)`:
   - Increments room state revision `s.rev++`.
   - Checks meltdown condition (`instability >= 100` or game timer expired).
   - Generates customized per-role views via `viewFor(member)`.
   - Emits `room:view` to player sockets.
3. Every 5 seconds, `RoomManager.persist()` writes batch snapshots to the SQLite WAL database.

---

## 2. Information Silos & Zero-Leak Security

SCRAM enforces strict console specialization. No player station receives puzzle pieces belonging to other roles:

1. **Wire-Level Siloing**: `Room.viewFor(member)` dynamically generates a player view containing only blocks, inventory items, and abilities belonging to that player's active console.
2. **Hash-Only Answers**: The server never stores or transmits plaintext answers or solution algorithms. Only salted SHA-256 step hashes are loaded into memory.
3. **Black Box Siloing**: Detailed solving timelines and post-mortems (`GET /api/blackbox`) are locked until the team's game enters the `ENDED` phase.
4. **Spectator Sanitization**: The `/screen` spectator feed streams only high-level status metrics (team name, zone index, solved puzzle count, gauge instability, status). Puzzle titles, prompts, files, and clues are strictly excluded.
5. **Honeypot**: Each instance's `answer.decoy` (pack schemaVersion 2) is the one plaintext next to the answer hashes. `viewFor` puts it on a puzzle's `blocks` entry only for a console that has readings for that puzzle; the client hides it off-screen. On a wrong submit, `Room.submit` compares the normalized answer with the normalized decoy (one string compare, only on the wrong-answer path) and records a `honeypot_hit` event. The team's own Black Box leaves that event out; operators see it in the admin Black Box and the `events` table.
6. **Records and the Manual**: A slot's `record` (name, value) stays in the pack until its puzzle is solved. `RoomState.records` keeps which records are unlocked and the console that solved each one; `viewFor` builds `view.manual` from it (that console's records, plus those of consoles with nobody online). No other message carries a record value.

---

## 3. Realtime Namespaces

- `/play`: Player consoles. Authenticated with JWT player tokens. Subscribed to team room channels.
- `/screen`: Auditorium big-screen grid and leaderboard. Authenticated via optional `SCREEN_KEY`.
- `/admin`: Operator management console. Authenticated via `ADMIN_TOKEN`.

---

## 4. Crash Recovery & State Reconstruction

- The server uses SQLite in WAL mode (`better-sqlite3`).
- State is dual-recorded:
  1. Append-only event log (`events` table) records every action with millisecond timestamps.
  2. Snapshot log (`snapshots` table) holds current JSON room states.
- On startup or post-restore restart, `RoomManager.init()` loads all rooms directly from their latest snapshot. Game downtime while the server was down is not charged to teams.
- Unlocked records live in that snapshot (`RoomState.records`, no table of their own), so a restart or a reconnect shows the same Manual. A snapshot from before records restores with none.
- `loadPack` refuses a pack whose `schemaVersion` is not the current one (2) with a "regenerate the packs" message; the manager logs it as `pack rejected` and the team has no pack until `npm run gen:event` is re-run.
