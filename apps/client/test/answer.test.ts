import { describe, expect, it } from 'vitest';
import { normalizeAnswer } from '@scram/shared';
import { bitCountFromBlocks, bitsOf, candidateIds, hasItem, joinItems, moveItem, parseAnswerFormat, removeAt, splitItems, toggleBit, toggleItem } from '../src/console/answer';

// Prompts exactly as the generated packs word them.
const PROMPTS = {
  rods: 'Insertion order of every rod that is still withdrawn: rod ids separated by commas, first rod first (format: R12,R40,R07).',
  breakers: "State of every breaker in the Engineer's Report position order, position 1 first: 1 = CLOSED, 0 = OPEN, digits only (format: 0110100).",
  power: 'Ids of the subsystems that stay powered, separated by commas, in any order (format: S01,S02,S03).',
  flow: 'Maximum coolant flow that can reach the sink junction from the source junction, in whole L/s (format: 57).',
  door: 'The valid code for this door: its keys in pressing order with no separators (format: 4EKE2).',
  ledger: 'The three line totals in ledger order, separated by commas (format: 412,388,507).',
};

describe('parseAnswerFormat', () => {
  it('maps every server format to a widget kind', () => {
    expect(parseAnswerFormat('bitstring', PROMPTS.breakers).kind).toBe('bits');
    expect(parseAnswerFormat('ordered_list', PROMPTS.rods).kind).toBe('ordered');
    expect(parseAnswerFormat('unordered_set', PROMPTS.power).kind).toBe('set');
    expect(parseAnswerFormat('int', PROMPTS.flow).kind).toBe('number');
    expect(parseAnswerFormat('float', 'Pressure (format: 3.14).').kind).toBe('number');
    expect(parseAnswerFormat('string', PROMPTS.door).kind).toBe('text');
  });

  it('falls back to plain text for a format it does not know', () => {
    expect(parseAnswerFormat('hologram', 'Anything (format: 1,2).')).toMatchObject({ kind: 'text', example: '1,2', idPrefix: null });
  });

  it('splits the example off the end of the prompt', () => {
    const spec = parseAnswerFormat('ordered_list', PROMPTS.rods);
    expect(spec.example).toBe('R12,R40,R07');
    expect(spec.question).toBe('Insertion order of every rod that is still withdrawn: rod ids separated by commas, first rod first');
  });

  it('keeps the whole prompt when it has no example', () => {
    expect(parseAnswerFormat('int', 'How many pumps (roughly) are running?')).toMatchObject({ question: 'How many pumps (roughly) are running?', example: '' });
    expect(parseAnswerFormat('string', '')).toMatchObject({ question: '', example: '', kind: 'text' });
  });

  it('only takes a "(format: ...)" that ends the prompt', () => {
    const spec = parseAnswerFormat('int', 'Use the table (format: wide) and count the rows (format: 4).');
    expect(spec.example).toBe('4');
    expect(spec.question).toBe('Use the table (format: wide) and count the rows');
  });

  it('finds the id prefix of list examples', () => {
    expect(parseAnswerFormat('ordered_list', PROMPTS.rods).idPrefix).toBe('R');
    expect(parseAnswerFormat('unordered_set', PROMPTS.power).idPrefix).toBe('S');
    expect(parseAnswerFormat('unordered_set', 'Drifting sensors (format: TE12,TE40).').idPrefix).toBe('TE');
  });

  it('has no id prefix for number lists, mixed prefixes or non-list answers', () => {
    expect(parseAnswerFormat('ordered_list', PROMPTS.ledger).idPrefix).toBeNull();
    expect(parseAnswerFormat('ordered_list', 'Order (format: R12,K40).').idPrefix).toBeNull();
    expect(parseAnswerFormat('string', 'Code (format: R12).').idPrefix).toBeNull();
    expect(parseAnswerFormat('ordered_list', 'Order of the rods.').idPrefix).toBeNull();
  });

  it('counts the digits of a bit string example', () => {
    expect(parseAnswerFormat('bitstring', PROMPTS.breakers).bitCount).toBe(7);
    expect(parseAnswerFormat('bitstring', 'Breakers.').bitCount).toBe(0);
    expect(parseAnswerFormat('int', PROMPTS.flow).bitCount).toBe(0);
  });
});

describe('list helpers', () => {
  it('splits on commas, spaces and other separators like the server does', () => {
    expect(splitItems(' R12, R40;R07  r3 ')).toEqual(['R12', 'R40', 'R07', 'r3']);
    expect(splitItems('')).toEqual([]);
    expect(splitItems(' , ')).toEqual([]);
  });

  it('writes lists the server normalises to the same answer as hand-typed ones', () => {
    const typed = 'r12 , R40 R07';
    const fromWidget = joinItems(splitItems(typed));
    expect(fromWidget).toBe('r12,R40,R07');
    expect(normalizeAnswer({ kind: 'ordered_list' }, fromWidget)).toBe(normalizeAnswer({ kind: 'ordered_list' }, typed));
    expect(normalizeAnswer({ kind: 'unordered_set' }, fromWidget)).toBe(normalizeAnswer({ kind: 'unordered_set' }, typed));
  });

  it('toggles an id in and out, ignoring case', () => {
    expect(toggleItem('', 'S01')).toBe('S01');
    expect(toggleItem('S01, S02', 'S07')).toBe('S01,S02,S07');
    expect(toggleItem('S01,s02,S07', 'S02')).toBe('S01,S07');
    expect(hasItem('S01, s02', 'S02')).toBe(true);
    expect(hasItem('S01', 'S0')).toBe(false);
  });

  it('removes and reorders by position', () => {
    expect(removeAt('R1,R2,R3', 1)).toBe('R1,R3');
    expect(removeAt('R1', 5)).toBe('R1');
    expect(moveItem('R1,R2,R3', 2, -1)).toBe('R1,R3,R2');
    expect(moveItem('R1,R2,R3', 0, 1)).toBe('R2,R1,R3');
    expect(moveItem('R1,R2,R3', 0, -1)).toBe('R1,R2,R3');
    expect(moveItem('R1,R2,R3', 2, 1)).toBe('R1,R2,R3');
  });

  it('keeps duplicates apart when reordering', () => {
    expect(moveItem('R1,R1,R2', 1, 1)).toBe('R1,R2,R1');
    expect(removeAt('R1,R1,R2', 0)).toBe('R1,R2');
  });
});

describe('bit helpers', () => {
  it('reads only the 0/1 digits', () => {
    expect(bitsOf('01 1,0_x9')).toBe('0110');
  });

  it('flips one position and fills unset positions with 0', () => {
    expect(toggleBit('', 2, 5)).toBe('00100');
    expect(toggleBit('00100', 2, 5)).toBe('00000');
    expect(toggleBit('1', 0, 3)).toBe('000');
    expect(toggleBit('101', 4, 3)).toBe('10101');
  });

  it('produces answers the server accepts as bit strings', () => {
    expect(normalizeAnswer({ kind: 'bitstring' }, toggleBit('0110', 6, 7))).toBe('0110001');
  });

  it('counts positions from a table with a Report position column', () => {
    const wiremap = { kind: 'table', data: { columns: ['Breaker', 'Sense wire', 'Report position'], rows: [['B1', 'W1', '1'], ['B2', 'W2', '2'], ['B3', 'W3', '3']] } };
    const other = { kind: 'table', data: { columns: ['Gate', 'Type'], rows: [['G1', 'AND']] } };
    expect(bitCountFromBlocks([other, wiremap])).toBe(3);
    expect(bitCountFromBlocks([other, { kind: 'text', data: { text: 'Report position' } }])).toBeNull();
    expect(bitCountFromBlocks([{ kind: 'table', data: { columns: ['Report position'], rows: [] } }, null, {}])).toBeNull();
    expect(bitCountFromBlocks([])).toBeNull();
  });
});

describe('candidateIds', () => {
  const texts = ['R12\tF3\tB\t615\tWITHDRAWN\nR7\tA8\tC\t200\tINSERTED', 'Rods R40 and R12 share a bank. XR99 and R5A are not rod ids. CR13.'];

  it('collects each matching id once, in numeric order', () => {
    expect(candidateIds(texts, 'R')).toEqual(['R7', 'R12', 'R40']);
  });

  it('matches multi-letter prefixes without catching longer words', () => {
    expect(candidateIds(['TE12 ATE13 TE4 TEX5 TE12'], 'TE')).toEqual(['TE4', 'TE12']);
  });

  it('returns nothing without a usable prefix', () => {
    expect(candidateIds(texts, null)).toEqual([]);
    expect(candidateIds(texts, '')).toEqual([]);
    expect(candidateIds(texts, 'R.')).toEqual([]);
    expect(candidateIds([], 'R')).toEqual([]);
  });

  it('caps the number of candidates', () => {
    const many = [Array.from({ length: 80 }, (_, i) => `P${i}`).join(' ')];
    expect(candidateIds(many, 'P', 10)).toHaveLength(10);
  });
});
