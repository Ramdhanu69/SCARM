import { ROLES, type DirectorEventType } from '@scram/shared';
import { rand01 } from './dialogue';
import { directorTick, newDirectorState, type DirectorInputs, type DirectorState } from './director';
import { DIRECTOR, type DirectorConfig } from './director.config';

/** Synthetic team behaviours used to tune and test the Director without a full game. */
export const ARCHETYPES = {
  fast: { solveEveryMin: 9, wrongsPerHour: 3, hintsPerHour: 0.5, disconnectsPerHour: 0.2, baseInstability: 25 },
  average: { solveEveryMin: 16, wrongsPerHour: 10, hintsPerHour: 2, disconnectsPerHour: 0.5, baseInstability: 45 },
  stuck: { solveEveryMin: 70, wrongsPerHour: 14, hintsPerHour: 5, disconnectsPerHour: 1, baseInstability: 78 },
  chaotic: { solveEveryMin: 22, wrongsPerHour: 40, hintsPerHour: 6, disconnectsPerHour: 4, baseInstability: 60 },
} as const;
export type Archetype = keyof typeof ARCHETYPES;

export interface SimEvent {
  atMs: number;
  kind: 'say' | 'telegraph' | 'start' | 'end';
  type?: DirectorEventType;
  category?: string;
  phase: DirectorState['phase'];
  instability: number;
}

export interface SimResult {
  archetype: Archetype;
  timeline: SimEvent[];
  state: DirectorState;
  budgetUsed: { points: number; lockSeconds: number; events: number };
  mercyTicks: number;
}

/**
 * Deterministic model of one team for `minutes` of game time, ticking the real Director every 250 ms.
 * The team model is intentionally crude: Poisson-ish solves, mistakes and hints around an instability baseline.
 */
export function simulateDirector(archetype: Archetype, seed: number, minutes = 240, intensity = 1, cfg: DirectorConfig = DIRECTOR): SimResult {
  const a = ARCHETYPES[archetype];
  const st = newDirectorState(seed, cfg);
  let draws = 0;
  const rnd = (): number => rand01(seed ^ 0x5bd1e995, draws++);
  const stepMs = 250;
  const perStep = (perHour: number): number => (perHour / 3600000) * stepMs;
  const parMs = 12 * 60000;
  let instability = 15;
  let lastSolveAt = 0;
  let lastMistakeAt = -1e12;
  let solved = 0;
  let hints = 0;
  let disconnects = 0;
  let mercyTicks = 0;
  const wrongs: number[] = [];
  const samples: [number, number][] = [];
  const timeline: SimEvent[] = [];

  for (let now = stepMs; now <= minutes * 60000; now += stepMs) {
    // Team behaviour.
    const target = a.baseInstability + 20 * (now / (minutes * 60000));
    instability += (target - instability) * 0.0004 + (rnd() - 0.5) * 0.05;
    if (rnd() < stepMs / (a.solveEveryMin * 60000)) {
      solved++;
      lastSolveAt = now;
      instability -= 3;
    }
    if (rnd() < perStep(a.wrongsPerHour)) {
      wrongs.push(now);
      lastMistakeAt = now;
      instability += 1.5;
    }
    if (rnd() < perStep(a.hintsPerHour)) {
      hints++;
      instability += 2;
    }
    if (rnd() < perStep(a.disconnectsPerHour)) disconnects++;
    instability = Math.min(99, Math.max(0, instability));
    if (!samples.length || now - samples[samples.length - 1][0] >= 15000) {
      samples.push([now, instability]);
      while (now - samples[0][0] > 300000) samples.shift();
    }
    const span = (now - samples[0][0]) / 60000;
    const inp: DirectorInputs = {
      instability,
      slope: span > 0.5 ? (instability - samples[0][1]) / span : 0,
      recentWrongs: wrongs.filter((t) => now - t < 180000).length,
      msSinceMistake: now - lastMistakeAt,
      stallMs: now - lastSolveAt,
      hintsUsed: hints,
      disconnects,
      parProgress: (solved * parMs) / now,
      elapsedMs: now,
      openPuzzles: ['p1', 'p2', 'p3'],
      roles: [...ROLES],
      enabled: true,
      intensity,
    };
    const deferralsBefore = st.deferrals;
    for (const d of directorTick(inp, st, now, cfg)) {
      if (d.kind === 'start' && d.event.type === 'aftershock') instability = Math.min(99, instability + d.event.magnitude);
      timeline.push({
        atMs: now,
        kind: d.kind,
        type: d.kind === 'telegraph' ? d.eventType : d.kind === 'say' ? undefined : d.event.type,
        category: d.kind === 'say' ? d.category : undefined,
        phase: st.phase,
        instability,
      });
    }
    if (st.deferrals > deferralsBefore) mercyTicks++;
  }
  return {
    archetype,
    timeline,
    state: st,
    budgetUsed: {
      points: Math.round((cfg.crisisPointsBudget - st.budget.points) * 10) / 10,
      lockSeconds: cfg.lockSecondsBudget - st.budget.lockSeconds,
      events: cfg.maxEvents - st.budget.events,
    },
    mercyTicks,
  };
}
