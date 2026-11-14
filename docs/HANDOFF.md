# SCRAM Frontend Developer Handoff (`/ponytail`)

> **Welcome to SCRAM!** This document contains everything you need to build the complete, production-ready frontend client for the SCRAM Reactor Co-Op Puzzle Event.

---

## 1. Quickstart & Local Dev Environment

Start the demo backend (configured with 6 demo teams, pre-generated packs, and open lobby gates):
```bash
npm run demo
```

In a second terminal, spin up auto-solving bots so you can test the UI solo as a real player:
```bash
# Spawns 3 auto-solving bots for team demo-1, leaving 1 role open for you
npm run bots -- --team demo-1 --fill 3 --solve
```

### URLs & Credentials
- **Player Web App**: `http://localhost:3000`
- **Spectator Grid**: `http://localhost:3000/screen`
- **Admin Dashboard**: `http://localhost:3000/admin` (Token: `dev-admin-token-change-in-production`)
- **Demo Login**:
  - Email: `demo-1@demo.test` (teams 1 through 6: `demo-1@demo.test` .. `demo-6@demo.test`)
  - Password: `scram-demo-2026`
  - Username: Any 2–20 character handle (e.g. `Alice`, `Neo`, `Operator-1`)

To wipe database state and re-import fresh demo teams at any time:
```bash
npm run demo:reset
```

---

## 2. Core Protocol Rules (CRITICAL)

### Rule 1: The `rev` Stale-View Drop Rule
`room:view` is the single source of truth for the entire client state.
- Maintain a local state variable `lastRev = -1`.
- When `session:ready` arrives (e.g. upon initial connect or reconnect), reset `lastRev = -1`.
- When `room:view` arrives:
  ```ts
  if (view.rev <= lastRev) {
    return; // DROP silently: stale or out-of-order packet
  }
  lastRev = view.rev;
  applyViewToStore(view);
  ```

### Rule 2: Client-Side Clock & Gauge Smoothing
Do NOT wait for server events to update timer countdowns or instability meters!
- `room:view.clock` contains `{ serverNow, endsAt, paused, instability, driftPerMin, freezeUntil }`.
- Calculate local clock offset on `session:ready` or `clock:sync`: `clockOffset = serverNow - Date.now()`.
- Run a 60 FPS `requestAnimationFrame` loop:
  - `currentServerNow = Date.now() + clockOffset`
  - `remainingSeconds = Math.max(0, (endsAt - currentServerNow) / 1000)`
  - If `!paused && currentServerNow >= freezeUntil`:
    `displayedInstability = instability + (driftPerMin / 60000) * (currentServerNow - lastSyncTime)`

### Rule 3: Strict Information Silos
`room:view` is strictly customized per player:
- `view.blocks` contains only the blocks visible to the player's active console.
- `view.inventory` contains only fragments or keys in that player's console inventory.
- When opening an Aux Console (`aux:open`), do not retain old blocks across switches.

---

## 3. Required Screens & User Experience

### Screen 1: Login Screen (`/`)
- Fields: Team Leader Email, Team Password, Player Username (`^[A-Za-z0-9_-]{2,20}$`).
- Calls `POST /api/login`.
- Stores `token` in `sessionStorage`.
- Connects `io('/play', { auth: { token } })`.

### Screen 2: Team Lobby (`phase === 'LOBBY'`)
- Shows Team Name and 4 Role Stations: **ENGINEER**, **OPERATOR**, **HACKER**, **SAFETY_OFFICER**.
- Shows claimed roles and team members online/offline.
- Clicking an open role emits `role:claim { role }`.
- "Ready" button emits `lobby:ready { ready: true }`.
- When all claimed members are ready and gate is open, countdown begins (`lobby:countdown { endsAt }`).

### Screen 3: Reactor Control Console (`phase === 'PLAYING'`)
1. **Top Header HUD**:
   - Team Name & Active Role badge.
   - Master Instability Gauge: Segmented CRT bar. Glows green (0–50%), amber (50–80%), red flashing (>80%). Audio siren alert if near meltdown (`view.alerts.nearMeltdown`).
   - Countdown Clock: Digital monospace display.
   - Zone Progress: Indicates current Zone (Z1 Turbine, Z2 Primary Coolant, Z3 Core Containment, Z4 Control Rod Array).
2. **Main Workspace (Zone Puzzles)**:
   - Left Column / Tabs: List of core puzzles and the zone meta puzzle.
   - Status Badges: `open` (playable), `solved` (green checkmark), `locked` (padlock).
   - Step Inputs: Each puzzle has 1 or 2 steps with prompt and input format (`text`, `number`, `ordered_list`).
   - Submit Button: Emits `puzzle:submit { puzzleId, stepId, answer }`. Handles server ack `{ ok: true }` or `{ ok: false, error: 'wrong_key' | 'locked_out' | ... }`.
   - Lockout Countdown: Displays lockout timer if too many wrong answers (`puzzle.lockedUntil`).
3. **MURPHY Terminal & AI Avatar (Sidebar)**:
   - Roguish retro AI terminal.
   - Displays typed lines (`murphy:say`) with typewriter pacing from `typeSpeedHint`.
   - Avatar Face States: `neutral`, `talk`, `glitch`, `angry`.
   - Director Crisis Alert Banner: Pops up when `director:telegraph` arrives (8–12s countdown before crisis strikes).
4. **Console Abilities Bar**:
   - 4 Abilities: `field_repair` (Engineer), `hold_the_line` (Operator), `override` (Hacker), `forecast` (Safety Officer).
   - Shows uses left, cooldown spinner, and disabled state if not on owner console.
   - Clicking usable ability emits `ability:use { ability }`.
5. **Aux Console Switcher**:
   - Unclaimed roles appear in the Aux switcher menu.
   - Selecting a role emits `aux:open { role }`. Client shows banner "OPERATING AUX CONSOLE: [ROLE]".
   - Emitting `aux:open { role: null }` returns to primary console.
6. **Hints Drawer**:
   - Shows Tier 1, 2, 3 hint status and cost.
   - "Request Hint" button emits `hint:request { puzzleId }`.
   - Hint delivery arrives in `room:view.hints.delivered`.
7. **The SCRAM Emergency Panel**:
   - Activates when all zones are cleared (`view.scram.ready: true`).
   - 4 physical Key Lock Slots: ENGINEER, OPERATOR, HACKER, SAFETY_OFFICER.
   - Key holder clicks "Insert Key" (`scram:insertKey { key }`).
   - When 4 keys are inserted, 15-second Turn Window triggers with flashing amber alarms.
   - Big Synchronized Turn Switch: Each player turns (`scram:turn {}`).
   - All 4 turned within 15s -> Instant transition to VICTORY!

### Screen 4: Debrief & Meltdown Screen (`phase === 'ENDED'`)
- Ending banner: `WIN` (Reactor Stabilized), `MELTDOWN_GAUGE` (Critical Overheat), `MELTDOWN_TIME` (Power Loss).
- Displays final time, score, and rank.
- "View Black Box Post-Mortem" button fetches `GET /api/blackbox` for interactive solving timeline replay.

### Screen 5: Spectator Screen (`/screen`)
- Connects to `io('/screen', { auth: { key: SCREEN_KEY } })`.
- 50-team responsive wall grid: Team name, zone status, gauge bar, time remaining.
- Live event leaderboard table.

### Screen 6: Operator Admin Dashboard (`/admin`)
- Connects to `io('/admin', { auth: { token: ADMIN_TOKEN } })`.
- Controls: Gate Open/Close, Global Pause/Resume, Team Force-Start, Team Reset, Time Extension (`+5m`), Broadcast Announcement.

---

## 4. The 10 Block-Kind Renderers

Puzzle clues arrive as `Block` objects in `room:view.blocks[].blocks`:

| Kind | Data Shape | Recommended UI Component |
| --- | --- | --- |
| `graph` | `{ nodes: [{ id, label? }], edges: [{ from, to, weight? }], directed: boolean }` | SVG node-link diagram with highlighted directed arrows |
| `matrix` | `{ rows: number, cols: number, cells: (string \| number)[][], rowLabels?, colLabels? }` | Dense tabular grid with alternating row stripes |
| `table` | `{ headers: string[], rows: (string \| number)[][] }` | Clean monospace table with sortable columns |
| `hexdump` | `{ bytes: string, offset: number, bytesPerLine: number }` | Classic hex editor layout: offset column, hex pairs, ASCII representation |
| `code` | `{ language: string, source: string, lineNumbers?: boolean }` | Dark mode code block with syntax coloring |
| `text` | `{ content: string, format: 'plain' \| 'markdown' }` | Prose narrative / system alert message |
| `keyvalue` | `{ items: [{ key: string, value: string \| number, unit?: string }] }` | Two-column telemetry property inspector |
| `switch` | `{ switches: [{ id: string, label: string, state: boolean, locked?: boolean }] }` | Interactive toggle switch bank (SAT solvers) |
| `indicator` | `{ lamps: [{ id: string, label: string, state: 'off' \| 'green' \| 'amber' \| 'red' \| 'blink' }] }` | Industrial status lamp array |
| `file_link` | `{ name: string, sizeBytes: number, mime: string }` | Attachment card with Download button -> `GET /api/files/:instanceId/:name` |

---

## 5. Socket.IO Events & Actions Reference

### Client -> Server (`/play`)
- `role:claim`: `{ role: Role }`
- `lobby:ready`: `{ ready: boolean }`
- `puzzle:submit`: `{ puzzleId: string, stepId?: string, answer: string }`
- `hint:request`: `{ puzzleId: string }`
- `ability:use`: `{ ability: AbilityId }`
- `aux:open`: `{ role: Role | null }`
- `scram:insertKey`: `{ key: string }`
- `scram:turn`: `{}`
- `ping`: `{}` (receives `{ serverNow: number }`)

### Server -> Client (`/play`)
- `session:ready`: Session established; reset `lastRev = -1`.
- `room:view`: Full state payload (`PlayerView`). Single source of truth.
- `clock:sync`: Server clock synchronization anchor.
- `lobby:countdown`: `{ endsAt: number | null }`.
- `puzzle:result`: Feedback on submit (`{ puzzleId, ok, penalty, lockedUntil }`).
- `murphy:say`: MURPHY dialogue line (`{ text, avatarState, typeSpeedHint }`).
- `director:telegraph`: Impending crisis warning (`{ type, startsInMs }`).
- `zone:complete`: Zone cleared celebration banner.
- `kicked`: `{ reason: 'replaced' | 'logged_in_elsewhere' | 'banned' }`.

---

## 6. Security & Audit Verification (R7 Results)

The backend has undergone a comprehensive single-agent security and leak audit:
1. **LeakChecker Verification**: Verified against 50 real team packs and dev answers. Outbound payloads contain 0 role-exclusive blocks, 0 answer plaintexts, and 0 hashes.
2. **File Download Endpoint Security**: `GET /api/files/:instanceId/:name` strictly checks JWT player token, verifies player belongs to the team owning the instance, confirms puzzle is unlocked, and prevents path traversal (`..` and directory traversal).
3. **Database Snapshot & Crash Restoration**: Mid-run stop and hot restore drills verified with 200 concurrent bots. Restored games seamlessly recover state revision, timers, and telemetry without charging downtime to players.
