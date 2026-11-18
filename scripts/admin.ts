// Admin CLI over the server's REST API.
import fs from 'node:fs';
import path from 'node:path';
import { SABOTAGE_IDS } from '@scram/shared';
import { DEV_ADMIN_TOKEN, loadDotEnv } from '../apps/server/src/config';
import { api, fail, helpIfAsked, parseArgs, table } from './lib';

const HELP = `
npm run admin -- <command>      (ADMIN_TOKEN and SERVER_URL from the environment or .env; default http://localhost:3000)

  status                         teams, phases, gauge, tick timings
  watch                          live polling dashboard (2s refresh)
  who <team>                     show connected players and statuses for a team
  gate open|close                open or close the lobby gate
  pause [team] | resume [team]   pause/resume everyone, or one team key
  add-time <team> <minutes>      add minutes (negative removes)
  force-start <team>             start a team now, skipping the ready check
  reset <team>                   back to the lobby, progress wiped
  kick <team> <username>         remove a player
  director on|off|x<mult>        toggle the Director or set its intensity (x1.5)
  sabotage status                MURPHY's sabotages: switches, load shedding, start cap, rooms running one
  sabotage on|off [id]           allow or stop NEW sabotages, all or one id (effective at once, kept over a restart)
  sabotage cancel-all [id]       end every running sabotage now, no penalty (ids: ${SABOTAGE_IDS.join(', ')})
  announce "<message>"           notice to every room
  settings [key=value ...]       show settings, or patch them (lobbyOpen=true)
  reload-dialogue                hot-reload data/dialogue/murphy.json
  audit [--limit N]              query administrative audit trail
  export-all                     export results.csv, summary.json, and all blackboxes
  report [--csv]                 standings and final stats
  backup                         server-side VACUUM INTO data/backups/
`;

const value = (raw: string): unknown => (raw === 'true' ? true : raw === 'false' ? false : raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : raw);

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2), ['csv', 'watch']);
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
    case 'watch': {
      console.log('Starting live admin monitor... (Ctrl+C to quit)');
      const render = async () => {
        try {
          const [s, m] = await Promise.all([
            call('GET', '/api/admin/state'),
            call('GET', '/api/admin/metrics').catch(() => null),
          ]);
          process.stdout.write('\x1b[2J\x1b[H');
          const timeStr = new Date().toTimeString().slice(0, 8);
          console.log(`=== SCRAM LIVE MONITOR [${timeStr}] ===`);
          console.log(`Gate: ${s.settings.lobbyOpen ? 'OPEN' : 'CLOSED'} | Director: ${s.settings.directorEnabled ? `ON (x${s.settings.directorIntensity})` : 'OFF'} | Teams: ${s.teams.length}`);
          if (m) {
            console.log(`Sockets: play=${m.sockets.play} screen=${m.sockets.screen} admin=${m.sockets.admin} | Memory: RSS=${m.memoryMb.rss}MB Heap=${m.memoryMb.heapUsed}MB`);
            console.log(`Phases: LOBBY=${m.teamsByPhase.LOBBY} COUNTDOWN=${m.teamsByPhase.COUNTDOWN} PLAYING=${m.teamsByPhase.PLAYING} ENDED=${m.teamsByPhase.ENDED} | Event Loop Lag p95: ${m.eventLoopLagP95Ms}ms`);
          }
          console.log(`Tick: last=${s.tick.lastMs}ms p95=${s.tick.p95Ms}ms max=${s.tick.maxMs}ms | Last Backup: ${s.lastBackupAt ? new Date(s.lastBackupAt).toTimeString().slice(0, 8) : 'none'}`);
          console.log('');
          console.log(table([
            ['team', 'phase', 'gauge', 'left', 'zone', 'solved', 'members'],
            ...s.teams.map((t: any) => [
              t.teamKey,
              t.ending ?? (t.paused ? `${t.phase} (paused)` : t.phase),
              t.instability.toFixed(1),
              `${Math.floor(t.timeRemainingMs / 60000)}m`,
              t.zoneIndex,
              t.solved,
              t.members.map((mem: any) => `${mem.username}${mem.role ? `:${mem.role[0]}` : ''}${mem.online ? '' : '(off)'}`).join(' '),
            ]),
          ]));
        } catch (e) {
          console.error(`Monitor fetch error: ${e instanceof Error ? e.message : String(e)}`);
        }
      };
      await render();
      const interval = setInterval(render, 2000);
      process.on('SIGINT', () => {
        clearInterval(interval);
        process.exit(0);
      });
      return;
    }
    case 'who': {
      if (!a) fail('who <teamKey>');
      const s = await call('GET', '/api/admin/state');
      const t = s.teams.find((team: any) => team.teamKey.toLowerCase() === a.toLowerCase() || team.teamName.toLowerCase() === a.toLowerCase());
      if (!t) fail(`Team "${a}" not found`);
      console.log(`Team: ${t.teamName} (${t.teamKey}) | Phase: ${t.ending ?? (t.paused ? `${t.phase} (paused)` : t.phase)} | Solved: ${t.solved} | Instability: ${t.instability.toFixed(1)}`);
      if (!t.members.length) {
        console.log('No members joined yet.');
        return;
      }
      console.log(table([
        ['username', 'role', 'status', 'ready'],
        ...t.members.map((m: any) => [
          m.username,
          m.role ?? '(none)',
          m.online ? 'CONNECTED' : 'OFFLINE',
          m.ready ? 'READY' : 'not ready',
        ]),
      ]));
      return;
    }
    case 'audit': {
      const limit = Number(args.flags.limit ?? a ?? 50);
      const res = await call('GET', `/api/admin/audit?limit=${limit}`);
      if (!res.entries?.length) {
        console.log('No audit log entries recorded yet.');
        return;
      }
      console.log(table([
        ['time', 'source', 'action', 'target', 'params', 'ip'],
        ...res.entries.map((e: any) => [
          new Date(e.ts).toISOString().replace('T', ' ').slice(0, 19),
          e.source,
          e.action,
          e.target ?? '-',
          e.params ? JSON.stringify(e.params) : '-',
          e.ip ?? '-',
        ]),
      ]));
      return;
    }
    case 'export-all': {
      const s = await call('GET', '/api/admin/state');
      const reportCsv = await call('GET', '/api/admin/report?format=csv');
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      const exportDir = path.join(process.cwd(), 'data', 'exports', ts);
      fs.mkdirSync(exportDir, { recursive: true });

      // 1. results.csv
      const csvPath = path.join(exportDir, 'results.csv');
      fs.writeFileSync(csvPath, reportCsv);

      // 2. Per-team blackbox files
      let blackboxesSaved = 0;
      for (const t of s.teams) {
        try {
          const bb = await call('GET', `/api/blackbox/${encodeURIComponent(t.teamKey)}`);
          fs.writeFileSync(path.join(exportDir, `blackbox-${t.teamKey}.json`), JSON.stringify(bb, null, 2));
          blackboxesSaved++;
        } catch {
          fs.writeFileSync(
            path.join(exportDir, `blackbox-${t.teamKey}.json`),
            JSON.stringify({ teamKey: t.teamKey, phase: t.phase, status: 'game_not_ended' }, null, 2),
          );
        }
      }

      // 3. Combined summary
      const summary = {
        exportedAt: new Date().toISOString(),
        serverNow: s.serverNow,
        settings: s.settings,
        teams: s.teams,
        blackboxCount: blackboxesSaved,
      };
      fs.writeFileSync(path.join(exportDir, 'summary.json'), JSON.stringify(summary, null, 2));

      console.log(`Export complete: ${exportDir}`);
      console.log(`  - results.csv`);
      console.log(`  - summary.json`);
      console.log(`  - ${s.teams.length} per-team blackbox files (${blackboxesSaved} ended)`);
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
    case 'sabotage': {
      if (a === 'status' || a === undefined) {
        const s = await call('GET', '/api/admin/sabotage');
        console.log(Object.entries(s.enabled).map(([id, on]) => `${id} ${on ? 'on' : 'OFF'}`).join(' | '));
        console.log(`load shedding ${s.shedding ? 'YES, no new sabotage starts' : 'no'} (event-loop lag p95 ${s.lagP95Ms} ms) | starts this second ${s.startsThisSecond}/${s.startCapPerSecond}`);
        console.log(s.running.length ? s.running.map((r: any) => `${r.teamKey}: ${r.id}, ${Math.round(r.endsInMs / 1000)} s left`).join('\n') : 'none running');
        return;
      }
      if (a !== 'on' && a !== 'off' && a !== 'cancel-all') fail('sabotage on|off|status|cancel-all [id]');
      if (b && !(SABOTAGE_IDS as readonly string[]).includes(b)) fail(`unknown sabotage "${b}" (ids: ${SABOTAGE_IDS.join(', ')})`);
      return show(await call('POST', '/api/admin/sabotage', { action: a, ...(b ? { id: b } : {}) }));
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
