import { describe, expect, it } from 'vitest';
import { clearBend, connections, describeNode, diagramView, graphOf, tableGraph, type GraphData } from '../src/console/diagram';
import { memoryState } from '../src/console/table';
import { el } from '../src/ui/dom';

const PIPES: GraphData = {
  directed: true,
  nodes: [{ id: 'J1' }, { id: 'J2' }, { id: 'J3' }],
  edges: [
    { from: 'J1', to: 'J2', label: 'P12' },
    { from: 'J2', to: 'J3', label: 'P23' },
    { from: 'J1', to: 'J3', label: 'P13' },
  ],
};

describe('graphOf', () => {
  it('reads a graph block and drops junk', () => {
    const g = graphOf({ directed: true, nodes: [{ id: 'a', label: 'Pump' }, null, {}], edges: [{ from: 'a', to: 'b', label: 7 }, { from: 'a' }, null, { from: 'b', to: 'a', label: '' }] });
    expect(g).toEqual({ directed: true, nodes: [{ id: 'a', label: 'Pump' }], edges: [{ from: 'a', to: 'b', label: '7' }, { from: 'b', to: 'a' }] });
    expect(graphOf(null)).toEqual({ directed: false, nodes: [], edges: [] });
    expect(graphOf({ nodes: 'x', edges: 5 }).nodes).toEqual([]);
  });
});

describe('tableGraph', () => {
  it('reads a state table as a state diagram and merges keys that lead to the same state', () => {
    const g = tableGraph(['State', '2', '7', 'F'], [
      ['Q1', 'Q1', 'Q2', 'Q2'],
      ['Q2', 'Q3', 'Q1', 'Q2'],
      ['Q3', 'Q3', 'Q3', 'Q3'],
    ])!;
    expect(g.directed).toBe(true);
    expect(g.nodes.map((n) => n.id)).toEqual(['Q1', 'Q2', 'Q3']);
    expect(g.edges).toEqual([
      { from: 'Q1', to: 'Q1', label: '2' },
      { from: 'Q1', to: 'Q2', label: '7,F' },
      { from: 'Q2', to: 'Q3', label: '2' },
      { from: 'Q2', to: 'Q1', label: '7' },
      { from: 'Q2', to: 'Q2', label: 'F' },
      { from: 'Q3', to: 'Q3', label: '2,7,F' },
    ]);
  });

  it('reads a gate schedule as a circuit: inputs point at their gate', () => {
    const g = tableGraph(['Gate', 'Function', 'Input 1', 'Input 2'], [
      ['G1', 'XOR', 'W66', 'W30'],
      ['G2', 'AND', 'G1', 'W30'],
    ])!;
    expect(g.nodes).toEqual([{ id: 'W66' }, { id: 'W30' }, { id: 'G1', label: 'XOR' }, { id: 'G2', label: 'AND' }]);
    expect(g.edges).toEqual([
      { from: 'W66', to: 'G1' },
      { from: 'W30', to: 'G1' },
      { from: 'G1', to: 'G2' },
      { from: 'W30', to: 'G2' },
    ]);
  });

  it('leaves ordinary tables alone', () => {
    expect(tableGraph(['Rod', 'Channel', 'Bank'], [['R1', 'A5', 'A'], ['R2', 'G4', 'B']])).toBeNull();
    expect(tableGraph(['Lock', 'Valve', 'Held by'], [['L14', 'FCV-838', 'K34'], ['L33', 'FCV-2', 'FREE']])).toBeNull();
    expect(tableGraph(['State', 'Bolt'], [['Q1', 'LOCKED'], ['Q2', 'UNLOCKED']])).toBeNull();
  });

  it('does not mistake numbered rows for states', () => {
    // Tap positions and position weights are small numbers that could all be row numbers.
    expect(tableGraph(['Tap', 'Position', 'Check'], [[1, 2, 3], [2, 3, 1], [3, 1, 2]])).toBeNull();
    expect(tableGraph(['Letter position', 'Weight'], [[1, 2], [2, 1]])).toBeNull();
  });

  it('refuses duplicate, empty or too few rows', () => {
    expect(tableGraph(['State', 'a', 'b'], [['Q1', 'Q1', 'Q1'], ['Q1', 'Q1', 'Q1']])).toBeNull();
    expect(tableGraph(['State', 'a', 'b'], [['Q1', 'Q1', 'Q1']])).toBeNull();
    expect(tableGraph(['State', 'a', 'b'], [['', 'Q2', 'Q2'], ['Q2', 'Q2', 'Q2']])).toBeNull();
    expect(tableGraph([], [])).toBeNull();
    expect(tableGraph(['Gate', 'Input 1'], [['G1', ''], ['G2', '']])).toBeNull();
  });
});

describe('connections and describeNode', () => {
  it('splits a directed node into where it goes and where it comes from', () => {
    expect(connections(PIPES, 'J2')).toEqual({ out: [{ id: 'J3', label: 'P23' }], in: [{ id: 'J1', label: 'P12' }] });
    expect(describeNode(PIPES, 'J1')).toBe('J1 goes to: J2 (P12), J3 (P13). Comes from: nothing.');
    expect(describeNode(PIPES, 'J3')).toBe('J3 goes to: nothing. Comes from: J2 (P23), J1 (P13).');
  });

  it('lists every neighbour of an undirected node together', () => {
    const g: GraphData = { directed: false, nodes: [], edges: [{ from: 'a', to: 'b' }, { from: 'c', to: 'a' }] };
    expect(connections(g, 'a')).toEqual({ out: [{ id: 'b', label: undefined }, { id: 'c', label: undefined }], in: [] });
    expect(describeNode(g, 'a')).toBe('a is joined to: b, c.');
  });

  it('counts a self-loop once', () => {
    const g: GraphData = { directed: true, nodes: [], edges: [{ from: 'q', to: 'q', label: '2' }] };
    expect(connections(g, 'q')).toEqual({ out: [{ id: 'q', label: '2' }], in: [] });
  });
});

describe('clearBend', () => {
  const box = (x: number, y: number) => ({ x, y, w: 60, h: 26 });

  it('keeps a straight arrow when nothing is in the way', () => {
    expect(clearBend(box(40, 100), box(400, 100), [box(200, 30)], 0, 440, 200)).toBe(0);
    expect(clearBend(box(40, 100), box(400, 100), [], 18, 440, 200)).toBe(18);
  });

  it('bows around a node that sits on the straight line', () => {
    const bend = clearBend(box(40, 100), box(400, 100), [box(220, 100)], 0, 440, 200);
    expect(bend).not.toBe(0);
    // The middle of the curve is half the bend away from the line: clear of the 26 px box plus margin.
    expect(Math.abs(bend) / 2).toBeGreaterThan(17);
  });

  it('bows to the side that stays inside the drawing', () => {
    // The line runs along the top edge, so only the bow downwards (positive for a left-to-right arrow) fits.
    expect(clearBend(box(40, 20), box(400, 20), [box(220, 20)], 0, 440, 200)).toBeGreaterThan(0);
  });

  it('gives up and keeps the base bend when no bow fits', () => {
    expect(clearBend(box(40, 20), box(400, 20), [box(220, 20)], 0, 440, 40)).toBe(0);
  });
});

describe('diagramView', () => {
  const build = (state = memoryState()) => {
    const table = el('table', {});
    const view = diagramView(PIPES, table, state);
    const node = (id: string): SVGElement => [...view.body.querySelectorAll<SVGElement>('.g-node')].find((n) => n.textContent === id)!;
    return { ...view, table, node, state };
  };

  it('draws a node per junction and an arrow per pipe', () => {
    const { body } = build();
    expect(body.querySelectorAll('.g-node').length).toBe(3);
    expect(body.querySelectorAll('path.g-edge').length).toBe(3);
    expect(body.querySelector('.g-info')!.textContent).toContain('Click a node');
  });

  it('highlights the connections of the clicked node and explains them', () => {
    const { body, node } = build();
    node('J2').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(node('J2').getAttribute('class')).toContain('is-sel');
    expect(node('J2').getAttribute('aria-pressed')).toBe('true');
    expect(node('J1').getAttribute('class')).toContain('is-near');
    expect(body.querySelectorAll('.g-edge.is-out').length).toBe(1);
    expect(body.querySelectorAll('.g-edge.is-in').length).toBe(1);
    expect(body.querySelector('.g-info')!.textContent).toBe('J2 goes to: J3 (P23). Comes from: J1 (P12).');
    expect(body.querySelector('svg')!.getAttribute('class')).toContain('has-sel');
  });

  it('clears the highlight when the node is clicked again', () => {
    const { body, node, state } = build();
    node('J2').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(state.get('sel')).toBe('J2');
    node('J2').dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(body.querySelectorAll('.is-sel, .is-out, .is-in').length).toBe(0);
    expect(state.get('sel')).toBeUndefined();
  });

  it('works from the keyboard', () => {
    const { node } = build();
    node('J1').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(node('J1').getAttribute('aria-pressed')).toBe('true');
    expect(node('J1').getAttribute('tabindex')).toBe('0');
  });

  it('keeps the table behind a toggle and remembers the choice', () => {
    const { body, tools, table, state } = build();
    const toggle = tools[0] as HTMLButtonElement;
    expect(toggle.textContent).toBe('Table view');
    expect(table.parentElement!.hidden).toBe(true);
    toggle.click();
    expect(table.parentElement!.hidden).toBe(false);
    expect(body.querySelector<HTMLElement>('.g-picture')!.hidden).toBe(true);
    expect(toggle.textContent).toBe('Diagram view');
    expect(state.get('view')).toBe('table');
    expect(build(state).tools[0]!.textContent).toBe('Diagram view');
  });

  it('restores the picked node and ignores one that no longer exists', () => {
    const state = memoryState();
    state.set('sel', 'J3');
    expect(build(state).node('J3').getAttribute('class')).toContain('is-sel');
    state.set('sel', 'gone');
    expect(build(state).body.querySelector('.is-sel')).toBeNull();
  });

  it('hides edge labels of a crowded diagram until a node is picked', () => {
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const edges = ids.flatMap((from) => ids.map((to) => ({ from, to, label: `${from}${to}` })));
    const { body } = diagramView({ directed: true, nodes: ids.map((id) => ({ id })), edges }, el('div', {}));
    expect(body.querySelector('svg')!.getAttribute('class')).toContain('g-dense');
    expect(body.querySelector('.g-info')!.textContent).toContain('Arrow labels show');
  });
});
