import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = path.dirname(fileURLToPath(import.meta.url));
const server = process.env.SCRAM_SERVER ?? 'http://localhost:3000';

export default defineConfig({
  root: here,
  base: '/',
  resolve: {
    alias: { '@scram/shared': path.join(here, '..', '..', 'packages', 'shared', 'src', 'index.ts') },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': server,
      '/socket.io': { target: server, ws: true },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    // The server sends a strict CSP: everything must be an external same-origin file.
    modulePreload: { polyfill: false },
    assetsInlineLimit: 0,
  },
  test: {
    environment: 'happy-dom',
    include: ['test/**/*.test.ts'],
  },
});
