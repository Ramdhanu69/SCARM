// Renderers for the ten puzzle block kinds. Everything is real DOM text (selectable, copyable) built
// with textContent; server strings are never parsed as HTML. Unknown or malformed blocks degrade to a
// readable placeholder instead of throwing.
import { copyButton, el, svg } from '../ui/dom';
import { diagramView, graphOf, tableGraph } from './diagram';
import { arr, str, tableView, type BlockState } from './table';

export { layoutGraph } from './diagram';

export interface BlockCtx {
  /** Starts the authenticated download of a `file_link`. Rejects with an Error whose message is shown. */
  download?: (name: string) => Promise<void>;
  /** Leave the block kind ("keyvalue", "file link") out of the header. */
  plain?: boolean;
  /** Where the block keeps its row marks, sort, search text and view mode. Not kept when absent. */
  state?: BlockState;
  /** Opens the hex/decimal/binary converter, seeded with the text the player has selected. */
  convert?: (seed: string) => void;
}

interface AnyBlock {
  id?: unknown;
  kind?: unknown;
  title?: unknown;
  tier?: unknown;
  data?: any;
}

// ---------------------------------------------------------------- pure helpers (unit tested)

export function hexRows(data: { offset?: unknown; bytesPerRow?: unknown; hex?: unknown }): { offset: string; hex: string; ascii: string }[] {
  const clean = str(data.hex).replace(/[^0-9a-fA-F]/g, '');
  const per = Math.max(1, Math.min(64, Math.floor(Number(data.bytesPerRow)) || 16));
  const base = Math.max(0, Math.floor(Number(data.offset)) || 0);
  const bytes: number[] = [];
  for (let i = 0; i + 1 < clean.length; i += 2) bytes.push(parseInt(clean.slice(i, i + 2), 16));
  const rows: { offset: string; hex: string; ascii: string }[] = [];
  for (let i = 0; i < bytes.length; i += per) {
    const chunk = bytes.slice(i, i + per);
    const cells = chunk.map((b) => b.toString(16).padStart(2, '0'));
    // A wider gap every 8 bytes makes long rows easier to scan.
    const hex = cells.map((c, k) => (k > 0 && k % 8 === 0 ? ` ${c}` : c)).join(' ');
    const width = per * 3 - 1 + Math.floor((per - 1) / 8);
    rows.push({
      offset: (base + i).toString(16).padStart(8, '0'),
      hex: hex.padEnd(width, ' '),
      ascii: chunk.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join(''),
    });
  }
  return rows;
}

export function toCsv(columns: unknown[], rows: unknown[][]): string {
  const cell = (v: unknown): string => {
    const s = str(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns, ...rows].map((r) => arr(r).map(cell).join(',')).join('\r\n') + '\r\n';
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return '?';
  if (n < 1000) return `${n} B`;
  if (n < 1e6) return `${(n / 1000).toFixed(1)} kB`;
  return `${(n / 1e6).toFixed(1)} MB`;
}

const isOn = (v: unknown): boolean => v === true || v === 1 || /^(on|true|1|high|up|yes|closed)$/i.test(str(v).trim());

/** The block as plain text, for the Copy button. */
export function blockToText(block: unknown): string {
  const b = (block ?? {}) as AnyBlock;
  const d = b.data ?? {};
  switch (b.kind) {
    case 'text':
      return str(d.text);
    case 'table':
      return [arr(d.columns), ...arr(d.rows)].map((r) => arr(r).map(str).join('\t')).join('\n');
    case 'graph': {
      const arrow = d.directed ? '->' : '--';
      const nodes = arr(d.nodes).map((n: any) => (n?.label && n.label !== n.id ? `${str(n.id)} (${str(n.label)})` : str(n?.id)));
      const edges = arr(d.edges).map((e: any) => `${str(e?.from)} ${arrow} ${str(e?.to)}${e?.label !== undefined ? ` [${str(e.label)}]` : ''}`);
      return `nodes: ${nodes.join(', ')}\n${edges.join('\n')}`;
    }
    case 'code':
      return str(d.source);
    case 'log':
      return arr(d.lines).map(str).join('\n');
    case 'hexdump':
      return hexRows(d)
        .map((r) => `${r.offset}  ${r.hex}  |${r.ascii}|`)
        .join('\n');
    case 'panel':
      return arr(d.controls)
        .map((c: any) => `${str(c?.label)} [${str(c?.id)}]: ${str(c?.value)}${c?.unit ? ` ${str(c.unit)}` : ''}`)
        .join('\n');
    case 'grid': {
      const cells = arr(d.cells).map((r) => arr(r).map(str).join(' '));
      const legend = Object.entries((d.legend ?? {}) as Record<string, unknown>).map(([k, v]) => `${k} = ${str(v)}`);
      return [...cells, ...(legend.length ? ['', ...legend] : [])].join('\n');
    }
    case 'keyvalue':
      return arr(d.entries)
        .map((e: any) => `${str(e?.key)}: ${str(e?.value)}`)
        .join('\n');
    case 'file_link':
      return `${str(d.name)} (${formatBytes(Number(d.size))}, sha256 ${str(d.sha256)})`;
    default:
      return JSON.stringify(d, null, 2) ?? '';
  }
}

// ---------------------------------------------------------------- DOM renderers

function saveText(name: string, text: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: mime }));
  const a = el('a', { href: url });
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function dial(value: unknown): SVGSVGElement {
  const n = Number(value);
  // The needle is decoration; the exact value is always printed below it.
  const frac = Number.isFinite(n) ? (n >= 0 && n <= 1 ? n : n >= 0 && n <= 100 ? n / 100 : ((n % 360) + 360) % 360 / 360) : 0.5;
  const a = (-135 + frac * 270) * (Math.PI / 180);
  const root = svg('svg', { viewBox: '0 0 52 52', 'aria-hidden': 'true' });
  root.append(svg('circle', { cx: 26, cy: 26, r: 22, fill: '#05070f', stroke: '#f4faff', 'stroke-width': 1 }));
  for (let i = 0; i <= 6; i++) {
    const t = (-135 + i * 45) * (Math.PI / 180);
    root.append(svg('line', { x1: 26 + Math.sin(t) * 18, y1: 26 - Math.cos(t) * 18, x2: 26 + Math.sin(t) * 21, y2: 26 - Math.cos(t) * 21, stroke: '#3b7bd6', 'stroke-width': 1.5 }));
  }
  root.append(svg('line', { x1: 26, y1: 26, x2: 26 + Math.sin(a) * 16, y2: 26 - Math.cos(a) * 16, stroke: '#4fc3ff', 'stroke-width': 2 }), svg('circle', { cx: 26, cy: 26, r: 3, fill: '#f4faff' }));
  return root;
}

function control(c: any): HTMLElement {
  const type = ['switch', 'dial', 'indicator', 'readout'].includes(c?.type) ? (c.type as string) : 'readout';
  const unit = c?.unit ? ` ${str(c.unit)}` : '';
  const on = isOn(c?.value);
  const shown = typeof c?.value === 'boolean' ? (c.value ? 'ON' : 'OFF') : `${str(c?.value)}${unit}`;
  const node = el('div', { class: `ctl ctl-${type}`, 'data-on': type === 'switch' || type === 'indicator' ? String(on) : undefined });
  if (type === 'dial') node.append(dial(c?.value));
  else if (type !== 'readout') node.append(el('div', { class: 'ctl-vis', 'aria-hidden': 'true' }));
  node.append(el('div', { class: 'ctl-label', text: str(c?.label) }), el('div', { class: 'ctl-value', text: shown }));
  if (c?.id !== undefined && str(c.id) !== str(c?.label)) node.append(el('div', { class: 'ctl-id', text: `${type} ${str(c.id)}` }));
  return node;
}

function logLevel(line: string): string | undefined {
  if (/\b(ERROR|ERR|FATAL|CRIT(ICAL)?|FAIL(ED|URE)?|PANIC)\b/i.test(line)) return 'error';
  if (/\bWARN(ING)?\b/i.test(line)) return 'warn';
  return undefined;
}

// Each line is its own block-level span. A "\n" between them would be a second line break inside the
// <pre> and show as an empty line after every row.
const lines = (cls: string, rows: string[], level = false): HTMLElement => {
  const pre = el('pre', { class: cls });
  for (const row of rows) pre.append(el('span', { class: 'line', 'data-level': level ? logLevel(row) : undefined, text: row }));
  return pre;
};

/** A header button that hands the selected text (an address, a byte) to the number converter. */
function convertButton(ctx: BlockCtx): HTMLElement[] {
  if (!ctx.convert) return [];
  const open = ctx.convert;
  const btn = el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Convert', title: 'Hex / decimal / binary converter. Select a number first to load it.' });
  // mousedown would clear the selection before click runs, so read it there.
  let seed = '';
  btn.addEventListener('mousedown', () => (seed = window.getSelection()?.toString() ?? ''));
  btn.addEventListener('click', () => {
    open(seed || (window.getSelection()?.toString() ?? ''));
    seed = '';
  });
  return [btn];
}

function renderBody(b: AnyBlock, ctx: BlockCtx): { body: HTMLElement; tools: HTMLElement[] } {
  const d = b.data ?? {};
  switch (b.kind) {
    case 'text': {
      const paras = str(d.text).split(/\n{2,}/);
      return { body: el('div', { class: 'b-text' }, ...paras.map((p) => el('p', { text: p }))), tools: [] };
    }
    case 'table': {
      const columns = arr(d.columns);
      const rows = arr(d.rows) as unknown[][];
      const csv = el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'CSV' });
      csv.title = 'Download as CSV';
      csv.addEventListener('click', () => saveText(`${str(b.title).replace(/[^A-Za-z0-9_-]+/g, '_') || 'table'}.csv`, toCsv(columns, rows), 'text/csv'));
      const table = tableView(columns, rows, ctx.state);
      const graph = tableGraph(columns, rows);
      if (!graph) return { body: table, tools: [csv] };
      const view = diagramView(graph, table, ctx.state);
      return { body: view.body, tools: [...view.tools, csv] };
    }
    case 'graph': {
      const g = graphOf(d);
      const tables = el(
        'div',
        { class: 'b-graph-tables' },
        tableView(['Node', 'Label'], g.nodes.map((n) => [n.id, n.label ?? '']), ctx.state, 'nodes.'),
        tableView(['From', 'To', 'Label'], g.edges.map((e) => [e.from, e.to, e.label ?? '']), ctx.state, 'edges.'),
      );
      return diagramView(g, tables, ctx.state);
    }
    case 'code': {
      const pre = lines('b-code', str(d.source).replace(/\r\n?/g, '\n').split('\n'));
      if (d.language) pre.dataset.language = str(d.language);
      return { body: pre, tools: [...(d.language ? [el('span', { class: 'block-kind', text: str(d.language) })] : []), ...convertButton(ctx)] };
    }
    case 'log':
      return { body: lines('b-log', arr(d.lines).map(str), true), tools: [] };
    case 'hexdump': {
      const pre = el('pre', { class: 'b-hex' });
      for (const r of hexRows(d)) pre.append(el('span', { class: 'hx-off', text: `${r.offset}  ` }), el('span', { class: 'hx-bytes', text: r.hex }), el('span', { class: 'hx-ascii', text: `  |${r.ascii}|` }), '\n');
      return { body: pre, tools: convertButton(ctx) };
    }
    case 'panel':
      return { body: el('div', { class: 'b-panel' }, ...arr(d.controls).map(control)), tools: [] };
    case 'grid': {
      const body = el('tbody');
      for (const row of arr(d.cells)) body.append(el('tr', {}, ...arr(row).map((c) => el('td', { text: str(c) }))));
      const wrap = el('div', {}, el('table', { class: 'b-grid' }, body));
      const legend = Object.entries((d.legend ?? {}) as Record<string, unknown>);
      if (legend.length) wrap.append(el('dl', { class: 'b-legend' }, ...legend.map(([k, v]) => el('div', {}, el('dt', { text: k }), el('dd', { text: str(v) })))));
      return { body: wrap, tools: [] };
    }
    case 'keyvalue':
      return { body: el('dl', { class: 'b-kv' }, ...arr(d.entries).map((e: any) => el('div', {}, el('dt', { text: str(e?.key) }), el('dd', { text: str(e?.value) })))), tools: [] };
    case 'file_link': {
      const name = str(d.name);
      const status = el('span', { class: 'muted', role: 'status' });
      const btn = el('button', { class: 'btn btn-small', type: 'button', text: 'Download' });
      btn.disabled = !ctx.download;
      btn.addEventListener('click', () => {
        if (!ctx.download) return;
        btn.disabled = true;
        status.textContent = 'Downloading...';
        ctx.download(name).then(
          () => (status.textContent = 'Saved.'),
          (e: unknown) => (status.textContent = e instanceof Error ? e.message : 'Download failed.'),
        ).finally(() => (btn.disabled = false));
      });
      const meta = el('span', { class: 'b-file-meta', text: `${formatBytes(Number(d.size))}  ${str(d.mime)}  sha256 ${str(d.sha256).slice(0, 16)}...` });
      meta.title = `sha256 ${str(d.sha256)}`;
      return { body: el('div', { class: 'b-file' }, el('span', { class: 'b-file-name', text: name }), meta, btn, status), tools: [] };
    }
    default:
      return { body: el('pre', { class: 'b-raw', text: `Unsupported block kind "${str(b.kind)}".\n${(JSON.stringify(d, null, 2) ?? '').slice(0, 4000)}` }), tools: [] };
  }
}

export function renderBlock(block: unknown, ctx: BlockCtx = {}): HTMLElement {
  const b = (block && typeof block === 'object' ? block : {}) as AnyBlock;
  const kind = str(b.kind) || 'unknown';
  let out: { body: HTMLElement; tools: HTMLElement[] };
  try {
    out = renderBody(b, ctx);
  } catch {
    out = { body: el('pre', { class: 'b-raw', text: `This ${kind} block could not be displayed.\n${(JSON.stringify(b.data, null, 2) ?? '').slice(0, 4000)}` }), tools: [] };
  }
  const tools = el('div', { class: 'block-tools' }, ...out.tools);
  if (kind !== 'file_link') tools.append(copyButton(() => blockToText(b)));
  return el(
    'section',
    { class: `block block-${kind}`, 'data-kind': kind, 'data-tier': b.tier === 'supplemental' ? 'supplemental' : 'essential', 'aria-label': str(b.title) || kind },
    el('header', { class: 'block-head' }, el('h4', { class: 'block-title', text: str(b.title) || kind }), !ctx.plain && el('span', { class: 'block-kind', text: kind.replace('_', ' ') }), tools),
    el('div', { class: 'block-body' }, out.body),
  );
}
