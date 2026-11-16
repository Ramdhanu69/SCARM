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
  const pub = app.cfg.publicUrl;
  if (pub) {
    console.log(`Public URL:  ${pub}`);
    console.log(`Big screen:  ${pub}/screen${app.cfg.screenKey ? `?key=${app.cfg.screenKey}` : ''}`);
    console.log(`Admin:       ${pub}/admin`);
    if (!app.cfg.screenKey) console.warn('WARNING: SCREEN_KEY is empty, so anyone with the public link can watch /screen. Set SCREEN_KEY in .env.');
  }

  let closing = false;
  const emergencyCrash = (type: string, err: unknown): void => {
    try {
      const errorStr = err instanceof Error ? (err.stack ?? err.message) : String(err);
      log.error(`Process crash: ${type}`, { error: errorStr });
    } catch {}
    try {
      app.mgr.persist(true);
    } catch (pe) {
      console.error('Emergency persist failed:', pe);
    }
    process.exit(1);
  };
  process.on('uncaughtException', (err) => emergencyCrash('uncaughtException', err));
  process.on('unhandledRejection', (err) => emergencyCrash('unhandledRejection', err));

  const shutdown = (): void => {
    if (closing) return;
    closing = true;
    log.info('shutting down: final snapshot');
    const timer = setTimeout(() => {
      console.error('Shutdown timed out after 5s; force exiting');
      process.exit(1);
    }, 5000);
    timer.unref();

    app
      .close()
      .then(() => {
        clearTimeout(timer);
        process.exit(0);
      })
      .catch((e) => {
        clearTimeout(timer);
        console.error('Error during shutdown:', e);
        process.exit(1);
      });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
