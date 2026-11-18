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

  // Phase 2. Positions are world pixels on the shared facility map (packages/shared/src/facility.ts); a floor is
  // 'upper' or 'lower'.

  /** The hold mechanic shared by Corner Huddle and Detained. */
  hold: {
    /** Seconds of overlap needed: progress fills only while every required player holds at once. */
    holdSec: 3,
    /** While anyone required lets go, progress drains this many seconds per second (not straight to 0, so a lag blip costs little). */
    drainPerSec: 2,
    /** Hold and position inputs a player may send per second (its own limiter, apart from puzzle submits). */
    inputsPerSec: 8,
  },

  /** How the server trusts a reported position (presence or a position input) for sabotages. */
  position: {
    /** A sample counts only once the player could have walked there from the last trusted spot at this speed (px/s). Runs at 74. */
    maxSpeed: 120,
    /** ...plus this much slack (px), for rounding and a fall between floors. */
    slackPx: 24,
    /** How far off the floor line the feet may be and still count as standing on it (px). */
    floorSlackPx: 2,
  },

  cornerHuddle: {
    zones: [2, 3, 4],
    weight: 1,
    harsh: true,
    minOnline: 2,
    /** Seconds the team has to get there and hold, per zone (1-based). */
    windowSec: { 1: 25, 2: 25, 3: 10, 4: 10 } as Record<number, number>,
    /** What a failed huddle does, per zone: 'boom' is a meltdown (game over), 'instability' adds `failInstability`. */
    failMode: { 1: 'instability', 2: 'boom', 3: 'boom', 4: 'boom' } as Record<number, 'boom' | 'instability'>,
    failInstability: 25,
    /** The corners. A test walks the real map to check every one is reachable from anywhere on both floors in `maxWalkSec`. */
    maxWalkSec: 5,
    corners: [
      { x0: 168, x1: 200, floor: 'upper' },
      { x0: 168, x1: 200, floor: 'lower' },
      { x0: 236, x1: 268, floor: 'upper' },
      { x0: 236, x1: 268, floor: 'lower' },
    ] as { x0: number; x1: number; floor: 'upper' | 'lower' }[],
  },

  detained: {
    zones: [3, 4],
    weight: 1,
    harsh: true,
    minOnline: 3,
    durationSec: 30,
    /** Instability points if the prisoner is not freed in time. */
    instability: 10,
    /** Teammates who must hold at the cell at once (fewer if fewer are online). */
    rescuers: 2,
    /** The rescue zone reaches this far either side of the cell centre (px). */
    rescueReach: 22,
    cells: [
      { x: 120, floor: 'upper' },
      { x: 312, floor: 'upper' },
      { x: 120, floor: 'lower' },
      { x: 312, floor: 'lower' },
    ] as { x: number; floor: 'upper' | 'lower' }[],
  },

  plateOrder: {
    zones: [1, 2, 3, 4],
    weight: 1,
    harsh: true,
    /** All four roles must be held by online players. */
    minOnline: 4,
    windowSec: { 1: 60, 2: 60, 3: 30, 4: 30 } as Record<number, number>,
    /** Instability points when time runs out, per zone. */
    timeoutInstability: { 1: 20, 2: 20, 3: 30, 4: 30 } as Record<number, number>,
    /** Instability points for each wrong step (the sequence also starts over), per zone. */
    wrongStepInstability: { 1: 1, 2: 1, 3: 2.5, 4: 2.5 } as Record<number, number>,
    /** Chance that the four plates are clustered in one role's room instead of spread over the four rooms. */
    clusterChance: 0.5,
    /** A player stands on a plate when their feet centre is within this of the plate centre (px). */
    plateHalfW: 6,
    sequences: [
      ['ENGINEER', 'HACKER', 'SAFETY_OFFICER', 'OPERATOR'],
      ['OPERATOR', 'SAFETY_OFFICER', 'ENGINEER', 'HACKER'],
      ['SAFETY_OFFICER', 'ENGINEER', 'OPERATOR', 'HACKER'],
      ['HACKER', 'OPERATOR', 'SAFETY_OFFICER', 'ENGINEER'],
    ] as ('ENGINEER' | 'OPERATOR' | 'SAFETY_OFFICER' | 'HACKER')[][],
    /** Where plates may appear, four in each role room; a test checks they are walkable, apart and off the spawn tiles. */
    spots: [
      { x: 24, floor: 'upper', room: 'control_room' },
      { x: 44, floor: 'upper', room: 'control_room' },
      { x: 120, floor: 'upper', room: 'control_room' },
      { x: 140, floor: 'upper', room: 'control_room' },
      { x: 292, floor: 'upper', room: 'safety_office' },
      { x: 312, floor: 'upper', room: 'safety_office' },
      { x: 388, floor: 'upper', room: 'safety_office' },
      { x: 408, floor: 'upper', room: 'safety_office' },
      { x: 24, floor: 'lower', room: 'engineering_bay' },
      { x: 44, floor: 'lower', room: 'engineering_bay' },
      { x: 120, floor: 'lower', room: 'engineering_bay' },
      { x: 140, floor: 'lower', room: 'engineering_bay' },
      { x: 292, floor: 'lower', room: 'server_room' },
      { x: 312, floor: 'lower', room: 'server_room' },
      { x: 388, floor: 'lower', room: 'server_room' },
      { x: 408, floor: 'lower', room: 'server_room' },
    ] as { x: number; floor: 'upper' | 'lower'; room: string }[],
  },

  fireFloor: {
    zones: [3, 4],
    weight: 1,
    harsh: true,
    minOnline: 2,
    /** Warning with the taunt, then the fire. */
    warnSec: 8,
    burnSec: 20,
    /** Instability points for each online player still on the burning floor when it ends. */
    perPlayer: 2,
  },
};
export type SabotageConfig = typeof SABOTAGE;
