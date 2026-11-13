import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@scram/shared': path.join(__dirname, 'packages', 'shared', 'src', 'index.ts') } },
  test: { include: ['apps/server/test/**/*.test.ts'], testTimeout: 20000, pool: 'forks' },
});
