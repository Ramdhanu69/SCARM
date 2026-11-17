import { afterEach, describe, expect, it, vi } from 'vitest';
import { standings, type BoardRow, type Standing } from '../src/screen/board';
import { createLeaderboard } from '../src/screen/leaderboard';

const team = (teamName: string, solved: number, lastSolveMs: number | null = solved ? solved * 1000 : null): BoardRow => ({
  teamName, phase: 'PLAYING', ending: null, solved, total: 16, lastSolveMs, instability: 15,
});
const board = (rows: BoardRow[]): Standing[] => standings(rows);
const many = (n: number): BoardRow[] => Array.from({ length: n }, (_, i) => team(`Team ${String(i + 1).padStart(2, '0')}`, Math.max(0, 15 - i), i + 1));

const still = { reducedMotion: () => true };
const rowOf = (root: HTMLElement, name: string): HTMLElement => [...root.querySelectorAll<HTMLElement>('.lb-row')].find((r) => r.querySelector('.lb-name')!.textContent === name)!;
const text = (row: HTMLElement, sel: string): string => row.querySelector(sel)!.textContent ?? '';
const slot = (row: HTMLElement): string => row.style.getPropertyValue('--slot');

afterEach(() => vi.useRealTimers());

describe('leaderboard rows', () => {
  it('shows rank, name, a bar and the percentage at the end of the row, in that order', () => {
    const lb = createLeaderboard(still);
    lb.update(board([team('Alpha', 6), team('Bravo', 12)]), { frozen: false });
    const first = rowOf(lb.root, 'Bravo');
    expect([...first.children].map((c) => c.className)).toEqual(['lb-rank', 'lb-move', 'lb-name', 'lb-bar', 'lb-pct']);
    expect(text(first, '.lb-rank')).toBe('1');
    expect(text(first, '.lb-pct')).toBe('75%');
    expect(first.querySelector<HTMLElement>('.lb-fill')!.style.transform).toBe('scaleX(0.7500)');
    expect(text(first, '.lb-name')).toBe('Bravo');
    const second = rowOf(lb.root, 'Alpha');
    expect(text(second, '.lb-rank')).toBe('2');
    expect(text(second, '.lb-pct')).toBe('38%');
    expect(second.getAttribute('aria-label')).toBe('Place 2: Alpha, 38 percent complete');
  });

  it('says so while no team has started, and when the standings are frozen', () => {
    const lb = createLeaderboard(still);
    lb.update([], { frozen: false });
    const empty = lb.root.querySelector<HTMLElement>('.lb-empty')!;
    const frozen = lb.root.querySelector<HTMLElement>('.wall-frozen')!;
    expect(empty.hidden).toBe(false);
    expect(frozen.hidden).toBe(true);
    lb.update(board([team('Alpha', 1)]), { frozen: true });
    expect(empty.hidden).toBe(true);
    expect(frozen.hidden).toBe(false);
  });

  it('keeps one element per team: an update moves it by its slot and never rebuilds or re-inserts it', () => {
    const lb = createLeaderboard(still);
    lb.update(board([team('Alpha', 6), team('Bravo', 4), team('Charlie', 2)]), { frozen: false });
    const box = lb.root.querySelector('.lb-rows')!;
    const before = [...box.querySelectorAll<HTMLElement>('.lb-row')];
    expect(before.map(slot)).toEqual(['0', '1', '2']);

    const changes: MutationRecord[] = [];
    const seen = new MutationObserver((list) => changes.push(...list));
    seen.observe(box, { childList: true });
    lb.update(board([team('Alpha', 6), team('Bravo', 4), team('Charlie', 9)]), { frozen: false });
    changes.push(...seen.takeRecords());
    seen.disconnect();

    const after = [...box.querySelectorAll<HTMLElement>('.lb-row')];
    expect(changes).toEqual([]);
    expect(after).toHaveLength(3);
    after.forEach((node, i) => expect(node).toBe(before[i]));
    expect(after.map((r) => text(r, '.lb-name'))).toEqual(['Alpha', 'Bravo', 'Charlie']);
    expect(after.map(slot)).toEqual(['1', '2', '0']);
    expect(after.map((r) => text(r, '.lb-rank'))).toEqual(['2', '3', '1']);
  });

  it('touches nothing when an update repeats the same standings', () => {
    const lb = createLeaderboard(still);
    const rows = many(50);
    lb.update(board(rows), { frozen: false });
    const box = lb.root.querySelector('.lb-rows')!;
    const changes: MutationRecord[] = [];
    const seen = new MutationObserver((list) => changes.push(...list));
    seen.observe(box, { childList: true, subtree: true, characterData: true });
    lb.update(board(rows), { frozen: false });
    changes.push(...seen.takeRecords());
    seen.disconnect();
    expect(changes.filter((c) => c.type === 'childList' && (c.target as HTMLElement).classList?.contains('lb-rows'))).toEqual([]);
    expect(box.querySelectorAll('.lb-row')).toHaveLength(50);
  });

  it('drops the row of a team that leaves the board and keeps the others', () => {
    const lb = createLeaderboard(still);
    lb.update(board([team('Alpha', 6), team('Bravo', 4), team('Charlie', 2)]), { frozen: false });
    const charlie = rowOf(lb.root, 'Charlie');
    lb.update(board([team('Alpha', 6), team('Charlie', 2)]), { frozen: false });
    expect(lb.root.querySelectorAll('.lb-row')).toHaveLength(2);
    expect(rowOf(lb.root, 'Charlie')).toBe(charlie);
    expect(slot(charlie)).toBe('1');
    expect(charlie.dataset.move).toBeUndefined();
  });

  it('colours a row by how the game ended', () => {
    const lb = createLeaderboard(still);
    lb.update(board([{ ...team('Winner', 16), phase: 'ENDED', ending: 'WIN' }, team('Running', 3)]), { frozen: false });
    expect(rowOf(lb.root, 'Winner').dataset.ending).toBe('WIN');
    expect(rowOf(lb.root, 'Running').dataset.ending).toBe('');
  });
});

describe('overtakes', () => {
  it('gives the overtaking row a glow and an up marker, and the displaced rows a down marker', () => {
    const lb = createLeaderboard(still);
    lb.update(board([team('Alpha', 6), team('Bravo', 4), team('Charlie', 2)]), { frozen: false });
    for (const name of ['Alpha', 'Bravo', 'Charlie']) expect(rowOf(lb.root, name).dataset.move).toBeUndefined();

    lb.update(board([team('Alpha', 6), team('Bravo', 4), team('Charlie', 5)]), { frozen: false });
    expect(rowOf(lb.root, 'Charlie').dataset).toMatchObject({ move: 'up', glow: 'a' });
    expect(rowOf(lb.root, 'Bravo').dataset.move).toBe('down');
    expect(rowOf(lb.root, 'Bravo').dataset.glow).toBeUndefined();
    expect(rowOf(lb.root, 'Alpha').dataset.move).toBeUndefined();
  });

  it('restarts the glow when the same team overtakes again, and clears the markers after a few seconds', () => {
    vi.useFakeTimers();
    const lb = createLeaderboard(still);
    lb.update(board([team('Alpha', 6), team('Bravo', 4), team('Charlie', 2)]), { frozen: false });
    lb.update(board([team('Alpha', 6), team('Bravo', 4), team('Charlie', 5)]), { frozen: false });
    vi.advanceTimersByTime(2000);
    lb.update(board([team('Alpha', 6), team('Bravo', 4), team('Charlie', 9)]), { frozen: false });
    const charlie = rowOf(lb.root, 'Charlie');
    expect(charlie.dataset).toMatchObject({ move: 'up', glow: 'b' });
    vi.advanceTimersByTime(3900);
    expect(charlie.dataset.move).toBe('up');
    vi.advanceTimersByTime(200);
    expect(charlie.dataset.move).toBeUndefined();
    expect(charlie.dataset.glow).toBeUndefined();
    expect(rowOf(lb.root, 'Alpha').dataset.move).toBeUndefined();
  });

  it('moves rows without markers on a quiet update: the first board after a reconnect', () => {
    const lb = createLeaderboard(still);
    lb.update(board([team('Alpha', 6), team('Bravo', 4)]), { frozen: false });
    const alpha = rowOf(lb.root, 'Alpha');
    lb.update(board([team('Alpha', 6), team('Bravo', 9)]), { frozen: false, quiet: true });
    expect(rowOf(lb.root, 'Alpha')).toBe(alpha);
    expect(slot(alpha)).toBe('1');
    expect(alpha.dataset.move).toBeUndefined();
    expect(rowOf(lb.root, 'Bravo').dataset.move).toBeUndefined();
    expect(text(rowOf(lb.root, 'Bravo'), '.lb-pct')).toBe('56%');
  });
});

describe('percentage', () => {
  it('counts smoothly to the new value while the bar is given its target at once', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setTimeout', 'clearTimeout'] });
    const lb = createLeaderboard({ reducedMotion: () => false });
    lb.update(board([team('Alpha', 4)]), { frozen: false });
    const alpha = rowOf(lb.root, 'Alpha');
    expect(text(alpha, '.lb-pct')).toBe('25%'); // a new row is not counted up from zero

    lb.update(board([team('Alpha', 12)]), { frozen: false });
    expect(alpha.querySelector<HTMLElement>('.lb-fill')!.style.transform).toBe('scaleX(0.7500)');
    expect(text(alpha, '.lb-pct')).toBe('25%');
    const seen = new Set<number>();
    for (let t = 0; t < 900; t += 16) {
      vi.advanceTimersByTime(16);
      seen.add(Number(text(alpha, '.lb-pct').replace('%', '')));
    }
    const values = [...seen];
    expect(values.length).toBeGreaterThan(20);
    expect(values).toEqual([...values].sort((a, b) => a - b));
    expect(values.every((v) => v >= 25 && v <= 75)).toBe(true);
    expect(text(alpha, '.lb-pct')).toBe('75%');
  });

  it('retargets a count that is still running instead of starting over', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setTimeout', 'clearTimeout'] });
    const lb = createLeaderboard({ reducedMotion: () => false });
    lb.update(board([team('Alpha', 0)]), { frozen: false });
    const alpha = rowOf(lb.root, 'Alpha');
    lb.update(board([team('Alpha', 8)]), { frozen: false });
    vi.advanceTimersByTime(400);
    const midway = Number(text(alpha, '.lb-pct').replace('%', ''));
    expect(midway).toBeGreaterThan(5);
    expect(midway).toBeLessThan(45);
    lb.update(board([team('Alpha', 16)]), { frozen: false });
    vi.advanceTimersByTime(16);
    expect(Number(text(alpha, '.lb-pct').replace('%', ''))).toBeGreaterThanOrEqual(midway);
    vi.advanceTimersByTime(1000);
    expect(text(alpha, '.lb-pct')).toBe('100%');
  });

  it('jumps straight to the value with reduced motion', () => {
    const lb = createLeaderboard(still);
    lb.update(board([team('Alpha', 4)]), { frozen: false });
    lb.update(board([team('Alpha', 12)]), { frozen: false });
    expect(text(rowOf(lb.root, 'Alpha'), '.lb-pct')).toBe('75%');
  });
});

describe('many teams', () => {
  it('draws the top ten large and the rest in a smaller list, one page at a time', () => {
    const lb = createLeaderboard(still);
    lb.update(board(many(50)), { frozen: false });
    const box = lb.root.querySelector<HTMLElement>('.lb-rows')!;
    const rows = [...box.querySelectorAll<HTMLElement>('.lb-row')];
    expect(rows).toHaveLength(50);
    expect(box.dataset.rest).toBe('true');
    expect(box.style.getPropertyValue('--top-n')).toBe('10');
    expect(rows.filter((r) => r.dataset.tier === 'top').map((r) => text(r, '.lb-rank'))).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
    const shown = (): string[] => rows.filter((r) => r.dataset.tier === 'rest' && r.dataset.off === 'false').map((r) => text(r, '.lb-rank'));
    expect(shown()).toEqual(['11', '12', '13', '14', '15', '16', '17', '18', '19', '20']);
    expect(rows.filter((r) => r.dataset.tier === 'top').every((r) => r.dataset.off === 'false')).toBe(true);
    const eleventh = rowOf(lb.root, 'Team 11');
    const sixteenth = rowOf(lb.root, 'Team 16');
    expect([eleventh.style.getPropertyValue('--col'), eleventh.style.getPropertyValue('--row')]).toEqual(['0', '0']);
    expect([sixteenth.style.getPropertyValue('--col'), sixteenth.style.getPropertyValue('--row')]).toEqual(['1', '0']);
    expect(text(lb.root, '.lb-page')).toBe('Places 11 to 20 of 50');

    lb.turnPage();
    expect(shown()).toEqual(['21', '22', '23', '24', '25', '26', '27', '28', '29', '30']);
    expect(text(lb.root, '.lb-page')).toBe('Places 21 to 30 of 50');
    lb.turnPage();
    lb.turnPage();
    expect(text(lb.root, '.lb-page')).toBe('Places 41 to 50 of 50');
    lb.turnPage();
    expect(shown()).toEqual(['11', '12', '13', '14', '15', '16', '17', '18', '19', '20']);
  });

  it('uses the whole box for ten teams or fewer, with no second list', () => {
    const lb = createLeaderboard(still);
    lb.update(board(many(4)), { frozen: false });
    const box = lb.root.querySelector<HTMLElement>('.lb-rows')!;
    expect(box.dataset.rest).toBe('false');
    expect(box.style.getPropertyValue('--top-n')).toBe('4');
    expect(text(lb.root, '.lb-page')).toBe('');
    lb.turnPage();
    expect([...box.querySelectorAll<HTMLElement>('.lb-row')].every((r) => r.dataset.off === 'false')).toBe(true);
  });

  it('moves a row between the large places and the smaller list without replacing it', () => {
    const lb = createLeaderboard(still);
    const rows = many(12);
    lb.update(board(rows), { frozen: false });
    const twelfth = rowOf(lb.root, 'Team 12');
    expect(twelfth.dataset.tier).toBe('rest');
    lb.update(board(rows.map((r) => (r.teamName === 'Team 12' ? { ...r, solved: 16 } : r))), { frozen: false });
    expect(rowOf(lb.root, 'Team 12')).toBe(twelfth);
    expect(twelfth.dataset).toMatchObject({ tier: 'top', rank: '1', move: 'up' });
    expect(slot(twelfth)).toBe('0');
    expect(rowOf(lb.root, 'Team 10').dataset).toMatchObject({ tier: 'rest', move: 'down' });
  });

  it('returns to the first page when the last one empties', () => {
    const lb = createLeaderboard(still);
    lb.update(board(many(25)), { frozen: false });
    lb.turnPage();
    expect(text(lb.root, '.lb-page')).toBe('Places 21 to 25 of 25');
    lb.update(board(many(18)), { frozen: false });
    expect(text(lb.root, '.lb-page')).toBe('');
    expect(rowOf(lb.root, 'Team 15').dataset.off).toBe('false');
  });
});
