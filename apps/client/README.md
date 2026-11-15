# SCRAM client

The browser UI: the player game at `/`, the wall display at `/screen` and the operator dashboard at
`/admin`. Built against the contract in [docs/PROTOCOL.md](../../docs/PROTOCOL.md).

```bash
npm run build -w @scram/client      # production build into apps/client/dist
npm run dev -w @scram/client        # Vite dev server on :5173, proxies the API to :3000
npm run typecheck -w @scram/client
npm run test -w @scram/client
npm run gen:font -w @scram/client   # rebuild the pixel font after editing src/gfx/glyphs.ts
```

The server serves `apps/client/dist` as static files with an SPA fallback, if the directory exists
when it starts.

Controls, architecture and known limits: [docs/FRONTEND.md](../../docs/FRONTEND.md).
