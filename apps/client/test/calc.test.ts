import { describe, expect, it } from 'vitest';
import { calc, convert, formatNumber, guessBase, parseInBase } from '../src/console/calc';

const value = (expr: string): number => {
  const r = calc(expr);
  if (!r.ok) throw new Error(`${expr}: ${r.error}`);
  return r.value;
};
const error = (expr: string): string => {
  const r = calc(expr);
  return r.ok ? `ok ${r.value}` : r.error;
};

describe('calc', () => {
  it('does arithmetic with the usual precedence and brackets', () => {
    expect(value('2 + 3 * 4')).toBe(14);
    expect(value('(2 + 3) * 4')).toBe(20);
    expect(value('10 - 4 - 3')).toBe(3);
    expect(value('7 / 2')).toBe(3.5);
    expect(value('35+60+ 125')).toBe(220);
  });

  it('handles powers, unary minus and decimals', () => {
    expect(value('2 ^ 10')).toBe(1024);
    expect(value('2 ** 3 ** 2')).toBe(512);
    expect(value('-2 ^ 2')).toBe(-4);
    expect(value('2 ^ -1')).toBe(0.5);
    expect(value('-(3 - 5)')).toBe(2);
    expect(value('.5 + 1.25')).toBe(1.75);
  });

  it('reads hex and binary numbers', () => {
    expect(value('0x4D')).toBe(77);
    expect(value('0b1010 + 0x0A')).toBe(20);
    expect(value('0XFF')).toBe(255);
  });

  it('does the bit operations the puzzles need', () => {
    expect(value('0x4D xor 0xA9')).toBe(0xe4);
    expect(value('0xF0 and 0x3C')).toBe(0x30);
    expect(value('0xF0 or 0x0F')).toBe(255);
    expect(value('1 << 10')).toBe(1024);
    expect(value('0x80 >> 3')).toBe(16);
    expect(value('1 or 2 xor 3 and 4')).toBe(3);
  });

  it('wraps with a true modulo', () => {
    expect(value('1030 mod 1024')).toBe(6);
    expect(value('17 % 5')).toBe(2);
    expect(value('-3 mod 8')).toBe(5);
    expect(value('(336 * 5 + 237) mod 2^10')).toBe(893);
  });

  it('accepts the multiplication and division signs', () => {
    expect(value('6 × 7')).toBe(42);
    expect(value('9 ÷ 3')).toBe(3);
  });

  it('explains what is wrong instead of guessing', () => {
    expect(error('')).toBe('');
    expect(error('   ')).toBe('');
    expect(error('2 +')).toBe('The expression stops too early.');
    expect(error('(2 + 3')).toBe('Missing ")".');
    expect(error('2 3')).toBe('Unexpected "3".');
    expect(error('2 + abc')).toBe('Cannot read "abc".');
    expect(error('12abc')).toBe('Cannot read "12abc".');
    expect(error('1.2.3')).toBe('Cannot read "1.2.3".');
    expect(error('5 / 0')).toBe('Division by zero.');
    expect(error('5 mod 0')).toBe('Division by zero.');
    expect(error('1.5 xor 2')).toBe('Bit operations need whole numbers below 2^31.');
    expect(error('2 ^ 5000')).toBe('The result is too large.');
  });

  it('never runs what is typed as code', () => {
    expect(calc('alert(1)').ok).toBe(false);
    expect(calc('constructor').ok).toBe(false);
    expect(calc('1; 2').ok).toBe(false);
  });
});

describe('formatNumber', () => {
  it('hides floating-point dust', () => {
    expect(formatNumber(0.1 + 0.2)).toBe('0.3');
    expect(formatNumber(1 / 3)).toBe('0.333333333333');
    expect(formatNumber(42)).toBe('42');
    expect(formatNumber(-7.5)).toBe('-7.5');
  });
});

describe('parseInBase', () => {
  it('reads one number in the given base, with the usual prefixes', () => {
    expect(parseInBase('4D', 16)).toBe(77);
    expect(parseInBase('0x4d', 16)).toBe(77);
    expect(parseInBase('4Dh', 16)).toBe(77);
    expect(parseInBase(' 151 ', 10)).toBe(151);
    expect(parseInBase('0b1010', 2)).toBe(10);
    expect(parseInBase('1010', 2)).toBe(10);
  });

  it('rejects digits the base does not have, signs and overflow', () => {
    expect(parseInBase('12', 2)).toBeNull();
    expect(parseInBase('4G', 16)).toBeNull();
    expect(parseInBase('4D', 10)).toBeNull();
    expect(parseInBase('-5', 10)).toBeNull();
    expect(parseInBase('', 10)).toBeNull();
    expect(parseInBase('FFFFFFFFFFFFFFFFFF', 16)).toBeNull();
  });
});

describe('convert', () => {
  it('converts one value to all three bases', () => {
    expect(convert('4D', 16)).toEqual({ hex: '4D', dec: '77', bin: '01001101' });
    expect(convert('151', 10)).toEqual({ hex: '97', dec: '151', bin: '10010111' });
    expect(convert('1010', 2)).toEqual({ hex: '0A', dec: '10', bin: '00001010' });
  });

  it('writes hex in whole bytes and leaves wide binary unpadded', () => {
    expect(convert('336', 10)).toEqual({ hex: '0150', dec: '336', bin: '101010000' });
    expect(convert('0', 10)).toEqual({ hex: '00', dec: '0', bin: '00000000' });
  });

  it('converts a row of bytes at once', () => {
    expect(convert('A9 D9 D6', 16)).toEqual({ hex: 'A9 D9 D6', dec: '169 217 214', bin: '10101001 11011001 11010110' });
    expect(convert('169,217;214', 10)!.hex).toBe('A9 D9 D6');
  });

  it('gives nothing when any value is not a number in that base', () => {
    expect(convert('A9 ZZ', 16)).toBeNull();
    expect(convert('', 16)).toBeNull();
    expect(convert('12 3x', 10)).toBeNull();
  });
});

describe('guessBase', () => {
  it('guesses the base of a selected snippet', () => {
    expect(guessBase('151')).toBe(10);
    expect(guessBase('12 34')).toBe(10);
    expect(guessBase('0x97')).toBe(16);
    expect(guessBase('A9 D9 D6')).toBe(16);
    expect(guessBase('0b1010')).toBe(2);
    expect(guessBase('')).toBe(10);
  });
});
