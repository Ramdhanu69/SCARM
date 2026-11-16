# SCRAM Frontend Developer Handoff (`/ponytail`)

> **Welcome to SCRAM!** This document contains everything you need to build the complete, production-ready frontend client for the SCRAM Reactor Co-Op Puzzle Event.
> All protocol definitions, schemas, and payload examples are formally defined in [docs/PROTOCOL.md](file:///c:/codes/scaram/docs/PROTOCOL.md) and backed by shared Zod schemas in `packages/shared/src/`.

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
- **Admin Dashboard**: `http://localhost:3000/admin` (Token: `dev-admin-token`)
- **Demo Login**:
  - Email: `demo-1@demo.test` (teams 1 through 6: `demo-1@demo.test` .. `demo-6@demo.test`)
  - Password: `scram-demo-2026`
  - Username: Any 2–20 character handle (`^[A-Za-z0-9_-]{2,20}$`, e.g. `Alice`, `Neo`, `Operator-1`)

To wipe database state and re-import fresh demo teams at any time:
```bash
npm run demo:reset
```

---

## 2. Core Protocol Rules (CRITICAL)

### Rule 1: The `rev` Stale-View Drop Rule
`room:view` is the single source of truth for the entire client game state.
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
Do NOT wait for server ticks to animate timer countdowns or instability meters!
- `room:view.clock` and `clock:sync` payloads contain `{ serverNow, endsAt, paused, instability, driftPerMin, freezeUntil }`.
- Calculate local clock offset on `session:ready` or `clock:sync`:
  ```ts
  clockOffset = serverNow - Date.now();
  lastSyncServerNow = serverNow;
  baseInstability = instability;
  ```
- Run a 60 FPS `requestAnimationFrame` loop:
  ```ts
  const currentServerNow = Date.now() + clockOffset;
  const remainingMs = Math.max(0, endsAt - currentServerNow);
  const isDriftFrozen = currentServerNow < freezeUntil;

  let currentInstability = baseInstability;
  if (!paused && !isDriftFrozen) {
    const elapsedMinutes = (currentServerNow - lastSyncServerNow) / 60000;
    currentInstability = Math.min(100, Math.max(0, baseInstability + driftPerMin * elapsedMinutes));
  }
  ```

### Rule 3: Strict Information Silos
`room:view` is strictly filtered per player by the backend:
- `view.blocks` contains only the blocks visible to the player's current console.
- `view.inventory` contains only the fragments or keys delivered to that player's role.
- When opening an Aux Console (`aux:open`), the server re-filters blocks with a 40% supplemental visibility mask. Clear previous blocks when switching consoles.

### Rule 4: Presence and Appearance (Facility Multiplayer)
Teammates can walk around the facility and see each other's custom pixel avatars.
- **Appearance**: In `phase === 'LOBBY'` or `'COUNTDOWN'`, players can customize character cosmetics by emitting `lobby:setAppearance` `{ skin: 0..7, hat: 0..7 }`. This bumps `rev` and updates `room:view.members[].appearance` without resetting countdown or ready states.
- **Presence Updates**: When moving in the facility, client emits `presence:update` `{ x, y, vx?, vy?, facing: 'l'|'r', anim: 'idle'|'run'|'jump'|'climb'|'sit'|'interact', area: string }`.
  - Coordinates must be finite numbers within `[-20000, 20000]`. Area must match `/^[a-z_]{1,24}$/`.
  - Send at ~10 Hz (client throttle). The server isolates presence in a dedicated rate-limit bucket (max 20/s) so walking around never consumes the general action bucket.
  - Fire-and-forget: no ack callback is required.
- **Receiving Presence**: Server batches and broadcasts `presence:state` `{ t: serverNow, players: [...] }` to the team room at most 10 times per second using volatile delivery. Clients should linearly interpolate remote player positions between batches.
- **Disconnects**: When a player disconnects, `presence:state` includes an entry with `offline: true`, signaling teammates to remove their sprite from the room.

---

## 3. Required Screens & UX Flow

### Screen 1: Login Screen (`/`)
- Fields: Team Leader Email, Team Password, Player Username (`^[A-Za-z0-9_-]{2,20}$`).
- Submit calls `POST /api/login`.
- On success: keep `token` in memory only (no `localStorage`, `sessionStorage` or service worker). A reload logs in again.
- Connect WebSocket to `/play`: `io('/play', { auth: { token } })`.
- Wait for `session:ready`, then server pushes initial `room:view`.

### Screen 2: Team Lobby (`phase === 'LOBBY'` or `'COUNTDOWN'`)
- Shows Team Name and 4 Role Stations: **ENGINEER**, **OPERATOR**, **HACKER**, **SAFETY_OFFICER**.
- Shows claimed roles and member online/offline status (`members[].online`, `members[].ready`).
- Claim an open role: emit `lobby:claimRole` `{ role: Role }`.
- Release your role: emit `lobby:releaseRole` `{}`.
- Ready button: emit `lobby:ready` `{ ready: true }` (requires claimed role).
- When all claimed members are ready and gate is open, countdown begins (`lobby:countdown` `{ endsAt: number | null }`).

### Screen 3: Reactor Control Console (`phase === 'PLAYING'`)
1. **Top Header HUD**:
   - Team Name & Active Role badge.
   - Master Instability CRT Meter: 0–100%. Glows green (0–50%), amber (50–80%), red flashing (>80%). Siren alert when `view.alerts.nearMeltdown` is true.
   - Countdown Clock: Digital monospace display derived from `endsAt`.
   - Zone Progress: Active Zone tabs (Z1, Z2, Z3, Z4).
2. **Main Workspace (Zone Puzzles)**:
   - Left tabs: List of core puzzles and the zone meta puzzle.
   - Status Badges: `locked`, `open`, `solved`.
   - Step Inputs: Each puzzle has 1 or 2 steps with prompt and input format (`text`, `number`, `ordered_list`).
   - Submit Button: emit `puzzle:submit` `{ puzzleId, stepId?, answer }`.
   - Lockout Timer: If too many wrong answers, displays lockout countdown (`puzzle.lockedUntil`).
3. **MURPHY Terminal & AI Avatar**:
   - Retro terminal stream showing lines from `murphy:say` with typewriter pacing from `typeSpeedHint`.
   - Avatar Face States: `neutral`, `talk`, `glitch`, `angry`.
   - Director Crisis Alert Banner: Pops up when `director:telegraph` arrives (2–3s warning before crisis strikes).
4. **Console Abilities Bar**:
   - 4 Role Abilities:
     - `field_repair` (Engineer): Cancels active Director crisis, or reduces instability by 4 points (`relief: 4`, default 3 uses, 240s cooldown).
     - `hold_the_line` (Operator): Freezes reactor instability drift for 60s (`durationSeconds: 60`, default 3 uses, 120s cooldown).
     - `override` (Hacker): Breaks an active console lockout, triggers team alarm, adds +3 instability penalty (`alarmPenalty: 3`, default 3 uses, 240s cooldown).
     - `forecast` (Safety Officer): Reveals upcoming Director crisis telemetry within 240s horizon (`horizonSeconds: 240`, default 5 uses, 180s cooldown).
   - Activate via `ability:use` `{ ability }`.
5. **Aux Console Switcher**:
   - For teams with fewer than 4 players, unclaimed roles appear in the Aux menu.
   - Switch to an unclaimed role: emit `aux:open` `{ role: Role }` (subject to 20s switch cooldown).
   - Return to primary role: emit `aux:open` `{ role: null }`.
6. **Hints Drawer**:
   - Shows Tier 1, 2, 3 hints.
   - Request via `hint:request` `{ puzzleId }`.
   - Delivered hints appear in `room:view.hints.delivered`.
7. **The Final SCRAM Emergency Panel**:
   - Unlocks when all zones are cleared (`view.scram.ready === true`).
   - 4 physical Key Lock Slots: ENGINEER, OPERATOR, HACKER, SAFETY_OFFICER.
   - Insert key: emit `scram:insertKey` `{ key }`.
   - Once all 4 keys are inserted, the synchronized turn window opens: default 5 seconds (`scramWindowMs`), plus 4 seconds per missing human player (`scramWindowPerMissingMs`).
   - All players must turn their key within the window via `scram:turn` `{}`.
   - Successful synchronized turn triggers instant VICTORY!

### Screen 4: Debrief & Meltdown Screen (`phase === 'ENDED'`)
- Ending Banner:
  - `WIN`: Reactor successfully scrammed and stabilized.
  - `MELTDOWN_GAUGE`: Core breached from critical instability (100%).
  - `MELTDOWN_TIMER`: Timer expired before SCRAM shutdown.
  - `ADMIN_ABORT`: Operator terminated the session.
- Displays final solve time, score, and rank.
- Post-mortem report fetched via `GET /api/blackbox/:teamKey`.

### Screen 5: Spectator Screen (`/screen`)
- Connects to `/screen`: `io('/screen', { auth: { key: SCREEN_KEY } })`.
- 50-team responsive wall grid: Team name, zone status, gauge bar, time remaining.
- Real-time leaderboard rankings.

### Screen 6: Operator Admin Dashboard (`/admin`)
- Connects to `/admin`: `io('/admin', { auth: { token: ADMIN_TOKEN } })`.
- Controls: Lobby Gate, Global/Team Pause, Force-Start, Reset, Time Adjustments, Director Settings, Broadcast Announcements.

---

## 4. The 10 Block-Kind Renderers

Puzzle clues arrive as `Block` objects in `room:view.blocks[].blocks`. The exact schemas are defined in `packages/shared/src/blocks.ts`:

| Kind | Data Shape (`block.data`) | Recommended UI Presentation |
| --- | --- | --- |
| `text` | `{ text: string }` | Markdown / formatted prose instructions and logs |
| `table` | `{ columns: string[], rows: (string \| number)[][] }` | Monospace data table with header row |
| `graph` | `{ directed: boolean, nodes: [{ id, label? }], edges: [{ from, to, label? }] }` | Interactive SVG node-link wiring or flow diagram |
| `code` | `{ language: string, source: string }` | Syntax-highlighted code block with line numbers |
| `log` | `{ lines: string[] }` | Monospace scrolling system terminal log |
| `hexdump` | `{ offset: number, bytesPerRow: number, hex: string }` | Hex editor view: offset, hex bytes, and ASCII decoded column |
| `panel` | `{ controls: [{ id, label, type: 'switch' \| 'dial' \| 'indicator' \| 'readout', value, unit? }] }` | Industrial control panel with toggle switches, rotary dials, LED lamps, and readouts |
| `grid` | `{ cells: string[][], legend?: Record<string, string> }` | 2D tile or reactor core matrix grid |
| `keyvalue` | `{ entries: [{ key: string, value: string \| number }] }` | Property inspector / sensor readings list |
| `file_link` | `{ name: string, size: number, sha256: string, mime: string }` | Attachment card with Download button -> `GET /api/files/:instanceId/:name` |

---

## 5. Socket.IO Events & Actions Reference

Full schemas, payload examples, and TypeScript definitions are in [docs/PROTOCOL.md](file:///c:/codes/scaram/docs/PROTOCOL.md).

### Client -> Server (`/play`)
- `lobby:claimRole` `{ role: Role }`
- `lobby:releaseRole` `{}`
- `lobby:ready` `{ ready: boolean }`
- `aux:open` `{ role: Role | null }`
- `puzzle:submit` `{ puzzleId: string, stepId?: string, answer: string }`
- `hint:request` `{ puzzleId: string }`
- `ability:use` `{ ability: AbilityId }`
- `scram:insertKey` `{ key: string }`
- `scram:turn` `{}`
- `ping` `{ t?: number }` (ack returns `{ ok: true, serverNow: number }`)

### Server -> Client (`/play`)
- `session:ready`: Session established (`{ username, teamKey, teamName, serverNow, protocolVersion }`). Reset `lastRev = -1`.
- `room:view`: Full `PlayerView` state payload. Single source of truth.
- `clock:sync`: Clock and gauge synchronization anchor.
- `lobby:countdown`: `{ endsAt: number | null }`.
- `murphy:say`: Typed dialogue line (`{ id, category, text, avatarState, typeSpeedHint, ts, reveal? }`).
- `director:telegraph`: Crisis impending warning (`{ type: DirectorEventType, inMs: number }`, 2000–3000 ms).
- `director:event`: Crisis effect started or ended (`{ id, type, state: 'start' | 'end', endsAt, targetRole, targetPuzzleId, magnitude, reason? }`).
- `puzzle:result`: Feedback on submit sent to submitter only (`{ puzzleId, stepId, ok, lockedUntil, penalty, error? }`).
- `puzzle:solved`: Team-wide solve announcement (`{ puzzleId, title, concept, by, isMeta }`).
- `zone:complete`: Zone cleared notification (`{ zoneId, zoneIndex, name, keyOwnerRole, final }`).
- `ability:result`: Outcome of ability use sent to activator (`{ ability, ok, error?, usesLeft, cooldownUntil, forecast?, cancelled? }`).
- `alarm`: Team-wide audio/visual siren (`{ kind: 'override' | 'core_critical', by, ts }`).
- `meltdown:begin`: Meltdown sequence initiated (`{ cause: 'MELTDOWN_TIMER' | 'MELTDOWN_GAUGE' | 'ADMIN_ABORT' }`).
- `victory:begin`: Four-key SCRAM succeeded (`{ timeRemainingMs, instability }`).
- `system:notice`: Operator announcements and system messages (`{ code, level: 'info' | 'warn', message }`).
- `kicked`: Connection terminated (`{ reason: 'logged_in_elsewhere' | 'replaced' | 'kicked_by_admin' | 'removed' }`).

---

## 6. Constraints & What the UI Must Never Assume

1. **Content Security Policy (CSP)**:
   The server enforces strict headers:
   `default-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; frame-ancestors 'none'`
   - **No inline `<script>` tags**: All client JavaScript must be bundled and served as static assets.
   - **No `eval()`**: Dynamic code evaluation is blocked.
2. **WebSocket Same-Origin**:
   Connect Socket.IO client without specifying cross-origin hosts (e.g. `io('/play', { auth: { token } })`).
3. **File Downloads**:
   Data files from `file_link` blocks must be downloaded via `GET /api/files/:instanceId/:name` with `Authorization: Bearer <token>`. The server checks that the puzzle is unlocked and belongs to the player's active console.
4. **Variable Team Sizes**:
   Never hardcode 4 active players. Teams may have 2, 3, or 4 players. Unclaimed roles are handled via Aux Consoles, and the final SCRAM turn window expands automatically.
5. **No Client-Side Answer Validation**:
   Answers and secret keys are never sent to the client. All validation and normalization occurs server-side.
