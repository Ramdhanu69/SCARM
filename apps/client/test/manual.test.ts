import { describe, expect, it } from 'vitest';
import { manualRecords, newManualEntry } from '../src/console/manual';

const coolant = { name: 'Coolant Constant', value: 7 };
const turbine = { name: 'Turbine Offset', value: 3 };

describe('Manual records', () => {
  it('lists every record with its name and value, one list item each for the pages of the box', () => {
    const list = manualRecords([coolant, turbine]);
    expect(list.matches('.manual-list')).toBe(true);
    const rows = [...list.querySelectorAll(':scope > li')].map((li) => [li.querySelector('span')?.textContent, li.querySelector('code')?.textContent]);
    expect(rows).toEqual([['Coolant Constant', '7'], ['Turbine Offset', '3']]);
  });

  it('says it is empty', () => {
    const body = manualRecords([]);
    expect(body.querySelector('li')).toBeNull();
    expect(body.textContent).toContain('Empty.');
  });

  it('toasts only for a record the player has not seen yet', () => {
    // The first view (a reload or a reconnect) only learns what is there.
    let r = newManualEntry(null, [coolant]);
    expect(r.fresh).toBe(false);
    r = newManualEntry(r.seen, [coolant]);
    expect(r.fresh).toBe(false);
    r = newManualEntry(r.seen, [coolant, turbine]);
    expect(r.fresh).toBe(true);
    // Back on a console that shows fewer records, and then the same ones again: nothing new.
    r = newManualEntry(r.seen, [turbine]);
    expect(r.fresh).toBe(false);
    expect(newManualEntry(r.seen, [coolant, turbine]).fresh).toBe(false);
    expect(newManualEntry(null, []).seen.size).toBe(0);
  });
});
