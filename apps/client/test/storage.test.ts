import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(__dirname, '..');
const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf8');
const sources = (dir: string): string[] =>
  fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(path.join(dir, e.name)) : [path.join(dir, e.name)]));

describe('credentials stay in memory', () => {
  it('keeps the player token and the admin token out of browser storage', () => {
    for (const file of ['src/net/api.ts', 'src/net/play.ts', 'src/play.ts', 'src/admin/admin.ts']) {
      expect(read(file), file).not.toMatch(/sessionStorage|localStorage|indexedDB|document\.cookie/);
    }
  });

  it('registers no service worker', () => {
    for (const file of [...sources('src'), 'index.html']) expect(read(file), file).not.toMatch(/serviceWorker|workbox/i);
  });
});
