// Generates docs/PROTOCOL.md from the shared zod catalogs. `--check` exits 1 when the file is out of date.
import fs from 'node:fs';
import path from 'node:path';
import type { z } from 'zod';
import {
  ABILITY_ROLE, AVATAR_STATES, BLOCK_DATA, BlockSchema, DEFAULT_SETTINGS, DIRECTOR_EVENTS, ENDINGS, MURPHY_CATEGORIES, PHASES,
  ADMIN_S2C, PLAY_C2S, PLAY_S2C, PRESENCE, PROTOCOL_VERSION, REST, ROLES, SCREEN_S2C, SettingsSchema, USERNAME_RE,
} from '../packages/shared/src';
import { GAME } from '../apps/server/src/config';

export const PROTOCOL_FILE = path.join(__dirname, '..', 'docs', 'PROTOCOL.md');

/** Every error code a client can receive (socket acks, `*:result.error`, REST `{ error }`). */
export const ERROR_CODES: Record<string, string> = {
  unauthorized: 'Missing or invalid token/key (REST 401, socket `connect_error`).',
  forbidden: 'Black Box of another team (403).',
  invalid_credentials: 'Wrong email or password (401).',
  team_full: 'The team already has its maximum number of usernames (409).',
  team_not_loaded: 'The team exists but has no room yet (409).',
  rate_limited: 'Too many requests/events/submits; retry shortly (REST 429).',
  bad_request: 'REST body failed validation (400, with `issues`).',
  bad_json: 'REST body is not JSON (400).',
  payload_too_large: 'REST body over 100 kB (413).',
  bad_appearance: 'Invalid skin or hat index (must be integer 0..7).',
  bad_payload: 'Socket event payload failed validation.',
  stale_session: 'This socket was replaced or kicked; reconnect with a fresh login.',
  internal: 'Server bug; the event had no effect.',
  not_found: 'Unknown API route, or a file you may not download.',
  unknown_team: 'No team with that key (404).',
  unknown_player: 'No such username on that team.',
  game_not_ended: 'Black Box requested before the game ended (409).',
  invalid_dialogue: 'murphy.json failed validation; the old lines stay active.',
  not_a_member: 'You were removed from the team.',
  not_in_lobby: 'Only allowed in LOBBY/COUNTDOWN.',
  room_closed: 'The team room is closed (its game ended, or an operator closed it): it cannot get ready or start until an operator reopens it.',
  role_required: 'Claim a role before setting ready.',
  role_taken: 'Another member holds that role.',
  role_fixed_in_game: 'Roles cannot be changed while PLAYING.',
  game_over: 'The game has ended.',
  not_playing: 'Only allowed while PLAYING.',
  paused: 'The game is paused.',
  no_console: 'You have no role and no Aux Console open.',
  console_locked: 'Your current console is locked by a Director event, or you are under a Humiliation Lock.',
  console_shuffled: 'Console Shuffle is running: everyone stays in the seat MURPHY gave them until it ends.',
  no_sabotage: 'No sabotage is running that wants this event from you.',
  not_locked: '`sabotage:typed` from a player who is not under the Humiliation Lock.',
  wrong_sentence: 'Humiliation Lock: the text was not the sentence; your count starts over.',
  lie_expired: 'Private Lies: the whispered button is no longer there.',
  role_claimed: 'That role belongs to a member; only unclaimed roles have an Aux Console.',
  console_occupied: 'A teammate is already on that Aux Console.',
  cooldown: 'Aux switch, hint or ability cooldown still running.',
  not_open: 'The puzzle is locked, solved or unknown.',
  locked_out: 'Too many wrong answers; see `lockedUntil`.',
  wrong_step: '`stepId` is not the next unsolved step.',
  hint_pending: 'A hint for this puzzle is already on its way.',
  no_hints_left: 'All three hint tiers of this puzzle were taken.',
  no_team_hints: 'The team has used every hint of its budget (`HINTS_PER_TEAM`, default 10).',
  wrong_console: 'This ability belongs to another console role.',
  no_uses: 'The ability has no uses left.',
  nothing_locked: 'Override found nothing to cancel (no use spent).',
  scram_not_ready: 'Not every zone key has been delivered yet.',
  no_key_for_role: 'Your console role holds no SCRAM key.',
  wrong_key: 'Wrong SCRAM key: instability penalty, all inserted keys are ejected.',
  keys_missing: 'Turn attempted before every key was inserted.',
  window_missed: 'The turn window closed before everyone turned: penalty, turns reset.',
  no_pack: 'The team has no puzzle pack; it cannot start.',
};

const lit = (v: unknown): string => JSON.stringify(v);

/** Readable TypeScript-like rendering of a zod schema. Unknown zod types throw so the doc never silently lies. */
export function typeOf(s: z.ZodTypeAny, indent = ''): string {
  if (s === (BlockSchema as z.ZodTypeAny)) return 'Block';
  const d = s._def as any;
  switch (d.typeName as string) {
    case 'ZodString': {
      const max = d.checks.find((c: any) => c.kind === 'max');
      const re = d.checks.find((c: any) => c.kind === 'regex');
      const email = d.checks.some((c: any) => c.kind === 'email');
      return `string${email ? ' (email)' : ''}${re ? ` (${re.regex})` : ''}${max ? ` (max ${max.value})` : ''}`;
    }
    case 'ZodNumber': {
      const min = d.checks.find((c: any) => c.kind === 'min');
      const max = d.checks.find((c: any) => c.kind === 'max');
      const range = min || max ? ` (${min ? min.value : ''}..${max ? max.value : ''})` : '';
      return (d.checks.some((c: any) => c.kind === 'int') ? 'int' : 'number') + range;
    }
    case 'ZodBoolean':
      return 'boolean';
    case 'ZodUnknown':
      return 'unknown';
    case 'ZodAny':
      return 'any';
    case 'ZodLiteral':
      return lit(d.value);
    case 'ZodEnum':
      return d.values.map(lit).join(' | ');
    case 'ZodNullable':
      return `${typeOf(d.innerType, indent)} | null`;
    case 'ZodOptional':
    case 'ZodDefault':
      return typeOf(d.innerType, indent);
    case 'ZodEffects':
      return typeOf(d.schema, indent);
    case 'ZodArray':
      return `Array<${typeOf(d.type, indent)}>`;
    case 'ZodRecord':
      return `Record<string, ${typeOf(d.valueType, indent)}>`;
    case 'ZodUnion':
    case 'ZodDiscriminatedUnion':
      return [...d.options.values()].map((o: z.ZodTypeAny) => typeOf(o, indent)).join(' | ');
    case 'ZodObject': {
      const shape = (s as z.ZodObject<z.ZodRawShape>).shape;
      const keys = Object.keys(shape);
      if (!keys.length) return '{}';
      const inner = `${indent}  `;
      return `{\n${keys.map((k) => `${inner}${k}${shape[k].isOptional() ? '?' : ''}: ${typeOf(shape[k], inner)}`).join('\n')}\n${indent}}`;
    }
    default:
      throw new Error(`docs-protocol: no rendering for ${d.typeName}`);
  }
}

const code = (text: string, lang = 'ts'): string => `\`\`\`${lang}\n${text}\n\`\`\``;

type Catalog = Record<string, { schema: z.ZodTypeAny; doc: string; example: unknown }>;
const events = (cat: Catalog, direction: string): string =>
  Object.entries(cat)
    .map(([name, e]) => `### \`${name}\` (${direction})\n\n${e.doc}\n\n${code(typeOf(e.schema))}\n\nExample:\n\n${code(JSON.stringify(e.example, null, 2), 'json')}`)
    .join('\n\n');

const AUTH = { none: 'none', jwt: 'player token', admin: 'admin token', jwt_or_admin: 'player or admin token' } as const;

export function renderProtocol(): string {
  const rest = REST.map((r) =>
    [
      `### \`${r.method} ${r.path}\``,
      `Auth: ${AUTH[r.auth]}. ${r.doc}`,
      ...(r.body ? [`Body:\n\n${code(typeOf(r.body))}`] : []),
      ...(r.response ? [`Response 200:\n\n${code(typeOf(r.response))}`] : []),
      ...(r.example ? [`Example body:\n\n${code(JSON.stringify(r.example, null, 2), 'json')}`] : []),
    ].join('\n\n'),
  ).join('\n\n');

  return `# SCRAM protocol (version ${PROTOCOL_VERSION})

GENERATED by \`npm run docs:protocol\` from \`packages/shared/src\` (zod schemas). Do not edit by hand; a test fails
when this file is out of date. The same schemas are importable from \`@scram/shared\`, including the inferred
TypeScript types, so a client never has to copy a shape from this page.

## Transport

- REST: JSON over HTTP under \`/api\`. Errors are \`{ "error": "<code>" }\` with a 4xx/5xx status.
- Realtime: Socket.IO 4, three namespaces on the same origin: \`/play\` (players), \`/screen\` (big screen), \`/admin\` (operators).
- Every timestamp is server wall-clock milliseconds. Use \`serverNow\` from \`clock:sync\` (or the \`ping\` ack) to derive the offset to the local clock; never trust the local clock alone.
- Maximum socket payload: ${GAME.socket.maxPayloadBytes} bytes. A socket may send ${GAME.socket.eventsPerWindow} events per ${GAME.socket.windowMs / 1000} s; more are answered with \`rate_limited\`.

## Login and reconnect

1. \`POST /api/login\` with the team leader email, the team password and the player's own username (\`${USERNAME_RE.source}\`). The answer carries \`token\`.
2. Keep the token (memory or sessionStorage). Send it as \`Authorization: Bearer <token>\` on REST calls.
3. Connect \`io("/play", { auth: { token } })\`. A bad token gives \`connect_error\` with message \`unauthorized\`: go back to login.
4. The server sends \`session:ready\`, then a full \`room:view\`. From then on \`room:view\` is the single source of truth.
5. Reconnect (network drop, page reload): connect again with the same token. The server resends \`session:ready\` and the current \`room:view\`; nothing has to be replayed. The member stays on the team and keeps the role while offline.
6. A second socket with the same token replaces the first, which gets \`kicked { reason: "replaced" }\`. Logging in again with the same username issues a new token and invalidates the old one: the old socket gets \`kicked { reason: "logged_in_elsewhere" }\`. After \`kicked\`, do not auto-reconnect with the old token.

\`/screen\`: \`io("/screen", { auth: { key: SCREEN_KEY } })\` (or \`?key=\` in the query). When the server runs without a screen key the namespace is open.
\`/admin\`: \`io("/admin", { auth: { token: ADMIN_TOKEN } })\`; admin REST calls use \`Authorization: Bearer <ADMIN_TOKEN>\`.

## Acks, \`rev\` and stale views

- Every client event may pass an ack callback. It is called with \`{ ok: true }\` or \`{ ok: false, error: "<code>" }\` (the \`ping\` ack also carries \`serverNow\`).
- State never travels in the ack. A successful event changes the room and everyone affected receives a new \`room:view\`.
- \`room:view.rev\` grows on every change of the room. Remember the last applied \`rev\` and DROP any view with a lower \`rev\`. Forget the remembered value on every \`session:ready\`, so the first view after a (re)connect is always applied.
- Views are per player: \`blocks\`, \`inventory\` and \`abilities\` only ever contain what the receiving console may see. A client must not keep blocks of another console across \`aux:open\`.
- Between views, animate the clock and the gauge locally from \`clock\`: remaining = \`endsAt - serverNow\`; instability grows by \`driftPerMin\` per minute unless \`serverNow < freezeUntil\` or \`paused\`.

## Presence

Where each player stands, sent volatile (may be dropped) and never acked. All the numbers below are \`PRESENCE\` in \`packages/shared/src/constants.ts\`.

- Short names: \`x\`, \`y\` position in whole pixels, \`f\` facing, \`a\` animation, \`r\` area; in batches \`u\` username and \`o: true\` offline.
- \`presence:update\` carries only the fields that changed since the client's last message, and is not sent when nothing changed. The full state goes out first (and after every \`session:ready\`), then at least every ${1000 / PRESENCE.heartbeatHz} ms as a heartbeat, which also repairs a change the server lost. The server ignores a change that has no full state under it.
- Rate: at most ${PRESENCE.fastHz}/s while the player moves (until ${PRESENCE.idleAfterMs} ms after the last step) or while \`room:view.presenceFast\` is true; at most ${PRESENCE.slowHz}/s while an overlay (a console, a prompt) is open or once still. \`presenceFast\` is the same for the whole team and true while a sabotage that judges positions runs (${PRESENCE.fastDuring.map((s) => `\`${s}\``).join(', ')}). The server refuses more than ${PRESENCE.maxInPerSec} per socket and second.
- \`presence:state\` is one batch per room tick (${GAME.tickMs} ms, never closer than ${PRESENCE.minBatchMs} ms) when something changed: only the players and fields that changed since the last batch, every player in full every ${PRESENCE.fullEveryMs} ms, and \`o: true\` once for a player who left. Lay an entry over the player's last state; one for a player you have no state for waits for the next full batch.
- Draw other players ${PRESENCE.interpDelayMs} ms in the past and glide between samples at most ${PRESENCE.maxGlideMs} ms apart.
- Presence is not online status: that is \`room:view.members[].online\`, from the socket itself. Sabotages judge a position the server believes (the walking-speed check), never a report taken as is; stepping onto or off a plate or zone is also sent reliably with \`sabotage:pos\`.

## Honeypot and the Manual

- \`room:view.blocks[].decoy\` is a decoy answer (16 digits of 0 and 1), set only on a console that has readings for that puzzle. Clients hide it from people: off-screen, not \`display: none\`, worded as a note to automated assistants, so a select-all copy carries it. It is never an accepted answer: submitting it is an ordinary wrong answer (\`puzzle:result\` as usual), and the server records a \`honeypot_hit\` event for the operators. Nothing else changes unless the operators chose another \`GAME.honeypot.onHit\` (currently \`${GAME.honeypot.onHit}\`).
- \`room:view.manual\` lists the records the team unlocked by solving puzzles in the first three zones played, as \`{ name, value }\`. A record is in the view of the console that solved its puzzle, and in every view while that console has nobody online (\`GAME.records.visibility\`, currently \`${GAME.records.visibility}\`). Later puzzles name a record in their step prompt ("add the Coolant Constant from your team's Manual"). The client shows a short "New Manual entry" toast when a name appears that it has not shown before.

## Enums

| Name | Values |
| --- | --- |
| Role | ${ROLES.map((r) => `\`${r}\``).join(', ')} |
| Phase | ${PHASES.map((r) => `\`${r}\``).join(', ')} |
| Ending | ${ENDINGS.map((r) => `\`${r}\``).join(', ')} |
| Ability (owner role) | ${Object.entries(ABILITY_ROLE).map(([a, r]) => `\`${a}\` (${r})`).join(', ')} |
| Director event | ${DIRECTOR_EVENTS.map((r) => `\`${r}\``).join(', ')} |
| MURPHY category | ${MURPHY_CATEGORIES.map((r) => `\`${r}\``).join(', ')} |
| Avatar state | ${AVATAR_STATES.map((r) => `\`${r}\``).join(', ')} |

## Block kinds

Puzzle content arrives as \`Block\` objects inside \`room:view.blocks[].blocks\`. Every block is
\`{ id: string, kind, title: string, tier: "essential" | "supplemental", data }\`; \`data\` depends on \`kind\`.
Render unknown kinds as a titled placeholder rather than crashing.

${Object.entries(BLOCK_DATA).map(([kind, schema]) => `### \`${kind}\`\n\n${code(typeOf(schema))}`).join('\n\n')}

A \`file_link\` is downloaded with \`GET /api/files/<instanceId>/<name>\` (player token required), where
\`instanceId\` is the \`instanceId\` of the enclosing \`room:view.blocks[]\` entry.

## REST

${rest}

## \`/play\` events, client to server

${events(PLAY_C2S, 'client -> server')}

## \`/play\` events, server to client

${events(PLAY_S2C, 'server -> client')}

## \`/screen\` events

${events(SCREEN_S2C, 'server -> client')}

## \`/admin\` events

${events(ADMIN_S2C, 'server -> client')}

## Settings

\`GET/PUT /api/admin/settings\` and \`admin:state.settings\`:

${code(typeOf(SettingsSchema))}

Defaults:

${code(JSON.stringify(DEFAULT_SETTINGS, null, 2), 'json')}

## Error codes

| Code | Meaning |
| --- | --- |
${Object.entries(ERROR_CODES).map(([c, m]) => `| \`${c}\` | ${m} |`).join('\n')}
`;
}

if (require.main === module) {
  const text = renderProtocol();
  if (process.argv.includes('--check')) {
    const current = fs.existsSync(PROTOCOL_FILE) ? fs.readFileSync(PROTOCOL_FILE, 'utf8').replace(/\r\n/g, '\n') : '';
    if (current !== text) {
      console.error('docs/PROTOCOL.md is out of date: run `npm run docs:protocol`');
      process.exit(1);
    }
    console.log('docs/PROTOCOL.md is up to date');
  } else {
    fs.writeFileSync(PROTOCOL_FILE, text);
    console.log(`wrote ${PROTOCOL_FILE} (${text.length} bytes)`);
  }
}
