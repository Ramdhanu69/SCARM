// Admin CLI over the server's REST API.
import { DEV_ADMIN_TOKEN, loadDotEnv } from '../apps/server/src/config';
import { api, fail, helpIfAsked, parseArgs, table } from './lib';

const HELP = `
npm run admin -- <command>      (ADMIN_TOKEN and SERVER_URL from the environment or .env; default http://localhost:3000)

  status                         teams, phases, gauge, tick timings
  gate open|close                open or close the lobby gate
  pause [team] | resume [team]   pause/resume everyone, or one team key
  add-time <team> <minutes>      add minutes (negative removes)
  force-start <team>             start a team now, skipping the ready check
  reset <team>                   back to the lobby, progress wiped
  kick <team> <username>         remove a player
  director on|off|x<mult>        toggle the Director or set its intensity (x1.5)
  announce "<message>"           notice to every room
  settings [key=value ...]       show settings, or patch them (lobbyOpen=true)
  reload-dialogue                hot-reload data/dialogue/murphy.json
  report [--csv]                 standings and final stats
  backup                         server-side VACUUM INTO data/backups/
`;

const value = (raw: string): unknown => (raw === 'true' ? true : raw === 'false' ? false : raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : raw);

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2), ['csv']);
  helpIfAsked(args, HELP);
  loadDotEnv();
  const token = process.env.ADMIN_TOKEN ?? DEV_ADMIN_TOKEN;
  const [cmd, a, b] = args._;
  const call = (method: string, route: string, body?: unknown): Promise<any> => api(method, route, body, token);
  const team = (k: string | undefined): string => encodeURIComponent(k ?? fail(`${cmd} needs a team key`));
  const show = (x: unknown): void => console.log(typeof x === 'string' ? x : JSON.stringify(x, null, 2));

  switch (cmd) {
    case 'status': {
      const s = await call('GET', '/api/admin/state');
      console.log(`gate ${s.settings.lobbyOpen ? 'OPEN' : 'closed'} | director ${s.settings.directorEnabled ? `on x${s.settings.directorIntensity}` : 'off'} | tick p95 ${s.tick.p95Ms} ms, max ${s.tick.maxMs} ms`);
      console.log(table([
        ['team', 'phase', 'pack', 'gauge', 'left', 'zone', 'solved', 'members'],
        ...s.teams.map((t: any) => [
          t.teamKey, t.ending ?? (t.paused ? `${t.phase} (paused)` : t.phase), t.hasPack ? 'yes' : 'NO', t.instability.toFixed(1),
          `${Math.floor(t.timeRemainingMs / 60000)}m`, t.zoneIndex, t.solved,
          t.members.map((m: any) => `${m.username}${m.role ? `:${m.role[0]}` : ''}${m.online ? '' : '(off)'}`).join(' '),
        ]),
      ]));
      return;
    }
    case 'gate':
      if (a !== 'open' && a !== 'close') fail('gate open|close');
      return show(await call('POST', '/api/admin/gate', { open: a === 'open' }));
    case 'pause':
    case 'resume':
      return show(await call('POST', '/api/admin/pause', { paused: cmd === 'pause', ...(a ? { team: a } : {}) }));
    case 'add-time':
      if (!Number.isFinite(Number(b))) fail('add-time <team> <minutes>');
      return show(await call('POST', `/api/admin/teams/${team(a)}/time`, { minutes: Number(b) }));
    case 'force-start':
      return show(await call('POST', `/api/admin/teams/${team(a)}/force-start`));
    case 'reset':
      return show(await call('POST', `/api/admin/teams/${team(a)}/reset`));
    case 'kick':
      if (!b) fail('kick <team> <username>');
      return show(await call('POST', `/api/admin/teams/${team(a)}/kick`, { username: b }));
    case 'director': {
      const mult = /^x(\d+(\.\d+)?)$/.exec(a ?? '');
      if (a !== 'on' && a !== 'off' && !mult) fail('director on|off|x<mult>');
      return show(await call('POST', '/api/admin/director', mult ? { intensity: Number(mult[1]) } : { enabled: a === 'on' }));
    }
    case 'announce':
      if (!a) fail('announce "<message>"');
      return show(await call('POST', '/api/admin/announce', { message: args._.slice(1).join(' ') }));
    case 'settings': {
      const pairs = args._.slice(1);
      if (!pairs.length) return show(await call('GET', '/api/admin/settings'));
      const patch: Record<string, unknown> = {};
      for (const p of pairs) {
        const eq = p.indexOf('=');
        if (eq < 1) fail(`settings takes key=value pairs, got "${p}"`);
        patch[p.slice(0, eq)] = value(p.slice(eq + 1));
      }
      return show(await call('PUT', '/api/admin/settings', patch));
    }
    case 'reload-dialogue':
      return show(await call('POST', '/api/admin/dialogue/reload'));
    case 'report':
      return show(await call('GET', `/api/admin/report${args.flags.csv ? '?format=csv' : ''}`));
    case 'backup':
      return show(await call('POST', '/api/admin/backup'));
    default:
      fail(HELP.trim());
  }
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
