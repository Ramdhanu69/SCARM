import { describe, expect, it } from 'vitest';
import { compareCells, memoryState, nextSort, tableView, viewRows } from '../src/console/table';

const ROWS: unknown[][] = [
  ['R20', 'A5', 'A', 350, 'WITHDRAWN'],
  ['R117', 'G4', 'B', 90, 'INSERTED'],
  ['R3', 'C2', 'C', 1200, 'WITHDRAWN'],
  ['R45', 'B1', 'B', 90, 'WITHDRAWN'],
  ['R8', 'D7', 'A', 410, 'INSERTED'],
];
const COLS = ['Rod', 'Channel', 'Bank', 'Worth (pcm)', 'State'];

describe('compareCells', () => {
  it('orders numbers by value, including numeric strings and hex', () => {
    expect(compareCells(90, 350)).toBeLessThan(0);
    expect(compareCells('1200', 350)).toBeGreaterThan(0);
    expect(compareCells('0x4D', '0x0A')).toBeGreaterThan(0);
    expect(compareCells(5, 5)).toBe(0);
  });

  it('orders ids by their number, not character by character', () => {
    expect(compareCells('R3', 'R20')).toBeLessThan(0);
    expect(compareCells('R117', 'R20')).toBeGreaterThan(0);
    expect(compareCells('alpha', 'Beta')).toBeLessThan(0);
  });

  it('puts numbers before text and survives empty cells', () => {
    expect(compareCells(7, 'x')).toBeLessThan(0);
    expect(compareCells('x', 7)).toBeGreaterThan(0);
    expect(compareCells(null, undefined)).toBe(0);
  });
});

describe('viewRows', () => {
  it('keeps the original order when nothing is asked', () => {
    expect(viewRows(ROWS)).toEqual([0, 1, 2, 3, 4]);
  });

  it('sorts by one column in either direction', () => {
    expect(viewRows(ROWS, '', [0, 'asc'])).toEqual([2, 4, 0, 3, 1]);
    expect(viewRows(ROWS, '', [0, 'desc'])).toEqual([1, 3, 0, 4, 2]);
    expect(viewRows(ROWS, '', [3, 'desc'])).toEqual([2, 4, 0, 1, 3]);
  });

  it('keeps equal rows in their original order', () => {
    expect(viewRows(ROWS, '', [3, 'asc']).slice(0, 2)).toEqual([1, 3]);
    expect(viewRows(ROWS, '', [2, 'asc'])).toEqual([0, 4, 1, 3, 2]);
  });

  it('searches every cell, ignoring case, and needs every word', () => {
    expect(viewRows(ROWS, 'withdrawn')).toEqual([0, 2, 3]);
    expect(viewRows(ROWS, 'WITHDRAWN b')).toEqual([3]);
    expect(viewRows(ROWS, '  ')).toEqual([0, 1, 2, 3, 4]);
    expect(viewRows(ROWS, 'nothing like this')).toEqual([]);
  });

  it('searches and sorts together, and tolerates ragged rows', () => {
    expect(viewRows(ROWS, 'withdrawn', [3, 'asc'])).toEqual([3, 0, 2]);
    expect(viewRows([['a'], [], ['b', 2]], 'b', [1, 'asc'])).toEqual([2]);
  });
});

describe('nextSort', () => {
  it('cycles ascending, descending, off', () => {
    expect(nextSort(null, 2)).toEqual([2, 'asc']);
    expect(nextSort([2, 'asc'], 2)).toEqual([2, 'desc']);
    expect(nextSort([2, 'desc'], 2)).toBeNull();
    expect(nextSort([2, 'desc'], 0)).toEqual([0, 'asc']);
  });
});

describe('tableView', () => {
  const firstCells = (node: HTMLElement): string[] => [...node.querySelectorAll('tbody tr')].map((tr) => tr.children[1]?.textContent ?? '');

  it('sorts when a header is clicked and says so to assistive tech', () => {
    const node = tableView(COLS, ROWS);
    const worth = node.querySelectorAll<HTMLButtonElement>('.tbl-sort')[3]!;
    worth.click();
    expect(firstCells(node)).toEqual(['R117', 'R45', 'R20', 'R8', 'R3']);
    expect(worth.closest('th')!.getAttribute('aria-sort')).toBe('ascending');
    worth.click();
    expect(firstCells(node)[0]).toBe('R3');
    worth.click();
    expect(firstCells(node)).toEqual(['R20', 'R117', 'R3', 'R45', 'R8']);
    expect(worth.closest('th')!.getAttribute('aria-sort')).toBe('none');
  });

  it('filters as the player types and reports how many rows are left', () => {
    const node = tableView(COLS, ROWS);
    const search = node.querySelector<HTMLInputElement>('.tbl-search')!;
    search.value = 'inserted';
    search.dispatchEvent(new Event('input'));
    expect(firstCells(node)).toEqual(['R117', 'R8']);
    expect(node.querySelector('.tbl-count')!.textContent).toBe('2 of 5 rows');
    search.value = 'zzz';
    search.dispatchEvent(new Event('input'));
    expect(node.querySelector('.tbl-empty')!.textContent).toContain('No row matches');
  });

  it('leaves the search box out of short tables', () => {
    expect(tableView(COLS, ROWS.slice(0, 2)).querySelector('.tbl-search')).toBeNull();
  });

  it('cycles a row through the marks and keeps them in the state', () => {
    const state = memoryState();
    const node = tableView(COLS, ROWS, state);
    const row = node.querySelectorAll<HTMLElement>('tbody tr')[2]!;
    row.click();
    expect(row.dataset.mark).toBe('1');
    expect(row.querySelector('.tbl-mark')!.textContent).toBe('1');
    row.querySelector<HTMLButtonElement>('.tbl-mark')!.click();
    expect(row.dataset.mark).toBe('2');
    expect(state.get('marks')).toEqual({ 2: 2 });
    row.click();
    row.click();
    expect(row.dataset.mark).toBeUndefined();
    expect(state.get('marks')).toBeUndefined();
  });

  it('restores marks, sort and search from the state, by original row', () => {
    const state = memoryState();
    state.set('marks', { 2: 3 });
    state.set('sort', [0, 'asc']);
    state.set('q', 'withdrawn');
    const node = tableView(COLS, ROWS, state);
    expect(firstCells(node)).toEqual(['R3', 'R20', 'R45']);
    expect(node.querySelector<HTMLElement>('tbody tr')!.dataset.mark).toBe('3');
    expect(node.querySelector<HTMLInputElement>('.tbl-search')!.value).toBe('withdrawn');
  });

  it('keeps two tables apart inside one state with a prefix', () => {
    const state = memoryState();
    tableView(['a'], [['x'], ['y']], state, 'nodes.').querySelector<HTMLElement>('tbody tr')!.click();
    expect(state.get('nodes.marks')).toEqual({ 0: 1 });
    expect(state.get('marks')).toBeUndefined();
  });
});
