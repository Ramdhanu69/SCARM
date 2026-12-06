// The console's Manual: the records your team unlocked by solving puzzles. Later puzzles name them
// ("add the Coolant Constant from your team's Manual"). The server decides which console sees which record.
import type { PlayerView } from '@scram/shared';
import { el } from '../ui/dom';

type Manual = PlayerView['manual'];

/** Every record this console sees, name and value, or a line saying there are none yet. */
export function manualRecords(manual: Manual): HTMLElement {
  return manual.length === 0
    ? el('p', { class: 'muted', text: 'Empty. Solving puzzles adds entries here; later puzzles ask for them by name.' })
    : el('ul', { class: 'manual-list' }, ...manual.map((r) => el('li', { class: 'inv-item' }, el('span', { text: r.name }), el('code', { text: String(r.value) }))));
}

/** The Manual tab: a pull-down listing every record this console sees, name and value. */
export function manualTab(manual: Manual, open: boolean): HTMLDetailsElement {
  const body = manualRecords(manual);
  const details = el(
    'details',
    { class: 'brief manual' },
    el('summary', { class: 'brief-sum' }, el('span', { class: 'brief-tag', text: 'Manual' }), el('span', { class: 'muted', text: `${manual.length} ${manual.length === 1 ? 'entry' : 'entries'}` })),
    el('div', { class: 'brief-body' }, body),
  );
  details.open = open;
  return details;
}

/**
 * Whether the view shows a record this player has not seen yet; `seen` grows with every record shown.
 * The first view (`seen` null, as after a reload or a reconnect) only fills it, so old entries never toast.
 */
export function newManualEntry(seen: Set<string> | null, manual: Manual): { seen: Set<string>; fresh: boolean } {
  const next = new Set(seen ?? []);
  let fresh = false;
  for (const r of manual) {
    if (!next.has(r.name)) fresh = seen !== null;
    next.add(r.name);
  }
  return { seen: next, fresh };
}
