# SCRAM: Reactor Co-Op Puzzle Event

SCRAM is a live, real-time multiplayer co-op puzzle event for up to 50 teams of 4 players (200 concurrent players). Teams work across 4 specialized roles (**ENGINEER**, **OPERATOR**, **HACKER**, **SAFETY_OFFICER**) to stabilize a melting down nuclear reactor, solve algorithmic and systems engineering puzzles, withstand AI antagonist MURPHY and Director crises, and execute a synchronized 4-key SCRAM emergency shutdown.

---

## Quickstart (Frontend Development & Demo)

To run a 6-team sandbox with pre-generated packs, open lobby gates, and auto-solving bot helpers:

```bash
# 1. Install dependencies and build shared packages
npm install
npm run build

# 2. Start the demo server (defaults to port 3000)
npm run demo
```

In a second terminal, spin up auto-solving bots so you can test the player UI solo:
```bash
# Joins team demo-1 as 3 bots, claims free roles, and auto-solves at human pace
npm run bots -- --team demo-1 --fill 3 --solve
```

Open your browser:
- Player UI / Login: `http://localhost:3000` (Email: `demo-1@demo.test`, Password: `scram-demo-2026`)
- Big Screen Spectator: `http://localhost:3000/screen`
- Admin Console: `http://localhost:3000/admin` (Token: `dev-admin-token`)

To wipe database state and reset demo teams:
```bash
npm run demo:reset
```

---

## Production & Event Pipeline

### Prerequisites
- Node.js >= 22
- Python >= 3.11 with `pip install -r tools/generator/requirements.txt`

### 1. Import Teams
Create a CSV file `data/teams.csv` with headers `team_name,leader_email,password` (leave password blank to auto-generate):
```bash
npm run import-teams -- data/teams.csv
```
This generates `data/credentials.csv` containing team passwords.

### 2. Export Team Seeds
```bash
npm run export-seeds
```
Writes `data/team_seeds.csv` pairing team slugs with deterministic PRNG seeds.

### 3. Generate Event Puzzle Packs
Generate your own random, high-entropy master seed (e.g. 128+ bits / 32 hex chars) and set it in your environment:

```powershell
# Windows PowerShell:
$env:SCRAM_MASTER_SEED = "<your-random-128bit-secret-seed>"
npm run gen:event
```

```bash
# Linux / bash:
export SCRAM_MASTER_SEED="<your-random-128bit-secret-seed>"
npm run gen:event
```
Generates 50 isolated, leak-proof puzzle packs in `data/packs/team-01` through `team-50`.

### 4. Run Server
```bash
# On Windows LAN host:
powershell -File deploy/start-lan.ps1

# On Linux production server:
npm run build
npm start
```

---

## Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP and Socket.IO listening port |
| `DATA_DIR` | `./data` | Directory for SQLite DB, backups, and packs |
| `DB_FILE` | `<DATA_DIR>/scram.db` | SQLite database file path |
| `PACKS_DIR` | `<DATA_DIR>/packs` | Directory containing generated puzzle packs |
| `JWT_SECRET` | `dev-secret...` | Secret key for player session tokens (set 16+ chars in prod) |
| `ADMIN_TOKEN` | `dev-admin...` | Secret token for `/admin` REST and socket access |
| `SCREEN_KEY` | `null` | Optional access key for `/screen` spectator view |
| `TIME_SCALE` | `1` | Time multiplier (must be 1 in production) |
| `ALLOW_DEV_PACK` | `0` | Allow dev packs (`_dev`) and debug endpoints |
| `BCRYPT_ROUNDS` | `10` | Password hashing work factor (use 4 in tests) |
| `HINTS_PER_TEAM` | `10` | Hints a team may take in a whole game, shared by all its puzzles and players |

---

## Test & Simulation Suites

```bash
# TypeScript Vitest unit & integration tests (70 tests)
npm run test:ts

# Python generator tests (129 tests)
npm run test:py

# Director fairness & pacing simulation across team archetypes
npm run sim:director

# Full 50-team x 4-bot simulation with LeakChecker and mid-run restore
npm run sim:full

# 200-socket concurrency and disconnect/reconnect churn load test
npm run loadtest
```
