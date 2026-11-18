import fs from 'node:fs';
import { z } from 'zod';
import { MURPHY_CATEGORIES, type MurphyCategory } from '@scram/shared';

const Entry = z.object({
  id: z.string().min(1),
  text: z.string().min(1).max(1000),
  weight: z.number().positive().max(10).optional(),
  tags: z.array(z.string()).optional(),
});
export type DialogueEntry = z.infer<typeof Entry>;
export type Dialogue = Record<MurphyCategory, DialogueEntry[]>;

const DialogueSchema = z.object(
  Object.fromEntries(MURPHY_CATEGORIES.map((c) => [c, z.array(Entry).default([])])) as Record<
    MurphyCategory,
    z.ZodDefault<z.ZodArray<typeof Entry>>
  >,
);

const FALLBACK: DialogueEntry = { id: 'fallback', text: '[PLACEHOLDER] ...' };

export const emptyDialogue = (): Dialogue => DialogueSchema.parse({});

/** Throws on a malformed file so a bad hot reload leaves the previous dialogue in place. */
export function loadDialogue(file: string): Dialogue {
  if (!fs.existsSync(file)) return emptyDialogue();
  return DialogueSchema.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
}

export const countLines = (d: Dialogue): number => MURPHY_CATEGORIES.reduce((n, c) => n + d[c].length, 0);

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export type LineContext = Partial<Record<'team' | 'username' | 'puzzle' | 'role' | 'time' | 'button', string>>;

/** Fills {team} {username} {puzzle} {role} {time} {button}. Values are HTML-escaped; unknown placeholders stay as written. */
export const substitute = (text: string, ctx: LineContext): string =>
  text.replace(/\{(team|username|puzzle|role|time|button)\}/g, (_m, k: keyof LineContext) =>
    (ctx[k] ?? '').replace(/[&<>"']/g, (c) => ESC[c]),
  );

// ---------------------------------------------------------------- deterministic helpers

export function hash32(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Counter-based RNG: a pure function of (seed, counter), so the whole state is the counter. */
export function rand01(seed: number, counter: number): number {
  let x = (seed ^ Math.imul(counter + 1, 0x9e3779b9)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  x = (x ^ (x >>> 16)) >>> 0;
  return x / 4294967296;
}

// ---------------------------------------------------------------- shuffle-bag selector

export type BagState = Record<string, { cycle: number; idx: number }>;

/**
 * Seeded shuffle-bag per team per category: no repeats until the bag is exhausted.
 * A line that carries tags is written for one situation (a reveal), so it is drawn only when its
 * tag is asked for. Without `tag`, or when the category has no line with it, only untagged lines
 * are used. A category with nothing to offer falls back along the chain.
 */
export function pickLine(
  d: Dialogue,
  bags: BagState,
  seed: number,
  category: MurphyCategory,
  tag?: string,
): { entry: DialogueEntry; category: MurphyCategory } {
  const chain: MurphyCategory[] = [category, 'fourth_wall', 'pre_disaster', ...MURPHY_CATEGORIES];
  const withTag = (c: MurphyCategory): DialogueEntry[] => (tag ? d[c].filter((e) => e.tags?.includes(tag)) : []);
  const plain = (c: MurphyCategory): DialogueEntry[] => d[c].filter((e) => !e.tags?.length);
  const from = chain.find((c) => withTag(c).length > 0 || plain(c).length > 0);
  if (!from) return { entry: FALLBACK, category };
  const tagged = withTag(from);
  const pool = tagged.length ? tagged : plain(from);
  const bagKey = tagged.length ? `${from}#${tag}` : from;
  const items = pool.flatMap((e) => Array<DialogueEntry>(Math.max(1, Math.round(e.weight ?? 1))).fill(e));
  const st = (bags[bagKey] ??= { cycle: 0, idx: 0 });
  if (st.idx >= items.length) {
    st.cycle++;
    st.idx = 0;
  }
  const s = (seed ^ hash32(`${bagKey}:${st.cycle}`)) >>> 0;
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(rand01(s, i) * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return { entry: items[st.idx++], category: from };
}
