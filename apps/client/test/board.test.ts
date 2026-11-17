import { afterEach, describe, expect, it, vi } from 'vitest';
import { batch, boardRows, completion, hasStarted, movers, pageCount, place, standings, tileLayout, tileTime, type BoardRow } from '../src/screen/board';

const row = (teamName: string, over: Partial<BoardRow> = {}): BoardRow => ({
  teamName, phase: 'PLAYING', ending: null, solved: 0, total: 16, lastSolveMs: null, instability: 15, ...over,
});
const names = (rows: BoardRow[]): string[] => standings(rows).map((s) => s.teamName);

describe('team tile time', () => {
  it('shows "Waiting" for teams that have not started, whatever the clock says', () => {
    expect(tileTime('lobby', 14400000, 0)).toBe('Waiting');
    expect(tileTime('countdown', 14400000, 5000)).toBe('Waiting');
  });

  it("counts a running team's own time down between snapshots", () => {
    expect(tileTime('playing', 3725000, 0)).toBe('1:02:05 left');
    expect(tileTime('playing', 3725000, 2000)).toBe('1:02:03 left');
    expect(tileTime('critical', 61000, 1000)).toBe('0:01:00 left');
    expect(tileTime('playing', 500, 9000)).toBe('0:00:00 left');
  });

  it('holds the time of a paused or finished team where the server left it', () => {
    expect(tileTime('paused', 3725000, 8000)).toBe('1:02:05 left');
    expect(tileTime('won', 1260000, 8000)).toBe('0:21:00 left');
    expect(tileTime('meltdown', 0, 8000)).toBe('0:00:00 left');
    expect(tileTime('aborted', 90000, 8000)).toBe('0:01:30 left');
  });

  it('lays the tiles of one side out in one, two or three columns, with room for 25 teams a side', () => {
    expect(tileLayout(0)).toEqual({ cols: 1, rows: 6 });
    expect(tileLayout(3)).toEqual({ cols: 1, rows: 6 });
    expect(tileLayout(9)).toEqual({ cols: 1, rows: 9 });
    expect(tileLayout(10)).toEqual({ cols: 2, rows: 6 });
    expect(tileLayout(25)).toEqual({ cols: 2, rows: 13 });
    expect(tileLayout(40)).toEqual({ cols: 3, rows: 14 });
  });
});

describe('who is ranked', () => {
  it('counts a team as started only once its game is running or over', () => {
    expect(['LOBBY', 'COUNTDOWN', 'PLAYING', 'ENDED'].map(hasStarted)).toEqual([false, false, true, true]);
    expect(hasStarted(undefined)).toBe(false);
  });

  it('leaves lobby and countdown teams off the board', () => {
    const list = standings([row('Lobby', { phase: 'LOBBY' }), row('Counting', { phase: 'COUNTDOWN' }), row('Playing'), row('Done', { phase: 'ENDED', ending: 'MELTDOWN_TIMER' })]);
    expect(list.map((s) => s.teamName)).toEqual(['Done', 'Playing']);
  });
});

describe('completion', () => {
  it('is solved over total, as a percentage: 16 is three puzzles and a meta in each of four zones', () => {
    expect(completion(0, 16)).toBe(0);
    expect(completion(1, 16)).toBe(6.25);
    expect(completion(4, 16)).toBe(25);
    expect(completion(16, 16)).toBe(100);
    expect(completion(3, 12)).toBe(25);
  });

  it('stays inside 0 to 100 and is 0 for a team without a pack', () => {
    expect(completion(5, 0)).toBe(0);
    expect(completion(20, 16)).toBe(100);
    expect(completion(-1, 16)).toBe(0);
  });
});

describe('wall order', () => {
  it('sorts by completion, highest first', () => {
    expect(names([row('A', { solved: 2, lastSolveMs: 100 }), row('B', { solved: 9, lastSolveMs: 900 }), row('C', { solved: 5, lastSolveMs: 500 })])).toEqual(['B', 'C', 'A']);
  });

  it('compares percentages, not counts, when the totals differ', () => {
    expect(names([row('Half of 16', { solved: 8, lastSolveMs: 100 }), row('Most of 12', { solved: 7, total: 12, lastSolveMs: 900 })])).toEqual(['Most of 12', 'Half of 16']);
  });

  it('breaks a tie by who got there first, before instability', () => {
    const tie = [row('Late calm', { solved: 4, lastSolveMs: 9000, instability: 10 }), row('Early shaky', { solved: 4, lastSolveMs: 3000, instability: 80 })];
    expect(names(tie)).toEqual(['Early shaky', 'Late calm']);
  });

  it('then by the lower instability, then by name', () => {
    const tie = [row('Zulu', { instability: 20 }), row('Bravo', { instability: 30 }), row('Alpha', { instability: 30 }), row('Yankee', { instability: 20 })];
    expect(names(tie)).toEqual(['Yankee', 'Zulu', 'Alpha', 'Bravo']);
  });

  it('puts a team with a solve ahead of one with the same percentage and none', () => {
    expect(names([row('None', { total: 0 }), row('Zero', { solved: 0 }), row('NoPack', { solved: 3, total: 0, lastSolveMs: 50 })])).toEqual(['NoPack', 'None', 'Zero']);
  });

  it('never flickers: the same progress gives the same order whatever order the rows arrive in', () => {
    const rows = Array.from({ length: 50 }, (_, i) => row(`Team ${String(i).padStart(2, '0')}`, { solved: i % 5, lastSolveMs: i % 5 ? 1000 * (i % 7) : null, instability: 15 + (i % 3) }));
    const want = names(rows);
    expect(new Set(want).size).toBe(50);
    for (let n = 0; n < 20; n++) {
      const shuffled = [...rows].sort(() => Math.random() - 0.5);
      expect(names(shuffled)).toEqual(want);
    }
  });

  it('carries what a row shows and nothing else', () => {
    expect(standings([row('A', { solved: 6, lastSolveMs: 1, ending: 'WIN', phase: 'ENDED' })])).toEqual([{ teamName: 'A', ending: 'WIN', solved: 6, total: 16, pct: 37.5 }]);
  });
});

describe('reading the leaderboard event', () => {
  it('takes the fields the board needs and zeroes anything malformed', () => {
    const rows = boardRows({
      frozen: false,
      rows: [
        { rank: 1, teamName: 'Team 07', phase: 'PLAYING', ending: null, solved: 5, total: 16, lastSolveMs: 4380000, instability: 31, timeRemainingMs: 9 },
        { teamName: 'Odd', phase: 7, ending: 3, solved: 'many', total: null, lastSolveMs: 'soon', instability: NaN },
        { teamName: '' },
        null,
        'row',
      ],
    });
    expect(rows).toEqual([
      { teamName: 'Team 07', phase: 'PLAYING', ending: null, solved: 5, total: 16, lastSolveMs: 4380000, instability: 31 },
      { teamName: 'Odd', phase: '', ending: null, solved: 0, total: 0, lastSolveMs: null, instability: 0 },
    ]);
  });

  it('refuses a payload without rows', () => {
    expect(boardRows(null)).toBeNull();
    expect(boardRows({ rows: 'none' })).toBeNull();
  });

  it('a board frozen by an older server (no phase) shows nobody rather than guessing', () => {
    expect(standings(boardRows({ rows: [{ teamName: 'Old', solved: 3 }] })!)).toEqual([]);
  });
});

describe('overtakes', () => {
  it('marks the team that went up and every team it passed', () => {
    expect([...movers(['A', 'B', 'C', 'D'], ['A', 'D', 'B', 'C'])]).toEqual([['D', 'up'], ['B', 'down'], ['C', 'down']]);
  });

  it('marks nobody when the order is unchanged', () => {
    expect(movers(['A', 'B', 'C'], ['A', 'B', 'C']).size).toBe(0);
    expect(movers([], ['A', 'B']).size).toBe(0);
  });

  it('does not count a team that joins or leaves the board as an overtake', () => {
    expect(movers(['A', 'B', 'C'], ['New', 'A', 'B', 'C']).size).toBe(0);
    expect(movers(['A', 'B', 'C'], ['A', 'C']).size).toBe(0);
    expect([...movers(['A', 'B', 'C'], ['New', 'B', 'A', 'C'])]).toEqual([['B', 'up'], ['A', 'down']]);
  });
});

describe('places', () => {
  it('draws the first ten large and the rest in pages of ten, filled column by column', () => {
    expect(place(0)).toEqual({ tier: 'top', slot: 0 });
    expect(place(9)).toEqual({ tier: 'top', slot: 9 });
    expect(place(10)).toEqual({ tier: 'rest', page: 0, col: 0, row: 0 });
    expect(place(14)).toEqual({ tier: 'rest', page: 0, col: 0, row: 4 });
    expect(place(15)).toEqual({ tier: 'rest', page: 0, col: 1, row: 0 });
    expect(place(19)).toEqual({ tier: 'rest', page: 0, col: 1, row: 4 });
    expect(place(20)).toEqual({ tier: 'rest', page: 1, col: 0, row: 0 });
    expect(place(49)).toEqual({ tier: 'rest', page: 3, col: 1, row: 4 });
  });

  it('needs no page for ten teams, one for 20 and four for 50', () => {
    expect([0, 10, 11, 20, 21, 50].map(pageCount)).toEqual([0, 0, 1, 1, 2, 4]);
  });
});

describe('batching', () => {
  afterEach(() => vi.useRealTimers());

  it('turns several updates that arrive close together into one, with the latest value', () => {
    vi.useFakeTimers();
    const seen: number[] = [];
    const push = batch<number>((v) => seen.push(v), 300);
    push(1);
    vi.advanceTimersByTime(100);
    push(2);
    push(3);
    expect(seen).toEqual([]);
    vi.advanceTimersByTime(200);
    expect(seen).toEqual([3]);
    vi.advanceTimersByTime(1000);
    expect(seen).toEqual([3]);
  });

  it('starts a new window for the next update', () => {
    vi.useFakeTimers();
    const seen: string[] = [];
    const push = batch<string>((v) => seen.push(v), 300);
    push('a');
    vi.advanceTimersByTime(300);
    push('b');
    vi.advanceTimersByTime(299);
    expect(seen).toEqual(['a']);
    vi.advanceTimersByTime(1);
    expect(seen).toEqual(['a', 'b']);
  });
});
