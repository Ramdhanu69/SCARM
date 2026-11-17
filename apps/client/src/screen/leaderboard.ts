// The live leaderboard of the wall display.
//
// One element per team, created once and kept for as long as the team is on the board. A row never
// changes its place in the DOM: where it is drawn comes from CSS custom properties (--slot, or
// --col and --row in the smaller list) that the stylesheet turns into a transform. Changing a rank
// therefore only changes a transform, which the stylesheet eases over about three quarters of a
// second. Nothing is laid out again, and an update that arrives mid-glide simply retargets it.
import { el } from '../ui/dom';
import { movers, pageCount, place, REST_PAGE, TOP_ROWS, type Standing } from './board';

/** How long the percentage takes to count to a new value. Matches the bar and the glide in screen.css. */
const COUNT_MS = 800;
/** How long the up and down markers stay after an overtake. */
const MARK_MS = 4000;

interface Row {
  root: HTMLElement;
  rank: HTMLElement;
  fill: HTMLElement;
  pct: HTMLElement;
  /** The percentage the number is counting towards, and the one on screen right now. */
  target: number;
  shown: number;
  frame: number;
  markTimer: number;
}

export interface Leaderboard {
  root: HTMLElement;
  /**
   * Draw `list` (already in wall order). `quiet` moves the rows without glow or arrows: used for
   * the first board after a connect, where nothing was overtaken while anyone was watching.
   */
  update(list: readonly Standing[], opts: { frozen: boolean; quiet?: boolean }): void;
  /** Show the next page of the places below the top ten. Does nothing while they fit on one page. */
  turnPage(): void;
}

const prefersReducedMotion = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const easeInOut = (k: number): number => (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2);

export function createLeaderboard(opts: { reducedMotion?: () => boolean } = {}): Leaderboard {
  const reduced = opts.reducedMotion ?? prefersReducedMotion;
  const frozen = el('span', { class: 'wall-frozen', text: 'Standings frozen', hidden: true });
  const empty = el('div', { class: 'lb-empty', text: 'No team has started yet' });
  const box = el('div', { class: 'lb-rows', role: 'list' }, empty);
  const pageNote = el('div', { class: 'lb-page' });
  const root = el('section', { class: 'lb', 'aria-label': 'Leaderboard' }, el('div', { class: 'lb-head' }, el('h2', { text: 'Leaderboard' }), pageNote, frozen), box);

  const rows = new Map<string, Row>();
  let order: string[] = [];
  let page = 0;

  function make(s: Standing): Row {
    const rank = el('span', { class: 'lb-rank' });
    const fill = el('span', { class: 'lb-fill' });
    const pct = el('span', { class: 'lb-pct' });
    const node = el(
      'div',
      { class: 'lb-row', role: 'listitem' },
      rank,
      el('span', { class: 'lb-move', 'aria-hidden': 'true' }),
      el('span', { class: 'lb-name', text: s.teamName }),
      el('span', { class: 'lb-bar' }, fill),
      pct,
    );
    return { root: node, rank, fill, pct, target: NaN, shown: s.pct, frame: 0, markTimer: 0 };
  }

  function write(row: Row, value: number): void {
    row.shown = value;
    row.pct.textContent = `${Math.round(value)}%`;
  }

  /** Counts the number to `to` and moves the bar there. Instant for a new row and with reduced motion. */
  function setPct(row: Row, to: number, instant: boolean): void {
    if (row.target === to) return;
    row.target = to;
    // The bar is a full-width strip scaled from the left edge: its width animates without any layout.
    row.fill.style.transform = `scaleX(${(to / 100).toFixed(4)})`;
    cancelAnimationFrame(row.frame);
    if (instant || reduced()) return write(row, to);
    const from = row.shown;
    const t0 = performance.now();
    const step = (now: number): void => {
      const k = Math.min(1, Math.max(0, (now - t0) / COUNT_MS));
      write(row, from + (to - from) * easeInOut(k));
      if (k < 1) row.frame = requestAnimationFrame(step);
    };
    row.frame = requestAnimationFrame(step);
  }

  function mark(row: Row, dir: 'up' | 'down'): void {
    row.root.dataset.move = dir;
    // Two names for the same keyframes: switching between them restarts the glow without forcing a layout.
    if (dir === 'up') row.root.dataset.glow = row.root.dataset.glow === 'a' ? 'b' : 'a';
    clearTimeout(row.markTimer);
    row.markTimer = window.setTimeout(() => {
      delete row.root.dataset.move;
      delete row.root.dataset.glow;
    }, MARK_MS);
  }

  function showPage(): void {
    const pages = pageCount(order.length);
    if (page >= pages) page = 0;
    order.forEach((name, i) => {
      const p = place(i);
      rows.get(name)!.root.dataset.off = String(p.tier === 'rest' && p.page !== page);
    });
    const first = TOP_ROWS + page * REST_PAGE + 1;
    pageNote.textContent = pages > 1 ? `Places ${first} to ${Math.min(order.length, first + REST_PAGE - 1)} of ${order.length}` : '';
  }

  function update(list: readonly Standing[], o: { frozen: boolean; quiet?: boolean }): void {
    frozen.hidden = !o.frozen;
    const names = list.map((s) => s.teamName);
    const moved = o.quiet ? new Map<string, 'up' | 'down'>() : movers(order, names);

    const keep = new Set(names);
    for (const [name, row] of rows) {
      if (keep.has(name)) continue;
      cancelAnimationFrame(row.frame);
      clearTimeout(row.markTimer);
      row.root.remove();
      rows.delete(name);
    }

    list.forEach((s, i) => {
      let row = rows.get(s.teamName);
      const fresh = !row;
      if (!row) rows.set(s.teamName, (row = make(s)));
      const p = place(i);
      const node = row.root;
      node.dataset.tier = p.tier;
      node.style.setProperty('--slot', String(p.tier === 'top' ? p.slot : 0));
      node.style.setProperty('--col', String(p.tier === 'rest' ? p.col : 0));
      node.style.setProperty('--row', String(p.tier === 'rest' ? p.row : 0));
      node.dataset.ending = s.ending ?? '';
      // Unchanged text is left alone, so an update that repeats the standings touches no text node.
      if (node.dataset.rank !== String(i + 1)) {
        node.dataset.rank = String(i + 1);
        row.rank.textContent = String(i + 1);
      }
      setPct(row, s.pct, fresh);
      const label = `Place ${i + 1}: ${s.teamName}, ${Math.round(s.pct)} percent complete`;
      if (node.getAttribute('aria-label') !== label) node.setAttribute('aria-label', label);
      const dir = moved.get(s.teamName);
      if (dir) mark(row, dir);
      // A new row is placed before it enters the document, so it appears in its slot instead of gliding in from the top.
      if (fresh) box.append(node);
    });

    order = names;
    box.dataset.rest = String(list.length > TOP_ROWS);
    box.style.setProperty('--top-n', String(Math.max(1, Math.min(list.length, TOP_ROWS))));
    empty.hidden = list.length > 0;
    showPage();
  }

  function turnPage(): void {
    if (pageCount(order.length) < 2) return;
    page++;
    showPage();
  }

  return { root, update, turnPage };
}
