/**
 * Every sabotage number lives here (defaults come from docs/SABOTAGE_SPEC.md). Zones are 1-based, as the
 * players see them. Times are seconds unless the key ends in Ms. Tests may override a field and restore it.
 */
export const SABOTAGE = {
  // Shared safety valves.
  /** At most this many rooms may START a sabotage in the same second, across the whole server. */
  startCapPerSecond: 10,
  /** Each room waits a random 0..jitterMs before its sabotage fires, so a burst spreads out. */
  jitterMs: 3000,
  /** A cap-blocked start is tried again after this long. */
  capRetryMs: 1000,
  loadShed: {
    /** The lag is read from a timer that beats this often; how late each beat comes is one sample. */
    sampleMs: 20,
    /** No new sabotage starts anywhere while the event-loop lag (p95 of all the samples of `windowSec`) is above this. */
    lagMs: 30,
    windowSec: 5,
    /** ...until the lag has stayed below the limit for this long. */
    calmSec: 10,
  },

  fakeVictory: {
    /** Eligible once this many zones are complete (after Zone 2). */
    afterZonesComplete: 2,
    /** The Nth correct submit after that point fires it, N drawn per team in min..max. */
    afterCorrectMin: 2,
    afterCorrectMax: 6,
    /** Small random delay between that submit and the fake. */
    delayMinMs: 1500,
    delayMaxMs: 5000,
    cinematicSec: 8,
    minOnline: 1,
  },

  humiliationLock: {
    zones: [1, 2, 3, 4],
    /** Director weight; zoneWeight multiplies it per zone (Zone 1 is rare). */
    weight: 1.5,
    harsh: true,
    zoneWeight: { 1: 0.25 } as Record<number, number>,
    minOnline: 1,
    maxLockSec: 90,
    repeats: 3,
    sentences: [
      'I am a dumbo',
      'MURPHY is my master and I am a potato',
      'I eat reactor coolant for breakfast',
      'My code compiles only by accident',
      'I am the weakest link in this reactor',
      'I bow to the mighty MURPHY',
    ],
  },

  consoleShuffle: {
    zones: [2, 3, 4],
    weight: 1.5,
    harsh: true,
    minOnline: 3,
    durationSec: 30,
  },

  privateLies: {
    zones: [2, 3, 4],
    weight: 1.5,
    harsh: true,
    minOnline: 2,
    /** The lie expires after this long. */
    expireSec: 45,
    /** Instability points added when the player presses the fake button in time. */
    instability: 3,
    /** Fake red buttons; the whisper names the one the player sees ({button}). */
    buttons: ['EMERGENCY VENT', 'COOLANT PURGE', 'CORE BYPASS', 'PANIC RELAY', 'TURBO FLUSH'],
  },
};
export type SabotageConfig = typeof SABOTAGE;
