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
npm run test -w @scram/client      # 152 unit tests in 9 files (listed below)
npm run lint                       # root lint covers the client
```

Test files in `apps/client/test`: `sync` (state sync), `blocks` (block renderers), `answer` (answer
formats), `guide` (briefings and checklists), `table` (sort, search, marks), `diagram` (table to
graph, connections, arrow routing, the view), `calc` (calculator and base converter), `store`
(per-console storage and teammate status), `join` (join address and the Copy link button), `wheel` (which wedge of a ring a point is
in, the ring keys, and the tool table), `side` (the console wheel's `SIDE_INFO`, its stage machine and its paging).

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
| T                      | Tools ring (in a console, when no field has focus)  |
| 1 to 5 (in a console)  | Open Team, MOTHER, Items, Manual, or the tools ring |
| F3 or backtick         | Debug overlay                                       |

Typing in a form field never moves the character. Every HUD control is also a real button, so the
game is playable with Tab and Enter apart from walking.

### Flow

1. **Login.** Email and username are remembered in `localStorage`; the password is not. The
   session token lives in memory only (never in browser storage), so a reload or closing the tab
   logs out. Next to the form the address teammates join at is shown in large type with a
   `Copy link` button (see [Join address](#join-address)).
2. **Assembly Hall.** Walk to a role door and press E to claim it. The wardrobe changes suit and
   hat. Stand on the ready pad; when everyone with a role is ready the countdown starts.
3. **Facility.** Each role has a console in its own room. E opens it: puzzle list on the left; in
   the middle the briefing, the "Do this now" checklist, the puzzle's information blocks and the
   answer; the team status, hints, inventory, Manual and tools are behind the console wheel docked
   at its right edge (see [The role console](#the-role-console)). A role nobody claimed shows as an AUX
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

The puzzle list is on the left and the main column, which takes the rest of the width, reads top
to bottom: briefing, checklist, information, answer. Your team, hints, items, the Manual and the
tools are behind the console wheel (see [The console wheel](#the-console-wheel)).

- **Briefing.** A collapsible panel: the goal, three "Your job" lines for this role and puzzle
  type, a "Talk to your team" list naming who holds the other pieces (with usernames), and the
  answer example. It is open the first time a puzzle is opened on a console and collapsed after
  that. The copy lives in `console/guide.ts`.
- **Do this now.** A collapsible checklist under the briefing: four or five plain steps for this
  puzzle type and role (read this piece, tell that teammate, wait for theirs, combine, type the
  answer). Each step has a tick box; done steps are struck through and the first open one is
  highlighted, with an "N of M done" count in the heading. Teammates are named by role and
  username, or "(Aux console)" when nobody holds the role. The steps live in `STEPS` in
  `console/guide.ts`; zone metas share one list and an unknown type gets a general one. Ticks stay
  on this console (see [What a console remembers](#what-a-console-remembers)).
- **Puzzle type.** `room:view` does not carry the pack's `templateId`. `templateOf()` derives it
  from the puzzle title, which the server builds as `<reactor name> (<CS name>)` with one fixed
  title per template, and falls back to the block id suffix (`<instanceId>:<suffix>`). An unknown
  type gets general advice. Zone metas get one shared briefing, because their pieces go to
  different consoles in every pack.
- **Information.** Only blocks with `tier: "essential"` are listed. `Show extra info (N)` adds the
  supplemental ones, marked `extra`. A tab strip shows one block at a time (Left/Right move
  between tabs). All text stays selectable.
- **Tables** (`console/table.ts`). Click a column header to sort: ascending, descending, back to
  the original order (`aria-sort` follows). Numbers sort by value and ids by their number (`R3`
  before `R20`). Tables with five or more rows get a search box that keeps the rows containing
  every typed word. Clicking a row, or the box at its left, cycles three marks: cyan 1, amber 2,
  red 3, none. The digit is shown too, so a mark is never colour-only. Marks follow the row
  through sorting and searching.
- **Diagrams** (`console/diagram.ts`). Blocks that carry nodes and edges are drawn as an SVG of
  boxes and arrows. Click a node (or Tab to it and press Enter or Space) to highlight its
  connections: outgoing arrows solid cyan, incoming ones dashed amber, everything else dimmed, and
  a sentence under the drawing lists both ("Q53 goes to: Q77 (3) ... Comes from: Q64 (J) ...").
  Click again to clear. Acyclic directed graphs are laid out in layers left to right, everything
  else on a circle; an arrow bows around a node it does not touch; a state that leads to itself
  gets a loop. Drawings with more than 14 arrows show arrow labels only for the picked node. The
  plain table is behind the `Table view` / `Diagram view` button in the block header. Which blocks
  get a diagram:

  | Block                                              | Drawn as                                  |
  | -------------------------------------------------- | ----------------------------------------- |
  | `graph` kind (control rods drawing, coolant topology) | Its nodes and edges                    |
  | Door lock state table (`transitions`)              | State diagram: an arrow per cell, labelled with the key; keys to the same state share one arrow |
  | Breaker gate schedule (`gates`)                    | Circuit: each `Input N` cell points at its gate |

  The rule for tables is in `tableGraph()`: a state table has named, unique row ids and every
  other cell is one of those ids; an input table has columns called `Input ...`. Everything else
  stays a table, because its edges are not in the block: the pump ownership table (the wait-for
  edges are in the Hacker's log on another console), the breaker lamp and wire maps, the control
  rod interlock log and the legacy controller listing (their links need rules from another
  console), and all `keyvalue`, `panel`, `text` and `file_link` blocks. The `grid` and `hexdump`
  kinds have renderers but no generated pack uses them.
- **Log and code blocks** put one line per row with no blank row between lines, and copying a
  selection gives single newlines. `code` and `hexdump` blocks have a `Convert` button that opens
  the converter tool and loads the text selected in the block into it.
- **Your team.** One row per role: who plays it and what they are doing. "Online, console open"
  and "Online, away from the console" come from presence: a client already reports the `interact`
  animation while its console is open, and the row counts it only inside a console room. A player
  without presence (a bot, a hidden tab) is just "Online". A role nobody claimed says "Nobody.
  Open it as an Aux console.", or names the player covering it as an Aux console. Refreshed four
  times a second. No protocol was added for this (`console/team.ts`).
- **Tools** (`console/tools.ts`), all local to the player. The TOOLS slice of the console wheel,
  or `T` when no field has focus, opens the tools ring in the same place (Notes at the top, then
  Calculator and Converter clockwise). Pointing at a tool, or focusing it, shows what the tool is,
  what it does and where in the game it helps (text from `TOOL_INFO`). Choosing a tool opens it
  in the wheel's box; one tool is open at a time, and it stays open while you work on the puzzle.
  The hub of the tools ring (Back) and Esc return to the console ring. The three tools:
  - *Notes*: a scratchpad of up to 4000 characters, saved as you type.
  - *Calculator*: the result appears as you type, with its hex and binary form. `+ - * / ^ mod xor
    and or << >>` and brackets; numbers as `42`, `0x2A` or `0b101010`. `Keep` (or Enter) moves the
    line to a list of the last four. It is a small parser in `console/calc.ts`, not `eval`.
  - *Converter* (hex / dec / bin): type in any of the three fields and the other two follow.
    Several values separated by spaces convert together (`A9 D9 D6`). The `Convert` button on
    code blocks opens it with the selected text loaded (`openConverter`).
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

#### The console wheel

The right side of the console is a round pixel menu instead of a column (`console/sideWheel.ts`,
data and stages in `console/side.ts`, ring engine in `console/wheel.ts`). The console panel leaves a
gutter on its right, and the wheel floats there over the game, fixed in place, below dialogs, the
tutorial and MURPHY. Its five slices, clockwise from the top: TEAM, MOTHER, ITEMS, MANUAL, TOOLS.

1. **Idle.** A 64 px circle, 20 px right of the console panel and level with its middle. It is dim
   until pointed at, and carries three badges: teammates online (top left), team hints left such
   as `7/10` (below), and an amber dot (top right) when MOTHER delivered a hint or the Manual got a
   record since you last opened that section. It never covers the puzzle.
2. **Ring.** When the pointer enters the circle, the 220 px ring grows out of it to the left
   (160 ms) and every slice shows its icon, its short name and its count. The circle stays as the
   anchor. Moving the pointer out of the wheel puts the ring away again.
3. **Preview.** Pointing at a slice, or focusing it, makes that slice reach 12 px further out (a
   pre-drawn layer) and fades in a pixel box left of the ring with its full name and a line or two
   from `SIDE_INFO`, such as "7 of 10 team hints left. Ask when stuck; each hint uses one and adds
   instability."
4. **Box.** Clicking a slice opens a square box (360 x 360, smaller on a small screen) left of the
   circle, with BACK at the top left, the section's name and a close button. BACK and Esc return
   to the ring; close returns to the idle circle. The box stays open while you click on the puzzle,
   so a tool can be used beside it. Sections never scroll; long ones page with PREV, NEXT and one
   dot per page (`PAGING` in `console/side.ts`):

   | Slice  | Box                                                                        |
   | ------ | -------------------------------------------------------------------------- |
   | TEAM   | The team list with presence, on one page                                   |
   | MOTHER | Hints left for the team, the latest hint in large type and the request button first; then one older hint per page |
   | ITEMS  | The items on this console, four per page                                   |
   | MANUAL | The records this console sees, six per page                                |
   | TOOLS  | Not a box: the tools ring opens in the same place (see Tools above)        |

   The box shows the console's own section nodes (built in `console/overlay.ts`, `console/team.ts`
   and `console/manual.ts`), moved into it, so they keep updating while it is open.

Keys, when the console is open and no text field has focus:

| Key                        | Does                                                          |
| -------------------------- | ------------------------------------------------------------- |
| Tab                        | Reaches the idle circle like any button                       |
| Enter or Space on the circle | Brings the ring out, focus on the ring                      |
| Arrows, Tab, Shift+Tab     | Walk the slices of the ring; the focused slice is previewed   |
| Enter or Space on a slice  | Opens it                                                      |
| 1 to 5                     | Open TEAM, MOTHER, ITEMS, MANUAL directly, or the tools ring  |
| T                          | The tools ring, from any stage                                |
| Esc                        | One stage back: box to ring, tools ring to console ring, ring to circle |

On a ring, Tab never leaves it; in a box, Tab stays in the box. When the wheel goes back to the
circle, focus returns to the circle if it was in the wheel. A ring brought out by the pointer never
takes focus from a field. The ring is a `role="menu"` with a `menuitem` per slice, named by its
full name and count; the circle has `aria-expanded` and a label that reads out its badges. With
`prefers-reduced-motion` the ring appears without growing and the text does not fade.

Every ring is drawn once on a 124 x 124 canvas shown at twice that size: the idle ring, and one
reaching layer per slice that is shown by toggling it. There is no animation loop; a pointer move
only works out an angle (`sliceAt`, with a dead zone in the hub) and flips a few flags. The stages
are a pure function, `nextStage` in `console/side.ts`, tested on its own.

**Adding a slice.** Add its id to `SideId` and an entry to `SIDE_INFO` in `console/side.ts`: a
short label, a full name, a 12 x 12 icon, `describe(status)` for the description and
`badge(status)` for the count. Then give it a section in `createSideWheel`'s `sections` (built and
updated in `console/overlay.ts` like the others) and, if it can grow long, a `PAGING` entry. The
ring takes 2 to 8 slices and works out the wedges from the count; the number keys follow the
order of `SIDE_INFO`. Adding a tool is the same with `TOOL_INFO` in `console/wheel.ts` and a body
in `console/tools.ts`.

#### What a console remembers

Notes, checklist ticks, row marks, table sort and search, the picked diagram node, the table or
diagram view and which tool is open are kept in `sessionStorage` under
`scram.console.<teamKey>.<ROLE>`, one flat JSON object per console (`console/store.ts`). So they
survive a reload, belong to this tab only, are never sent to the server, and end when the tab
closes. An Aux console has its own entry, so notes written on the
Operator console do not show on the Safety Officer console. Calculator history is not saved.

| Key in the object          | Holds                                             |
| -------------------------- | ------------------------------------------------- |
| `notes`                    | The scratchpad text                               |
| `ticks:<puzzleId>`         | Indexes of the ticked checklist steps             |
| `steps-open:<puzzleId>`    | `false` when the checklist is collapsed           |
| `block:<blockId>:marks`    | Row index to mark number (1 to 3)                 |
| `block:<blockId>:sort`, `:q` | Sorted column and direction, search text        |
| `block:<blockId>:sel`, `:view` | Picked diagram node, `table` when the table view is on |
| `tool:open`                | Id of the tool open in the wheel's box (`notes`, `calc`, `convert`) |

### Join address

The login screen and the wall display show the address players open as plain text (`ui/join.ts`).
There is no QR code: the link is posted in the participants' group. The address is the page's own
origin, unless that is `localhost` or a loopback address, which is useless to another device: then
it is the first LAN URL from `/api/join-info`. The text leaves out `http://` and can be selected.
It always stays on one line: `ui/join.ts` sets the character count as `--chars` on the element and
each screen's stylesheet sizes the font from that and the width available. On the login screen a
`Copy link` button copies the full URL, scheme included; the wall display takes no input, so it
has no button.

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

Read-only, no input, sized in viewport units for a projector. The live leaderboard is centred;
the team tiles sit on either side of it, half the teams on each side. It also shows the address
players should join at in the top right corner (see [Join address](#join-address)), a ticker of
recent events and a full-width banner for wins, meltdowns, zone clears, the first solve and
near-meltdowns. It reconnects on its own and shows `RECONNECTING` while the server is away; what
is on screen stays there and the first snapshot after a reconnect is applied to it.

- **Tiles:** team name, status, that team's own time left and its instability bar. There is no
  event-wide clock: every team starts on its own, so each tile counts down by itself. A team in
  the lobby or the countdown shows `Waiting`; a paused or finished team keeps the time the server
  gave it.
- **Leaderboard:** only teams whose game has started (`PLAYING` or `ENDED`). Sorted by completion,
  puzzles and metas solved out of the pack's total (`total` in the `leaderboard` event), highest
  first. Ties go to the team whose latest solve came earlier (`lastSolveMs`), then the lower
  instability, then the name. This is the order of the display only; the official ranking is
  `rankTeams` on the server. Each row has the rank, the name, a progress bar and the percentage.
  The first ten places are large rows; the rest share a smaller two-column list that turns a
  page every 8 s. `Standings frozen` is shown while the operators have frozen the board.
- **Updates:** the board arrives every second and updates inside a 300 ms window are drawn as one
  reorder. No refresh is needed. Rows are never moved in the DOM: each one has a slot (`--slot`,
  or `--col` and `--row` further down) that the stylesheet turns into a transform, so a rank
  change is a 750 ms transform transition and an update that lands mid-glide retargets it. The
  percentage counts to its new value and the bar scales with it. A team that overtakes gets an up
  marker and a short glow, the team it passed a down marker, for 4 s; the first board after a
  connect moves rows without markers. With `prefers-reduced-motion` nothing animates and the
  numbers jump.

## Operator dashboard (`/admin`)

The admin token is kept in memory only, so a reload asks for it again. The team table follows the `/admin` socket
(`admin:state`, once a second); metrics are polled every 5 s and the audit log every 10 s.

- **Event:** open/close the lobby gate, pause/resume all, freeze the leaderboard, Director on/off
  and intensity, announcement to every room, backup now, report CSV, reload MURPHY lines.
- **Per team:** force start, pause/resume, add or remove minutes, force end, reset, kick a player,
  open the Black Box. Filter by text or phase, sort by key, instability, time left or solved. The
  `Hints` column shows the hints the team has used out of its budget.
- **Room closure:** a team's room closes by itself when its game ends, so a finished team cannot
  get ready or start again; its result stays on the wall leaderboard and in the Black Box. The
  phase cell shows `CLOSED`, and the players see "Room closed" until an operator presses
  `Reopen`. `Close` does the same by hand for a team in the lobby (it cancels a running
  countdown). A reset does not reopen a room, and a running game is never interrupted, so the
  button is not offered while a team is playing. The flag is saved in the database and survives a
  server restart.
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
    overlay.ts       the role console: puzzle list, briefing, checklist, block tabs, answer steps, and the team, hints, items and Manual sections of the wheel
    blocks.ts        the ten block renderers
    table.ts         sortable, searchable tables with row marks
    diagram.ts       node-and-arrow diagrams: graph blocks and tables that are graphs, layout, highlight
    answer.ts        pure logic: answer format parsing, answer string <-> widget state
    widgets.ts       click-to-answer widgets (bit toggles, ordered chips, checkboxes)
    guide.ts         puzzle type lookup, briefing copy and checklist steps per type and role
    store.ts         what a console remembers (sessionStorage, one entry per team and console)
    team.ts          teammate status from room:view members and presence
    tools.ts         notes, calculator, hex/dec/bin converter
    wheel.ts         the ring engine: slice config, sliceAt (hit test by angle), ring keys, ring canvas, createRing, TOOL_INFO
    side.ts          the console wheel's data: SIDE_INFO, icons, the stage machine, paging
    sideWheel.ts     the console wheel: idle circle and badges, both rings, the section box, keys and focus
    calc.ts          pure logic: expression parser and base conversion
    tutorial.ts      first-time tutorial
    scram.ts         SCRAM panel
  screen/            wall display
  admin/             operator dashboard
  ui/dom.ts          safe DOM builders, font loading
  ui/join.ts         join address as text, Copy link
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

Built size: about 171 kB for the game chunk, 124 kB for the shared chunk (socket client, schemas,
font), 19 kB admin and 10 kB wall display, before gzip (59, 35, 7 and 4 kB gzipped).

## Known limits

- Client-side countdowns tick in real seconds, so they look slow when the server runs with
  `TIME_SCALE` above 1. Test runs only.
- The hint cost shown before confirming is a copy of the server's numbers (see the notes file).
- Name tags of two players standing at adjacent doors can touch.
- The briefing copy and the checklist steps in `console/guide.ts` were written from the generated
  packs' block text, not from `docs/PUZZLE_GUIDE.md`, which did not exist at the time. Replace
  them when the guide lands.
- Checklist ticks are per player. A teammate does not see them, and nothing checks that a ticked
  step was really done.
- "Console open" in the team list depends on presence. A player whose tab is hidden stops sending
  presence, so their last state stays on screen until it goes stale, and bots show only "Online".
- The search box is left out of tables with fewer than five rows.
- Wide diagrams shrink to three quarters of their size at most and then scroll sideways, so the
  labels stay readable. On a 1050 px wide window the control rod drawing scrolls. There is no pan
  or zoom.
- In a crowded state diagram two arrow labels of the picked node can sit on top of each other
  near the middle. The sentence under the drawing lists every arrow in full.
- The `Convert` button on code blocks, the gate schedule diagram and the `grid` and `hexdump`
  renderers are covered by unit tests only; no puzzle open in the demo game used them when this
  was checked in a browser.
- The puzzle type is derived from the title (see [The role console](#the-role-console)). If a
  title changes on the server, add it to `TITLE_START` in `guide.ts` or the briefing falls back to
  general advice.
- Only the Engineer's breaker panel console knows the real breaker count. The other three start
  the bit toggles at the example's length and rely on Fewer / More.
- The Black Box view in `/admin` is the raw JSON timeline, not a formatted report.
- Frame rate was measured on one development machine only (126 to 144 fps with the debug overlay
  on). It has not been measured on low-end hardware.
