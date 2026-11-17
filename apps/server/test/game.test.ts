import { describe, expect, it } from 'vitest';
import { ROLES, type Role } from '@scram/shared';
import type { ActiveEvent } from '../src/director';
import { harness } from './helpers';

type H = ReturnType<typeof harness>;
const wrong = (h: H, key: string, puzzleId: string): any => {
  h.run(2250);
  h.act(key, 'puzzle:submit', { puzzleId, answer: 'definitely wrong' });
  return h.last('puzzle:result', key);
};
const effect = (h: H, type: ActiveEvent['type'], over: Partial<ActiveEvent> = {}): void => {
  const g = h.room().gt();
  h.room().s.director!.active = { id: 99, type, startedAt: g, endsAt: g + 600000, targetRole: null, targetPuzzleId: null, magnitude: 0, ...over };
};

describe('clock, pause and time', () => {
  it('runs the configured timer and melts down at zero', async () => {
    const h = harness();
    h.mgr.patchSettings({ timerMinutes: 2 });
    const p = await h.startGame();
    const c = h.view(p.ENGINEER).clock!;
    expect(c.endsAt - c.serverNow).toBe(120000 - 250);
    h.run(120000, 1000);
    expect(h.room().s).toMatchObject({ phase: 'ENDED', ending: 'MELTDOWN_TIMER' });
    expect(h.last('meltdown:begin')).toEqual({ cause: 'MELTDOWN_TIMER' });
    expect(h.act(p.ENGINEER, 'puzzle:submit', { puzzleId: 'z3p1', answer: 'alpha, beta' })).toMatchObject({ ok: false, error: 'not_playing' });
  });

  it('pauses one team or all teams without losing game time, and adds or removes time', async () => {
    const h = harness(2);
    const p = await h.startGame();
    await h.startGame([...ROLES], 1);
    h.mgr.patchSettings({ timerMinutes: 10 }); // only affects teams that have not started
    const left = (i = 0): number => h.room(i).summary().timeRemainingMs;
    const before = left();
    const before2 = left(1);
    const gauge = h.room().s.instability;

    h.mgr.pause(true, 'team-1');
    h.run(60000, 1000);
    expect(left()).toBe(before);
    expect(h.room().s.instability).toBe(gauge);
    expect(left(1)).toBe(before2 - 60000);
    expect(h.last('clock:sync').paused).toBe(true);
    expect(h.act(p.ENGINEER, 'puzzle:submit', { puzzleId: 'z3p1', answer: 'x' })).toMatchObject({ error: 'paused' });
    h.mgr.pause(false, 'team-1');
    h.run(1000);
    expect(left()).toBe(before - 1000);

    h.mgr.pause(true);
    expect(h.mgr.settings.globalPaused).toBe(true);
    h.run(30000, 1000);
    expect(left()).toBe(before - 1000);
    h.mgr.pause(false);

    h.mgr.teamOp('team-1', (r) => r.addTime(10));
    expect(left()).toBe(before - 1000 + 600000);
    h.mgr.teamOp('team-1', (r) => r.addTime(-600));
    expect(h.room().s.ending).toBe('MELTDOWN_TIMER');
    expect(h.room(1).s.phase).toBe('PLAYING');
  });
});

describe('instability gauge', () => {
  it('drifts at base * (1 + 1.5 * elapsedFraction) from the start value', async () => {
    const h = harness();
    await h.startGame();
    h.run(3600000 - 250, 1000);
    // 15 + 0.12 * (60 + 1.5 * 60^2 / (2 * 240))
    expect(h.room().s.instability).toBeCloseTo(23.55, 3);
    expect(h.room().clockPayload().driftPerMin).toBeCloseTo(0.12 * (1 + 1.5 * 0.25), 3);
  });

  it('escalates wrong answers x1.25 up to the cap, doubles on metas, and relieves on solve', async () => {
    const h = harness();
    const p = await h.startGame();
    h.mgr.game.submit.lockoutWrongs = 99;
    try {
      const penalties = Array.from({ length: 8 }, () => wrong(h, p.ENGINEER, 'z3p1').penalty);
      expect(penalties.slice(0, 3)).toEqual([1.5, 1.88, 2.34]);
      expect(penalties[7]).toBe(6);
    } finally {
      h.mgr.game.submit.lockoutWrongs = 5;
    }
    h.run(300001, 1000); // streak window passes
    expect(wrong(h, p.OPERATOR, 'z3p1').penalty).toBe(1.5);

    const before = h.room().s.instability;
    h.solve(p.ENGINEER, 'z3p1');
    expect(h.room().s.instability).toBeCloseTo(before - 2, 1);
    h.solve(p.ENGINEER, 'z3p2');
    expect(wrong(h, p.HACKER, 'z3m').penalty).toBe(3);
    h.room().s.instability = 1;
    h.solve(p.ENGINEER, 'z3m'); // -6 meta and -10 zone, never below 0
    expect(h.room().s.instability).toBeLessThan(0.01);
  });

  it('melts down the instant the gauge reaches 100', async () => {
    const h = harness();
    const p = await h.startGame();
    h.room().s.instability = 99.5;
    wrong(h, p.ENGINEER, 'z3p1');
    expect(h.room().s).toMatchObject({ phase: 'ENDED', ending: 'MELTDOWN_GAUGE' });
    expect(h.last('meltdown:begin')).toEqual({ cause: 'MELTDOWN_GAUGE' });
    expect(h.screen.some((e) => e.event === 'grid:event' && e.payload.type === 'meltdown')).toBe(true);
  });
});

describe('submissions', () => {
  it('rate-limits each player to one submission per 2 s', async () => {
    const h = harness();
    const p = await h.startGame();
    wrong(h, p.ENGINEER, 'z3p1');
    const gauge = h.room().s.instability;
    h.act(p.ENGINEER, 'puzzle:submit', { puzzleId: 'z3p1', answer: 'again' });
    expect(h.last('puzzle:result', p.ENGINEER)).toMatchObject({ ok: false, error: 'rate_limited', penalty: 0 });
    expect(h.room().s.instability).toBe(gauge);
    h.act(p.OPERATOR, 'puzzle:submit', { puzzleId: 'z3p1', answer: 'again' }); // another player is not limited
    expect(h.last('puzzle:result', p.OPERATOR).error).toBeUndefined();
  });

  it('locks a puzzle for the team after 5 wrongs in 2 min, doubling per repeat', async () => {
    const h = harness();
    const p = await h.startGame();
    let r: any;
    for (let i = 0; i < 5; i++) r = wrong(h, p.ENGINEER, 'z3p1');
    expect(r.lockedUntil).toBe(h.clock.now() + 30000);
    h.run(2250);
    h.act(p.OPERATOR, 'puzzle:submit', { puzzleId: 'z3p1', answer: 'alpha, beta' });
    expect(h.last('puzzle:result', p.OPERATOR)).toMatchObject({ ok: false, error: 'locked_out', penalty: 0 });
    expect(h.view(p.HACKER).zones[0].puzzles[0].lockedUntil).toBeGreaterThan(h.clock.now());
    h.run(30000, 1000);
    for (let i = 0; i < 5; i++) r = wrong(h, p.ENGINEER, 'z3p1');
    expect(r.lockedUntil).toBe(h.clock.now() + 60000);
    h.act(p.OPERATOR, 'puzzle:submit', { puzzleId: 'z3p2', answer: '37' }); // other puzzles stay open
    expect(h.last('puzzle:result', p.OPERATOR).ok).toBe(true);
  });

  it('rejects unknown and locked puzzles and out-of-order steps without a penalty', async () => {
    const h = harness();
    const p = await h.startGame();
    const gauge = h.room().s.instability;
    h.act(p.ENGINEER, 'puzzle:submit', { puzzleId: 'z1p1', answer: 'alpha, beta' });
    expect(h.last('puzzle:result', p.ENGINEER).error).toBe('not_open');
    h.act(p.OPERATOR, 'puzzle:submit', { puzzleId: 'nope', answer: 'x' });
    expect(h.last('puzzle:result', p.OPERATOR).error).toBe('not_open');
    h.act(p.HACKER, 'puzzle:submit', { puzzleId: 'z3p2', stepId: 's2', answer: 'x9, y8' });
    expect(h.last('puzzle:result', p.HACKER).error).toBe('wrong_step');
    expect(h.room().s.instability).toBe(gauge);
  });
});

describe('zones, metas and the final SCRAM', () => {
  it('plays the whole flow: silos, fragments, keys, the four-key window and the win', async () => {
    const h = harness();
    const p = await h.startGame();
    const fx = h.fixtures[0];
    let v = h.view(p.ENGINEER);
    expect(v.zones.map((z) => [z.id, z.status])).toEqual([['Z3', 'open'], ['Z1', 'locked'], ['Z4', 'locked'], ['Z2', 'locked']]);
    expect(v.zones[0].puzzles[0]).toMatchObject({ title: 'Reactor z3p1 (CS z3p1)', status: 'open' });
    expect(v.zones[0].meta).toMatchObject({ status: 'locked', title: null });
    expect(v.zones[1].puzzles[0].title).toBeNull();
    expect(v.blocks.map((b) => b.puzzleId).sort()).toEqual(['z3p1', 'z3p2']);
    expect(v.blocks[0].blocks.every((b) => b.id.includes(':ENGINEER.'))).toBe(true);

    h.solve(p.ENGINEER, 'z3p1');
    expect(h.last('puzzle:solved')).toMatchObject({ puzzleId: 'z3p1', title: 'Reactor z3p1 (CS z3p1)', concept: 'Concept z3p1', by: 'playera' });
    for (const role of ROLES) {
      expect(h.view(p[role]).inventory.map((i) => i.text)).toEqual(role === 'HACKER' ? ['FRAGMENT-team-1-3-ONE'] : []);
    }
    h.run(2250);
    h.act(p.ENGINEER, 'puzzle:submit', { puzzleId: 'z3p2', answer: '37' });
    expect(h.view(p.ENGINEER).zones[0].puzzles[1].steps.map((s) => s.solved)).toEqual([true, false]);
    expect(h.view(p.ENGINEER).zones[0].meta.status).toBe('locked');
    h.run(2250);
    h.act(p.ENGINEER, 'puzzle:submit', { puzzleId: 'z3p2', answer: 'X9 y8' });
    expect(h.view(p.ENGINEER).zones[0].meta.status).toBe('open');
    h.solve(p.ENGINEER, 'z3m');
    expect(h.last('zone:complete')).toEqual({ zoneId: 'Z3', zoneIndex: 0, name: 'Zone 3', keyOwnerRole: 'SAFETY_OFFICER', final: false });
    expect(h.view(p.SAFETY_OFFICER).inventory).toContainEqual({ kind: 'key', zoneId: 'Z3', puzzleId: 'z3m', text: fx.keys.SAFETY_OFFICER });
    v = h.view(p.ENGINEER);
    expect(v.zones.map((z) => z.status)).toEqual(['solved', 'open', 'locked', 'locked']);
    expect(h.act(p.ENGINEER, 'scram:turn')).toMatchObject({ error: 'scram_not_ready' });

    for (const n of [1, 2, 3]) h.solveZone(p.OPERATOR, n);
    expect(h.last('zone:complete').final).toBe(true);
    expect(h.view(p.ENGINEER).scram).toMatchObject({ ready: true, keysInserted: [], requiredKeys: ROLES });
    expect(h.act(p.ENGINEER, 'scram:turn')).toMatchObject({ error: 'keys_missing' });

    const gauge = h.room().s.instability;
    h.run(2250);
    expect(h.act(p.ENGINEER, 'scram:insertKey', { key: fx.keys.HACKER })).toMatchObject({ error: 'wrong_key' });
    expect(h.room().s.instability).toBeCloseTo(gauge + 10, 1);
    h.run(2250);
    for (const role of ROLES) expect(h.act(p[role], 'scram:insertKey', { key: ` ${h.view(p[role]).inventory.find((i) => i.kind === 'key')!.text.toLowerCase()} ` })).toEqual({ ok: true });
    expect(h.view(p.ENGINEER).scram.keysInserted).toEqual(ROLES);

    // Three of four keys turn; the window closes; penalty and reset.
    for (const role of ['ENGINEER', 'OPERATOR', 'HACKER'] as Role[]) h.act(p[role], 'scram:turn');
    expect(h.view(p.ENGINEER).scram).toMatchObject({ turned: ['ENGINEER', 'OPERATOR', 'HACKER'], windowEndsAt: h.clock.now() + 5000 });
    const beforeMiss = h.room().s.instability;
    h.run(5250);
    expect(h.view(p.ENGINEER).scram).toMatchObject({ turned: [], windowEndsAt: null });
    expect(h.room().s.instability).toBeCloseTo(beforeMiss + 5, 1);
    expect(h.last('system:notice').code).toBe('scram_missed');

    for (const role of ROLES) {
      h.run(1000);
      h.act(p[role], 'scram:turn');
    }
    expect(h.room().s).toMatchObject({ phase: 'ENDED', ending: 'WIN' });
    expect(h.last('victory:begin').timeRemainingMs).toBe(h.room().summary().timeRemainingMs);
    expect(h.screen.filter((e) => e.event === 'grid:event').map((e) => e.payload.type)).toEqual(
      expect.arrayContaining(['first_blood', 'zone_clear', 'win']),
    );
    expect(h.act(p.ENGINEER, 'ability:use', { ability: 'field_repair' })).toMatchObject({ error: 'not_playing' });
  });
});

describe('Aux Console', () => {
  it('lets a 2-person team reach every role, hiding ~40% of supplemental blocks but never an essential one', async () => {
    const h = harness();
    const p = await h.startGame(['ENGINEER', 'HACKER']);
    const own = h.view(p.ENGINEER).blocks.find((b) => b.puzzleId === 'z3p1')!.blocks;
    expect(own).toHaveLength(6);
    expect(h.act(p.ENGINEER, 'aux:open', { role: 'HACKER' })).toMatchObject({ error: 'role_claimed' });
    expect(h.act(p.ENGINEER, 'aux:open', { role: 'OPERATOR' })).toEqual({ ok: true });
    const v = h.view(p.ENGINEER);
    expect(v.you).toMatchObject({ role: 'ENGINEER', console: 'OPERATOR', isAux: true, auxSwitchReadyAt: h.clock.now() + 20000 });
    const aux = v.blocks.find((b) => b.puzzleId === 'z3p1')!.blocks;
    expect(aux.every((b) => b.id.includes(':OPERATOR.'))).toBe(true);
    expect(aux.filter((b) => b.tier === 'essential')).toHaveLength(1);
    expect(aux.filter((b) => b.tier === 'supplemental')).toHaveLength(3);
    expect(h.view(p.ENGINEER).blocks.find((b) => b.puzzleId === 'z3p1')!.blocks.map((b) => b.id)).toEqual(aux.map((b) => b.id)); // stable selection

    expect(h.act(p.HACKER, 'aux:open', { role: 'OPERATOR' })).toMatchObject({ error: 'console_occupied' });
    expect(h.act(p.ENGINEER, 'aux:open', { role: 'SAFETY_OFFICER' })).toMatchObject({ error: 'cooldown' });
    h.run(20000, 1000);
    expect(h.act(p.ENGINEER, 'aux:open', { role: 'SAFETY_OFFICER' })).toEqual({ ok: true });
    h.mgr.patchSettings({ auxHiddenFraction: 0 });
    expect(h.view(p.ENGINEER).blocks[0].blocks).toHaveLength(6);
  });

  it('uses an unclaimed role ability from its Aux Console with the cooldown x1.5', async () => {
    const h = harness();
    const p = await h.startGame(['ENGINEER', 'HACKER']);
    expect(h.act(p.ENGINEER, 'ability:use', { ability: 'hold_the_line' })).toMatchObject({ error: 'wrong_console' });
    h.act(p.ENGINEER, 'aux:open', { role: 'OPERATOR' });
    expect(h.act(p.ENGINEER, 'ability:use', { ability: 'hold_the_line' })).toEqual({ ok: true });
    expect(h.last('ability:result', p.ENGINEER)).toMatchObject({ ok: true, usesLeft: 2, cooldownUntil: h.clock.now() + 180000 });
  });

  it('wins the final SCRAM with two players inside the extended window', async () => {
    const h = harness();
    const p = await h.startGame(['ENGINEER', 'HACKER']);
    for (const n of [0, 1, 2, 3]) h.solveZone(p.ENGINEER, n);
    const pairs: [string, Role][] = [[p.ENGINEER, 'OPERATOR'], [p.HACKER, 'SAFETY_OFFICER']];
    const insert = (key: string): void => {
      h.run(2250);
      expect(h.act(key, 'scram:insertKey', { key: h.view(key).inventory.find((i) => i.kind === 'key')!.text })).toEqual({ ok: true });
    };
    for (const [key, auxRole] of pairs) {
      insert(key);
      expect(h.act(key, 'aux:open', { role: auxRole })).toEqual({ ok: true });
      insert(key);
    }
    h.run(20000, 1000); // switch cooldown passes while both sit on their Aux Consoles
    for (const [key] of pairs) h.act(key, 'scram:turn');
    expect(h.view(p.ENGINEER).scram.windowEndsAt).toBe(h.clock.now() + 5000 + 2 * 4000);
    h.run(8000, 1000);
    for (const [key] of pairs) {
      expect(h.act(key, 'aux:open', { role: null })).toEqual({ ok: true });
      h.act(key, 'scram:turn');
    }
    expect(h.room().s.ending).toBe('WIN');
  });
});

describe('abilities', () => {
  it('Hold the Line freezes drift for 60 s with 3 uses and a 120 s cooldown', async () => {
    const h = harness();
    const p = await h.startGame();
    h.run(60000, 1000);
    const gauge = h.room().s.instability;
    expect(h.act(p.OPERATOR, 'ability:use', { ability: 'hold_the_line' })).toEqual({ ok: true });
    expect(h.last('clock:sync')).toMatchObject({ freezeUntil: h.clock.now() + 60000, driftPerMin: 0 });
    expect(h.sent.some((s) => s.event === 'system:notice' && s.to === null && s.payload.code === 'ability_used')).toBe(true);
    h.run(60000, 1000);
    expect(h.room().s.instability).toBe(gauge);
    h.run(30000, 1000);
    expect(h.room().s.instability).toBeGreaterThan(gauge);
    expect(h.act(p.OPERATOR, 'ability:use', { ability: 'hold_the_line' })).toMatchObject({ error: 'cooldown' });
    h.run(30000, 1000);
    expect(h.act(p.OPERATOR, 'ability:use', { ability: 'hold_the_line' })).toEqual({ ok: true });
    h.run(120000, 1000);
    expect(h.act(p.OPERATOR, 'ability:use', { ability: 'hold_the_line' })).toEqual({ ok: true });
    h.run(120000, 1000);
    expect(h.act(p.OPERATOR, 'ability:use', { ability: 'hold_the_line' })).toMatchObject({ error: 'no_uses' });
    expect(h.view(p.OPERATOR).abilities.find((a) => a.id === 'hold_the_line')).toMatchObject({ usesLeft: 0, usable: false });
  });

  it('Forecast reports the next scheduled event inside the horizon, otherwise quiet', async () => {
    const h = harness();
    const p = await h.startGame();
    h.act(p.SAFETY_OFFICER, 'ability:use', { ability: 'forecast' });
    expect(h.last('ability:result', p.SAFETY_OFFICER)).toMatchObject({ ok: true, usesLeft: 4, forecast: { quiet: true } });
    const next = { type: 'pipe_burst' as const, at: h.room().gt() + 180000 + 100000, telegraphMs: 2500, durationMs: 45000, points: 0, lockSeconds: 45, said: false, telegraphed: false };
    h.room().s.director!.next = next;
    h.run(180000, 1000);
    h.act(p.SAFETY_OFFICER, 'ability:use', { ability: 'forecast' });
    expect(h.last('ability:result', p.SAFETY_OFFICER).forecast).toEqual({ quiet: false, type: 'pipe_burst', etaMs: 100000 });
    next.at += 600000;
    h.run(180000, 1000);
    h.act(p.SAFETY_OFFICER, 'ability:use', { ability: 'forecast' });
    expect(h.last('ability:result', p.SAFETY_OFFICER).forecast).toEqual({ quiet: true });
  });

  it('Field Repair cancels an active effect, or relieves 4 when nothing is active', async () => {
    const h = harness();
    const p = await h.startGame();
    h.run(600000, 1000);
    const gauge = h.room().s.instability;
    h.act(p.ENGINEER, 'ability:use', { ability: 'field_repair' });
    expect(h.room().s.instability).toBeCloseTo(gauge - 4, 5);
    h.run(240000, 1000);
    effect(h, 'panic_mode');
    expect(wrong(h, p.HACKER, 'z3p1').penalty).toBe(3); // panic doubles the cost of a wrong answer
    const before = h.room().s.instability;
    h.act(p.ENGINEER, 'ability:use', { ability: 'field_repair' });
    expect(h.last('ability:result', p.ENGINEER)).toMatchObject({ ok: true, cancelled: 'panic_mode', usesLeft: 1 });
    expect(h.last('director:event')).toMatchObject({ id: 99, type: 'panic_mode', state: 'end', reason: 'repaired' });
    expect(h.room().s.director!.active).toBeNull();
    expect(h.room().s.instability).toBeCloseTo(before, 1);
  });

  it('Override breaks a lock, raises the alarm and costs 3; it refuses when nothing is locked', async () => {
    const h = harness();
    const p = await h.startGame();
    expect(h.act(p.HACKER, 'ability:use', { ability: 'override' })).toMatchObject({ error: 'nothing_locked' });
    expect(h.view(p.HACKER).abilities.find((a) => a.id === 'override')!.usesLeft).toBe(3);

    effect(h, 'locked_console', { targetRole: 'HACKER' });
    expect(h.view(p.HACKER)).toMatchObject({ consoleLocked: true, blocks: [] });
    expect(h.view(p.ENGINEER).consoleLocked).toBe(false);
    h.act(p.HACKER, 'puzzle:submit', { puzzleId: 'z3p1', answer: 'alpha, beta' });
    expect(h.last('puzzle:result', p.HACKER).error).toBe('console_locked');
    expect(h.room().fileFor(p.HACKER, 'z3p1normal', 'data.csv')).toBeNull();

    const gauge = h.room().s.instability;
    expect(h.act(p.HACKER, 'ability:use', { ability: 'override' })).toEqual({ ok: true });
    expect(h.last('alarm')).toMatchObject({ kind: 'override', by: 'playerd' });
    expect(h.room().s.instability).toBeCloseTo(gauge + 3, 5);
    expect(h.view(p.HACKER).consoleLocked).toBe(false);
    expect(h.room().fileFor(p.HACKER, 'z3p1normal', 'data.csv')).not.toBeNull();
  });

  it('a pipe burst floods only the OPERATOR blocks of the target puzzle', async () => {
    const h = harness();
    const p = await h.startGame();
    effect(h, 'pipe_burst', { targetPuzzleId: 'z3p1' });
    const op = h.view(p.OPERATOR).blocks;
    expect(op.find((b) => b.puzzleId === 'z3p1')).toMatchObject({ flooded: true, blocks: [{ id: 'flood:z3p1' }] });
    expect(op.find((b) => b.puzzleId === 'z3p2')!.blocks).toHaveLength(6);
    expect(h.view(p.ENGINEER).blocks.find((b) => b.puzzleId === 'z3p1')!.blocks).toHaveLength(6);
  });
});

describe('MOTHER hints', () => {
  it('delivers three tiers after the delay, with costs and a team cooldown', async () => {
    const h = harness();
    const p = await h.startGame();
    const gauge = h.room().s.instability;
    expect(h.act(p.ENGINEER, 'hint:request', { puzzleId: 'z3p1' })).toEqual({ ok: true });
    expect(h.room().s.instability).toBeCloseTo(gauge + 1, 5);
    expect(h.view(p.OPERATOR).hints).toMatchObject({ pending: [{ puzzleId: 'z3p1', readyAt: h.clock.now() + 8000 }], delivered: [] });
    expect(h.act(p.OPERATOR, 'hint:request', { puzzleId: 'z3p2' })).toMatchObject({ error: 'cooldown' });
    h.run(8000);
    expect(h.view(p.OPERATOR).hints.delivered).toEqual([{ puzzleId: 'z3p1', tier: 0, text: 'hint one', revealedBad: false }]);
    for (const [cost, text] of [[2.5, 'hint two'], [5, 'hint three']] as const) {
      h.run(90000, 1000);
      const before = h.room().s.instability;
      h.act(p.ENGINEER, 'hint:request', { puzzleId: 'z3p1' });
      expect(h.room().s.instability).toBeCloseTo(before + cost, 5);
      h.run(8000);
      expect(h.view(p.ENGINEER).hints.delivered.at(-1)!.text).toBe(text);
    }
    h.run(90000, 1000);
    expect(h.act(p.ENGINEER, 'hint:request', { puzzleId: 'z3p1' })).toMatchObject({ error: 'no_hints_left' });
  });

  it('serves the misleading hint when the Director armed it, flags it, and reveals it later', async () => {
    const h = harness();
    const p = await h.startGame();
    h.room().s.director!.badHintArmed = true;
    h.act(p.ENGINEER, 'hint:request', { puzzleId: 'z3p1' });
    h.run(8000);
    expect(h.view(p.ENGINEER).hints.delivered[0]).toMatchObject({ text: 'misleading hint', revealedBad: false });
    expect(h.room().s.director!.badHintArmed).toBe(false);
    h.run(160000, 1000);
    expect(h.last('murphy:say')).toMatchObject({ reveal: 'bad_advice', id: expect.stringMatching(/^reveal_bad_advice_\d+$/) });
    expect(h.view(p.ENGINEER).hints.delivered[0].revealedBad).toBe(true);
    h.mgr.teamOp('team-1', (r) => r.forceEnd());
    expect(h.mgr.blackbox(h.room()).hints).toEqual([expect.objectContaining({ puzzleId: 'z3p1', tier: 0, badAdvice: true })]);
  });
});
