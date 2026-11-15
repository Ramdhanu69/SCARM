// Renderers for the ten puzzle block kinds. Everything is real DOM text (selectable, copyable) built
// with textContent; server strings are never parsed as HTML. Unknown or malformed blocks degrade to a
// readable placeholder instead of throwing.
import { copyButton, el, svg } from '../ui/dom';

export interface BlockCtx {
  /** Starts the authenticated download of a `file_link`. Rejects with an Error whose message is shown. */
  download?: (name: string) => Promise<void>;
  /** Leave the block kind ("keyvalue", "file link") out of the header. */
  plain?: boolean;
}

interface AnyBlock {
  id?: unknown;
  kind?: unknown;
  title?: unknown;
  tier?: unknown;
  data?: any;
}

const str = (v: unknown): string => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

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

// ---------------------------------------------------------------- graph layout

interface GNode {
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Layered left-to-right layout for directed acyclic graphs, a circle for everything else. */
export function layoutGraph(rawNodes: unknown[], rawEdges: unknown[], directed: boolean): { nodes: GNode[]; width: number; height: number; layered: boolean } {
  const nodes: GNode[] = [];
  const byId = new Map<string, GNode>();
  const add = (id: string, label?: unknown): void => {
    if (byId.has(id)) return;
    const text = label !== undefined && str(label) !== id ? `${id}: ${str(label)}` : id;
    const n = { id, label: text, x: 0, y: 0, w: Math.max(44, Math.min(220, text.length * 7.4 + 18)), h: 26 };
    byId.set(id, n);
    nodes.push(n);
  };
  for (const n of rawNodes as any[]) if (n && n.id !== undefined) add(str(n.id), n.label);
  const edges = (rawEdges as any[]).filter((e) => e && e.from !== undefined && e.to !== undefined).map((e) => ({ from: str(e.from), to: str(e.to) }));
  for (const e of edges) {
    add(e.from); // edges may mention nodes the node list forgot
    add(e.to);
  }
  if (nodes.length === 0) return { nodes, width: 120, height: 60, layered: false };

  let layered = false;
  if (directed) {
    const indeg = new Map(nodes.map((n) => [n.id, 0]));
    for (const e of edges) if (e.from !== e.to) indeg.set(e.to, indeg.get(e.to)! + 1);
    const layer = new Map<string, number>();
    const queue = nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id);
    for (const id of queue) layer.set(id, 0);
    let done = 0;
    while (queue.length) {
      const id = queue.shift()!;
      done++;
      for (const e of edges) {
        if (e.from !== id || e.to === id) continue;
        layer.set(e.to, Math.max(layer.get(e.to) ?? 0, layer.get(id)! + 1));
        indeg.set(e.to, indeg.get(e.to)! - 1);
        if (indeg.get(e.to) === 0) queue.push(e.to);
      }
    }
    if (done === nodes.length) {
      layered = true;
      const cols: GNode[][] = [];
      for (const n of nodes) (cols[layer.get(n.id)!] ??= []).push(n);
      const rowH = 48;
      const tallest = Math.max(...cols.map((c) => c.length));
      let x = 16;
      cols.forEach((col, ci) => {
        if (ci > 0) {
          // Order by the average row of the predecessors to keep edges short.
          const rank = (n: GNode): number => {
            const ys = edges.filter((e) => e.to === n.id && byId.get(e.from) !== n).map((e) => byId.get(e.from)!.y);
            return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : 0;
          };
          col.sort((a, b) => rank(a) - rank(b));
        }
        const colW = Math.max(...col.map((n) => n.w));
        const top = 16 + ((tallest - col.length) * rowH) / 2;
        col.forEach((n, i) => {
          n.x = x + colW / 2;
          n.y = top + i * rowH + n.h / 2;
        });
        x += colW + 64;
      });
      return { nodes, width: x - 64 + 16, height: tallest * rowH + 16, layered };
    }
  }
  const maxW = Math.max(...nodes.map((n) => n.w));
  const r = Math.max(70, (nodes.length * (maxW * 0.5 + 30)) / (2 * Math.PI) + 20);
  const cx = r + maxW / 2 + 16;
  const cy = r + 13 + 16;
  nodes.forEach((n, i) => {
    const a = -Math.PI / 2 + (i / nodes.length) * Math.PI * 2;
    n.x = cx + Math.cos(a) * r;
    n.y = cy + Math.sin(a) * r;
  });
  return { nodes, width: cx * 2, height: cy * 2, layered };
}

/** Point where the segment from the node centre towards (tx,ty) leaves the node's box. */
function edgeOfBox(n: GNode, tx: number, ty: number, pad = 0): [number, number] {
  const dx = tx - n.x;
  const dy = ty - n.y;
  if (dx === 0 && dy === 0) return [n.x, n.y];
  const k = Math.min((n.w / 2 + pad) / Math.abs(dx || 1e-9), (n.h / 2 + pad) / Math.abs(dy || 1e-9));
  return [n.x + dx * k, n.y + dy * k];
}

let graphSeq = 0;

function renderGraph(d: any): { body: HTMLElement; tools: HTMLElement[] } {
  const directed = d.directed === true;
  const lay = layoutGraph(arr(d.nodes), arr(d.edges), directed);
  const byId = new Map(lay.nodes.map((n) => [n.id, n]));
  const markerId = `arrow-${++graphSeq}`;
  const root = svg('svg', { viewBox: `0 0 ${Math.ceil(lay.width)} ${Math.ceil(lay.height)}`, width: Math.ceil(lay.width), height: Math.ceil(lay.height), role: 'img', 'aria-label': `Graph with ${lay.nodes.length} nodes` });
  if (directed) {
    root.append(svg('defs', {}, svg('marker', { id: markerId, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 8, markerHeight: 8, orient: 'auto-start-reverse' }, svg('path', { d: 'M0,0 L10,5 L0,10 z', class: 'g-arrow' }))));
  }
  const edges = arr(d.edges).filter((e: any) => e && byId.has(str(e.from)) && byId.has(str(e.to))) as any[];
  const seen = new Map<string, number>();
  for (const e of edges) {
    const a = byId.get(str(e.from))!;
    const b = byId.get(str(e.to))!;
    const pairKey = [a.id, b.id].sort().join('\u0000');
    const nth = seen.get(pairKey) ?? 0;
    seen.set(pairKey, nth + 1);
    const hasReverse = edges.some((o) => o !== e && str(o.from) === b.id && str(o.to) === a.id);
    let path: string;
    let lx: number;
    let ly: number;
    if (a === b) {
      const top = a.y - a.h / 2;
      path = `M${a.x - 10},${top} C${a.x - 26},${top - 34} ${a.x + 26},${top - 34} ${a.x + 10},${top}`;
      lx = a.x;
      ly = top - 28;
    } else {
      // Parallel and opposite edges bow apart so both stay visible.
      const bend = (hasReverse || nth > 0 ? 18 : 0) + nth * 14;
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const cx = mx + (-(b.y - a.y) / len) * bend;
      const cy = my + ((b.x - a.x) / len) * bend;
      const [sx, sy] = edgeOfBox(a, cx, cy);
      const [ex, ey] = edgeOfBox(b, cx, cy, directed ? 2 : 0);
      path = `M${sx.toFixed(1)},${sy.toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${ex.toFixed(1)},${ey.toFixed(1)}`;
      lx = (sx + 2 * cx + ex) / 4;
      ly = (sy + 2 * cy + ey) / 4;
    }
    const attrs: Record<string, string> = { d: path, class: 'g-edge' };
    if (directed) attrs['marker-end'] = `url(#${markerId})`;
    root.append(svg('path', attrs));
    if (e.label !== undefined && str(e.label) !== '') root.append(svg('text', { x: lx.toFixed(1), y: (ly + 4).toFixed(1), 'text-anchor': 'middle', class: 'g-edge-label' }, str(e.label)));
  }
  for (const n of lay.nodes) {
    root.append(
      svg('g', { class: 'g-node' }, svg('rect', { x: (n.x - n.w / 2).toFixed(1), y: (n.y - n.h / 2).toFixed(1), width: n.w.toFixed(1), height: n.h }), svg('text', { x: n.x.toFixed(1), y: (n.y + 4).toFixed(1), 'text-anchor': 'middle' }, n.label)),
    );
  }

  const nodeTable = tableEl(['Node', 'Label'], arr(d.nodes).map((n: any) => [str(n?.id), str(n?.label ?? '')]));
  const edgeTable = tableEl(['From', 'To', 'Label'], arr(d.edges).map((e: any) => [str(e?.from), str(e?.to), str(e?.label ?? '')]));
  const dataId = `graph-data-${graphSeq}`;
  const data = el('div', { class: 'b-graph-data', id: dataId, hidden: true }, nodeTable, edgeTable);
  const toggle = el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Data table', 'aria-expanded': 'false', 'aria-controls': dataId });
  toggle.addEventListener('click', () => {
    data.hidden = !data.hidden;
    toggle.setAttribute('aria-expanded', String(!data.hidden));
  });
  const kind = el('p', { class: 'muted', text: `${directed ? 'Directed' : 'Undirected'} graph, ${lay.nodes.length} nodes, ${edges.length} edges.` });
  return { body: el('div', { class: 'b-graph' }, kind, root, data), tools: [toggle] };
}

// ---------------------------------------------------------------- DOM renderers

function tableEl(columns: unknown[], rows: unknown[][]): HTMLTableElement {
  const head = el('tr', {}, ...columns.map((c) => el('th', { text: str(c) })));
  head.querySelectorAll('th').forEach((th) => th.setAttribute('scope', 'col'));
  const body = el('tbody');
  for (const r of rows) {
    body.append(el('tr', {}, ...arr(r).map((c) => el('td', { class: typeof c === 'number' ? 'num' : undefined, text: str(c) }))));
  }
  return el('table', { class: 'b-table' }, el('thead', {}, head), body);
}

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

const lines = (cls: string, rows: string[], level = false): HTMLElement => {
  const pre = el('pre', { class: cls });
  rows.forEach((row, i) => {
    pre.append(el('span', { class: 'line', 'data-level': level ? logLevel(row) : undefined, text: row }));
    if (i < rows.length - 1) pre.append('\n');
  });
  return pre;
};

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
      return { body: tableEl(columns, rows), tools: [csv] };
    }
    case 'graph':
      return renderGraph(d);
    case 'code': {
      const pre = lines('b-code', str(d.source).replace(/\r\n?/g, '\n').split('\n'));
      if (d.language) pre.dataset.language = str(d.language);
      return { body: pre, tools: d.language ? [el('span', { class: 'block-kind', text: str(d.language) })] : [] };
    }
    case 'log':
      return { body: lines('b-log', arr(d.lines).map(str), true), tools: [] };
    case 'hexdump': {
      const pre = el('pre', { class: 'b-hex' });
      for (const r of hexRows(d)) pre.append(el('span', { class: 'hx-off', text: `${r.offset}  ` }), el('span', { class: 'hx-bytes', text: r.hex }), el('span', { class: 'hx-ascii', text: `  |${r.ascii}|` }), '\n');
      return { body: pre, tools: [] };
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
