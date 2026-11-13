import type { Ending } from './constants';

export interface RankEntry {
  teamKey: string;
  teamName: string;
  ending: Ending | null;
  /** Time left on the clock (frozen at the moment of the win for WIN teams). */
  timeRemainingMs: number;
  /** Puzzles + metas solved. */
  solved: number;
  instability: number;
  /** Game time of the last solve; null when nothing is solved. */
  lastSolveMs: number | null;
}

export type Ranked = RankEntry & { rank: number };

/** WIN teams first by time remaining; everyone else by solved, then lower instability, then earlier last solve. */
export function rankTeams(entries: RankEntry[]): Ranked[] {
  const sorted = [...entries].sort((a, b) => {
    const aw = a.ending === 'WIN';
    const bw = b.ending === 'WIN';
    if (aw !== bw) return aw ? -1 : 1;
    if (aw && bw && a.timeRemainingMs !== b.timeRemainingMs) return b.timeRemainingMs - a.timeRemainingMs;
    if (!aw) {
      if (a.solved !== b.solved) return b.solved - a.solved;
      if (a.instability !== b.instability) return a.instability - b.instability;
      const al = a.lastSolveMs ?? Infinity;
      const bl = b.lastSolveMs ?? Infinity;
      if (al !== bl) return al - bl;
    }
    return a.teamKey < b.teamKey ? -1 : a.teamKey > b.teamKey ? 1 : 0;
  });
  return sorted.map((e, i) => ({ ...e, rank: i + 1 }));
}
