import { describe, expect, it } from 'vitest';
import type { PlayerView } from '@scram/shared';
import { clearBorrowed, ConsoleStore, consoleStoreKey } from '../src/console/store';
import { statusText, teamStatus } from '../src/console/team';

function box(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

describe('ConsoleStore', () => {
  it('saves every change at once and reads it back after a reload', () => {
    const b = box();
    const first = new ConsoleStore('k', b);
    first.set('notes', 'J6 to J27 = 4');
    first.scope('block:z1:rods').set('marks', { 3: 1 });
    const again = new ConsoleStore('k', b);
    expect(again.get('notes')).toBe('J6 to J27 = 4');
    expect(again.scope('block:z1:rods').get('marks')).toEqual({ 3: 1 });
    expect(again.get('block:z1:rods:marks')).toEqual({ 3: 1 });
  });

  it('removes a key when set to undefined', () => {
    const b = box();
    const s = new ConsoleStore('k', b);
    s.set('notes', 'x');
    s.set('notes', undefined);
    expect(s.get('notes')).toBeUndefined();
    expect(b.data.get('k')).toBe('{}');
  });

  it('keeps consoles and teams apart by key', () => {
    const b = box();
    new ConsoleStore(consoleStoreKey('team-01', 'ENGINEER'), b).set('notes', 'mine');
    expect(new ConsoleStore(consoleStoreKey('team-01', 'HACKER'), b).get('notes')).toBeUndefined();
    expect(new ConsoleStore(consoleStoreKey('team-02', 'ENGINEER'), b).get('notes')).toBeUndefined();
    expect(consoleStoreKey('team-01', 'ENGINEER')).toBe('scram.console.team-01.ENGINEER');
  });

  it('tracks checklist ticks per puzzle', () => {
    const b = box();
    const s = new ConsoleStore('k', b);
    expect([...s.ticks('p1')]).toEqual([]);
    s.setTick('p1', 2, true);
    expect([...s.setTick('p1', 0, true)]).toEqual([2, 0]);
    expect(s.get('ticks:p1')).toEqual([0, 2]);
    expect([...new ConsoleStore('k', b).ticks('p1')].sort()).toEqual([0, 2]);
    expect([...s.ticks('p2')]).toEqual([]);
    s.setTick('p1', 0, false);
    s.setTick('p1', 2, false);
    expect(s.get('ticks:p1')).toBeUndefined();
  });

  it('starts empty on corrupt or foreign data and ignores junk ticks', () => {
    expect(new ConsoleStore('k', box({ k: '{not json' })).get('notes')).toBeUndefined();
    expect(new ConsoleStore('k', box({ k: '[1,2]' })).get('0')).toBeUndefined();
    expect(new ConsoleStore('k', box({ k: 'null' })).get('notes')).toBeUndefined();
    expect([...new ConsoleStore('k', box({ k: '{"ticks:p":[1,"x",-2,1.5,3]}' })).ticks('p')]).toEqual([1, 3]);
    expect([...new ConsoleStore('k', box({ k: '{"ticks:p":"all"}' })).ticks('p')]).toEqual([]);
  });

  it('works from memory when storage is missing or full', () => {
    const none = new ConsoleStore('k', null);
    none.set('notes', 'still here');
    expect(none.get('notes')).toBe('still here');
    const full = new ConsoleStore('k', {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    });
    expect(() => full.set('notes', 'x')).not.toThrow();
    expect(full.get('notes')).toBe('x');
  });
});

describe('clearBorrowed', () => {
  it("forgets the notes kept on every console but the player's own, in this team only", () => {
    const b = box();
    for (const role of ['ENGINEER', 'OPERATOR', 'HACKER']) new ConsoleStore(consoleStoreKey('team-01', role), b).set('notes', role);
    new ConsoleStore(consoleStoreKey('team-02', 'HACKER'), b).set('notes', 'other team');
    clearBorrowed('team-01', 'ENGINEER', b);
    expect(new ConsoleStore(consoleStoreKey('team-01', 'ENGINEER'), b).get('notes')).toBe('ENGINEER');
    expect(new ConsoleStore(consoleStoreKey('team-01', 'OPERATOR'), b).get('notes')).toBeUndefined();
    expect(new ConsoleStore(consoleStoreKey('team-01', 'HACKER'), b).get('notes')).toBeUndefined();
    expect(new ConsoleStore(consoleStoreKey('team-02', 'HACKER'), b).get('notes')).toBe('other team');
  });

  it('clears every console for a player with no role, and copes with missing or blocked storage', () => {
    const b = box();
    new ConsoleStore(consoleStoreKey('team-01', 'ENGINEER'), b).set('notes', 'x');
    clearBorrowed('team-01', null, b);
    expect(b.data.size).toBe(0);
    expect(() => clearBorrowed('team-01', 'ENGINEER', null)).not.toThrow();
    const blocked = {
      removeItem: () => {
        throw new Error('SecurityError');
      },
    };
    expect(() => clearBorrowed('team-01', 'ENGINEER', blocked)).not.toThrow();
  });
});

type Member = PlayerView['members'][number];
const member = (username: string, role: Member['role'], online = true): Member => ({ username, role, console: role, online, ready: true });
const you = { username: 'asha', role: 'ENGINEER' as const, console: 'ENGINEER' as const, isAux: false, auxSwitchReadyAt: 0 };

describe('teamStatus', () => {
  const members = [member('asha', 'ENGINEER'), member('ben', 'OPERATOR'), member('chi', 'HACKER', false)];

  it('lists the four roles in a fixed order with who plays them', () => {
    const rows = teamStatus({ you, members }, new Map());
    expect(rows.map((r) => [r.role, r.username])).toEqual([
      ['ENGINEER', 'asha'],
      ['OPERATOR', 'ben'],
      ['SAFETY_OFFICER', null],
      ['HACKER', 'chi'],
    ]);
  });

  it('reads "console open" from the presence animation, only inside a console room', () => {
    const at = (anim: string, area: string) => teamStatus({ you, members }, new Map([['ben', { anim, area }]]))[1]!;
    expect(at('interact', 'control_room').atConsole).toBe(true);
    expect(at('idle', 'control_room').atConsole).toBe(false);
    expect(at('run', 'shaft').atConsole).toBe(false);
    // The SCRAM panel also sets `interact`, but it is not a puzzle console.
    expect(at('interact', 'scram_chamber').atConsole).toBe(false);
  });

  it('does not guess when there is no presence, or the player is offline', () => {
    const rows = teamStatus({ you, members }, new Map([['chi', { anim: 'interact', area: 'server_room' }]]));
    expect(rows[1]!.atConsole).toBeNull();
    expect(rows[3]).toMatchObject({ online: false, atConsole: null });
    expect(rows[2]).toMatchObject({ username: null, online: false, atConsole: null });
  });

  it('marks the local player', () => {
    expect(teamStatus({ you, members }, new Map())[0]).toMatchObject({ you: true, atConsole: true });
  });

  it('shows who covers an unclaimed role as an Aux console, and that their own console is left', () => {
    const away = [member('asha', 'ENGINEER'), { ...member('ben', 'OPERATOR'), console: 'SAFETY_OFFICER' as const }];
    const seen = teamStatus({ you, members: away }, new Map([['ben', { anim: 'interact', area: 'safety_office' }]]));
    expect(seen[1]).toMatchObject({ username: 'ben', atConsole: false });
    expect(seen[2]).toMatchObject({ username: null, aux: 'ben', you: false, online: true });
    expect(seen.map(statusText)).toEqual(['You, at this console', 'Online, away from the console', 'Covering it as an Aux console', 'Nobody. Open it as an Aux console.']);

    const mine = teamStatus({ you: { ...you, console: 'HACKER', isAux: true }, members: [member('asha', 'ENGINEER')] }, new Map());
    expect(mine.map(statusText)).toEqual(['You, away at an Aux console', 'Nobody. Open it as an Aux console.', 'Nobody. Open it as an Aux console.', 'You, at this console (Aux)']);
  });

  it('says each state in words', () => {
    const rows = teamStatus({ you, members }, new Map([['ben', { anim: 'interact', area: 'control_room' }]]));
    expect(rows.map(statusText)).toEqual(['You, at this console', 'Online, console open', 'Nobody. Open it as an Aux console.', 'Offline']);
    expect(statusText({ role: 'OPERATOR', username: 'ben', you: false, online: true, atConsole: false })).toBe('Online, away from the console');
    expect(statusText({ role: 'OPERATOR', username: 'ben', you: false, online: true, atConsole: null })).toBe('Online');
  });
});
