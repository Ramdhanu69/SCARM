import { log } from './base';
import { createApp } from './app';
import { loadDotEnv } from './config';
import { lanUrls } from './http';

async function main(): Promise<void> {
  loadDotEnv();
  const app = createApp();
  const missing = app.mgr.missingPacks();
  if (missing.length) {
    const msg = `${missing.length} team(s) have no pack: ${missing.slice(0, 10).join(', ')}`;
    if (app.cfg.env === 'production') {
      console.error(`Refusing to start the event: ${msg}. Run the generator, or set ALLOW_DEV_PACK=1 for a dry run.`);
      process.exit(1);
    }
    log.warn(`${msg} (they cannot start until a pack exists)`);
  }
  const port = await app.listen();
  console.log(`SCRAM server listening on 0.0.0.0:${port} (${app.cfg.env}, ${app.mgr.rooms.size} teams)`);
  for (const url of [`http://localhost:${port}`, ...lanUrls(port)]) console.log(`  ${url}`);

  let closing = false;
  const shutdown = (): void => {
    if (closing) return;
    closing = true;
    log.info('shutting down: final snapshot');
    app.close().then(() => process.exit(0), () => process.exit(1));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
