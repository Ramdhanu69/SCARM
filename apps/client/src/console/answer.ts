// Pure helpers behind the click-to-answer widgets: read a step's answer format, and convert between
// the answer string (what `puzzle:submit` sends) and the widget state. No DOM here; unit tested.

export type AnswerKind = 'bits' | 'ordered' | 'set' | 'number' | 'text';

export interface AnswerSpec {
  kind: AnswerKind;
  /** The prompt without its trailing "(format: ...)" part. */
  question: string;
  /** The example the prompt gives, or '' when it gives none. */
  example: string;
  /** Letter prefix shared by the example's ids ("R" for R12,R40), or null when they are not ids. */
  idPrefix: string | null;
  /** How many digits the example bit string has (0 when the answer is not a bit string). */
  bitCount: number;
}

const KIND: Record<string, AnswerKind> = {
  bitstring: 'bits',
  ordered_list: 'ordered',
  unordered_set: 'set',
  int: 'number',
  float: 'number',
  string: 'text',
};

/** Same token rule as the server's answer normaliser: anything but letters, digits, `_` and `.` separates. */
export function splitItems(value: string): string[] {
  return value.split(/[^A-Za-z0-9_.]+/).filter((t) => t.length > 0);
}

export const joinItems = (items: string[]): string => items.join(',');

/** Reads `step.format` and the "(format: EXAMPLE)" the server puts at the end of the prompt. */
export function parseAnswerFormat(format: string, prompt: string): AnswerSpec {
  const kind = KIND[format] ?? 'text';
  const m = /\s*\(format:\s*([^()]*)\)\s*\.?\s*$/i.exec(prompt);
  const example = m ? m[1]!.trim() : '';
  const question = m ? prompt.slice(0, m.index).trim() : prompt.trim();
  let idPrefix: string | null = null;
  if (kind === 'ordered' || kind === 'set') {
    const prefixes = splitItems(example).map((t) => /^([A-Za-z]+)\d+$/.exec(t)?.[1]?.toUpperCase() ?? null);
    if (prefixes.length > 0 && prefixes.every((p) => p !== null && p === prefixes[0])) idPrefix = prefixes[0]!;
  }
  return { kind, question, example, idPrefix, bitCount: kind === 'bits' ? bitsOf(example).length : 0 };
}

/** The 0/1 digits of an answer string, ignoring spaces and separators. */
export const bitsOf = (value: string): string => value.replace(/[^01]/g, '');

/** Flips bit `index`; positions never set before count as 0. The result has at least `count` digits. */
export function toggleBit(value: string, index: number, count: number): string {
  const bits = bitsOf(value).padEnd(Math.max(count, index + 1), '0').split('');
  bits[index] = bits[index] === '1' ? '0' : '1';
  return bits.join('');
}

/**
 * How many positions a bit string answer has, when this console can tell: the row count of a table
 * with a "Report position" column (the breaker panel's wiring schedule). Null on other consoles.
 */
export function bitCountFromBlocks(blocks: unknown[]): number | null {
  for (const b of blocks as { kind?: unknown; data?: { columns?: unknown; rows?: unknown } }[]) {
    if (b?.kind !== 'table' || !Array.isArray(b.data?.columns) || !Array.isArray(b.data?.rows)) continue;
    if (b.data.columns.some((c) => /report position/i.test(String(c))) && b.data.rows.length > 0) return b.data.rows.length;
  }
  return null;
}

const sameId = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

export const hasItem = (value: string, id: string): boolean => splitItems(value).some((t) => sameId(t, id));

/** Adds `id` at the end, or removes it when it is already in the list. */
export function toggleItem(value: string, id: string): string {
  const items = splitItems(value);
  return joinItems(items.some((t) => sameId(t, id)) ? items.filter((t) => !sameId(t, id)) : [...items, id]);
}

export function removeAt(value: string, index: number): string {
  return joinItems(splitItems(value).filter((_, i) => i !== index));
}

/** Moves the item at `index` one place towards the start (-1) or the end (+1). */
export function moveItem(value: string, index: number, by: -1 | 1): string {
  const items = splitItems(value);
  const to = index + by;
  if (index < 0 || index >= items.length || to < 0 || to >= items.length) return joinItems(items);
  [items[index], items[to]] = [items[to]!, items[index]!];
  return joinItems(items);
}

/** Ids with the given letter prefix found in the console's own text, each once, in numeric order. */
export function candidateIds(texts: string[], prefix: string | null, limit = 48): string[] {
  if (!prefix || !/^[A-Za-z]+$/.test(prefix)) return [];
  const re = new RegExp(`(?<![A-Za-z0-9])${prefix}\\d+(?![A-Za-z0-9])`, 'g');
  const found = new Set<string>();
  for (const t of texts) for (const m of t.match(re) ?? []) found.add(m);
  const num = (id: string): number => Number(id.slice(prefix.length));
  return [...found].sort((a, b) => num(a) - num(b) || a.localeCompare(b)).slice(0, limit);
}
