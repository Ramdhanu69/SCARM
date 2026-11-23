import { describe, expect, it } from 'vitest';
import { manualTab, newManualEntry } from '../src/console/manual';

const coolant = { name: 'Coolant Constant', value: 7 };
const turbine = { name: 'Turbine Offset', value: 3 };

describe('Manual tab', () => {
  it('lists every record with its name and value', () => {
    const tab = manualTab([coolant, turbine], true);
    const rows = [...tab.querySelectorAll('.manual-list li')].map((li) => [li.querySelector('span')?.textContent, li.querySelector('code')?.textContent]);
    expect(rows).toEqual([['Coolant Constant', '7'], ['Turbine Offset', '3']]);
    expect(tab.querySelector('.brief-tag')?.textContent).toBe('Manual');
    expect(tab.querySelector('summary')?.textContent).toContain('2 entries');
    expect(tab.open).toBe(true);
  });

  it('says it is empty and keeps the open state it is given', () => {
    const tab = manualTab([], false);
    expect(tab.querySelector('.manual-list')).toBeNull();
    expect(tab.textContent).toContain('Empty.');
    expect(tab.querySelector('summary')?.textContent).toContain('0 entries');
    expect(tab.open).toBe(false);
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
