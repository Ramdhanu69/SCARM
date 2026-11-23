import { z } from 'zod';
import { BlockSchema } from './blocks';
import {
  AbilityIdSchema,
  AvatarStateSchema,
  DirectorEventSchema,
  EndingSchema,
  MurphyCategorySchema,
  PhaseSchema,
  PRESENCE,
  PROTOCOL_VERSION,
  RoleSchema,
  SabotageIdSchema,
  USERNAME_RE,
} from './constants';

// ---------------------------------------------------------------- settings (admin-overridable, persisted)

const ability = <T extends z.ZodRawShape>(extra: T) =>
  z.object({ uses: z.number().int().min(0).max(99), cooldownSeconds: z.number().min(0).max(3600), ...extra });

export const SettingsSchema = z.object({
  lobbyOpen: z.boolean(),
  globalPaused: z.boolean(),
  timerMinutes: z.number().min(1).max(600),
  directorEnabled: z.boolean(),
  directorIntensity: z.number().min(0.1).max(5),
  leaderboardFrozen: z.boolean(),
  adaptiveDifficulty: z.boolean(),
  auxSwitchSeconds: z.number().min(0).max(600),
  auxHiddenFraction: z.number().min(0).max(1),
  auxAbilityCooldownMult: z.number().min(1).max(10),
  scramWindowMs: z.number().int().min(500).max(600000),
  scramWindowPerMissingMs: z.number().int().min(0).max(600000),
  abilities: z.object({
    hold_the_line: ability({ durationSeconds: z.number().min(1).max(3600) }),
    forecast: ability({ horizonSeconds: z.number().min(1).max(3600) }),
    field_repair: ability({ relief: z.number().min(0).max(100) }),
    override: ability({ alarmPenalty: z.number().min(0).max(100) }),
  }),
});
export type Settings = z.infer<typeof SettingsSchema>;

export const SettingsPatchSchema = SettingsSchema.omit({ abilities: true })
  .partial()
  .extend({
    abilities: z
      .object({
        hold_the_line: SettingsSchema.shape.abilities.shape.hold_the_line.partial(),
        forecast: SettingsSchema.shape.abilities.shape.forecast.partial(),
        field_repair: SettingsSchema.shape.abilities.shape.field_repair.partial(),
        override: SettingsSchema.shape.abilities.shape.override.partial(),
      })
      .partial()
      .optional(),
  })
  .strict();
export type SettingsPatch = z.infer<typeof SettingsPatchSchema>;

export const DEFAULT_SETTINGS: Settings = {
  lobbyOpen: false,
  globalPaused: false,
  timerMinutes: 240,
  directorEnabled: true,
  directorIntensity: 1,
  leaderboardFrozen: false,
  adaptiveDifficulty: false,
  auxSwitchSeconds: 20,
  auxHiddenFraction: 0.4,
  auxAbilityCooldownMult: 1.5,
  scramWindowMs: 5000,
  scramWindowPerMissingMs: 4000,
  abilities: {
    hold_the_line: { uses: 3, cooldownSeconds: 120, durationSeconds: 60 },
    forecast: { uses: 5, cooldownSeconds: 180, horizonSeconds: 240 },
    field_repair: { uses: 3, cooldownSeconds: 240, relief: 4 },
    override: { uses: 3, cooldownSeconds: 240, alarmPenalty: 3 },
  },
};

// ---------------------------------------------------------------- shared payload pieces

const Ms = z.number();
const Status = z.enum(['locked', 'open', 'solved']);

export const ClockSchema = z.object({
  serverNow: Ms,
  endsAt: Ms,
  paused: z.boolean(),
  instability: z.number(),
  driftPerMin: z.number(),
  freezeUntil: Ms,
});

export const MurphyLineSchema = z.object({
  id: z.string(),
  category: MurphyCategorySchema,
  text: z.string(),
  avatarState: AvatarStateSchema,
  typeSpeedHint: z.number(),
  ts: Ms,
  reveal: z.enum(['fake_alarm', 'bad_advice']).optional(),
});
export type MurphyLine = z.infer<typeof MurphyLineSchema>;

const PuzzleNode = z.object({
  id: z.string(),
  isMeta: z.boolean(),
  status: Status,
  title: z.string().nullable(),
  lockedUntil: Ms,
  steps: z.array(z.object({ id: z.string(), prompt: z.string(), format: z.string(), solved: z.boolean() })),
  hintsTaken: z.number().int(),
});

export const AppearanceSchema = z.object({
  skin: z.number().int().min(0).max(7),
  hat: z.number().int().min(0).max(7),
});
export type Appearance = z.infer<typeof AppearanceSchema>;

export const PresenceFacingSchema = z.enum(['l', 'r']);
export const PresenceAnimSchema = z.enum(['idle', 'run', 'jump', 'climb', 'sit', 'interact']);

const PresenceCoord = z.number().int().min(-20000).max(20000);

/**
 * Only the fields that changed since the client's last message: `x`, `y` (whole pixels), `f` facing, `a` animation,
 * `r` area. A full message (all five) goes out at least once per heartbeat; a change with no full state before it is
 * ignored by the server.
 */
export const PresenceUpdateSchema = z
  .object({
    x: PresenceCoord.optional(),
    y: PresenceCoord.optional(),
    f: PresenceFacingSchema.optional(),
    a: PresenceAnimSchema.optional(),
    r: z.string().regex(/^[a-z_]{1,24}$/).optional(),
  })
  .strict();
export type PresenceUpdate = z.infer<typeof PresenceUpdateSchema>;

/** One player in a batch: `u` username and the fields that changed since the last batch, or `o: true` once they went offline. */
export const PlayerPresenceStateSchema = z.object({
  u: z.string(),
  x: z.number().int().optional(),
  y: z.number().int().optional(),
  f: PresenceFacingSchema.optional(),
  a: PresenceAnimSchema.optional(),
  r: z.string().optional(),
  o: z.literal(true).optional(),
});
export type PlayerPresenceState = z.infer<typeof PlayerPresenceStateSchema>;

export const PresenceStatePayloadSchema = z.object({
  t: Ms,
  p: z.array(PlayerPresenceStateSchema),
});
export type PresenceStatePayload = z.infer<typeof PresenceStatePayloadSchema>;

/** A stretch of facility floor: feet x in x0..x1 on the floor line y (packages/shared/src/facility.ts). */
const FloorZone = z.object({ x0: z.number(), x1: z.number(), y: z.number() });

/**
 * A hold in progress (Corner Huddle, Detained). Progress was `progressMs` at wall time `at` and since then fills at 1 ms
 * per ms while `filling`, or drains at `drainPerSec`; it is done at `holdMs`. `need` players must hold at once.
 */
const HoldViewSchema = z.object({
  need: z.number().int(),
  /** Usernames that count: everyone who must hold (huddle), or who may (rescue). */
  required: z.array(z.string()),
  holding: z.array(z.string()),
  filling: z.boolean(),
  progressMs: z.number(),
  at: Ms,
  holdMs: z.number(),
  drainPerSec: z.number(),
});

export const PlayerViewSchema = z.object({
  rev: z.number().int(),
  phase: PhaseSchema,
  ending: EndingSchema.nullable(),
  team: z.object({ key: z.string(), name: z.string() }),
  you: z.object({
    username: z.string(),
    role: RoleSchema.nullable(),
    console: RoleSchema.nullable(),
    isAux: z.boolean(),
    auxSwitchReadyAt: Ms,
  }),
  members: z.array(
    z.object({
      username: z.string(),
      role: RoleSchema.nullable(),
      console: RoleSchema.nullable(),
      online: z.boolean(),
      ready: z.boolean(),
      appearance: AppearanceSchema.optional(),
    }),
  ),
  lobby: z.object({
    open: z.boolean(),
    /** The team's room is closed: it cannot get ready or start until an operator reopens it. Set when its game ends. */
    closed: z.boolean(),
    countdownEndsAt: Ms.nullable(),
    minTeamSize: z.number().int(),
    maxTeamSize: z.number().int(),
  }),
  clock: ClockSchema.nullable(),
  zones: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      status: Status,
      keyOwnerRole: RoleSchema,
      puzzles: z.array(PuzzleNode),
      meta: PuzzleNode,
    }),
  ),
  consoleLocked: z.boolean(),
  blocks: z.array(
    z.object({
      puzzleId: z.string(),
      instanceId: z.string(),
      flooded: z.boolean(),
      blocks: z.array(BlockSchema),
      /** Honeypot: a decoy answer the client hides from people. Only on consoles that have readings for the puzzle. Submitting it is a wrong answer. */
      decoy: z.string().optional(),
    }),
  ),
  inventory: z.array(
    z.object({ kind: z.enum(['fragment', 'key']), zoneId: z.string(), puzzleId: z.string(), text: z.string() }),
  ),
  /** Records unlocked by solved puzzles: on the console that solved them, on every console while that one has nobody online. Later puzzles name them. */
  manual: z.array(z.object({ name: z.string(), value: z.number().int() })),
  abilities: z.array(
    z.object({
      id: AbilityIdSchema,
      role: RoleSchema,
      usesLeft: z.number().int(),
      cooldownUntil: Ms,
      usable: z.boolean(),
    }),
  ),
  effects: z.array(
    z.object({
      id: z.number().int(),
      type: DirectorEventSchema,
      endsAt: Ms,
      targetRole: RoleSchema.nullable(),
      targetPuzzleId: z.string().nullable(),
    }),
  ),
  /**
   * MURPHY's sabotages. `lock`, `lie` and `order` are private to this player and null for everyone else. The world objects
   * (`huddle`, `detained`, `plates`, `fire`) are the same for the whole team and exist only while their sabotage runs.
   */
  sabotage: z.object({
    /** Humiliation Lock: type `sentence` `repeats` times, exactly. `done` is your count so far. */
    lock: z.object({ sentence: z.string(), done: z.number().int(), repeats: z.number().int(), endsAt: Ms }).nullable(),
    /** Private Lies: the fake red button in your HUD. `id` changes with every lie. */
    lie: z.object({ id: z.number().int(), button: z.string(), text: z.string(), endsAt: Ms }).nullable(),
    /** Plate Order: the order to step in. Set for ONE random online player (the reader) and null for everyone else, who must ask. */
    order: z.array(RoleSchema).nullable(),
    /** Corner Huddle: every player in `hold.required` must stand in `zone` and hold, all at once, before `endsAt`. */
    huddle: z.object({ id: z.number().int(), zone: FloorZone, endsAt: Ms, hold: HoldViewSchema }).nullable(),
    /** Detained: `username` is locked in the cell at x, y until two teammates hold in `zone`, or until `endsAt`. */
    detained: z
      .object({ id: z.number().int(), username: z.string(), x: z.number(), y: z.number(), zone: FloorZone, endsAt: Ms, hold: HoldViewSchema })
      .nullable(),
    /** Plate Order: each role steps on its own plate in the order only the reader sees (`order`) and stays there; `done` have stepped so far. */
    plates: z
      .object({
        id: z.number().int(),
        plates: z.array(z.object({ role: RoleSchema, x: z.number(), y: z.number() })),
        done: z.array(RoleSchema),
        wrongs: z.number().int(),
        endsAt: Ms,
      })
      .nullable(),
    /** Fire Floor: `floor` starts burning at `burnAt`; whoever is still on it at `endsAt` costs the team instability. */
    fire: z.object({ id: z.number().int(), floor: z.enum(['upper', 'lower']), burnAt: Ms, endsAt: Ms }).nullable(),
  }),
  /** Send presence at the fast rate even when standing still: a sabotage that judges where players stand is running. Same for the whole team. */
  presenceFast: z.boolean(),
  hints: z.object({
    cooldownUntil: Ms,
    pending: z.array(z.object({ puzzleId: z.string(), readyAt: Ms })),
    delivered: z.array(
      z.object({ puzzleId: z.string(), tier: z.number().int(), text: z.string(), revealedBad: z.boolean() }),
    ),
    /** Hints the whole team may still request, over all puzzles and players, and the team's total budget. */
    teamLeft: z.number().int(),
    teamLimit: z.number().int(),
  }),
  scram: z.object({
    ready: z.boolean(),
    requiredKeys: z.array(RoleSchema),
    keysInserted: z.array(RoleSchema),
    turned: z.array(RoleSchema),
    windowEndsAt: Ms.nullable(),
  }),
  murphy: z.array(MurphyLineSchema),
  alerts: z.object({
    nearMeltdown: z.boolean(),
    panic: z.boolean(),
    flicker: z.boolean(),
    paused: z.boolean(),
  }),
});
export type PlayerView = z.infer<typeof PlayerViewSchema>;

export const AckSchema = z.object({ ok: z.boolean(), error: z.string().optional(), serverNow: Ms.optional() });
export type Ack = z.infer<typeof AckSchema>;

export interface EventDef<T extends z.ZodTypeAny = z.ZodTypeAny> {
  schema: T;
  doc: string;
  example: z.input<T>;
}
const def = <T extends z.ZodTypeAny>(schema: T, doc: string, example: z.input<T>): EventDef<T> => ({
  schema,
  doc,
  example,
});
const Empty = z.object({});

// ---------------------------------------------------------------- /play namespace

/** Client -> server. Every event takes an ack callback that receives `Ack`. */
export const PLAY_C2S = {
  'lobby:claimRole': def(
    z.object({ role: RoleSchema }),
    'Claim a free role. Lobby, or mid-game for a member without a role.',
    { role: 'ENGINEER' },
  ),
  'lobby:releaseRole': def(Empty, 'Release your role (lobby only). Also clears ready.', {}),
  'lobby:ready': def(z.object({ ready: z.boolean() }), 'Set ready. Requires a role.', { ready: true }),
  'aux:open': def(
    z.object({ role: RoleSchema.nullable() }),
    'Open the Aux Console of an unclaimed role, or null to return to your own console. Subject to the switch cooldown.',
    { role: 'HACKER' },
  ),
  'puzzle:submit': def(
    z.object({ puzzleId: z.string().max(32), stepId: z.string().max(32).optional(), answer: z.string().max(512) }),
    'Submit an answer for the next unsolved step. The outcome arrives as `puzzle:result`.',
    { puzzleId: 'z1p2', answer: 'R204, R117, R310' },
  ),
  'hint:request': def(
    z.object({ puzzleId: z.string().max(32) }),
    'Ask MOTHER for the next hint tier. Uses one hint of the team-wide budget (`room:view.hints.teamLeft`) and costs instability; the text appears in `room:view.hints` after the delay.',
    { puzzleId: 'z1p2' },
  ),
  'ability:use': def(
    z.object({ ability: AbilityIdSchema }),
    'Use the ability of your current console. The outcome arrives as `ability:result`.',
    { ability: 'hold_the_line' },
  ),
  'scram:insertKey': def(
    z.object({ key: z.string().max(128) }),
    'Final SCRAM: insert the key held by your current console role.',
    { key: 'ROD-7Q4X-KILO' },
  ),
  'scram:turn': def(Empty, 'Final SCRAM: turn the key of your current console role.', {}),
  'sabotage:typed': def(
    z.object({ text: z.string().max(200) }),
    'Humiliation Lock: type the sentence MURPHY gave you (`room:view.sabotage.lock`). The server judges every attempt: trimmed, spaces collapsed, case ignored. A mistake resets your count; `wrong_sentence` is the ack error. Only the locked player may send it.',
    { text: 'I am a dumbo' },
  ),
  'sabotage:press': def(
    Empty,
    'Private Lies: press the red button MURPHY whispered about (`room:view.sabotage.lie`). It is a lie: the team loses instability and MURPHY says so to everyone. Only the whispered player may send it, before `endsAt`.',
    {},
  ),
  'hold:start': def(
    z.object({ x: z.number().finite().min(-20000).max(20000), y: z.number().finite().min(-20000).max(20000) }),
    'Corner Huddle and Detained: you pressed and hold the mouse button, standing at x, y. The server believes the spot only if you could have walked there, and counts the hold only inside the zone (`not_in_zone` otherwise). Leaving the zone, `hold:end` or a disconnect ends it.',
    { x: 184, y: 88 },
  ),
  'hold:end': def(Empty, 'You let go of the mouse button.', {}),
  'sabotage:pos': def(
    z.object({ x: z.number().finite().min(-20000).max(20000), y: z.number().finite().min(-20000).max(20000) }),
    'Plate Order and the other world sabotages: a reliable position report, sent when you step onto or off a plate or zone (`presence:update` may be dropped). Judged like presence.',
    { x: 120, y: 88 },
  ),
  'lobby:setAppearance': def(
    AppearanceSchema,
    'Set player cosmetic appearance (skin 0..7, hat 0..7). Allowed in LOBBY and COUNTDOWN.',
    { skin: 1, hat: 2 },
  ),
  'presence:update': def(
    PresenceUpdateSchema,
    `Your position and animation, volatile, no ack. Only the fields that changed; skipped when nothing changed, except the full state every ${1000 / PRESENCE.heartbeatHz} ms (the heartbeat). Rate: ${PRESENCE.fastHz}/s while moving or while the view says \`presenceFast\`, ${PRESENCE.slowHz}/s otherwise (see "Presence"). Separate rate limit (max ${PRESENCE.maxInPerSec}/s).`,
    { x: 120, y: 88, f: 'r', a: 'idle', r: 'corridor' },
  ),
  ping: def(z.object({ t: z.number().optional() }), 'Latency probe. The ack carries `serverNow`.', { t: 1731500000000 }),
} as const;
export type PlayC2SEvent = keyof typeof PLAY_C2S;

/** Server -> client. */
export const PLAY_S2C = {
  'session:ready': def(
    z.object({
      username: z.string(),
      teamKey: z.string(),
      teamName: z.string(),
      serverNow: Ms,
      protocolVersion: z.number().int(),
    }),
    'Sent once after a successful connection.',
    { username: 'Asha', teamKey: 'team-01', teamName: 'Team 01', serverNow: 1731500000000, protocolVersion: PROTOCOL_VERSION },
  ),
  'room:view': def(
    PlayerViewSchema,
    'Full per-player view. Sent on every state change; drop any view whose `rev` is lower than the last one applied. `sabotage.lock`, `sabotage.lie` and `sabotage.order` are set only in the view of the one player they are for and are null for everyone else. The Plate Order sequence (`sabotage.order`) is in no other message: not in `sabotage.plates`, no broadcast, no wall display, no MURPHY line.',
    {
      rev: 42,
      phase: 'PLAYING',
      ending: null,
      team: { key: 'team-01', name: 'Team 01' },
      you: { username: 'Asha', role: 'ENGINEER', console: 'ENGINEER', isAux: false, auxSwitchReadyAt: 0 },
      members: [{ username: 'Asha', role: 'ENGINEER', console: 'ENGINEER', online: true, ready: true, appearance: { skin: 0, hat: 0 } }],
      lobby: { open: true, closed: false, countdownEndsAt: null, minTeamSize: 2, maxTeamSize: 4 },
      clock: {
        serverNow: 1731500000000,
        endsAt: 1731514400000,
        paused: false,
        instability: 23.4,
        driftPerMin: 0.13,
        freezeUntil: 0,
      },
      zones: [
        {
          id: 'Z2',
          name: 'Turbine Hall',
          status: 'open',
          keyOwnerRole: 'HACKER',
          puzzles: [
            {
              id: 'z1p1',
              isMeta: false,
              status: 'open',
              title: 'Control Rods (Topological Sort)',
              lockedUntil: 0,
              steps: [{ id: 's1', prompt: 'Insertion order of rod IDs', format: 'ordered_list', solved: false }],
              hintsTaken: 0,
            },
          ],
          meta: { id: 'z1m', isMeta: true, status: 'locked', title: null, lockedUntil: 0, steps: [], hintsTaken: 0 },
        },
      ],
      consoleLocked: false,
      blocks: [
        {
          puzzleId: 'z1p1',
          instanceId: 'a1b2c3d4e5',
          flooded: false,
          blocks: [
            {
              id: 'a1b2c3d4e5:e.graph',
              kind: 'graph',
              title: 'Rod interlock schematic',
              tier: 'essential',
              data: { directed: true, nodes: [{ id: 'D1' }, { id: 'D2' }], edges: [{ from: 'D1', to: 'D2' }] },
            },
          ],
        },
      ],
      inventory: [{ kind: 'fragment', zoneId: 'Z2', puzzleId: 'z1p3', text: 'part 2 of 3: QXLT' }],
      manual: [{ name: 'Coolant Constant', value: 7 }],
      abilities: [{ id: 'field_repair', role: 'ENGINEER', usesLeft: 3, cooldownUntil: 0, usable: true }],
      effects: [],
      sabotage: { lock: null, lie: null, order: null, huddle: null, detained: null, plates: null, fire: null },
      presenceFast: false,
      hints: { cooldownUntil: 0, pending: [], delivered: [], teamLeft: 10, teamLimit: 10 },
      scram: { ready: false, requiredKeys: ['ENGINEER', 'OPERATOR', 'SAFETY_OFFICER', 'HACKER'], keysInserted: [], turned: [], windowEndsAt: null },
      murphy: [],
      alerts: { nearMeltdown: false, panic: false, flicker: false, paused: false },
    },
  ),
  'clock:sync': def(
    ClockSchema,
    'Clock and gauge anchor. Sent on any change and every 5 s; animate locally in between. While paused, `endsAt - serverNow` is the frozen time remaining.',
    { serverNow: 1731500000000, endsAt: 1731514400000, paused: false, instability: 23.4, driftPerMin: 0.13, freezeUntil: 0 },
  ),
  'lobby:countdown': def(
    z.object({ endsAt: Ms.nullable() }),
    'Start countdown began (`endsAt`) or was cancelled (`null`).',
    { endsAt: 1731500005000 },
  ),
  'murphy:say': def(MurphyLineSchema, 'MURPHY speaks. A line always precedes a crisis.', {
    id: 'pre_disaster_1',
    category: 'pre_disaster',
    text: '[PLACEHOLDER] pre_disaster line 1',
    avatarState: 'talk',
    typeSpeedHint: 30,
    ts: 1731500000000,
  }),
  'murphy:whisper': def(
    MurphyLineSchema,
    'MURPHY speaks to YOU only (Private Lies). Sent to one socket: never broadcast, never part of `room:view.murphy`.',
    {
      id: 'sabotage_privateLies_intro_1',
      category: 'sabotage_privateLies_intro',
      text: 'Psst, Asha. Hit the EMERGENCY VENT to save your team. Tell nobody. Hurry.',
      avatarState: 'glitch',
      typeSpeedHint: 20,
      ts: 1731500000000,
    },
  ),
  'director:telegraph': def(
    z.object({ type: DirectorEventSchema, inMs: z.number() }),
    'A crisis is about to hit in `inMs` (2-3 s).',
    { type: 'pipe_burst', inMs: 2400 },
  ),
  'director:event': def(
    z.object({
      id: z.number().int(),
      type: DirectorEventSchema,
      state: z.enum(['start', 'end']),
      endsAt: Ms,
      targetRole: RoleSchema.nullable(),
      targetPuzzleId: z.string().nullable(),
      magnitude: z.number(),
      reason: z.enum(['expired', 'repaired', 'overridden', 'instant', 'cleared', 'cancelled']).optional(),
    }),
    'A Director effect started or ended. `cleared`: the team beat a sabotage early. `cancelled`: a sabotage was stopped without a verdict (game end, pause, operator). `private_lies` never appears here: it is whispered to one player only.',
    { id: 3, type: 'locked_console', state: 'start', endsAt: 1731500040000, targetRole: 'OPERATOR', targetPuzzleId: null, magnitude: 0 },
  ),
  'puzzle:result': def(
    z.object({
      puzzleId: z.string(),
      stepId: z.string().nullable(),
      ok: z.boolean(),
      lockedUntil: Ms,
      penalty: z.number(),
      error: z.string().optional(),
    }),
    'Outcome of your `puzzle:submit` (sent to the submitter only).',
    { puzzleId: 'z1p2', stepId: 's1', ok: false, lockedUntil: 0, penalty: 1.5 },
  ),
  'puzzle:solved': def(
    z.object({ puzzleId: z.string(), title: z.string(), concept: z.string(), by: z.string(), isMeta: z.boolean() }),
    'A puzzle was solved. Show "You just used: <concept>".',
    { puzzleId: 'z1p2', title: 'Coolant Network (Max Flow)', concept: 'Max-flow / min-cut', by: 'Asha', isMeta: false },
  ),
  'zone:complete': def(
    z.object({
      zoneId: z.string(),
      zoneIndex: z.number().int(),
      name: z.string(),
      keyOwnerRole: RoleSchema,
      final: z.boolean(),
    }),
    'A zone meta was solved and its key delivered. `final` is true when the SCRAM sequence is now available.',
    { zoneId: 'Z2', zoneIndex: 0, name: 'Turbine Hall', keyOwnerRole: 'HACKER', final: false },
  ),
  'ability:result': def(
    z.object({
      ability: AbilityIdSchema,
      ok: z.boolean(),
      error: z.string().optional(),
      usesLeft: z.number().int(),
      cooldownUntil: Ms,
      forecast: z
        .object({ quiet: z.boolean(), type: DirectorEventSchema.optional(), etaMs: z.number().optional() })
        .optional(),
      cancelled: DirectorEventSchema.optional(),
    }),
    'Outcome of your `ability:use` (sent to the user only; the team gets a `system:notice`).',
    { ability: 'forecast', ok: true, usesLeft: 4, cooldownUntil: 1731500180000, forecast: { quiet: false, type: 'aftershock', etaMs: 95000 } },
  ),
  alarm: def(
    z.object({ kind: z.enum(['override', 'core_critical']), by: z.string().nullable(), ts: Ms }),
    'Team-wide alarm.',
    { kind: 'override', by: 'Ravi', ts: 1731500000000 },
  ),
  'meltdown:begin': def(
    z.object({ cause: z.enum(['MELTDOWN_TIMER', 'MELTDOWN_GAUGE', 'ADMIN_ABORT']) }),
    'The game ended in failure. Play the explosion cutscene.',
    { cause: 'MELTDOWN_GAUGE' },
  ),
  'victory:begin': def(
    z.object({ timeRemainingMs: z.number(), instability: z.number() }),
    'The four-key SCRAM succeeded.',
    { timeRemainingMs: 1260000, instability: 71.2 },
  ),
  'system:notice': def(
    z.object({ code: z.string(), level: z.enum(['info', 'warn']), message: z.string() }),
    'Operator announcements and team notices (`announcement`, `ability_used`, `hint_ready`, `hints_granted`, `paused`, `resumed`, `time_adjusted`, `scram_missed`, `reset`).',
    { code: 'announcement', level: 'info', message: 'Lunch is served in the lobby.' },
  ),
  kicked: def(
    z.object({ reason: z.string() }),
    'This socket is being closed (`logged_in_elsewhere`, `replaced`, `kicked_by_admin`, `removed`).',
    { reason: 'logged_in_elsewhere' },
  ),
  'presence:state': def(
    PresenceStatePayloadSchema,
    `Team presence, volatile, once per room tick when someone changed: only the players and fields that changed since the last batch, and every player in full every ${PRESENCE.fullEveryMs} ms (see "Presence").`,
    {
      t: 1731500000000,
      p: [{ u: 'Asha', x: 120, y: 88, f: 'r', a: 'idle', r: 'corridor' }, { u: 'Ben', x: 64 }, { u: 'Cleo', o: true }],
    },
  ),
} as const;
export type PlayS2CEvent = keyof typeof PLAY_S2C;

// ---------------------------------------------------------------- /screen namespace

export const GridTeamSchema = z.object({
  teamName: z.string(),
  status: z.enum(['lobby', 'countdown', 'playing', 'critical', 'paused', 'won', 'meltdown', 'aborted']),
  instability: z.number(),
  timeRemaining: z.number(),
  zoneIndex: z.number().int(),
  solvedCount: z.number().int(),
  phase: PhaseSchema,
  ending: EndingSchema.optional(),
});

export const LeaderboardSchema = z.object({
  frozen: z.boolean(),
  updatedAt: Ms,
  rows: z.array(
    z.object({
      rank: z.number().int(),
      teamName: z.string(),
      /** LOBBY and COUNTDOWN teams have not started; the wall display leaves them out of its board. */
      phase: PhaseSchema,
      ending: EndingSchema.nullable(),
      /** Puzzles and metas solved, out of `total` in the team's pack (0 while it has no pack). */
      solved: z.number().int(),
      total: z.number().int(),
      /** Game time of the latest solve, null before the first one. The wall display breaks ties with it. */
      lastSolveMs: z.number().nullable(),
      instability: z.number(),
      timeRemainingMs: z.number(),
    }),
  ),
});
export type Leaderboard = z.infer<typeof LeaderboardSchema>;

export const SCREEN_S2C = {
  'grid:snapshot': def(
    z.object({ serverNow: Ms, teams: z.array(GridTeamSchema) }),
    'Every 1 s. One row per team; nothing puzzle-related.',
    {
      serverNow: 1731500000000,
      teams: [{ teamName: 'Team 01', status: 'playing', instability: 23.4, timeRemaining: 14000000, zoneIndex: 0, solvedCount: 2, phase: 'PLAYING' }],
    },
  ),
  'grid:event': def(
    z.object({
      type: z.enum(['meltdown', 'zone_clear', 'win', 'first_blood', 'near_meltdown']),
      teamName: z.string(),
      ts: Ms,
    }),
    'Notable moment for the big screen.',
    { type: 'first_blood', teamName: 'Team 07', ts: 1731500000000 },
  ),
  leaderboard: def(LeaderboardSchema, 'Every 1 s. Stops changing while the leaderboard is frozen.', {
    frozen: false,
    updatedAt: 1731500000000,
    rows: [{ rank: 1, teamName: 'Team 07', phase: 'PLAYING', ending: null, solved: 5, total: 16, lastSolveMs: 4380000, instability: 31.0, timeRemainingMs: 9000000 }],
  }),
} as const;

// ---------------------------------------------------------------- /admin namespace

export const AdminStateSchema = z.object({
  serverNow: Ms,
  settings: SettingsSchema,
  tick: z.object({ lastMs: z.number(), maxMs: z.number(), p95Ms: z.number() }),
  lastBackupAt: Ms.nullable().optional(),
  teams: z.array(
    z.object({
      teamKey: z.string(),
      teamName: z.string(),
      hasPack: z.boolean(),
      phase: PhaseSchema,
      ending: EndingSchema.nullable(),
      paused: z.boolean(),
      instability: z.number(),
      timeRemainingMs: z.number(),
      zoneIndex: z.number().int(),
      solved: z.number().int(),
      /** Team-wide hint budget: hints used, and the limit (HINTS_PER_TEAM plus hints added by the admin). */
      hintsUsed: z.number().int(),
      hintsLimit: z.number().int(),
      /** The room is closed (its game ended, or an operator closed it) and stays so until an operator reopens it. */
      closed: z.boolean(),
      members: z.array(
        z.object({ username: z.string(), role: RoleSchema.nullable(), online: z.boolean(), ready: z.boolean() }),
      ),
    }),
  ),
});
export type AdminState = z.infer<typeof AdminStateSchema>;

export const AdminMetricsSchema = z.object({
  sockets: z.object({ play: z.number().int(), screen: z.number().int(), admin: z.number().int() }),
  teamsByPhase: z.object({ LOBBY: z.number().int(), COUNTDOWN: z.number().int(), PLAYING: z.number().int(), ENDED: z.number().int() }),
  memoryMb: z.object({ rss: z.number(), heapUsed: z.number(), external: z.number() }),
  eventLoopLagP95Ms: z.number(),
  snapshotAgeSec: z.number(),
  lastBackupAt: Ms.nullable(),
  eventQueueLength: z.number().int(),
  dbSizeBytes: z.number().int(),
});
export type AdminMetrics = z.infer<typeof AdminMetricsSchema>;
export const AdminAuditEntrySchema = z.object({
  id: z.number().int(), ts: Ms, action: z.string(), target: z.string().nullable(),
  params: z.unknown(), ip: z.string().nullable(), source: z.string(),
});
export const AdminAuditSchema = z.object({ entries: z.array(AdminAuditEntrySchema) });
export type AdminAudit = z.infer<typeof AdminAuditSchema>;

export const ADMIN_S2C = {
  'admin:state': def(AdminStateSchema, 'Every 1 s: settings, tick timings and every team with members.', {
    serverNow: 1731500000000,
    settings: DEFAULT_SETTINGS,
    tick: { lastMs: 0.4, maxMs: 3.1, p95Ms: 0.9 },
    teams: [],
  }),
} as const;

// ---------------------------------------------------------------- REST

export interface RestDef {
  method: 'GET' | 'POST' | 'PUT';
  path: string;
  auth: 'none' | 'jwt' | 'admin' | 'jwt_or_admin';
  doc: string;
  body?: z.ZodTypeAny;
  response?: z.ZodTypeAny;
  example?: unknown;
}

const Ok = z.object({ ok: z.literal(true) });
const email = z.string().trim().toLowerCase().email().max(254);

export const LoginBody = z.object({
  email,
  password: z.string().min(1).max(128),
  username: z.string().trim().regex(USERNAME_RE),
});
export const SabotageStatusSchema = z.object({
  /** Per sabotage id: false when the kill switch is off for it. */
  enabled: z.record(z.string(), z.boolean()),
  /** Load shedding: event-loop lag is over the limit, so no new sabotage starts anywhere. */
  shedding: z.boolean(),
  lagP95Ms: z.number(),
  startsThisSecond: z.number().int(),
  startCapPerSecond: z.number().int(),
  running: z.array(z.object({ teamKey: z.string(), id: SabotageIdSchema, endsInMs: z.number() })),
});
export type SabotageStatus = z.infer<typeof SabotageStatusSchema>;
export const ImportBody = z.object({ csv: z.string().max(90000), reset: z.boolean().optional() });
export const ImportResult = z.object({
  created: z.number().int(),
  updated: z.number().int(),
  unchanged: z.number().int(),
  errors: z.array(z.object({ row: z.number().int(), error: z.string() })),
});

export const REST: RestDef[] = [
  {
    method: 'POST',
    path: '/api/login',
    auth: 'none',
    doc: 'Team login. Everyone on a team uses the leader email and password with their own username. Returns the session token for `Authorization: Bearer` and the `/play` socket `auth.token`. Logging in with a connected username takes that session over.',
    body: LoginBody,
    response: z.object({ token: z.string(), teamKey: z.string(), teamName: z.string(), username: z.string() }),
    example: { email: 'lead@college.edu', password: 'amber-comet-42', username: 'Asha' },
  },
  {
    method: 'GET',
    path: '/api/me',
    auth: 'jwt',
    doc: 'Who this token is.',
    response: z.object({
      teamKey: z.string(),
      teamName: z.string(),
      username: z.string(),
      role: RoleSchema.nullable(),
      phase: PhaseSchema,
    }),
  },
  {
    method: 'GET',
    path: '/api/files/:instanceId/:name',
    auth: 'jwt',
    doc: 'Download a puzzle data file. Allowed only for a file of an unlocked puzzle that belongs to your current console role. `instanceId` and `name` come from the puzzle blocks (`file_link`).',
  },
  { method: 'GET', path: '/api/leaderboard', auth: 'none', doc: 'Public leaderboard (frozen copy while frozen).', response: LeaderboardSchema },
  {
    method: 'GET',
    path: '/api/blackbox/:teamKey',
    auth: 'jwt_or_admin',
    doc: 'Black Box report of an ENDED game (the team itself or admin). 409 while the game is still running.',
  },
  {
    method: 'GET',
    path: '/api/join-info',
    auth: 'none',
    doc: 'LAN URLs for the join address shown on the login screen and the wall display.',
    response: z.object({ port: z.number().int(), urls: z.array(z.string()) }),
  },
  {
    method: 'GET',
    path: '/api/health',
    auth: 'none',
    doc: 'Liveness and scheduler timings.',
    response: z.object({ ok: z.boolean(), uptimeSec: z.number(), rooms: z.number().int(), tick: AdminStateSchema.shape.tick }),
  },
  { method: 'GET', path: '/api/admin/state', auth: 'admin', doc: 'Same payload as the `/admin` socket stream.', response: AdminStateSchema },
  { method: 'POST', path: '/api/admin/gate', auth: 'admin', doc: 'Open or close the lobby gate.', body: z.object({ open: z.boolean() }), response: Ok },
  {
    method: 'POST',
    path: '/api/admin/pause',
    auth: 'admin',
    doc: 'Pause or resume all rooms, or one team when `team` is given.',
    body: z.object({ paused: z.boolean(), team: z.string().optional() }),
    response: Ok,
  },
  {
    method: 'POST',
    path: '/api/admin/teams/:teamKey/time',
    auth: 'admin',
    doc: 'Add (or with a negative value remove) minutes for one team.',
    body: z.object({ minutes: z.number().min(-600).max(600) }),
    response: Ok,
  },
  { method: 'POST', path: '/api/admin/teams/:teamKey/force-start', auth: 'admin', doc: 'Start a team now, skipping the ready check.', response: Ok },
  { method: 'POST', path: '/api/admin/teams/:teamKey/reset', auth: 'admin', doc: 'Reset a team to LOBBY (members stay, progress is wiped, the hint budget is restored).', response: Ok },
  { method: 'POST', path: '/api/admin/teams/:teamKey/force-end', auth: 'admin', doc: 'End a running game as ADMIN_ABORT.', response: Ok },
  {
    method: 'POST',
    path: '/api/admin/teams/:teamKey/closed',
    auth: 'admin',
    doc: 'Close or reopen a team room. A closed room cannot get ready or start (`room_closed`); a running game is not interrupted. A room closes by itself when its game ends and stays closed, also across a server restart, until this route reopens it. A reset does not reopen it.',
    body: z.object({ closed: z.boolean() }),
    response: Ok,
    example: { closed: false },
  },
  {
    method: 'POST',
    path: '/api/admin/teams/:teamKey/kick',
    auth: 'admin',
    doc: 'Remove a player from a team.',
    body: z.object({ username: z.string() }),
    response: Ok,
  },
  {
    method: 'POST',
    path: '/api/admin/teams/:teamKey/hints',
    auth: 'admin',
    doc: 'Give one team more hints on top of its budget (`HINTS_PER_TEAM`, default 10). Returns the hints used and the new limit.',
    body: z.object({ add: z.number().int().min(1).max(50) }),
    response: z.object({ ok: z.literal(true), hintsUsed: z.number().int(), hintsLimit: z.number().int() }),
    example: { add: 2 },
  },
  {
    method: 'POST',
    path: '/api/admin/director',
    auth: 'admin',
    doc: 'Turn the Director on/off and set the intensity multiplier (event frequency, not budget).',
    body: z.object({ enabled: z.boolean().optional(), intensity: z.number().min(0.1).max(5).optional() }),
    response: Ok,
  },
  {
    method: 'GET',
    path: '/api/admin/sabotage',
    auth: 'admin',
    doc: "State of MURPHY's sabotages: which ids are switched on, whether load shedding is holding new starts back, the start cap, and the rooms running one now.",
    response: SabotageStatusSchema,
  },
  {
    method: 'POST',
    path: '/api/admin/sabotage',
    auth: 'admin',
    doc: 'Kill switch, effective at once and kept over a restart. `off` / `on` stop or allow NEW sabotages (all, or only `id`); one already running finishes. `cancel-all` ends every running sabotage (or only `id`) with no penalty and no line. Returns how many were cancelled.',
    body: z.object({ action: z.enum(['on', 'off', 'cancel-all']), id: SabotageIdSchema.optional() }),
    response: z.object({ ok: z.literal(true), cancelled: z.number().int() }),
    example: { action: 'off', id: 'privateLies' },
  },
  { method: 'POST', path: '/api/admin/announce', auth: 'admin', doc: 'Send a `system:notice` to every room.', body: z.object({ message: z.string().min(1).max(500) }), response: Ok },
  { method: 'GET', path: '/api/admin/settings', auth: 'admin', doc: 'Read all settings.', response: SettingsSchema },
  { method: 'PUT', path: '/api/admin/settings', auth: 'admin', doc: 'Patch settings (persisted).', body: SettingsPatchSchema, response: SettingsSchema },
  { method: 'POST', path: '/api/admin/import-teams', auth: 'admin', doc: 'Import teams from CSV text (same rules as `npm run import-teams`).', body: ImportBody, response: ImportResult },
  { method: 'POST', path: '/api/admin/dialogue/reload', auth: 'admin', doc: 'Hot-reload data/dialogue/murphy.json.', response: z.object({ ok: z.literal(true), lines: z.number().int() }) },
  { method: 'POST', path: '/api/admin/backup', auth: 'admin', doc: 'VACUUM INTO data/backups/.', response: z.object({ ok: z.literal(true), file: z.string() }) },
  { method: 'GET', path: '/api/admin/report', auth: 'admin', doc: 'Standings and final stats for every team. `?format=csv` for CSV.' },
  { method: 'GET', path: '/api/admin/metrics', auth: 'admin', doc: 'Process, socket, queue and database metrics for operations.', response: AdminMetricsSchema },
  { method: 'GET', path: '/api/admin/audit', auth: 'admin', doc: 'Recent operator mutations audit log (query param `?limit=200`).', response: AdminAuditSchema },
];
