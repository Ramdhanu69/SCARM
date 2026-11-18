import { SABOTAGE } from './sabotage.config';

/** All Director tuning lives here. Tune with `npm run sim:director`. */
export const DIRECTOR = {
  // Fairness: the same punishment budget for every team. Intensity never changes these.
  crisisPointsBudget: 60,
  lockSecondsBudget: 240,
  maxEvents: 14,

  // Pacing.
  baseIntervalMs: 8.5 * 60000,
  minGapMs: 180000,
  relaxHoldMs: 90000,
  fadeMs: 30000,
  lineLeadMs: 6000,
  telegraphMinMs: 2000,
  telegraphMaxMs: 3000,

  // Mercy: defer (never escalate) when the team is already in trouble.
  mercyInstability: 85,
  parGraceMs: 20 * 60000,
  farBehindRatio: 0.35,
  deferMs: 90000,

  // Stress = weighted sum of normalised telemetry, smoothed with time constant stressTauMs.
  stressTauMs: 120000,
  weights: { instability: 0.35, slope: 0.15, wrongs: 0.15, stall: 0.15, hints: 0.05, disconnects: 0.05, behindPar: 0.1 },
  norms: { slopePerMin: 1, wrongs: 6, stallMs: 15 * 60000, hints: 10, disconnects: 5 },

  // Lines.
  mistakeWindowMs: 60000,
  revealDelayMinMs: 60000,
  revealDelayMaxMs: 150000,
  stallSayMs: 8 * 60000,
  stallSayEveryMs: 10 * 60000,
  idleSayEveryMs: 20 * 60000,

  // Event deck. `harsh` events are preferred for calm teams, cosmetic ones for stressed teams.
  events: {
    aftershock: { weight: 3, harsh: true, minPoints: 6, maxPoints: 10 },
    pipe_burst: { weight: 2, harsh: true, durationMs: 45000 },
    panic_mode: { weight: 2, harsh: true, durationMs: 60000, points: 4 },
    locked_console: { weight: 2, harsh: true, minMs: 30000, maxMs: 45000 },
    flicker: { weight: 1.5, harsh: false, durationMs: 20000 },
    fake_alarm: { weight: 1.5, harsh: false },
    bad_mother_advice: { weight: 1, harsh: true, points: 3 },
    // Sabotages: the numbers live in sabotage.config.ts (getters, so a changed value is picked up at once). They spend
    // one event but no points and no lock seconds. fake_victory is started by the room, so it is never dealt.
    fake_victory: { weight: 0, harsh: false, durationMs: 0 },
    humiliation_lock: {
      get weight() { return SABOTAGE.humiliationLock.weight; },
      get harsh() { return SABOTAGE.humiliationLock.harsh; },
      get durationMs() { return SABOTAGE.humiliationLock.maxLockSec * 1000; },
    },
    console_shuffle: {
      get weight() { return SABOTAGE.consoleShuffle.weight; },
      get harsh() { return SABOTAGE.consoleShuffle.harsh; },
      get durationMs() { return SABOTAGE.consoleShuffle.durationSec * 1000; },
    },
    private_lies: {
      get weight() { return SABOTAGE.privateLies.weight; },
      get harsh() { return SABOTAGE.privateLies.harsh; },
      get durationMs() { return SABOTAGE.privateLies.expireSec * 1000; },
    },
    // The window depends on the zone: this is the longest one, and the handler shortens it when it starts.
    corner_huddle: {
      get weight() { return SABOTAGE.cornerHuddle.weight; },
      get harsh() { return SABOTAGE.cornerHuddle.harsh; },
      get durationMs() { return Math.max(...Object.values(SABOTAGE.cornerHuddle.windowSec)) * 1000; },
    },
    detained: {
      get weight() { return SABOTAGE.detained.weight; },
      get harsh() { return SABOTAGE.detained.harsh; },
      get durationMs() { return SABOTAGE.detained.durationSec * 1000; },
    },
    // Like corner_huddle: the longest window, shortened per zone when it starts.
    plate_order: {
      get weight() { return SABOTAGE.plateOrder.weight; },
      get harsh() { return SABOTAGE.plateOrder.harsh; },
      get durationMs() { return Math.max(...Object.values(SABOTAGE.plateOrder.windowSec)) * 1000; },
    },
    fire_floor: {
      get weight() { return SABOTAGE.fireFloor.weight; },
      get harsh() { return SABOTAGE.fireFloor.harsh; },
      get durationMs() { return (SABOTAGE.fireFloor.warnSec + SABOTAGE.fireFloor.burnSec) * 1000; },
    },
  },
};
export type DirectorConfig = typeof DIRECTOR;
