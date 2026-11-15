// Pure logic behind the console's calculator and its hex/decimal/binary converter. No eval: the
// server's CSP forbids it, and a player's typing should never run as code.

export type CalcResult = { ok: true; value: number } | { ok: false; error: string };

const WORD_OPS = ['xor', 'and', 'or', 'mod'] as const;
type Tok = { t: 'num'; v: number } | { t: 'op'; v: string };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  const s = src.toLowerCase().replace(/×/g, '*').replace(/÷/g, '/');
  let i = 0;
  while (i < s.length) {
    const rest = s.slice(i);
    const ws = /^\s+/.exec(rest);
    if (ws) {
      i += ws[0].length;
      continue;
    }
    const num = /^(0x[0-9a-f]+|0b[01]+|\d+(\.\d+)?|\.\d+)/.exec(rest);
    if (num) {
      const text = num[0];
      // A digit or letter straight after a number ("12abc", "0b102") is a typo, not two tokens.
      if (/^[0-9a-z_.]/.test(rest.slice(text.length)) && !WORD_OPS.some((w) => rest.slice(text.length).startsWith(w))) throw new Error(`Cannot read "${rest.split(/\s/)[0]}".`);
      out.push({ t: 'num', v: text.startsWith('0x') ? parseInt(text.slice(2), 16) : text.startsWith('0b') ? parseInt(text.slice(2), 2) : Number(text) });
      i += text.length;
      continue;
    }
    const op = /^(<<|>>|\*\*|xor|and|or|mod|[-+*/%^()])/.exec(rest);
    if (!op) throw new Error(`Cannot read "${rest.split(/\s/)[0]}".`);
    out.push({ t: 'op', v: op[0] === '**' ? '^' : op[0] === '%' ? 'mod' : op[0] });
    i += op[0].length;
  }
  return out;
}

const bits = (a: number, b: number, f: (x: number, y: number) => number): number => {
  if (!Number.isInteger(a) || !Number.isInteger(b) || Math.abs(a) > 0x7fffffff || Math.abs(b) > 0x7fffffff) throw new Error('Bit operations need whole numbers below 2^31.');
  return f(a, b);
};

/** Binary operators, loosest first. Every level is left-associative. */
const LEVELS: Record<string, (a: number, b: number) => number>[] = [
  { or: (a, b) => bits(a, b, (x, y) => x | y) },
  { xor: (a, b) => bits(a, b, (x, y) => x ^ y) },
  { and: (a, b) => bits(a, b, (x, y) => x & y) },
  { '<<': (a, b) => bits(a, b, (x, y) => x << y), '>>': (a, b) => bits(a, b, (x, y) => x >> y) },
  { '+': (a, b) => a + b, '-': (a, b) => a - b },
  {
    '*': (a, b) => a * b,
    '/': (a, b) => {
      if (b === 0) throw new Error('Division by zero.');
      return a / b;
    },
    // A true modulo: -3 mod 8 is 5, which is what wrapping to a word size needs.
    mod: (a, b) => {
      if (b === 0) throw new Error('Division by zero.');
      return ((a % b) + b) % b;
    },
  },
];

/**
 * Evaluates one line of arithmetic: + - * / ^ (power), mod (or %), xor, and, or, << >>, brackets,
 * and numbers in decimal, 0x hex or 0b binary.
 */
export function calc(expr: string): CalcResult {
  try {
    const toks = tokenize(expr);
    if (toks.length === 0) return { ok: false, error: '' };
    let pos = 0;
    const peek = (): string | null => {
      const t = toks[pos];
      return t && t.t === 'op' ? t.v : null;
    };
    const binary = (level: number): number => {
      if (level === LEVELS.length) return unary();
      let left = binary(level + 1);
      for (let op = peek(); op !== null && LEVELS[level]![op]; op = peek()) {
        pos++;
        left = LEVELS[level]![op]!(left, binary(level + 1));
      }
      return left;
    };
    const unary = (): number => {
      const op = peek();
      if (op === '-' || op === '+') {
        pos++;
        const v = unary();
        return op === '-' ? -v : v;
      }
      const base = atom();
      if (peek() !== '^') return base;
      pos++;
      return base ** unary(); // right-associative, and 2^-1 works
    };
    const atom = (): number => {
      const t = toks[pos++];
      if (!t) throw new Error('The expression stops too early.');
      if (t.t === 'num') return t.v;
      if (t.v !== '(') throw new Error(`Unexpected "${t.v}".`);
      const v = binary(0);
      if (peek() !== ')') throw new Error('Missing ")".');
      pos++;
      return v;
    };
    const value = binary(0);
    const extra = toks[pos];
    if (extra) throw new Error(`Unexpected "${extra.v}".`);
    if (!Number.isFinite(value)) return { ok: false, error: 'The result is too large.' };
    return { ok: true, value };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'Cannot work that out.' };
  }
}

/** A result without floating-point dust: 0.1 + 0.2 shows as 0.3. */
export function formatNumber(n: number): string {
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toPrecision(12)));
}

export type Base = 2 | 10 | 16;
const DIGITS: Record<Base, RegExp> = { 2: /^[01]+$/, 10: /^\d+$/, 16: /^[0-9a-f]+$/i };

/** One non-negative whole number in the given base. Accepts 0x / 0b prefixes and a trailing h on hex. */
export function parseInBase(text: string, base: Base): number | null {
  let s = text.trim();
  if (base === 16) s = s.replace(/^0x/i, '').replace(/h$/i, '');
  if (base === 2) s = s.replace(/^0b/i, '');
  if (!DIGITS[base].test(s)) return null;
  const n = parseInt(s, base);
  return Number.isSafeInteger(n) ? n : null;
}

export interface Converted {
  hex: string;
  dec: string;
  bin: string;
}

const pad = (s: string, to: number): string => s.padStart(Math.ceil(s.length / to) * to, '0');

/**
 * Converts one value, or several separated by spaces or commas (a row of bytes), from `base` to all
 * three bases. Hex comes out in whole bytes (0F, 01A4); binary in whole bytes for values up to 255.
 * Null when any value is not a number in that base.
 */
export function convert(text: string, base: Base): Converted | null {
  const parts = text.split(/[\s,;]+/).filter(Boolean);
  if (parts.length === 0) return null;
  const nums: number[] = [];
  for (const p of parts) {
    const n = parseInBase(p, base);
    if (n === null) return null;
    nums.push(n);
  }
  return {
    hex: nums.map((n) => pad(n.toString(16).toUpperCase(), 2)).join(' '),
    dec: nums.map(String).join(' '),
    bin: nums.map((n) => (n < 256 ? pad(n.toString(2), 8) : n.toString(2))).join(' '),
  };
}

/** Which base a selected snippet is most likely written in, for seeding the converter. */
export function guessBase(text: string): Base {
  const parts = text.trim().split(/[\s,;]+/).filter(Boolean);
  if (parts.length === 0) return 10;
  if (parts.every((p) => /^0b[01]+$/i.test(p))) return 2;
  if (parts.every((p) => /^\d+$/.test(p))) return 10;
  return 16;
}
