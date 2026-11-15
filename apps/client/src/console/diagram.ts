// Node-and-arrow diagrams: `graph` blocks, and tables that are graphs in disguise (a state table, a
// gate schedule). Click a node to highlight what it connects to; the plain table stays one toggle away.
import { el, svg } from '../ui/dom';
import { arr, memoryState, str, type BlockState } from './table';

export interface GraphEdge {
  from: string;
  to: string;
  label?: string;
}

export interface GraphData {
  directed: boolean;
  nodes: { id: string; label?: string }[];
  edges: GraphEdge[];
  /** One sentence on what an arrow means, for diagrams built from a table. */
  note?: string;
}

// ---------------------------------------------------------------- pure helpers (unit tested)

/** A `graph` block's data with junk entries dropped. */
export function graphOf(d: any): GraphData {
  return {
    directed: d?.directed === true,
    nodes: (arr(d?.nodes) as any[]).filter((n) => n && n.id !== undefined).map((n) => ({ id: str(n.id), ...(n.label !== undefined ? { label: str(n.label) } : {}) })),
    edges: (arr(d?.edges) as any[])
      .filter((e) => e && e.from !== undefined && e.to !== undefined)
      .map((e) => ({ from: str(e.from), to: str(e.to), ...(e.label !== undefined && str(e.label) !== '' ? { label: str(e.label) } : {}) })),
  };
}

/**
 * Reads a table as a graph when its cells say so, else null.
 *  - State table: the first column names the states and every other cell is one of those names.
 *    Each cell becomes an arrow (row state -> cell state) labelled with its column header.
 *  - Input table: one or more "Input ..." columns. Each input becomes an arrow into the row's item.
 */
export function tableGraph(columns: unknown[], rawRows: unknown[]): GraphData | null {
  const cols = columns.map(str);
  const rows = rawRows.map((r) => arr(r).map(str));
  if (cols.length < 2 || rows.length < 2) return null;
  const ids = rows.map((r) => r[0] ?? '');
  // Row ids must be names: a column of plain numbers (positions, counts) is not a list of nodes.
  if (new Set(ids).size !== ids.length || ids.some((id) => id === '' || /^-?\d+(\.\d+)?$/.test(id))) return null;
  const known = new Set(ids);

  if (cols.length >= 3 && rows.every((r) => r.length === cols.length && r.slice(1).every((c) => known.has(c)))) {
    const merged = new Map<string, GraphEdge & { keys: string[] }>();
    for (const r of rows) {
      r.slice(1).forEach((to, k) => {
        const key = `${r[0]}\u0000${to}`;
        const e = merged.get(key) ?? { from: r[0]!, to, keys: [] };
        e.keys.push(cols[k + 1]!);
        merged.set(key, e);
      });
    }
    return {
      directed: true,
      nodes: ids.map((id) => ({ id })),
      edges: [...merged.values()].map((e) => ({ from: e.from, to: e.to, label: e.keys.join(',') })),
      note: `An arrow A -> B labelled K is the table cell in row A, column K: it holds B. Labels list every column that leads there.`,
    };
  }

  const inputCols = cols.map((c, i) => (/^inputs?\b/i.test(c.trim()) ? i : -1)).filter((i) => i > 0);
  if (inputCols.length > 0) {
    const fnCol = cols.findIndex((c, i) => i > 0 && /^(function|type|op(eration)?)$/i.test(c.trim()));
    const nodes: GraphData['nodes'] = [];
    const seen = new Set<string>();
    const edges: GraphEdge[] = [];
    for (const r of rows) {
      for (const i of inputCols) {
        const from = r[i] ?? '';
        if (from === '') continue;
        if (!known.has(from) && !seen.has(from)) {
          seen.add(from);
          nodes.push({ id: from });
        }
        edges.push({ from, to: r[0]! });
      }
    }
    if (edges.length === 0) return null;
    for (const r of rows) nodes.push({ id: r[0]!, ...(fnCol > 0 && r[fnCol] ? { label: r[fnCol] } : {}) });
    return { directed: true, nodes, edges, note: `An arrow X -> ${ids[0]} means X is an input of ${ids[0]}. The text after the colon is its ${fnCol > 0 ? cols[fnCol]!.toLowerCase() : 'row'}.` };
  }
  return null;
}

/** What a node connects to. In an undirected graph every neighbour is in `out`. */
export function connections(g: GraphData, id: string): { out: { id: string; label?: string }[]; in: { id: string; label?: string }[] } {
  const out: { id: string; label?: string }[] = [];
  const into: { id: string; label?: string }[] = [];
  for (const e of g.edges) {
    if (e.from === id) out.push({ id: e.to, label: e.label });
    else if (e.to === id) (g.directed ? into : out).push({ id: e.from, label: e.label });
  }
  return { out, in: into };
}

/** The sentence under the diagram for the selected node. */
export function describeNode(g: GraphData, id: string): string {
  const c = connections(g, id);
  const list = (xs: { id: string; label?: string }[]): string => (xs.length ? xs.map((x) => (x.label ? `${x.id} (${x.label})` : x.id)).join(', ') : 'nothing');
  if (!g.directed) return `${id} is joined to: ${list(c.out)}.`;
  return `${id} goes to: ${list(c.out)}. Comes from: ${list(c.in)}.`;
}

// ---------------------------------------------------------------- layout

interface GNode {
  id: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Layered left-to-right layout for directed acyclic graphs, a circle for everything else.
 * `spread` widens the circle for diagrams with many edges.
 */
export function layoutGraph(rawNodes: unknown[], rawEdges: unknown[], directed: boolean, spread = 1): { nodes: GNode[]; width: number; height: number; layered: boolean } {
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
  const r = Math.max(70, (nodes.length * (maxW * 0.5 + 30)) / (2 * Math.PI) + 20) * Math.max(1, spread);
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

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

const BEND_STEPS = [0, 28, -28, 56, -56, 84, -84, 112, -112];

/**
 * How far the curve a -> b bows sideways. Starts from `base` and bows further until the curve
 * misses every other node's box and stays inside the drawing, so no arrow runs through a node it
 * does not touch. Falls back to `base` when nothing fits.
 */
export function clearBend(a: Box, b: Box, others: Box[], base: number, width: number, height: number): number {
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const nx = -(b.y - a.y) / len;
  const ny = (b.x - a.x) / len;
  for (const step of BEND_STEPS) {
    const bend = base + step;
    const cx = (a.x + b.x) / 2 + nx * bend;
    const cy = (a.y + b.y) / 2 + ny * bend;
    let clear = true;
    for (let t = 0.1; t < 0.95 && clear; t += 0.1) {
      const px = (1 - t) * (1 - t) * a.x + 2 * t * (1 - t) * cx + t * t * b.x;
      const py = (1 - t) * (1 - t) * a.y + 2 * t * (1 - t) * cy + t * t * b.y;
      clear = px >= 0 && px <= width && py >= 0 && py <= height && !others.some((o) => Math.abs(px - o.x) < o.w / 2 + 4 && Math.abs(py - o.y) < o.h / 2 + 4);
    }
    if (clear) return bend;
  }
  return base;
}

// ---------------------------------------------------------------- DOM

/** Above this many edges the labels only show for the selected node, or the drawing is unreadable. */
const DENSE_EDGES = 14;
const LOOP = 30;
let graphSeq = 0;

/**
 * The diagram, the sentence for the selected node, and `table` behind a "Table view" toggle.
 * The selected node and the view are remembered in `state`.
 */
export function diagramView(g: GraphData, table: HTMLElement, state: BlockState = memoryState()): { body: HTMLElement; tools: HTMLElement[] } {
  const dense = g.edges.length > DENSE_EDGES;
  const lay = layoutGraph(g.nodes, g.edges, g.directed, dense ? 1.5 : 1);
  const byId = new Map(lay.nodes.map((n) => [n.id, n]));
  const seq = ++graphSeq;
  const markerId = `arrow-${seq}`;
  // Self-loops stick out of their node, so the drawing needs room around it.
  const pad = g.edges.some((e) => e.from === e.to) ? LOOP + 8 : 0;
  const w = Math.ceil(lay.width + pad * 2);
  const h = Math.ceil(lay.height + pad * 2);
  const root = svg('svg', { viewBox: `${-pad} ${-pad} ${w} ${h}`, width: w, height: h, role: 'group', 'aria-label': `Diagram with ${lay.nodes.length} nodes and ${g.edges.length} ${g.directed ? 'arrows' : 'links'}` });
  // Shrinks to fit the column, but never below three quarters of its size: after that it scrolls.
  root.style.minWidth = `${Math.round(w * 0.75)}px`;
  if (dense) root.classList.add('g-dense');
  if (g.directed) {
    const marker = (id: string, cls: string): SVGElement => svg('marker', { id, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 10, markerHeight: 10, markerUnits: 'userSpaceOnUse', orient: 'auto-start-reverse' }, svg('path', { d: 'M0,0 L10,5 L0,10 z', class: cls }));
    root.append(svg('defs', {}, marker(markerId, 'g-arrow'), marker(`${markerId}-out`, 'g-arrow g-arrow-out'), marker(`${markerId}-in`, 'g-arrow g-arrow-in')));
  }
  const edgeLayer = svg('g', {});
  const labelLayer = svg('g', {});
  const nodeLayer = svg('g', {});
  root.append(edgeLayer, labelLayer, nodeLayer);

  const drawn: { e: GraphEdge; path: SVGElement; label: SVGElement | null }[] = [];
  const seen = new Map<string, number>();
  for (const e of g.edges) {
    const a = byId.get(e.from)!;
    const b = byId.get(e.to)!;
    const pairKey = [a.id, b.id].sort().join('\u0000');
    const nth = seen.get(pairKey) ?? 0;
    seen.set(pairKey, nth + 1);
    let path: string;
    let lx: number;
    let ly: number;
    if (a === b) {
      // A loop leaves the node on the side facing away from the middle of the drawing (upwards in a layered one).
      let ux = lay.layered ? 0 : a.x - lay.width / 2;
      let uy = lay.layered ? -1 : a.y - lay.height / 2;
      const len = Math.hypot(ux, uy);
      if (len < 1) [ux, uy] = [0, -1];
      else [ux, uy] = [ux / len, uy / len];
      const [px, py] = edgeOfBox(a, a.x + ux * 1000, a.y + uy * 1000);
      const [vx, vy] = [-uy, ux];
      const p = (along: number, side: number): string => `${(px + ux * along + vx * side).toFixed(1)},${(py + uy * along + vy * side).toFixed(1)}`;
      path = `M${p(0, 8)} C${p(LOOP, 20)} ${p(LOOP, -20)} ${p(0, -8)}`;
      lx = px + ux * (LOOP - 2);
      ly = py + uy * (LOOP - 2);
    } else {
      const hasReverse = g.edges.some((o) => o !== e && o.from === b.id && o.to === a.id);
      // Parallel and opposite edges bow apart so both stay visible.
      const others = lay.nodes.filter((n) => n !== a && n !== b);
      const bend = clearBend(a, b, others, (hasReverse || nth > 0 ? 18 : 0) + nth * 14, lay.width, lay.height);
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const cx = mx + (-(b.y - a.y) / len) * bend;
      const cy = my + ((b.x - a.x) / len) * bend;
      const [sx, sy] = edgeOfBox(a, cx, cy);
      const [ex, ey] = edgeOfBox(b, cx, cy, g.directed ? 2 : 0);
      path = `M${sx.toFixed(1)},${sy.toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${ex.toFixed(1)},${ey.toFixed(1)}`;
      lx = (sx + 2 * cx + ex) / 4;
      ly = (sy + 2 * cy + ey) / 4;
    }
    const attrs: Record<string, string> = { d: path, class: 'g-edge' };
    if (g.directed) attrs['marker-end'] = `url(#${markerId})`;
    const node = svg('path', attrs);
    edgeLayer.append(node);
    const label = e.label ? svg('text', { x: lx.toFixed(1), y: (ly + 4).toFixed(1), 'text-anchor': 'middle', class: 'g-edge-label' }, e.label) : null;
    if (label) labelLayer.append(label);
    drawn.push({ e, path: node, label });
  }

  const info = el('p', { class: 'g-info', role: 'status' });
  const idle = `Click a node to highlight its connections.${dense ? ' Arrow labels show for the node you pick.' : ''}`;
  const nodeEls = new Map<string, SVGElement>();
  let selected: string | null = null;

  function select(id: string | null): void {
    selected = id !== null && byId.has(id) ? id : null;
    state.set('sel', selected ?? undefined);
    root.classList.toggle('has-sel', selected !== null);
    const near = new Set<string>();
    for (const d of drawn) {
      const out = selected !== null && (d.e.from === selected || (!g.directed && d.e.to === selected));
      const into = selected !== null && !out && d.e.to === selected;
      d.path.setAttribute('class', `g-edge${out ? ' is-out' : into ? ' is-in' : ''}`);
      d.label?.setAttribute('class', `g-edge-label${out || into ? ' is-hot' : ''}`);
      if (g.directed) d.path.setAttribute('marker-end', `url(#${markerId}${out ? '-out' : into ? '-in' : ''})`);
      if (out || into) {
        edgeLayer.append(d.path); // drawn last, so on top of the dimmed ones
        near.add(d.e.from).add(d.e.to);
      }
    }
    for (const [nid, node] of nodeEls) {
      node.setAttribute('class', `g-node${nid === selected ? ' is-sel' : near.has(nid) ? ' is-near' : ''}`);
      node.setAttribute('aria-pressed', String(nid === selected));
    }
    info.textContent = selected === null ? idle : describeNode(g, selected);
  }

  for (const n of lay.nodes) {
    const node = svg(
      'g',
      { class: 'g-node', tabindex: 0, role: 'button', 'aria-pressed': 'false', 'aria-label': `${n.label}. Show its connections.` },
      svg('rect', { x: (n.x - n.w / 2).toFixed(1), y: (n.y - n.h / 2).toFixed(1), width: n.w.toFixed(1), height: n.h }),
      svg('text', { x: n.x.toFixed(1), y: (n.y + 4).toFixed(1), 'text-anchor': 'middle' }, n.label),
    );
    const toggle = (): void => select(selected === n.id ? null : n.id);
    node.addEventListener('click', (e) => {
      e.stopPropagation();
      toggle();
    });
    node.addEventListener('keydown', (e) => {
      const k = (e as KeyboardEvent).key;
      if (k !== 'Enter' && k !== ' ') return;
      e.preventDefault();
      e.stopPropagation(); // Enter must not reach the game as "interact"
      toggle();
    });
    nodeEls.set(n.id, node);
    nodeLayer.append(node);
  }
  root.addEventListener('click', () => select(null));
  select(state.get<string>('sel') ?? null);

  const kind = el('p', { class: 'muted', text: `${lay.nodes.length} nodes, ${g.edges.length} ${g.directed ? 'arrows' : 'links'}.${g.note ? ` ${g.note}` : ''}` });
  const canvas = el('div', { class: 'g-canvas' }, root);
  const picture = el('div', { class: 'g-picture' }, kind, canvas, info);
  const data = el('div', { class: 'b-graph-data' }, table);
  const toggle = el('button', { class: 'btn btn-ghost btn-small', type: 'button' });
  const show = (asTable: boolean): void => {
    picture.hidden = asTable;
    data.hidden = !asTable;
    toggle.textContent = asTable ? 'Diagram view' : 'Table view';
    toggle.setAttribute('aria-pressed', String(asTable));
    state.set('view', asTable ? 'table' : undefined);
  };
  toggle.addEventListener('click', () => show(!picture.hidden));
  show(state.get<string>('view') === 'table');
  return { body: el('div', { class: 'b-graph' }, picture, data), tools: [toggle] };
}
