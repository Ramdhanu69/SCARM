# Frontend notes for the backend

Things found while building `apps/client` against the frozen backend. Nothing here was changed on
the server; each item says how the client copes. Checked on 2026-11-15 against the working tree.

## Bugs and mismatches

### 1. Demo teams never get their own pack, so `--solve` bots solve nothing

`npm run demo` creates teams whose keys are `demo-team-1` .. `demo-team-6`, but writes the packs to
`data/packs/demo-1` .. `demo-6`. The server finds no pack under the team key and falls back to the
`_dev` pack. `npm run bots -- --team demo-1 --fill 3 --solve` then reads
`data/packs/demo-1/answers.dev.json`, whose answers belong to a pack the server is not serving, so
every bot submission is wrong. Seen in a run: the bots joined, readied and walked, and `solved`
stayed at 0 until the gauge reached 100.

Workaround used for testing: solve by hand or by script with the `_dev` pack answers. The client
needs no change. A fix belongs in `scripts/demo.ts` (pack directory name) or `scripts/bots.ts`
(answer file lookup).

### 2. The client is not part of the root build, typecheck or Docker image

- Root `npm run build`, `npm run typecheck` and `npm run test:ts` do not include `apps/client`.
  Root `npm run lint` does. Run `npm run typecheck -w @scram/client`, `npm run test -w @scram/client`
  and `npm run build -w @scram/client` separately.
- The `Dockerfile` neither builds nor copies `apps/client`, so an image built from it serves the
  API with no UI. Build the client and copy `apps/client/dist` into the image, or add a build stage.
- The server only serves `apps/client/dist` if the directory exists when it boots. Build the client
  before the first start. Later rebuilds are picked up without a restart.

### 3. Values the client needs that the protocol does not carry

- Hint costs. The confirm dialog shows what the next hint will cost. The numbers `[1, 2.5, 5]` are
  copied into the client as `HINT_COSTS`; if the server values change the dialog will be wrong
  until the copy is updated. The real cost is always applied by the server.
- Aux switch cooldown length. `room:view.you.auxSwitchReadyAt` gives the end of the cooldown but not
  its length, so the client shows a countdown and no progress bar.
- SCRAM window length. `scram.windowEndsAt` gives the end only. The panel measures the length the
  first time it sees a window, which is slightly short if the view arrives late.
- Number of zones. The admin and wall views label a team as being on the final SCRAM when
  `zoneIndex >= ROLES.length`, relying on there being one zone per role key.

### 4. Documentation drift

- `docs/DIRECTOR.md` names some crisis events differently from `packages/shared/src/protocol.ts`.
  The client follows the protocol.
- `docs/HANDOFF.md` gives a username pattern that differs from the shared `USERNAME_RE`. The login
  form validates with `USERNAME_RE`.

### 5. Content

- The MURPHY dialogue file holds placeholder lines (`[PLACEHOLDER] victory line 2` and so on). The
  client shows whatever text arrives. Real lines need to be written before an event.

## Behaviour worth knowing

- A wrong SCRAM key adds instability and clears every turn, but keys already inserted stay in.
  The client message says exactly that.
- Disconnecting drops a player back to their own console; an open Aux Console is not restored on
  reconnect.
- A second login with the same username takes the session over. The first client returns to the
  login screen with "This username logged in somewhere else."
- With `TIME_SCALE` other than 1 the server clock runs fast but client-side countdowns (hint delay,
  lockout, cooldown chips) tick in real seconds, so they look slow. This only affects test runs.
- Browsers stop animation frames in hidden tabs. A player whose tab is in the background stops
  sending presence and fades from teammates' screens until the tab is visible again. Socket events
  and the game state are unaffected.
- `/screen` is open when `SCREEN_KEY` is unset, which is the case for `npm run demo`.
