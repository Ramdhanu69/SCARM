import { z } from 'zod';
import { BlockSchema } from './blocks';
import { FILE_NAME_RE, RoleSchema } from './constants';

const Hash = z.string().regex(/^[0-9a-f]{64}$/);

export const NormalizerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('int') }),
  z.object({ kind: z.literal('float'), decimals: z.number().int().min(0).max(6) }),
  z.object({ kind: z.literal('string') }),
  z.object({ kind: z.literal('ordered_list') }),
  z.object({ kind: z.literal('unordered_set') }),
  z.object({ kind: z.literal('bitstring') }),
]);
export type Normalizer = z.infer<typeof NormalizerSchema>;

export const StepSchema = z.object({
  stepId: z.string().min(1),
  prompt: z.string(),
  normalizer: NormalizerSchema,
  hashes: z.array(Hash).min(1),
});

const RoleView = z.object({ blocks: z.array(BlockSchema) });

export const InstanceSchema = z.object({
  instanceId: z.string().regex(/^[a-z0-9]{6,32}$/),
  requiredRoles: z.array(RoleSchema).min(2),
  views: z.object({ ENGINEER: RoleView, OPERATOR: RoleView, SAFETY_OFFICER: RoleView, HACKER: RoleView }),
  files: z.array(
    z.object({
      name: z.string().regex(FILE_NAME_RE),
      sha256: Hash,
      size: z.number().int().min(0),
      mime: z.string(),
      roles: z.array(RoleSchema).min(1),
    }),
  ),
  answer: z.object({
    type: z.enum(['single', 'multistep']),
    steps: z.array(StepSchema).min(1),
    /** Honeypot: never an accepted answer. Shown, visually hidden, to the consoles that see this puzzle; submitting it is flagged. */
    decoy: z.string().min(1).optional(),
  }),
  fragment: z.object({ role: RoleSchema, text: z.string().min(1) }),
  hints: z.tuple([z.string(), z.string(), z.string()]),
  misleadingHint: z.string(),
  sensitivityReport: z.array(z.object({ param: z.string(), role: RoleSchema, changed: z.boolean() })),
});
export type Instance = z.infer<typeof InstanceSchema>;

export const SlotSchema = z.object({
  slotId: z.string().regex(/^[a-z0-9]{2,16}$/),
  templateId: z.string(),
  titles: z.object({ reactor: z.string(), cs: z.string() }),
  concept: z.string(),
  parSeconds: z.number().int().positive(),
  difficulty: z.number().positive(),
  variants: z.object({ easy: InstanceSchema, normal: InstanceSchema, hard: InstanceSchema }),
  /** The Manual entry this core puzzle unlocks when solved (zones played first to third). Later zones' prompts name it. */
  record: z.object({ name: z.string().min(1), value: z.number().int() }).optional(),
});
export type Slot = z.infer<typeof SlotSchema>;

export const ZoneSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  puzzles: z.array(SlotSchema).min(1),
  meta: SlotSchema,
  keyOwnerRole: RoleSchema,
  keyHash: Hash,
});
export type Zone = z.infer<typeof ZoneSchema>;

/** Version 2 added the honeypot decoys and the records. Older packs are refused: regenerate them. */
export const PACK_SCHEMA_VERSION = 2;

export const PackSchema = z.object({
  schemaVersion: z.literal(PACK_SCHEMA_VERSION),
  teamKey: z.string().min(1),
  zoneOrder: z.array(z.string()).min(3).max(5),
  zones: z.array(ZoneSchema).min(3).max(5),
  final: z.object({
    keyHashesByRole: z.object({
      ENGINEER: Hash.optional(),
      OPERATOR: Hash.optional(),
      SAFETY_OFFICER: Hash.optional(),
      HACKER: Hash.optional(),
    }),
    scramWindowMs: z.number().int().positive().optional(),
  }),
  difficulty: z.object({ target: z.number(), total: z.number() }),
  uniquenessHash: Hash,
  salt: z.string().min(8),
});
export type Pack = z.infer<typeof PackSchema>;

// Dev-only sidecar (answers.dev.json). Never loaded by the server.
export const AnswersDevSchema = z.object({
  teamKey: z.string(),
  answers: z.record(z.record(z.string())),
  keys: z.record(z.string()),
});
export type AnswersDev = z.infer<typeof AnswersDevSchema>;
