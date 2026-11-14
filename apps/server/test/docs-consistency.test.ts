import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ADMIN_S2C,
  BLOCK_KINDS,
  PLAY_C2S,
  PLAY_S2C,
  REST,
  SCREEN_S2C,
} from '@scram/shared';

const DOC_FILES = [
  path.resolve(__dirname, '../../../docs/HANDOFF.md'),
  path.resolve(__dirname, '../../../README.md'),
  path.resolve(__dirname, '../../../docs/PUZZLES.md'),
  path.resolve(__dirname, '../../../docs/OPERATIONS.md'),
];

const ALLOWLIST_COLON_TOKENS = new Set([
  'gen:dev',
  'gen:event',
  'sim:director',
  'sim:full',
  'demo:reset',
  'docs:protocol',
  'test:py',
  'node:fs',
  'utf-8',
]);

describe('docs consistency and truth', () => {
  it('does not contain deprecated or false tokens', () => {
    for (const file of DOC_FILES) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content, `${file} contains dev-admin-token-change-in-production`).not.toContain(
        'dev-admin-token-change-in-production',
      );
      expect(content, `${file} contains MELTDOWN_TIME without R`).not.toMatch(/MELTDOWN_TIME(?!R)/);
    }
  });

  it('contains only valid event names in backticks', () => {
    const validEvents = new Set<string>([
      ...Object.keys(PLAY_C2S),
      ...Object.keys(PLAY_S2C),
      ...Object.keys(SCREEN_S2C),
      ...Object.keys(ADMIN_S2C),
    ]);

    for (const file of DOC_FILES) {
      const content = fs.readFileSync(file, 'utf8');
      const matches = content.match(/`([^`]+)`/g) ?? [];
      for (const m of matches) {
        const token = m.slice(1, -1).trim();
        // Check if token looks like an event name: e.g. "lobby:claimRole", "role:claim"
        if (/^[a-z]+:[a-zA-Z]+$/.test(token) && !ALLOWLIST_COLON_TOKENS.has(token)) {
          expect(
            validEvents.has(token),
            `Invalid event token "${token}" found in ${path.basename(file)}`,
          ).toBe(true);
        }
      }
    }
  });

  it('contains only valid REST routes in backticks', () => {
    const validRoutes = new Set(REST.map((r) => r.path));
    for (const file of DOC_FILES) {
      const content = fs.readFileSync(file, 'utf8');
      const matches = content.match(/`([^`]+)`/g) ?? [];
      for (const m of matches) {
        const token = m.slice(1, -1).trim();
        const routeMatch = token.match(/^(?:GET|POST|PUT|DELETE)?\s*(\/api\/[a-zA-Z0-9_\/:-]+)$/);
        if (routeMatch) {
          const routePath = routeMatch[1];
          // Allow query strings to be stripped if any, e.g. /api/admin/report?format=csv
          const basePath = routePath.split('?')[0];
          expect(
            validRoutes.has(basePath),
            `Invalid REST route "${routePath}" found in ${path.basename(file)}`,
          ).toBe(true);
        }
      }
    }
  });

  it('contains only valid block kinds in block tables or lists', () => {
    const validKinds = new Set<string>(BLOCK_KINDS);
    const handoffPath = path.resolve(__dirname, '../../../docs/HANDOFF.md');
    const content = fs.readFileSync(handoffPath, 'utf8');
    // Find Section 4 table or block mentions
    const tableRegex = /\|\s*`([a-z_]+)`\s*\|\s*\{/g;
    let match: RegExpExecArray | null;
    while ((match = tableRegex.exec(content)) !== null) {
      const kind = match[1];
      expect(validKinds.has(kind), `Invalid block kind "${kind}" in HANDOFF.md`).toBe(true);
    }
  });
});
