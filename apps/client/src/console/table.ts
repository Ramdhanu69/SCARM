// Interactive tables: sort by a column, search, and mark rows. The marks, the sort and the search text
// live in a `BlockState`, which the console backs with per-console storage; without one they are
// kept for the lifetime of the element only.
import { el } from '../ui/dom';

export const str = (v: unknown): string => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Small key/value state of one block (marks, sort, view mode). */
export interface BlockState {
  get<T>(key: string): T | undefined;
  /** `undefined` removes the key. */
  set(key: string, value: unknown): void;
}

export function memoryState(): BlockState {
  const data = new Map<string, unknown>();
  return {
    get: <T>(key: string) => data.get(key) as T | undefined,
    set: (key, value) => void (value === undefined ? data.delete(key) : data.set(key, value)),
  };
}

export type SortDir = 'asc' | 'desc';
export type Sort = [column: number, dir: SortDir];

/** How many mark colours a row cycles through before it is unmarked again. */
export const MARKS = 3;
const MARK_NAME = ['', 'cyan', 'amber', 'red'];

// ---------------------------------------------------------------- pure helpers (unit tested)

const numeric = (v: unknown): number | null => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = str(v).trim();
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (/^0x[0-9a-f]+$/i.test(s)) return parseInt(s, 16);
  return null;
};

/** Numbers (and 0x.. hex) by value; everything else as text, with digit runs compared as numbers. */
export function compareCells(a: unknown, b: unknown): number {
  const x = numeric(a);
  const y = numeric(b);
  if (x !== null && y !== null) return x - y;
  if (x !== null) return -1; // numbers before text
  if (y !== null) return 1;
  return str(a).localeCompare(str(b), 'en', { numeric: true, sensitivity: 'base' });
}

/**
 * The rows to show, as indices into `rows`: those where every search word occurs in some cell,
 * in the original order or sorted by one column. The sort is stable.
 */
export function viewRows(rows: unknown[][], query = '', sort: Sort | null = null): number[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  let out = rows.map((_, i) => i);
  if (words.length > 0) {
    out = out.filter((i) => {
      const cells = arr(rows[i]).map((c) => str(c).toLowerCase());
      return words.every((w) => cells.some((c) => c.includes(w)));
    });
  }
  if (sort) {
    const [col, dir] = sort;
    const sign = dir === 'desc' ? -1 : 1;
    out.sort((i, j) => sign * compareCells(arr(rows[i])[col], arr(rows[j])[col]) || i - j);
  }
  return out;
}

/** Clicking a column header: ascending, then descending, then back to the original order. */
export function nextSort(current: Sort | null, col: number): Sort | null {
  if (!current || current[0] !== col) return [col, 'asc'];
  return current[1] === 'asc' ? [col, 'desc'] : null;
}

// ---------------------------------------------------------------- DOM

/** Tables shorter than this get no search box: there is nothing to search in two rows. */
const SEARCH_FROM_ROWS = 5;

export function tableView(columns: unknown[], rawRows: unknown[], state: BlockState = memoryState(), prefix = ''): HTMLElement {
  const rows = rawRows.map(arr);
  const key = (k: string): string => `${prefix}${k}`;
  let sort = state.get<Sort>(key('sort')) ?? null;
  if (!Array.isArray(sort) || typeof sort[0] !== 'number') sort = null;
  let query = str(state.get<string>(key('q')));
  const marks: Record<string, number> = { ...(state.get<Record<string, number>>(key('marks')) ?? {}) };

  const count = el('span', { class: 'tbl-count muted', role: 'status' });
  const body = el('tbody');
  const headRow = el('tr', {}, el('th', { class: 'tbl-markcol' }, el('span', { class: 'sr-only', text: 'Mark' })));
  const sorters: { th: HTMLElement; arrow: HTMLElement }[] = [];
  columns.forEach((c, i) => {
    const arrow = el('span', { class: 'tbl-arrow', 'aria-hidden': 'true' });
    const btn = el('button', { class: 'tbl-sort', type: 'button', title: 'Sort by this column' }, el('span', { text: str(c) }), arrow);
    const th = el('th', {}, btn);
    th.setAttribute('scope', 'col');
    btn.addEventListener('click', () => {
      sort = nextSort(sort, i);
      state.set(key('sort'), sort ?? undefined);
      paint();
    });
    sorters.push({ th, arrow });
    headRow.append(th);
  });

  const setMark = (i: number, tr: HTMLElement, btn: HTMLElement): void => {
    const m = ((marks[i] ?? 0) + 1) % (MARKS + 1);
    if (m) marks[i] = m;
    else delete marks[i];
    state.set(key('marks'), Object.keys(marks).length ? { ...marks } : undefined);
    paintMark(tr, btn, m);
  };
  const paintMark = (tr: HTMLElement, btn: HTMLElement, m: number): void => {
    if (m) tr.dataset.mark = String(m);
    else delete tr.dataset.mark;
    // The digit keeps a mark readable without its colour.
    btn.textContent = m ? String(m) : '';
    btn.setAttribute('aria-label', m ? `Marked ${MARK_NAME[m]} (${m} of ${MARKS}). Press to change.` : 'Not marked. Press to mark this row.');
  };

  function paint(): void {
    sorters.forEach(({ th, arrow }, i) => {
      const dir = sort && sort[0] === i ? sort[1] : null;
      th.setAttribute('aria-sort', dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : 'none');
      arrow.textContent = dir === 'asc' ? '▲' : dir === 'desc' ? '▼' : '';
    });
    const shown = viewRows(rows, query, sort);
    body.replaceChildren();
    for (const i of shown) {
      const btn = el('button', { class: 'tbl-mark', type: 'button' });
      const tr = el('tr', {}, el('td', { class: 'tbl-markcol' }, btn), ...rows[i]!.map((c) => el('td', { class: typeof c === 'number' ? 'num' : undefined, text: str(c) })));
      paintMark(tr, btn, marks[i] ?? 0);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        setMark(i, tr, btn);
      });
      // A click anywhere on the row marks it too, unless it was the end of a text selection.
      tr.addEventListener('click', () => {
        if (window.getSelection()?.toString()) return;
        setMark(i, tr, btn);
      });
      body.append(tr);
    }
    if (shown.length === 0 && rows.length > 0) {
      const cell = el('td', { text: 'No row matches the search.' });
      cell.colSpan = columns.length + 1;
      body.append(el('tr', { class: 'tbl-empty' }, cell));
    }
    count.textContent = query.trim() ? `${shown.length} of ${rows.length} rows` : '';
  }

  const table = el('table', { class: 'b-table' }, el('thead', {}, headRow), body);
  const wrap = el('div', { class: 'tbl' });
  if (rows.length >= SEARCH_FROM_ROWS) {
    const search = el('input', { class: 'input tbl-search', type: 'search', 'aria-label': 'Search this table' });
    search.name = 'table-search';
    search.placeholder = 'Search this table';
    search.value = query;
    search.spellcheck = false;
    search.addEventListener('input', () => {
      query = search.value;
      state.set(key('q'), query || undefined);
      paint();
    });
    wrap.append(el('div', { class: 'tbl-bar' }, search, count));
  } else query = '';
  wrap.append(table);
  paint();
  return wrap;
}
