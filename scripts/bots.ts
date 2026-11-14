// Headless bot runner for testing, load generation, and frontend solo development.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { io, type Socket } from 'socket.io-client';
import { ROLES, type AnswersDev, type PlayerView } from '@scram/shared';
import { fail, helpIfAsked, num, parseArgs, serverUrl, sleep } from './lib';

const HELP = `
npm run bots -- [options]

Options:
  --server <url>       Server URL (default: http://localhost:3000)
  --teams <n>          Number of teams to run (default: 1)
  --size <n>           Bots per team (default: 4)
  --team <key>         Target a specific team (e.g. demo-1 or team-01)
  --fill <n>           Fill open seats for a specific team (e.g. --fill 3)
  --solve              Auto-solve puzzles using answers.dev.json at human pace
  --speed <mult>       Speed multiplier for solving pace (default: 1)
  --password <pw>      Password override for team login
  --duration <s>       Stop after N seconds (default: run until game ends)
  --presence           Send facility presence updates at 10 Hz
`;

export interface BotOptions {
  server?: string;
  teams?: number;
  size?: number;
  team?: string;
  fill?: number;
  solve?: boolean;
  speed?: number;
  password?: string;
  duration?: number;
  presence?: boolean;
  onEvent?: (teamKey: string, event: string, data: unknown) => void;
  answersDir?: string;
}

export interface BotHandle {
  stop: () => void;
  done: Promise<void>;
}

function loadDevAnswers(teamKey: string, baseDir = 'data/packs'): AnswersDev | null {
  const candidates = [
    path.join(baseDir, teamKey, 'answers.dev.json'),
    path.join(baseDir, '_dev', 'answers.dev.json'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) {
      try {
        return JSON.parse(fs.readFileSync(c, 'utf8')) as AnswersDev;
      } catch {
        // ignore
      }
    }
  }
  return null;
}

function findCredentials(teamKey: string, credsFile = 'data/credentials.csv'): { email: string; pass: string } {
  if (fs.existsSync(credsFile)) {
    const lines = fs.readFileSync(credsFile, 'utf8').split(/\r?\n/);
    for (const line of lines.slice(1)) {
      const parts = line.split(',');
      if (parts[0] === teamKey && parts.length >= 4) {
        return { email: parts[2], pass: parts[3] };
      }
    }
  }
  if (teamKey.startsWith('demo-')) {
    return { email: `${teamKey}@demo.test`, pass: 'scram-demo-2026' };
  }
  return { email: `${teamKey}@example.test`, pass: `pw-${teamKey}` };
}

export function runBots(opts: BotOptions = {}): BotHandle {
  const base = (opts.server ?? serverUrl()).replace(/\/+$/, '');
  const solve = opts.solve ?? false;
  const speed = Math.max(0.1, opts.speed ?? 1);
  const stopped = { current: false };
  const sockets: Socket[] = [];
  const presenceTimers: NodeJS.Timeout[] = [];

  let resolveDone: () => void;
  const done = new Promise<void>((r) => {
    resolveDone = r;
  });

  const stop = (): void => {
    if (stopped.current) return;
    stopped.current = true;
    for (const t of presenceTimers) clearInterval(t);
    for (const s of sockets) s.disconnect();
    resolveDone();
  };

  if (opts.duration && opts.duration > 0) {
    setTimeout(stop, opts.duration * 1000);
  }

  (async () => {
    try {
      let teamKeys: string[] = [];
      let botsPerTeam = 4;

      if (opts.team) {
        teamKeys = [opts.team];
        botsPerTeam = opts.fill ? opts.fill : (opts.size ?? 4);
      } else {
        const n = opts.teams ?? 1;
        botsPerTeam = opts.size ?? 4;
        teamKeys = Array.from({ length: n }, (_, i) => `team-${String(i + 1).padStart(2, '0')}`);
      }

      await Promise.all(
        teamKeys.map(async (teamKey) => {
          if (stopped.current) return;
          const creds = findCredentials(teamKey);
          const password = opts.password ?? creds.pass;
          const dev = loadDevAnswers(teamKey, opts.answersDir);

          const teamSockets: Socket[] = [];
          const views = new Map<number, PlayerView>();
          let solving = false;

          for (let b = 1; b <= botsPerTeam; b++) {
            if (stopped.current) break;
            const username = `Bot-${teamKey}-${b}`;
            let token = '';

            try {
              const res = await fetch(`${base}/api/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: creds.email, password, username }),
              });
              const data = (await res.json()) as any;
              if (!res.ok || !data.token) {
                console.warn(`[bot] login failed for ${username}: ${JSON.stringify(data)}`);
                continue;
              }
              token = data.token;
            } catch (err) {
              console.warn(`[bot] login connection error for ${username}: ${err}`);
              continue;
            }

            const s = io(`${base}/play`, {
              auth: { token },
              transports: ['websocket'],
              reconnection: true,
              reconnectionDelay: 500,
            });
            sockets.push(s);
            teamSockets.push(s);

            if (opts.presence) {
              const pt = setInterval(() => {
                if (stopped.current || !s.connected) return;
                s.emit('presence:update', {
                  x: Math.round(Math.sin(Date.now() / 1000 + b) * 500),
                  y: Math.round(Math.cos(Date.now() / 1000 + b) * 300),
                  facing: b % 2 === 0 ? 'r' : 'l',
                  anim: 'run',
                  area: 'main_facility',
                });
              }, 100);
              presenceTimers.push(pt);
            }

            let lastRev = -1;

            s.on('session:ready', () => {
              lastRev = -1;
            });

            s.on('room:view', async (view: PlayerView) => {
              if (view.rev <= lastRev) return;
              lastRev = view.rev;
              views.set(b, view);
              opts.onEvent?.(teamKey, 'room:view', view);

              // 1. LOBBY logic
              if (view.phase === 'LOBBY') {
                const selfMember = view.members.find((m) => m.username === view.you.username);
                if (view.you.role === null) {
                  const taken = new Set(view.members.map((m) => m.role).filter(Boolean));
                  const free = ROLES.find((r) => !taken.has(r));
                  if (free) {
                    s.emit('lobby:claimRole', { role: free });
                  }
                } else if (!selfMember?.ready) {
                  await sleep(200 / speed);
                  s.emit('lobby:ready', { ready: true });
                }
              }

              // 2. PLAYING logic with auto-solve
              if (view.phase === 'PLAYING' && solve && dev && b === 1 && !solving) {
                solving = true;
                driveSolving(teamKey, s, views, dev, speed, stopped, () => {
                  solving = false;
                });
              }

              // 3. SCRAM Keys & Turn logic
              if (view.phase === 'PLAYING' && solve && dev && view.scram.ready) {
                const role = view.you.role;
                if (role && !view.scram.keysInserted.includes(role)) {
                  const key = dev.keys[role] ?? view.inventory.find((i) => i.kind === 'key')?.text;
                  if (key) {
                    s.emit('scram:insertKey', { key });
                  }
                }
                if (
                  view.scram.keysInserted.length === view.scram.requiredKeys.length &&
                  role &&
                  !view.scram.turned.includes(role)
                ) {
                  await sleep((150 * b) / speed);
                  s.emit('scram:turn', {});
                }
              }

              // 4. Console locked override
              if (view.consoleLocked) {
                const override = view.abilities.find((a) => a.id === 'override' && a.usable && a.usesLeft > 0);
                if (override) {
                  s.emit('ability:use', { ability: 'override' });
                }
              }

              // 5. Check ending
              if (view.phase === 'ENDED') {
                opts.onEvent?.(teamKey, 'ended', view.ending);
              }
            });
          }
        }),
      );
    } catch (err) {
      console.error('[bot error]', err);
    }
  })();

  return { stop, done };
}

async function driveSolving(
  teamKey: string,
  socket: Socket,
  views: Map<number, PlayerView>,
  dev: AnswersDev,
  speed: number,
  stopped: { current: boolean },
  onDone: () => void,
): Promise<void> {
  try {
    while (!stopped.current) {
      const view = views.get(1);
      if (!view || view.phase !== 'PLAYING') break;
      if (view.scram.ready) break;

      const serverNow = view.clock?.serverNow ?? Date.now();
      const activeZone = view.zones.find((z) => z.status === 'open');
      if (!activeZone) {
        await sleep(500 / speed);
        continue;
      }

      // Check open core puzzles
      let submitted = false;
      for (const puzzle of activeZone.puzzles) {
        if (puzzle.status !== 'open' || puzzle.lockedUntil > serverNow) continue;
        const step = puzzle.steps.find((st) => !st.solved);
        if (!step) continue;

        const block = view.blocks.find((b) => b.puzzleId === puzzle.id);
        const instId = block?.instanceId;
        const answer = instId ? dev.answers[instId]?.[step.id] : undefined;
        if (answer !== undefined) {
          await sleep(1000 / speed);
          socket.emit('puzzle:submit', { puzzleId: puzzle.id, stepId: step.id, answer });
          submitted = true;
          break;
        }
      }

      if (!submitted && activeZone.meta && activeZone.meta.status === 'open') {
        const meta = activeZone.meta;
        if (meta.lockedUntil <= serverNow) {
          const step = meta.steps.find((st) => !st.solved);
          if (step) {
            const block = view.blocks.find((b) => b.puzzleId === meta.id);
            const instId = block?.instanceId;
            const answer = instId ? dev.answers[instId]?.[step.id] : undefined;
            if (answer !== undefined) {
              await sleep(1200 / speed);
              socket.emit('puzzle:submit', { puzzleId: meta.id, stepId: step.id, answer });
              submitted = true;
            }
          }
        }
      }

      await sleep((submitted ? 1500 : 500) / speed);
    }
  } finally {
    onDone();
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2), ['solve', 'presence']);
  helpIfAsked(args, HELP);

  const handle = runBots({
    server: typeof args.flags.server === 'string' ? args.flags.server : undefined,
    teams: typeof args.flags.teams === 'string' ? num(args.flags.teams, 1) : undefined,
    size: typeof args.flags.size === 'string' ? num(args.flags.size, 4) : undefined,
    team: typeof args.flags.team === 'string' ? args.flags.team : undefined,
    fill: typeof args.flags.fill === 'string' ? num(args.flags.fill, 3) : undefined,
    solve: args.flags.solve === true,
    speed: typeof args.flags.speed === 'string' ? num(args.flags.speed, 1) : 1,
    password: typeof args.flags.password === 'string' ? args.flags.password : undefined,
    duration: typeof args.flags.duration === 'string' ? num(args.flags.duration, 0) : undefined,
    presence: args.flags.presence === true,
    onEvent: (team, ev, d) => {
      if (ev === 'ended') console.log(`[bot] ${team} game ended: ${d}`);
    },
  });

  process.on('SIGINT', () => {
    console.log('\n[bot] stopping bots...');
    handle.stop();
  });

  await handle.done;
}

if (require.main === module) {
  main().catch((e) => fail(String(e)));
}
