import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { joinAddress, showJoin } from '../src/ui/join';

const lanUrls = vi.hoisted(() => ({ value: ['http://192.168.1.23:3000'] as unknown }));
vi.mock('../src/net/api', () => ({ api: () => Promise.resolve({ urls: lanUrls.value }) }));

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

describe('showJoin', () => {
  const painted = async (label: string, copy?: boolean): Promise<HTMLElement> => {
    const box = document.createElement('div');
    showJoin(box, label, copy);
    await vi.waitFor(() => expect(box.querySelector('.join-url')).not.toBeNull());
    return box;
  };

  afterEach(() => {
    lanUrls.value = ['http://192.168.1.23:3000'];
    vi.unstubAllGlobals();
  });

  it('shows the label and the address as plain text, without the scheme and without a QR code', async () => {
    const box = await painted('Join at');
    expect(box.querySelector('.join-label')!.textContent).toBe('Join at');
    const url = box.querySelector<HTMLElement>('.join-url')!;
    expect(url.textContent).toBe('192.168.1.23:3000');
    expect(url.children).toHaveLength(0);
    expect(box.querySelector('svg, canvas, img, .qr')).toBeNull();
  });

  it('tells the stylesheet how long the address is, so it can be kept on one line', async () => {
    const url = (await painted('Join at')).querySelector<HTMLElement>('.join-url')!;
    expect(url.style.getPropertyValue('--chars')).toBe(String('192.168.1.23:3000'.length));
  });

  it('adds no button unless asked: the wall display takes no input', async () => {
    expect((await painted('Join at')).querySelector('button')).toBeNull();
  });

  it('copies the full link, scheme included, from the "Copy link" button', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const button = (await painted('Teammates join at', true)).querySelector('button')!;
    expect(button.textContent).toBe('Copy link');
    button.click();
    expect(writeText).toHaveBeenCalledWith('http://192.168.1.23:3000');
    await vi.waitFor(() => expect(button.textContent).toBe('Copied'));
  });

  it("falls back to the page's own address when the server offers no LAN address", async () => {
    lanUrls.value = null;
    expect((await painted('Join at')).querySelector('.join-url')!.textContent).toBe(location.host);
  });
});

describe('the QR code is gone', () => {
  const root = path.resolve(__dirname, '..');
  const sources = (dir: string): string[] =>
    fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(path.join(dir, e.name)) : [path.join(dir, e.name)]));

  it('ships no QR library and draws no QR code', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
    expect(Object.keys(pkg.dependencies ?? {}).filter((d) => /qr/i.test(d))).toEqual([]);
    for (const file of sources('src')) expect(fs.readFileSync(path.join(root, file), 'utf8'), file).not.toMatch(/lean-qr|qrSvg|qrMatrix|\bQR\b/);
  });
});
