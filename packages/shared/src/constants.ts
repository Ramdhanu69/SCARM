import { z } from 'zod';

export const PROTOCOL_VERSION = 1;

export const ROLES = ['ENGINEER', 'OPERATOR', 'SAFETY_OFFICER', 'HACKER'] as const;
export const RoleSchema = z.enum(ROLES);
export type Role = z.infer<typeof RoleSchema>;

export const PHASES = ['LOBBY', 'COUNTDOWN', 'PLAYING', 'ENDED'] as const;
export const PhaseSchema = z.enum(PHASES);
export type Phase = z.infer<typeof PhaseSchema>;

export const ENDINGS = ['WIN', 'MELTDOWN_TIMER', 'MELTDOWN_GAUGE', 'ADMIN_ABORT'] as const;
export const EndingSchema = z.enum(ENDINGS);
export type Ending = z.infer<typeof EndingSchema>;

export const ABILITY_IDS = ['hold_the_line', 'forecast', 'field_repair', 'override'] as const;
export const AbilityIdSchema = z.enum(ABILITY_IDS);
export type AbilityId = z.infer<typeof AbilityIdSchema>;

export const ABILITY_ROLE: Record<AbilityId, Role> = {
  hold_the_line: 'OPERATOR',
  forecast: 'SAFETY_OFFICER',
  field_repair: 'ENGINEER',
  override: 'HACKER',
};

export const DIRECTOR_EVENTS = [
  'aftershock',
  'pipe_burst',
  'panic_mode',
  'locked_console',
  'flicker',
  'fake_alarm',
  'bad_mother_advice',
  // MURPHY's sabotages (docs/SABOTAGE_SPEC.md). `fake_victory` is started by the room after a correct submit, never by the Director's schedule.
  'fake_victory',
  'humiliation_lock',
  'console_shuffle',
  'private_lies',
  'corner_huddle',
  'detained',
  'plate_order',
  'fire_floor',
] as const;
export const DirectorEventSchema = z.enum(DIRECTOR_EVENTS);
export type DirectorEventType = z.infer<typeof DirectorEventSchema>;

/** Sabotage ids, as named in the spec table and in sabotage.config.ts. */
export const SABOTAGE_IDS = ['fakeVictory', 'humiliationLock', 'consoleShuffle', 'privateLies', 'cornerHuddle', 'detained', 'plateOrder', 'fireFloor'] as const;
export const SabotageIdSchema = z.enum(SABOTAGE_IDS);
export type SabotageId = z.infer<typeof SabotageIdSchema>;

/** The Director event type each sabotage runs as. */
export const SABOTAGE_EVENT = {
  fakeVictory: 'fake_victory',
  humiliationLock: 'humiliation_lock',
  consoleShuffle: 'console_shuffle',
  privateLies: 'private_lies',
  cornerHuddle: 'corner_huddle',
  detained: 'detained',
  plateOrder: 'plate_order',
  fireFloor: 'fire_floor',
} as const satisfies Record<SabotageId, (typeof DIRECTOR_EVENTS)[number]>;

export const MURPHY_CATEGORIES = [
  'pre_disaster',
  'post_mistake',
  'mistake_then_crisis',
  'fourth_wall',
  'stalling',
  'relax',
  'near_meltdown',
  'victory',
  'defeat',
  // Sabotage lines: sabotage_<id>_<intro|success|fail>. `intro` is the taunt (or the private whisper), `success` the
  // reaction when the team beat it, `fail` when it got them. In these lines {time} is the window in seconds.
  'sabotage_fakeVictory_intro',
  'sabotage_fakeVictory_fail',
  'sabotage_humiliationLock_intro',
  'sabotage_humiliationLock_success',
  'sabotage_humiliationLock_fail',
  'sabotage_consoleShuffle_intro',
  'sabotage_consoleShuffle_success',
  'sabotage_privateLies_intro',
  'sabotage_privateLies_success',
  'sabotage_privateLies_fail',
  'sabotage_cornerHuddle_intro',
  'sabotage_cornerHuddle_success',
  'sabotage_cornerHuddle_fail',
  'sabotage_detained_intro',
  'sabotage_detained_success',
  'sabotage_detained_fail',
  'sabotage_plateOrder_intro',
  'sabotage_plateOrder_success',
  'sabotage_plateOrder_fail',
  'sabotage_fireFloor_intro',
  'sabotage_fireFloor_success',
  'sabotage_fireFloor_fail',
] as const;
export const MurphyCategorySchema = z.enum(MURPHY_CATEGORIES);
export type MurphyCategory = z.infer<typeof MurphyCategorySchema>;

export const AVATAR_STATES = ['idle', 'talk', 'angry', 'glitch'] as const;
export const AvatarStateSchema = z.enum(AVATAR_STATES);
export type AvatarState = z.infer<typeof AvatarStateSchema>;

export const VARIANTS = ['easy', 'normal', 'hard'] as const;
export const VariantSchema = z.enum(VARIANTS);
export type Variant = z.infer<typeof VariantSchema>;

export const USERNAME_RE = /^[A-Za-z0-9_ -]{2,16}$/;
export const FILE_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;
