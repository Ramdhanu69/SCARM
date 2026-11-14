// Runs the real Director against four synthetic team archetypes and asserts its fairness and pacing contracts.
import { ARCHETYPES, simulateDirector, type Archetype, type SimResult } from '../apps/server/src/directorSim';
import { DIRECTOR } from '../apps/server/src/director.config';
import { helpIfAsked, num, parseArgs, table } from './lib';

const HELP = `
npm run sim:director -- [--seeds 24] [--minutes 240] [--intensity 1] [--timeline]

Simulates fast / average / stuck / chaotic teams, prints budget use (and with --timeline every event of the
first seed), and exits 1 unless: budgets are equal and never overspent, crises never overlap, every crisis is
followed by a relax gap, every effect is telegraphed first, the stuck team is deferred (mercy) rather than
punished harder, and the average team sees about one crisis per 10-12 minutes.
`;

export const TARGET_CRISIS_GAP_MIN = [10, 12] as const;

export interface DirectorAudit {
  failures: string[];
  rows: (string | number)[][];
  averageGapMin: number;
}

const starts = (r: SimResult) => r.timeline.filter((e) => e.kind === 'start');

/** Structural contracts of one simulated game. */
export function auditRun(r: SimResult, cfg = DIRECTOR): string[] {
  const errs: string[] = [];
  const at = (ms: number): string => `${r.archetype} @${(ms / 60000).toFixed(1)}min`;
  const b = r.state.budget;
  if (b.points < 0 || b.lockSeconds < 0 || b.events < 0) errs.push(`${r.archetype}: budget overspent ${JSON.stringify(b)}`);
  let active = false;
  let lastEnd = -Infinity;
  let telegraph: { atMs: number; type?: string } | null = null;
  for (const e of r.timeline) {
    if (e.kind === 'telegraph') telegraph = e;
    if (e.kind === 'start') {
      if (active) errs.push(`${at(e.atMs)}: crisis started while another was active`);
      if (e.atMs - lastEnd < cfg.minGapMs) errs.push(`${at(e.atMs)}: only ${Math.round((e.atMs - lastEnd) / 1000)}s of relax before the next crisis`);
      const lead = telegraph ? e.atMs - telegraph.atMs : -1;
      if (!telegraph || telegraph.type !== e.type || lead < cfg.telegraphMinMs - 250 || lead > cfg.telegraphMaxMs + 250) {
        errs.push(`${at(e.atMs)}: ${e.type} was not telegraphed ${cfg.telegraphMinMs}-${cfg.telegraphMaxMs} ms ahead`);
      }
      telegraph = null;
      active = true;
    }
    if (e.kind === 'end') {
      active = false;
      lastEnd = e.atMs;
    }
  }
  return errs;
}

export function auditDirector(seeds: number, minutes: number, intensity: number, cfg = DIRECTOR): DirectorAudit {
  const failures: string[] = [];
  const stats = {} as Record<Archetype, { events: number; points: number; lock: number; deferrals: number; gaps: number[] }>;
  for (const archetype of Object.keys(ARCHETYPES) as Archetype[]) {
    const s = (stats[archetype] = { events: 0, points: 0, lock: 0, deferrals: 0, gaps: [] as number[] });
    for (let seed = 1; seed <= seeds; seed++) {
      const r = simulateDirector(archetype, seed, minutes, intensity, cfg);
      failures.push(...auditRun(r, cfg).map((f) => `seed ${seed}: ${f}`));
      const t = starts(r).map((e) => e.atMs);
      for (let i = 1; i < t.length; i++) s.gaps.push((t[i] - t[i - 1]) / 60000);
      s.events += r.budgetUsed.events;
      s.points += r.budgetUsed.points;
      s.lock += r.budgetUsed.lockSeconds;
      s.deferrals += r.state.deferrals;
    }
  }
  const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, x) => a + x, 0) / xs.length : 0);
  const averageGapMin = mean(stats.average.gaps);
  if (averageGapMin < TARGET_CRISIS_GAP_MIN[0] || averageGapMin > TARGET_CRISIS_GAP_MIN[1]) {
    failures.push(`average team: one crisis per ${averageGapMin.toFixed(1)} min, target ${TARGET_CRISIS_GAP_MIN.join('-')}`);
  }
  if (stats.stuck.deferrals === 0) failures.push('stuck team: no mercy deferrals');
  if (stats.stuck.events > stats.average.events || stats.stuck.points > stats.average.points) {
    failures.push('stuck team: punished harder than the average team (events or points)');
  }
  const rows: (string | number)[][] = [['archetype', 'events/game', `points (of ${cfg.crisisPointsBudget})`, `lock s (of ${cfg.lockSecondsBudget})`, 'deferrals/game', 'min between crises']];
  for (const [name, s] of Object.entries(stats)) {
    rows.push([name, (s.events / seeds).toFixed(1), (s.points / seeds).toFixed(1), (s.lock / seeds).toFixed(0), (s.deferrals / seeds).toFixed(1), mean(s.gaps).toFixed(1)]);
  }
  return { failures, rows, averageGapMin };
}

function main(): void {
  const args = parseArgs(process.argv.slice(2), ['timeline']);
  helpIfAsked(args, HELP);
  const seeds = num(args.flags.seeds, 24);
  const minutes = num(args.flags.minutes, 240);
  const intensity = num(args.flags.intensity, 1);
  if (args.flags.timeline) {
    for (const archetype of Object.keys(ARCHETYPES) as Archetype[]) {
      const r = simulateDirector(archetype, 1, minutes, intensity);
      console.log(`\n${archetype} (seed 1): used ${r.budgetUsed.events} events, ${r.budgetUsed.points} points, ${r.budgetUsed.lockSeconds}s lock; ${r.state.deferrals} deferrals`);
      for (const e of r.timeline.filter((x) => x.kind !== 'say')) {
        console.log(`  ${(e.atMs / 60000).toFixed(1).padStart(6)} min  ${e.kind.padEnd(9)} ${String(e.type).padEnd(18)} instability ${e.instability.toFixed(0)}`);
      }
    }
  }
  const audit = auditDirector(seeds, minutes, intensity);
  console.log(`\nDirector over ${seeds} seeds x ${minutes} min at intensity ${intensity} (same budget for every team):`);
  console.log(table(audit.rows));
  for (const f of audit.failures.slice(0, 20)) console.error(`FAIL ${f}`);
  console.log(audit.failures.length ? `\n${audit.failures.length} assertion(s) failed` : '\nall Director assertions hold');
  process.exit(audit.failures.length ? 1 : 0);
}

if (require.main === module) main();
