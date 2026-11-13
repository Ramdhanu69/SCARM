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
] as const;
export const DirectorEventSchema = z.enum(DIRECTOR_EVENTS);
export type DirectorEventType = z.infer<typeof DirectorEventSchema>;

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
