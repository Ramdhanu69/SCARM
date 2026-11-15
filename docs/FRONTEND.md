# SCRAM frontend

The browser client in `apps/client`. One static bundle serves three surfaces, chosen by the path:

| Path      | Surface                         | Auth                                        |
| --------- | ------------------------------- | ------------------------------------------- |
| `/`       | The player game                 | Team email + team password + own username   |
| `/screen` | Wall display for the venue      | `?key=<SCREEN_KEY>` if the server sets one  |
| `/admin`  | Operator dashboard              | Admin token, typed into the page            |

The contract is `docs/PROTOCOL.md` (generated from `packages/shared/src/protocol.ts`). Backend
quirks found along the way are in [FRONTEND_NOTES.md](FRONTEND_NOTES.md).

## Run it

```bash
npm run build -w @scram/client     # writes apps/client/dist
npm run demo                       # server on :3000, serves the built client
```

Demo logins: `demo-1@demo.test` .. `demo-6@demo.test`, password `scram-demo-2026`, any username.
Admin token: `dev-admin-token`.

The server only serves `apps/client/dist` if it exists at boot, so build first. Rebuilding later
needs no restart.

For UI work with hot reload:

```bash
npm run dev -w @scram/client       # Vite on :5173, proxies /api and /socket.io to :3000
```

Set `SCRAM_SERVER=http://host:port` to proxy to another server.

Checks:

```bash
npm run typecheck -w @scram/client
npm run test -w @scram/client      # 69 unit tests (state sync, block renderers, answer formats, briefings)
npm run lint                       # root lint covers the client
```

## Player controls

| Key                    | Action                                              |
| ---------------------- | --------------------------------------------------- |
| A / D, Left / Right    | Walk                                                |
| W / S, Up / Down       | Climb ladders, ride the lift                        |
| Space                  | Jump                                                |
| E or Enter             | Interact: door, wardrobe, console, SCRAM panel      |
| Esc                    | Close the open panel                                |
| 1 2 3 4                | Use an ability (only the one of your console works) |
| M                      | Mute / unmute                                       |
| H                      | Controls help                                       |
| F3 or backtick         | Debug overlay                                       |

Typing in a form field never moves the character. Every HUD control is also a real button, so the
game is playable with Tab and Enter apart from walking.

### Flow

1. **Login.** Email and username are remembered in `localStorage`; the password is not. The
   session token lives in memory and `sessionStorage`, so a reload resumes and closing the tab logs
   out.
2. **Assembly Hall.** Walk to a role door and press E to claim it. The wardrobe changes suit and
   hat. Stand on the ready pad; when everyone with a role is ready the countdown starts.
3. **Facility.** Each role has a console in its own room. E opens it: puzzle list on the left; in
   the middle the briefing, the puzzle's information blocks and the answer; hints and inventory on
   the right (see [The role console](#the-role-console)). A role nobody claimed shows as an AUX
   console that any player can open (with a switch cooldown).
4. **Crises.** MURPHY pops in at the top of the screen, a telegraph banner counts down, then the
   event runs (aftershock, pipe burst, panic mode, locked console, power flicker). Abilities on the
   hotbar counter them.
5. **SCRAM.** When all four zones are solved the chamber under the reactor unseals. In the SCRAM
   panel each console inserts its key, then every console turns inside one shared window. With
   fewer than four players, cover the missing consoles through the AUX buttons in the panel.
6. **Debrief.** Outcome, stats, the Black Box (what MURPHY did, which concepts each puzzle used)
   and a JSON report download. Esc closes it; E reopens it.

### The role console

The middle column reads top to bottom: briefing, information, answer.

- **Briefing.** A collapsible panel: the goal, three "Your job" lines for this role and puzzle
  type, a "Talk to your team" list naming who holds the other pieces (with usernames), and the
  answer example. It is open the first time a puzzle is opened on a console and collapsed after
  that. The copy lives in `console/guide.ts`.
- **Puzzle type.** `room:view` does not carry the pack's `templateId`. `templateOf()` derives it
  from the puzzle title, which the server builds as `<reactor name> (<CS name>)` with one fixed
  title per template, and falls back to the block id suffix (`<instanceId>:<suffix>`). An unknown
  type gets general advice. Zone metas get one shared briefing, because their pieces go to
  different consoles in every pack.
- **Information.** Only blocks with `tier: "essential"` are listed. `Show extra info (N)` adds the
  supplemental ones, marked `extra`. A tab strip shows one block at a time (Left/Right move
  between tabs). All text stays selectable.
- **Answer.** `parseAnswerFormat()` in `console/answer.ts` reads `step.format` and the
  `(format: EXAMPLE)` at the end of the prompt, and `console/widgets.ts` builds a matching widget:

  | `step.format`      | Widget                                                             |
  | ------------------ | ------------------------------------------------------------------ |
  | `bitstring`        | Row of 0/1 toggles, with Fewer / More to change the length          |
  | `ordered_list`     | Click-to-add ids, shown as numbered chips with move and remove      |
  | `unordered_set`    | One checkbox per id                                                |
  | `int`, `float`     | Plain field with a numeric keypad hint                             |
  | `string`, unknown  | Plain field                                                        |

  A widget holds no state. The answer is the string in the text field under it, which is what
  `puzzle:submit` sends; a click rewrites that string and typing redraws the widget. Clickable ids
  are the ones this console's own blocks mention with the example's letter prefix (`R` for
  `R12,R40`), so a console that does not show the ids says so and leaves the text field. The bit
  count starts at the example's length, or at the row count of a table with a "Report position"
  column when the console has one.
- **Tutorial.** The first console opened in a tab is covered by a four-step tutorial (Back, Next,
  Skip, Esc).

`sessionStorage` keys: `scram.tutorialDone` (tutorial seen) and `scram.briefSeen.<teamKey>` (the
console/puzzle pairs whose briefing has been opened).

### MURPHY

The popup sits top-centre under the HUD bar, above any open panel, and is hidden until a
`murphy:say` arrives. It pops in with the skull (which hops once), types the line at
`typeSpeedHint` characters per second, holds it for 1.5 s plus 50 ms per character (2.6 s to 9 s,
1.8 s when more lines wait) and pops out. Up to six lines queue. The text is shown exactly as the
server sends it. The telegraph banner moves below the popup while both are up.

A short falling four-note square-wave laugh plays when the popup appears, and a longer nine-note
one when a crisis starts (`aftershock`, `pipe_burst`, `panic_mode`, `locked_console`). Both go
through the same synth as every other sound, so the mute toggle silences them.

## Wall display (`/screen`)

Read-only, no input, sized in viewport units for a projector. Shows a tile per team (status,
instability bar, zone and solved count), the leaderboard with the top three enlarged, the event
clock (the longest time any running team has left), the address players should join at (from
`/api/join-info`), a ticker of recent events and a full-width banner for wins, meltdowns, zone
clears, the first solve and near-meltdowns. It reconnects on its own and shows `RECONNECTING` while the server is
away.

## Operator dashboard (`/admin`)

The token is kept in `sessionStorage` for the tab. The team table follows the `/admin` socket
(`admin:state`, once a second); metrics are polled every 5 s and the audit log every 10 s.

- **Event:** open/close the lobby gate, pause/resume all, freeze the leaderboard, Director on/off
  and intensity, announcement to every room, backup now, report CSV, reload MURPHY lines.
- **Per team:** force start, pause/resume, add or remove minutes, force end, reset, kick a player,
  open the Black Box. Filter by text or phase, sort by key, instability, time left or solved.
- **Settings:** every field of the server settings object, generated from the live values and
  saved with one `PUT`. Only changed fields are sent.
- **Import teams:** paste the same CSV as `npm run import-teams`, optionally resetting first.

Pause all, resume all, force end, reset, kick, saving settings and import-with-reset ask for
confirmation.

## Architecture

```
src/
  main.ts            picks the surface by path; /screen and /admin are lazy chunks
  play.ts            login <-> game, owns the token and the one PlayClient
  net/
    sync.ts          pure logic: rev gate, server clock model, presence interpolation, send throttle
    play.ts          the /play socket: lifecycle, views, acks with timeout, ping, presence
    api.ts           REST helpers, token storage, error code -> message table
  engine/
    canvas.ts        320x180 backing store, integer device-pixel scaling, bitmap text
    input.ts         key -> action map; form fields swallow keys
    audio.ts         WebAudio synth for every sound
  gfx/
    palette.ts       the palette (mirrored as CSS variables)
    glyphs.ts        bitmap fonts: source for canvas text and the DOM font
    sprites.ts       every sprite as arrays of palette keys, baked to canvases at runtime
    font.generated.ts  the DOM pixel font, built from glyphs.ts by scripts/gen-font.mjs
  game/
    world.ts         level geometry for the hall and the facility (pure data)
    player.ts        fixed-timestep physics: run, jump, ladder, lift (pure functions)
    fx.ts            particles, shake, flicker, strobe, end cinematics
    render.ts        static scenery baked once, live state drawn on top each frame
    game.ts          the loop; wires server events to HUD, effects and overlays
  hud/               login screen, in-game HUD (with the MURPHY popup), overlay shell, wardrobe, help, debrief
  console/
    overlay.ts       the role console: puzzle list, briefing, block tabs, answer steps, hints, items
    blocks.ts        the ten block renderers
    answer.ts        pure logic: answer format parsing, answer string <-> widget state
    widgets.ts       click-to-answer widgets (bit toggles, ordered chips, checkboxes)
    guide.ts         puzzle type lookup and briefing copy per type and role
    tutorial.ts      first-time tutorial
    scram.ts         SCRAM panel
  screen/            wall display
  admin/             operator dashboard
  ui/dom.ts          safe DOM builders, font loading
```

### Principles

- **The server is the only authority.** The client keeps no game state of its own. Every frame
  reads `client.view` (the last `room:view`). Actions are requests with an ack; the result shows
  up in the next view. The only predicted thing is the local character's movement, which the
  server does not validate and only relays as presence.
- **Stale views are dropped.** `RevGate` ignores any `room:view` whose `rev` is not newer than the
  last applied one, so a late packet can never roll the UI back.
- **One clock.** `ClockModel` estimates the offset to server time from `clock:sync` and ping round
  trips. Every countdown (timer, lockout, hint delay, cooldowns, SCRAM window) is computed from
  server timestamps through it, never from local elapsed time.
- **Presence is interpolated.** Teammates are drawn 100 ms in the past between received samples;
  the local player sends at most 20 updates a second and only when something changed.
- **Canvas for the world, DOM for everything you read or press.** The scene is a 320x180 canvas
  scaled by a whole number of device pixels. HUD, consoles, panels and dialogs are real DOM on
  top, so text is selectable, focusable and readable by assistive tech.
- **No server string is ever parsed as HTML.** All DOM goes through `el()` in `ui/dom.ts`, which
  only sets `textContent` and attributes. There is no `innerHTML` in the codebase. A unit test
  feeds markup through every block renderer and asserts it stays text.
- **No asset files.** Sprites and fonts are defined in source and baked at runtime; sound is
  synthesised. The bundle is JS and CSS only.
- **Strict CSP.** The server sends `default-src 'self'`. The build emits only external same-origin
  files: no inline scripts, no eval, no CDN, no web fonts. The DOM font is loaded from bytes
  embedded in the bundle through the `FontFace` API.

### Reconnect and tab sleep

Socket.IO reconnects by itself. While it is away the HUD shows a `Reconnecting` banner and inputs
that need the server are refused locally. On reconnect the server sends a fresh `session:ready`
and `room:view`, and since nothing is kept client-side the game simply continues. This was checked
by restarting the server mid-game. If the token is rejected or the session is taken over by
another login, the client returns to the login screen and says why.

A hidden tab gets no animation frames, so it stops sending presence; the loop caps its timestep so
the character does not teleport when the tab returns.

### Accessibility

- Overlays are `role="dialog"` with a focus trap, Esc to close, and focus returned on close.
- Timer, gauge, zone pips, connection state and ability buttons carry text labels. Toasts and
  MURPHY lines go to a polite live region, errors to an assertive one.
- Palette contrast on the darkest panel colours: white 18:1, ice 13.9:1, cyan 9.6:1, amber 10.6:1,
  red 5.8:1. Body text uses only these. The dim blues are used for borders and scenery.
- `prefers-reduced-motion` shortens CSS animations and, on the canvas, removes shake, strobe,
  flash and light dropouts in favour of steady tints.
- Status is never colour-only: critical state, lockouts and locked consoles also change text and
  icons.

### The pixel font

`gfx/glyphs.ts` holds a 5x7 font (plus descenders) and a 3x5 caps font as strings. The canvas
draws them directly. For the DOM, `npm run gen:font -w @scram/client` turns the 5x7 glyphs into an
OpenType font and writes it as base64 to `font.generated.ts`, which is checked in. Run it again
after editing glyphs. The face draws nine rows on an eight-row em, so a line box that sits right
under other text needs a line height above the font size.

## Dependencies

Runtime: `socket.io-client` only.

Build and test only: `vite` (bundler and dev server), `happy-dom` (DOM for the unit tests),
`opentype.js` (used by `scripts/gen-font.mjs`; not in the bundle).

Built size: about 139 kB for the game chunk, 124 kB for the shared chunk (socket client, schemas,
font), 19 kB admin, 7 kB wall display, before gzip.

## Known limits

- Client-side countdowns tick in real seconds, so they look slow when the server runs with
  `TIME_SCALE` above 1. Test runs only.
- The hint cost shown before confirming is a copy of the server's numbers (see the notes file).
- Name tags of two players standing at adjacent doors can touch.
- The briefing copy in `console/guide.ts` was written from the generated packs' block text, not
  from `docs/PUZZLE_GUIDE.md`, which did not exist at the time. Replace it when the guide lands.
- The puzzle type is derived from the title (see [The role console](#the-role-console)). If a
  title changes on the server, add it to `TITLE_START` in `guide.ts` or the briefing falls back to
  general advice.
- Only the Engineer's breaker panel console knows the real breaker count. The other three start
  the bit toggles at the example's length and rely on Fewer / More.
- `log` and `code` blocks render with a blank line between lines.
- The Black Box view in `/admin` is the raw JSON timeline, not a formatted report.
- Frame rate was measured on one development machine only (126 to 144 fps with the debug overlay
  on). It has not been measured on low-end hardware.
