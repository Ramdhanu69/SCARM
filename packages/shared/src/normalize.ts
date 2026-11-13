import type { Normalizer } from './pack';

const tokens = (s: string): string[] =>
  s
    .toLowerCase()
    .split(/[^a-z0-9_.]+/)
    .filter((t) => t.length > 0);

// Must stay byte-identical to tools/generator/scram_gen/normalize.py (shared vectors test both).
export function normalizeAnswer(n: Normalizer, raw: string): string {
  const s = raw.trim();
  switch (n.kind) {
    case 'int': {
      const c = s.replace(/[\s_,]/g, '');
      if (!/^[+-]?\d+$/.test(c)) return 'invalid';
      const neg = c.startsWith('-');
      const digits = c.replace(/^[+-]/, '').replace(/^0+(?=\d)/, '');
      return neg && digits !== '0' ? `-${digits}` : digits;
    }
    case 'float': {
      const c = s.replace(/[\s_,]/g, '');
      if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(c)) return 'invalid';
      // Fixed-point bucket; the pack stores the neighbouring buckets as the tolerance.
      return String(Math.floor(Number(c) * 10 ** n.decimals + 0.5));
    }
    case 'string':
      return s.toLowerCase().replace(/\s+/g, ' ');
    case 'ordered_list':
      return tokens(s).join(',');
    case 'unordered_set':
      return [...new Set(tokens(s))].sort().join(',');
    case 'bitstring': {
      const c = s.replace(/[\s_,]/g, '');
      return /^[01]+$/.test(c) ? c : 'invalid';
    }
  }
}

export const answerHashInput = (salt: string, instanceId: string, stepId: string, normalized: string): string =>
  `${salt}:${instanceId}:${stepId}:${normalized}`;

export const keyHashInput = (salt: string, role: string, key: string): string =>
  `${salt}:key:${role}:${key.trim().toLowerCase().replace(/\s+/g, ' ')}`;

export const slugify = (name: string): string =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
