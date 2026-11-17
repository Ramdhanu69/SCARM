// Pure logic of the wall display, kept apart from the DOM and the socket so it can be unit tested.
import { formatClock } from '../net/sync';

export type TeamStatus = 'lobby' | 'countdown' | 'playing' | 'critical' | 'paused' | 'won' | 'meltdown' | 'aborted';

/** A team is on the board once its game has begun. Lobby and countdown teams are not ranked. */
export const hasStarted = (phase: unknown): boolean => phase === 'PLAYING' || phase === 'ENDED';

/**
 * The time line of a team tile: "Waiting" until the team's own game starts, then that team's own
 * time left. A running clock counts down locally from the last snapshot (`sinceSnapshotMs` ago);
 * a paused or finished one stays where the server left it.
 */
export function tileTime(status: TeamStatus, timeRemainingMs: number, sinceSnapshotMs: number): string {
  if (status === 'lobby' || status === 'countdown') return 'Waiting';
  const running = status === 'playing' || status === 'critical';
  return `${formatClock(running ? timeRemainingMs - sinceSnapshotMs : timeRemainingMs)} left`;
}

/** Columns and rows for `n` team tiles in one of the two side panels. Never fewer than six rows, so a lone tile stays a tile. */
export function tileLayout(n: number): { cols: number; rows: number } {
  const cols = n <= 9 ? 1 : n <= 26 ? 2 : 3;
  return { cols, rows: Math.max(6, Math.ceil(n / cols)) };
}

// ---------------------------------------------------------------- leaderboard

/** One row of the `leaderboard` socket event, reduced to what the board needs. */
export interface BoardRow {
  teamName: string;
  phase: string;
  ending: string | null;
  solved: number;
  total: number;
  lastSolveMs: number | null;
  instability: number;
}

const str = (v: unknown, max = 60): string => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Reads the rows of a `leaderboard` event. Anything malformed is dropped or zeroed, never trusted. */
export function boardRows(payload: unknown): BoardRow[] | null {
  const raw = (payload as { rows?: unknown } | null)?.rows;
  if (!Array.isArray(raw)) return null;
  return raw
    .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object' && typeof (r as { teamName?: unknown }).teamName === 'string' && (r as { teamName: string }).teamName !== '')
    .map((r) => ({
      teamName: str(r.teamName),
      phase: str(r.phase),
      ending: typeof r.ending === 'string' ? r.ending : null,
      solved: num(r.solved),
      total: num(r.total),
      lastSolveMs: typeof r.lastSolveMs === 'number' && Number.isFinite(r.lastSolveMs) ? r.lastSolveMs : null,
      instability: num(r.instability),
    }));
}

export interface Standing {
  teamName: string;
  ending: string | null;
  solved: number;
  total: number;
  /** Completion in percent, 0 to 100, not rounded. */
  pct: number;
}

/** Solved puzzles (metas included) as a percentage of the team's total. A team without a pack is at 0. */
export const completion = (solved: number, total: number): number => (total > 0 ? Math.min(100, Math.max(0, (solved / total) * 100)) : 0);

const EPSILON = 1e-9;

/**
 * The wall order of the teams that have started: completion, highest first; then whoever got there
 * first (the earlier last solve); then the lower instability; then the team name. Every step is a
 * total order on stable data, so two updates with the same progress never swap two rows.
 * This is the order of the display only; the official ranking is `rankTeams` on the server.
 */
export function standings(rows: readonly BoardRow[]): Standing[] {
  return rows
    .filter((r) => hasStarted(r.phase))
    .map((r) => ({ row: r, pct: completion(r.solved, r.total) }))
    .sort((a, b) => {
      if (Math.abs(a.pct - b.pct) > EPSILON) return b.pct - a.pct;
      const al = a.row.lastSolveMs ?? Infinity;
      const bl = b.row.lastSolveMs ?? Infinity;
      if (al !== bl) return al < bl ? -1 : 1;
      if (a.row.instability !== b.row.instability) return a.row.instability - b.row.instability;
      return a.row.teamName < b.row.teamName ? -1 : a.row.teamName > b.row.teamName ? 1 : 0;
    })
    .map(({ row, pct }) => ({ teamName: row.teamName, ending: row.ending, solved: row.solved, total: row.total, pct }));
}

/**
 * Who went up and who went down between two orders. Only teams on both boards are compared, so a
 * team that joins or leaves the board marks nobody as overtaken.
 */
export function movers(before: readonly string[], after: readonly string[]): Map<string, 'up' | 'down'> {
  const was = new Set(before);
  const is = new Set(after);
  const old = new Map(before.filter((k) => is.has(k)).map((k, i) => [k, i]));
  const moved = new Map<string, 'up' | 'down'>();
  after
    .filter((k) => was.has(k))
    .forEach((k, i) => {
      const from = old.get(k)!;
      if (i !== from) moved.set(k, i < from ? 'up' : 'down');
    });
  return moved;
}

/** The first ten places are drawn large; the rest share a smaller list, a page at a time. */
export const TOP_ROWS = 10;
export const REST_COLS = 2;
export const REST_ROWS = 5;
export const REST_PAGE = REST_COLS * REST_ROWS;

export type Place = { tier: 'top'; slot: number } | { tier: 'rest'; page: number; col: number; row: number };

/** Where the team at `index` (0 for the leader) is drawn. A page of the rest list fills column by column. */
export function place(index: number): Place {
  if (index < TOP_ROWS) return { tier: 'top', slot: index };
  const n = index - TOP_ROWS;
  const onPage = n % REST_PAGE;
  return { tier: 'rest', page: Math.floor(n / REST_PAGE), col: Math.floor(onPage / REST_ROWS), row: onPage % REST_ROWS };
}

/** Pages of the rest list for `count` ranked teams; 0 when everyone fits in the large rows. */
export const pageCount = (count: number): number => Math.max(0, Math.ceil((count - TOP_ROWS) / REST_PAGE));

/**
 * Collects values that arrive close together and passes only the latest to `apply`, once per
 * window. Several board updates inside the window become a single reorder.
 */
export function batch<T>(apply: (value: T) => void, windowMs: number): (value: T) => void {
  let pending: { value: T } | null = null;
  return (value) => {
    const waiting = pending !== null;
    pending = { value };
    if (waiting) return;
    setTimeout(() => {
      const latest = pending!.value;
      pending = null;
      apply(latest);
    }, windowMs);
  };
}
