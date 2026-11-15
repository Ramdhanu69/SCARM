import { describe, expect, it } from 'vitest';
import { joinAddress, qrMatrix, qrPath, qrSvg } from '../src/ui/qr';

describe('joinAddress', () => {
  const lan = ['http://192.168.1.23:3000', 'http://10.0.0.5:3000'];

  it("uses the page's own address when other machines can reach it", () => {
    expect(joinAddress('http://192.168.1.23:3000', lan)).toBe('http://192.168.1.23:3000');
    expect(joinAddress('https://scram.example.org', lan)).toBe('https://scram.example.org');
    expect(joinAddress('https://scram.example.org', null)).toBe('https://scram.example.org');
  });

  it('swaps a loopback address for the first LAN address', () => {
    expect(joinAddress('http://localhost:3000', lan)).toBe('http://192.168.1.23:3000');
    expect(joinAddress('http://127.0.0.1:5173', lan)).toBe('http://192.168.1.23:3000');
    expect(joinAddress('http://[::1]:3000', lan)).toBe('http://192.168.1.23:3000');
  });

  it('keeps the loopback address when the server offers nothing usable', () => {
    expect(joinAddress('http://localhost:3000', [])).toBe('http://localhost:3000');
    expect(joinAddress('http://localhost:3000', undefined)).toBe('http://localhost:3000');
    expect(joinAddress('http://localhost:3000', [42, 'javascript:alert(1)', 'ftp://x'])).toBe('http://localhost:3000');
  });
});

/** The 7x7 finder pattern every QR code carries in three corners. */
const FINDER = ['1111111', '1000001', '1011101', '1011101', '1011101', '1000001', '1111111'];
const corner = (m: boolean[][], x0: number, y0: number): string[] => FINDER.map((_, y) => m[y0 + y]!.slice(x0, x0 + 7).map((b) => (b ? '1' : '0')).join(''));

describe('qrMatrix', () => {
  const m = qrMatrix('http://192.168.1.23:3000');

  it('is a square of a valid QR size', () => {
    expect(m.every((row) => row.length === m.length)).toBe(true);
    expect((m.length - 17) % 4).toBe(0);
    expect(m.length).toBeGreaterThanOrEqual(21);
  });

  it('has the three finder patterns and no fourth', () => {
    const n = m.length;
    expect(corner(m, 0, 0)).toEqual(FINDER);
    expect(corner(m, n - 7, 0)).toEqual(FINDER);
    expect(corner(m, 0, n - 7)).toEqual(FINDER);
    expect(corner(m, n - 7, n - 7)).not.toEqual(FINDER);
  });

  it('changes with the text and grows for longer addresses', () => {
    expect(qrMatrix('http://192.168.1.24:3000')).not.toEqual(m);
    expect(qrMatrix(`https://example.org/${'x'.repeat(200)}`).length).toBeGreaterThan(m.length);
  });
});

describe('qrPath and qrSvg', () => {
  it('draws one rectangle per run of dark modules, inside the quiet zone', () => {
    expect(qrPath([[true, true, false, true], [false, false, false, false]], 4)).toBe('M4,4h2v1h-2zM7,4h1v1h-1z');
    expect(qrPath([[false]], 4)).toBe('');
    expect(qrPath([[true]], 0)).toBe('M0,0h1v1h-1z');
  });

  it('covers exactly the dark modules', () => {
    const m = qrMatrix('http://192.168.1.23:3000');
    const dark = m.flat().filter(Boolean).length;
    const drawn = [...qrPath(m).matchAll(/h(\d+)v1/g)].reduce((sum, r) => sum + Number(r[1]), 0);
    expect(drawn).toBe(dark);
  });

  it('builds a labelled SVG with a four-module quiet zone on white', () => {
    const node = qrSvg('http://192.168.1.23:3000');
    const size = qrMatrix('http://192.168.1.23:3000').length + 8;
    expect(node.getAttribute('viewBox')).toBe(`0 0 ${size} ${size}`);
    expect(node.getAttribute('aria-label')).toBe('QR code for http://192.168.1.23:3000');
    expect(node.querySelector('rect')!.getAttribute('fill')).toBe('#fff');
    expect(node.querySelector('path')!.getAttribute('d')!.startsWith('M4,4h7v1h-7z')).toBe(true);
  });
});
