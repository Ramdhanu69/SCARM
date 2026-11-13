import { describe, expect, it } from 'vitest';
import { normalizeAnswer, rankTeams, type RankEntry } from '@scram/shared';

const e = (teamKey: string, over: Partial<RankEntry>): RankEntry => ({
  teamKey, teamName: teamKey, ending: null, timeRemainingMs: 0, solved: 0, instability: 50, lastSolveMs: null, ...over,
});

describe('rankTeams', () => {
  it('puts winners first by time remaining, then unfinished by solved, instability, last solve', () => {
    const ranked = rankTeams([
      e('melt-5', { ending: 'MELTDOWN_GAUGE', solved: 5, instability: 100, lastSolveMs: 100 }),
      e('play-5-low', { solved: 5, instability: 20, lastSolveMs: 900 }),
      e('win-slow', { ending: 'WIN', timeRemainingMs: 1000, solved: 16 }),
      e('play-5-low-early', { solved: 5, instability: 20, lastSolveMs: 300 }),
      e('win-fast', { ending: 'WIN', timeRemainingMs: 9000, solved: 16 }),
      e('play-9', { solved: 9, instability: 99 }),
      e('lobby', {}),
    ]);
    expect(ranked.map((r) => r.teamKey)).toEqual(['win-fast', 'win-slow', 'play-9', 'play-5-low-early', 'play-5-low', 'melt-5', 'lobby']);
    expect(ranked.map((r) => r.rank)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('is deterministic for full ties', () => {
    const a = rankTeams([e('b', {}), e('a', {})]).map((r) => r.teamKey);
    expect(a).toEqual(['a', 'b']);
  });
});

describe('normalizeAnswer', () => {
  it('normalises every answer kind', () => {
    expect(normalizeAnswer({ kind: 'int' }, ' +0042 ')).toBe('42');
    expect(normalizeAnswer({ kind: 'int' }, '-0')).toBe('0');
    expect(normalizeAnswer({ kind: 'int' }, '1,000')).toBe('1000');
    expect(normalizeAnswer({ kind: 'int' }, '4.2')).toBe('invalid');
    expect(normalizeAnswer({ kind: 'float', decimals: 2 }, '3.14159')).toBe('314');
    expect(normalizeAnswer({ kind: 'float', decimals: 2 }, '3.145')).toBe(normalizeAnswer({ kind: 'float', decimals: 2 }, '3.1450'));
    expect(normalizeAnswer({ kind: 'string' }, '  Hello   World ')).toBe('hello world');
    expect(normalizeAnswer({ kind: 'ordered_list' }, 'R204 -> r117, R310')).toBe('r204,r117,r310');
    expect(normalizeAnswer({ kind: 'unordered_set' }, 'P9; P2 P9 p10')).toBe('p10,p2,p9');
    expect(normalizeAnswer({ kind: 'bitstring' }, '1011 0010')).toBe('10110010');
    expect(normalizeAnswer({ kind: 'bitstring' }, '10a1')).toBe('invalid');
  });
});
