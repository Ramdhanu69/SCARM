# SCRAM — build the frontend (apps/client). Single agent. Do NOT spawn sub-agents.

Agent: Claude Code with Fable 5.2, effort HIGH for milestones M1–M5 (rendering, state sync, game feel), MEDIUM is fine for M6–M8 (screen/admin/polish).
Work in small milestones, checkpoint after each, and keep context lean (read files by range, don't re-read what you already know).

## 0. Read first (in this order, stop reading when you have enough)
1. docs/HANDOFF.md, docs/PROGRESS.md
2. docs/PROTOCOL.md — generated, this is THE contract. Do not guess event names or shapes; import types and zod schemas from `@scram/shared`.
3. docs/PUZZLES.md for the ten block kinds.
4. apps/server/src/http.ts (CSP + static serving), scripts/ (demo, bots).

Backend is done and frozen. Do not change server behaviour. If you find a genuine backend bug, write it to docs/FRONTEND_NOTES.md and work around it. Protocol additions are not allowed.

## 1. What this game is
SCRAM: ~50 teams of up to 4 players. Each team shares one nuclear-reactor facility room on the server. Roles: ENGINEER, OPERATOR, SAFETY_OFFICER, HACKER. A 4:00:00 timer runs, a Core Instability gauge climbs, a villain AI called MURPHY (the Director) telegraphs and triggers events. Teams solve puzzles on role consoles, zone by zone, then perform a final SCRAM: each role inserts its key, then all turn within the SCRAM window. Endings: WIN, MELTDOWN_TIMER, MELTDOWN_GAUGE, ADMIN_ABORT. Puzzles are meant to be AI-resistant, so the UI must make information easy to read, select, copy and download (players are allowed to use tools), never hide it in canvas pixels.

## 2. The look — Mario-style 2D side view, dark pixel art
- Palette: near-black navy backgrounds, mid blues, bright cyan-blue accents, thin WHITE 1 px outline and soft white glow on interactive things and characters. Red/amber only for danger states (gauge, alarms), sparingly.
- Pixel art, integer scaling only, `image-rendering: pixelated`, internal canvas about 320x180 scaled up to fit, letterboxed. No image or audio asset files: draw all sprites procedurally from tiny palettes/arrays in code and build all sound with WebAudio (chiptune beeps, alarm, countdown, victory, meltdown). Provide a mute toggle.
- Font: a pixel font embedded as a data/base64 or drawn from a bitmap atlas in code (CSP allows only self; no external fonts/CDN).

## 3. The world (the "levels")
One cross-section of the facility, two floors, side-scrolling not required, but players walk left/right and climb ladders/elevators:
- UPSTAIRS: Control Room (OPERATOR console) and Safety Office (SAFETY_OFFICER console).
- DOWNSTAIRS: Engineering Bay (ENGINEER console) and Server Room (HACKER console).
- Centre: reactor shaft visible on every floor with the Core Instability gauge glowing/pulsing by level; ladder + elevator connect floors.
- SCRAM Chamber: four key slots and a big lever, used in the final phase.
- LOBBY phase: everyone spawns in a hall, picks appearance (skin 0..7, hat 0..7; send `lobby:setAppearance`), then walks to a role door/console to claim it (`lobby:claimRole`), can release it, then stands on the ready pad (`lobby:ready`). Show the countdown from `lobby:countdown` on the wall.
- Empty roles: an Aux Console (`aux:open`) lets a teammate cover an unclaimed role; respect the 20 s switch cooldown and show it as a cooldown ring.
- Players are physically in different rooms, so the chat-less coordination is part of the game. Use presence (see 5) so you can see teammates walking, and MURPHY chat/skull monitors on every floor.
- Director events (`director:telegraph` gives 2–3 s warning, then `director:event`) must produce visible room effects: flicker, sparks, steam, alarm lights, shake, doors locking, whatever fits the event type in PROTOCOL.md. Alarm and meltdown/victory sequences are full-screen moments.
- Abilities (hold_the_line, forecast, field_repair, override): a hotbar with cooldowns from `ability:result`/view data.

## 4. Consoles (the real gameplay) — HTML overlays, not canvas
Walking up to a console and pressing E/Enter opens an HTML overlay panel over the canvas. All puzzle content is real DOM text so it is selectable and copyable. Implement a renderer for every block kind: text, table, graph, code, log, hexdump, panel (controls: switch, dial, indicator, readout), grid, keyvalue, file_link (download via the proper REST route). Graphs: SVG, with accessible data table toggle. Include: answer input + `puzzle:submit`, result feedback from `puzzle:result`/`puzzle:solved`/`zone:complete`, `hint:request` with cost shown, copy buttons, keyboard accessible, Esc closes. Never trust or render server strings as HTML: use textContent / safe DOM builders.

## 5. Networking rules (must follow)
- Connect to namespace `/play` with `io('/play', { auth: { token } })`; token comes from `POST /api/login` (email, password, username). Store it in memory + sessionStorage for refresh; handle `kicked` and `stale_session`.
- `room:view` is a full per-player view with a monotonically increasing `rev`: drop any view with `rev <= lastRev`, and reset `lastRev` to -1 on `session:ready`. Render from the latest view; never keep your own copy of authoritative state.
- Clock: use `clock:sync` to compute offset; display the timer from server time, not local time. Re-sync after tab sleep.
- Presence: send `presence:update` at ~10 Hz max (only when changed) with x, y, facing, anim, area; receive `presence:state` batches and interpolate other players (~100 ms buffer). Server limits you to 20 msg/s; stay well under. Unknown/old protocol fields must not crash the client.
- `scram:insertKey` then `scram:turn` for the final phase; show each role's key state and the shared window timer.
- Other events: murphy:say, director:*, alarm, meltdown:begin, victory:begin, system:notice, ping. Reconnect with backoff and recover through session:ready.
- CSP: `default-src 'self'`; no inline scripts, no eval, no external resources. Workers only from 'self' or blob:. Build with Vite (or esbuild) to static files that the server already serves from apps/client/dist. Check http.ts for exactly how.

## 6. Other surfaces
- `/screen` (big wall display for the venue, optional SCREEN_KEY): leaderboard, 50-team grid snapshot with live phase/gauge, top-teams spotlight, big clock, ending banners. Auto-reconnect, readable from 10 m, no input needed.
- `/admin` (ADMIN_TOKEN): team list/state, force start/pause/abort/etc. exactly as the REST + admin socket allow, metrics (`/api/admin/metrics`), audit log, backup status. Confirm dialogs for destructive actions. Do not invent admin actions that PROTOCOL.md does not have.

## 7. Milestones (checkpoint after each in docs/PROGRESS.md, and run `npm run typecheck && npm run lint` each time)
- M1 — Vite scaffold, pixel canvas engine (scaling, fixed-timestep loop, input, camera), palette, procedural sprites, login screen, socket client with rev/clock handling and a debug HUD.
- M2 — Lobby: hall scene, appearance picker, role claim/release, ready pad, countdown, presence send/receive with interpolation.
- M3 — The facility: both floors, ladder/elevator, collisions, console interaction points, aux terminals, reactor gauge visuals.
- M4 — Console overlays + all 10 block renderers + submit/hint/ability flow. Test against `npm run demo` with bots (`npm run bots -- --team demo-1 --fill 3 --solve`).
- M5 — Director/MURPHY effects, alarms, SCRAM chamber sequence, win/meltdown cinematics, audio.
- M6 — /screen wall display.
- M7 — /admin dashboard.
- M8 — Polish and hardening: reconnect, tab-sleep, low-end laptops (target 60 fps at 1366x768, 4 players + presence), a11y basics, colour contrast, docs/FRONTEND.md describing controls and architecture.

## 8. Testing and verification
- Use the demo data (`npm run demo`, password scram-demo-2026) and the bots to play solo. Do not run the full 50-team sim.
- Unit-test pure logic (rev handling, interpolation, block renderers via happy-dom/jsdom). Actually load the app in a browser at each milestone and verify visually; report what you saw, not what you intended.
- Never mark something done that you didn't run.

## 9. Rules
- No git commits or pushes. No AI attribution in code, comments or docs.
- No new runtime dependencies beyond a bundler and a socket.io client unless you justify each one in PROGRESS.md.
- Stay inside apps/client (plus docs). Do not edit server, shared or generator code.
- End each milestone with: what works (verified), what is stubbed, next milestone. Then continue to the next without waiting unless something is blocked.
