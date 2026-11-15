import { describe, expect, it, vi } from 'vitest';
import { blockToText, formatBytes, hexRows, layoutGraph, renderBlock, toCsv } from '../src/console/blocks';

const HOSTILE = '<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>';
const base = { id: 'b1', title: 'Readings', tier: 'essential' };

const SAMPLES: Record<string, unknown> = {
  text: { text: 'Valve 3 is stuck.' },
  table: { columns: ['rod', 'depth'], rows: [['R1', 40], ['R2', 55]] },
  graph: { directed: true, nodes: [{ id: 'a' }, { id: 'b', label: 'Pump' }], edges: [{ from: 'a', to: 'b', label: '7' }] },
  code: { language: 'python', source: 'print(1)\nprint(2)' },
  log: { lines: ['12:00 boot', '12:01 ERROR coolant low'] },
  hexdump: { offset: 0, bytesPerRow: 8, hex: '48656c6c6f' },
  panel: { controls: [{ id: 's1', label: 'Pump A', type: 'switch', value: true }, { id: 'd1', label: 'Flow', type: 'dial', value: 40, unit: 'l/s' }, { id: 'i1', label: 'Alarm', type: 'indicator', value: 'off' }, { id: 'r1', label: 'Temp', type: 'readout', value: 311, unit: 'K' }] },
  grid: { cells: [['A', 'B'], ['C', 'D']], legend: { A: 'intake' } },
  keyvalue: { entries: [{ key: 'pressure', value: 12 }, { key: 'mode', value: 'auto' }] },
  file_link: { name: 'core.bin', size: 2048, sha256: 'a'.repeat(64), mime: 'application/octet-stream' },
};

describe('hexRows', () => {
  it('splits bytes into rows with offsets and printable ASCII', () => {
    const rows = hexRows({ offset: 16, bytesPerRow: 4, hex: '48656c6c6f00ff' });
    expect(rows).toEqual([
      { offset: '00000010', hex: '48 65 6c 6c', ascii: 'Hell' },
      { offset: '00000014', hex: '6f 00 ff   ', ascii: 'o..' },
    ]);
  });

  it('adds a wider gap after every 8 bytes', () => {
    const [row] = hexRows({ offset: 0, bytesPerRow: 16, hex: '000102030405060708' });
    expect(row!.hex.startsWith('00 01 02 03 04 05 06 07  08')).toBe(true);
  });

  it('survives junk input', () => {
    expect(hexRows({ hex: 'zz 4 8-65', bytesPerRow: 'x', offset: -4 })).toEqual([{ offset: '00000000', hex: '48 65'.padEnd(48, ' '), ascii: 'He' }]);
    expect(hexRows({})).toEqual([]);
  });
});

describe('toCsv', () => {
  it('quotes cells that need it and ends every line with CRLF', () => {
    expect(toCsv(['a', 'b'], [[1, 'x,y'], ['q"r', 'two\nlines']])).toBe('a,b\r\n1,"x,y"\r\n"q""r","two\nlines"\r\n');
  });
});

describe('formatBytes', () => {
  it('picks a readable unit', () => {
    expect(formatBytes(999)).toBe('999 B');
    expect(formatBytes(1500)).toBe('1.5 kB');
    expect(formatBytes(2500000)).toBe('2.5 MB');
    expect(formatBytes(-1)).toBe('?');
    expect(formatBytes(NaN)).toBe('?');
  });
});

describe('blockToText', () => {
  it('gives a plain-text copy of each kind', () => {
    expect(blockToText({ kind: 'table', data: SAMPLES.table })).toBe('rod\tdepth\nR1\t40\nR2\t55');
    expect(blockToText({ kind: 'graph', data: SAMPLES.graph })).toBe('nodes: a, b (Pump)\na -> b [7]');
    expect(blockToText({ kind: 'keyvalue', data: SAMPLES.keyvalue })).toBe('pressure: 12\nmode: auto');
    expect(blockToText({ kind: 'grid', data: SAMPLES.grid })).toBe('A B\nC D\n\nA = intake');
    expect(blockToText({ kind: 'hexdump', data: SAMPLES.hexdump })).toContain('|Hello|');
    expect(blockToText({ kind: 'panel', data: SAMPLES.panel })).toContain('Flow [d1]: 40 l/s');
  });

  it('does not throw on missing or unknown data', () => {
    expect(blockToText(null)).toBe('{}');
    expect(blockToText({ kind: 'table' })).toBe('');
    expect(blockToText({ kind: 'mystery', data: { a: 1 } })).toContain('"a": 1');
  });
});

describe('layoutGraph', () => {
  it('lays a directed acyclic graph out in left-to-right layers', () => {
    const lay = layoutGraph([{ id: 'a' }, { id: 'b' }, { id: 'c' }], [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'a', to: 'c' }], true);
    const x = Object.fromEntries(lay.nodes.map((n) => [n.id, n.x]));
    expect(lay.layered).toBe(true);
    expect(x.a).toBeLessThan(x.b!);
    expect(x.b).toBeLessThan(x.c!);
    for (const n of lay.nodes) {
      expect(n.x - n.w / 2).toBeGreaterThanOrEqual(0);
      expect(n.x + n.w / 2).toBeLessThanOrEqual(lay.width);
      expect(n.y + n.h / 2).toBeLessThanOrEqual(lay.height);
    }
  });

  it('falls back to a circle for cycles and undirected graphs', () => {
    const edges = [{ from: 'a', to: 'b' }, { from: 'b', to: 'a' }];
    expect(layoutGraph([{ id: 'a' }, { id: 'b' }], edges, true).layered).toBe(false);
    expect(layoutGraph([{ id: 'a' }, { id: 'b' }], [{ from: 'a', to: 'b' }], false).layered).toBe(false);
  });

  it('adds nodes that only the edges mention and ignores junk', () => {
    const lay = layoutGraph([{ id: 'a' }, null, {}], [{ from: 'a', to: 'ghost' }, null, { from: 'a' }], true);
    expect(lay.nodes.map((n) => n.id)).toEqual(['a', 'ghost']);
    expect(layoutGraph([], [], true).nodes).toEqual([]);
  });

  it('gives every node a distinct position', () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    const lay = layoutGraph(ids.map((id) => ({ id })), ids.map((id, i) => ({ from: id, to: ids[(i + 1) % ids.length] })), false);
    const spots = new Set(lay.nodes.map((n) => `${Math.round(n.x)},${Math.round(n.y)}`));
    expect(spots.size).toBe(ids.length);
  });
});

describe('renderBlock', () => {
  it('renders all ten block kinds with their title and content', () => {
    for (const [kind, data] of Object.entries(SAMPLES)) {
      const node = renderBlock({ ...base, kind, data });
      expect(node.dataset.kind, kind).toBe(kind);
      expect(node.querySelector('.block-title')?.textContent, kind).toBe('Readings');
      expect(node.querySelector('.block-body')?.childElementCount, kind).toBeGreaterThan(0);
      expect(node.querySelector('.b-raw'), kind).toBeNull();
    }
  });

  it('shows table cells, key/value pairs and log lines as text', () => {
    expect(renderBlock({ ...base, kind: 'table', data: SAMPLES.table }).textContent).toContain('R2');
    expect(renderBlock({ ...base, kind: 'keyvalue', data: SAMPLES.keyvalue }).textContent).toContain('pressure');
    expect(renderBlock({ ...base, kind: 'log', data: SAMPLES.log }).textContent).toContain('ERROR coolant low');
    expect(renderBlock({ ...base, kind: 'graph', data: SAMPLES.graph }).querySelector('svg')).not.toBeNull();
  });

  it('never turns server strings into markup', () => {
    const hostile: Record<string, unknown> = {
      text: { text: HOSTILE },
      table: { columns: [HOSTILE], rows: [[HOSTILE]] },
      graph: { directed: false, nodes: [{ id: HOSTILE, label: HOSTILE }], edges: [{ from: HOSTILE, to: HOSTILE, label: HOSTILE }] },
      code: { language: HOSTILE, source: HOSTILE },
      log: { lines: [HOSTILE] },
      panel: { controls: [{ id: HOSTILE, label: HOSTILE, type: 'readout', value: HOSTILE, unit: HOSTILE }] },
      grid: { cells: [[HOSTILE]], legend: { [HOSTILE]: HOSTILE } },
      keyvalue: { entries: [{ key: HOSTILE, value: HOSTILE }] },
      file_link: { name: HOSTILE, size: 1, sha256: HOSTILE, mime: HOSTILE },
      mystery: { anything: HOSTILE },
    };
    for (const [kind, data] of Object.entries(hostile)) {
      const node = renderBlock({ id: HOSTILE, title: HOSTILE, tier: HOSTILE, kind, data });
      expect(node.querySelector('img, script'), kind).toBeNull();
      expect(node.querySelector('[onerror]'), kind).toBeNull();
      expect(node.textContent, kind).toContain('<img src=x');
    }
    expect((globalThis as { pwned?: unknown }).pwned).toBeUndefined();
  });

  it('shows a readable fallback for unknown kinds and broken data', () => {
    const unknown = renderBlock({ ...base, kind: 'hologram', data: { a: 1 } });
    expect(unknown.querySelector('.b-raw')?.textContent).toContain('Unsupported block kind "hologram"');
    for (const kind of Object.keys(SAMPLES)) {
      expect(() => renderBlock({ ...base, kind, data: null }), kind).not.toThrow();
      expect(() => renderBlock({ ...base, kind, data: { rows: 5, nodes: 'x', cells: [3], controls: [null], entries: [null], lines: 7 } }), kind).not.toThrow();
    }
    expect(() => renderBlock(null)).not.toThrow();
    expect(() => renderBlock('nope')).not.toThrow();
  });

  it('marks supplemental blocks and treats any other tier as essential', () => {
    expect(renderBlock({ ...base, tier: 'supplemental', kind: 'text', data: SAMPLES.text }).dataset.tier).toBe('supplemental');
    expect(renderBlock({ ...base, tier: 'weird', kind: 'text', data: SAMPLES.text }).dataset.tier).toBe('essential');
  });

  it('downloads a file through the given handler and reports failures', async () => {
    const download = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Not available from this console.'));
    const node = renderBlock({ ...base, kind: 'file_link', data: SAMPLES.file_link }, { download });
    const btn = node.querySelector<HTMLButtonElement>('.b-file button')!;
    const status = node.querySelector('[role="status"]')!;
    btn.click();
    await vi.waitFor(() => expect(status.textContent).toBe('Saved.'));
    expect(download).toHaveBeenCalledWith('core.bin');
    await vi.waitFor(() => expect(btn.disabled).toBe(false));
    btn.click();
    await vi.waitFor(() => expect(status.textContent).toBe('Not available from this console.'));
    await vi.waitFor(() => expect(btn.disabled).toBe(false));
  });

  it('puts nothing between the lines of a log or a listing', () => {
    // A newline between block-level lines used to render as an empty row after every line.
    for (const kind of ['log', 'code']) {
      const pre = renderBlock({ ...base, kind, data: SAMPLES[kind] }).querySelector('pre')!;
      expect([...pre.childNodes].every((n) => n.nodeType === 1 && (n as HTMLElement).className === 'line'), kind).toBe(true);
      expect(pre.children.length, kind).toBe(2);
      expect(pre.textContent, kind).not.toContain('\n');
    }
    expect(blockToText({ kind: 'log', data: SAMPLES.log })).toBe('12:00 boot\n12:01 ERROR coolant low');
  });

  it('draws a state table as a diagram and keeps the table one toggle away', () => {
    const data = { columns: ['State', '2', '7'], rows: [['Q1', 'Q2', 'Q1'], ['Q2', 'Q2', 'Q1']] };
    const node = renderBlock({ ...base, kind: 'table', data });
    expect(node.querySelectorAll('.g-node').length).toBe(2);
    const table = node.querySelector<HTMLElement>('.b-graph-data')!;
    expect(table.hidden).toBe(true);
    const toggle = [...node.querySelectorAll<HTMLButtonElement>('.block-tools button')].find((b) => b.textContent === 'Table view')!;
    toggle.click();
    expect(table.hidden).toBe(false);
    expect(table.querySelectorAll('tbody tr').length).toBe(2);
    // An ordinary table gets no diagram.
    expect(renderBlock({ ...base, kind: 'table', data: SAMPLES.table }).querySelector('svg')).toBeNull();
  });

  it('keeps row marks in the state it is given', () => {
    const saved = new Map<string, unknown>();
    const state = { get: <T,>(k: string) => saved.get(k) as T | undefined, set: (k: string, v: unknown) => void saved.set(k, v) };
    renderBlock({ ...base, kind: 'table', data: SAMPLES.table }, { state }).querySelector<HTMLElement>('tbody tr')!.click();
    expect(saved.get('marks')).toEqual({ 0: 1 });
    expect(renderBlock({ ...base, kind: 'table', data: SAMPLES.table }, { state }).querySelector<HTMLElement>('tbody tr')!.dataset.mark).toBe('1');
  });

  it('offers the converter on code and hexdump blocks only when the console provides one', () => {
    const convert = vi.fn();
    const has = (kind: string, ctx = {}): HTMLButtonElement | undefined =>
      [...renderBlock({ ...base, kind, data: SAMPLES[kind] }, ctx).querySelectorAll<HTMLButtonElement>('.block-tools button')].find((b) => b.textContent === 'Convert');
    expect(has('code')).toBeUndefined();
    expect(has('log', { convert })).toBeUndefined();
    expect(has('hexdump', { convert })).toBeDefined();
    has('code', { convert })!.click();
    expect(convert).toHaveBeenCalledWith('');
  });

  it('disables the download when no handler is available', () => {
    const node = renderBlock({ ...base, kind: 'file_link', data: SAMPLES.file_link });
    expect(node.querySelector<HTMLButtonElement>('.b-file button')!.disabled).toBe(true);
  });
});
