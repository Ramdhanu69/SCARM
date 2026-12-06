// The console's own tools: a notes scratchpad, a calculator and a hex/decimal/binary converter.
// All three are local to this browser tab. Nothing typed here is sent to the server.
import { confirmDialog, el } from '../ui/dom';
import { calc, convert, formatNumber, guessBase, type Base } from './calc';
import type { ConsoleStore } from './store';
import { createWheel, TOOL_INFO, toolsButton, type ToolId } from './wheel';

const NOTES_MAX = 4000;
const HISTORY = 4;

function notes(store: ConsoleStore): HTMLElement[] {
  const area = el('textarea', { class: 'input tool-notes', 'aria-label': 'Notes for this console' });
  area.name = 'notes';
  area.maxLength = NOTES_MAX;
  area.rows = 6;
  area.spellcheck = false;
  area.placeholder = 'Scratchpad. Only you see it; it stays when the page reloads.';
  area.value = store.get<string>('notes') ?? '';
  area.addEventListener('input', () => store.set('notes', area.value || undefined));
  const clear = el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Clear notes' });
  clear.addEventListener('click', () => {
    if (!area.value) return;
    void confirmDialog({ title: 'Clear the notes?', body: 'Everything in the scratchpad of this console is removed.', confirm: 'Clear', danger: true }).then((yes) => {
      if (!yes) return;
      area.value = '';
      store.set('notes', undefined);
    });
  });
  return [area, clear];
}

function calculator(): HTMLElement[] {
  const input = el('input', { class: 'input', type: 'text', 'aria-label': 'Calculation' });
  input.name = 'calc';
  input.placeholder = '(35 + 60) * 2   0x4D xor 0xA9';
  input.autocomplete = 'off';
  input.spellcheck = false;
  const out = el('div', { class: 'tool-out', role: 'status' });
  const alt = el('div', { class: 'tool-alt muted' });
  const past = el('div', { class: 'tool-history' });
  const history: { expr: string; value: number }[] = [];

  const show = (): void => {
    const r = calc(input.value);
    out.dataset.kind = r.ok ? 'good' : 'bad';
    out.textContent = r.ok ? `= ${formatNumber(r.value)}` : r.error;
    // Whole, non-negative results are shown in hex and binary too: half the puzzles speak in those.
    alt.textContent = r.ok && Number.isSafeInteger(r.value) && r.value >= 0 ? `hex ${r.value.toString(16).toUpperCase()}   bin ${r.value.toString(2)}` : '';
  };
  input.addEventListener('input', show);
  const form = el('form', { class: 'tool-row' }, input, el('button', { class: 'btn btn-small', type: 'submit', text: 'Keep', title: 'Keep this result in the list below (Enter)' }));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const r = calc(input.value);
    if (!r.ok) return;
    history.unshift({ expr: input.value.trim(), value: r.value });
    history.length = Math.min(history.length, HISTORY);
    past.replaceChildren(
      ...history.map((h) => {
        const b = el('button', { class: 'tool-past', type: 'button', title: 'Put this result into the calculation', text: `${h.expr} = ${formatNumber(h.value)}` });
        b.addEventListener('click', () => {
          input.value += formatNumber(h.value);
          show();
          input.focus();
        });
        return b;
      }),
    );
  });
  const help = el('p', { class: 'muted tool-help', text: '+ - * / ^ mod xor and or << >> and brackets. Numbers: 42, 0x2A, 0b101010.' });
  return [form, out, alt, past, help];
}

interface Converter {
  nodes: HTMLElement[];
  load(seed: string): void;
}

function converter(): Converter {
  const fields: { base: Base; key: 'hex' | 'dec' | 'bin'; input: HTMLInputElement }[] = (
    [
      [16, 'hex', 'Hex'],
      [10, 'dec', 'Decimal'],
      [2, 'bin', 'Binary'],
    ] as const
  ).map(([base, key, label]) => {
    const input = el('input', { class: 'input', type: 'text', 'aria-label': label });
    input.name = key;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.placeholder = label;
    return { base, key, input };
  });
  const msg = el('div', { class: 'tool-out', role: 'status', 'data-kind': 'bad' });
  const from = (f: (typeof fields)[number]): void => {
    const r = f.input.value.trim() === '' ? null : convert(f.input.value, f.base);
    msg.textContent = r || f.input.value.trim() === '' ? '' : `Not a ${f.key === 'dec' ? 'decimal' : f.key === 'hex' ? 'hex' : 'binary'} number.`;
    for (const other of fields) if (other !== f) other.input.value = r ? r[other.key] : '';
  };
  for (const f of fields) f.input.addEventListener('input', () => from(f));
  const rows = fields.map((f) => el('label', { class: 'tool-field' }, el('span', { text: f.input.getAttribute('aria-label')! }), f.input));
  const help = el('p', { class: 'muted tool-help', text: 'Type in any field. Several values work too, separated by spaces: A9 D9 D6.' });
  return {
    nodes: [...rows, msg, help],
    load(seed) {
      // A selection drags brackets and punctuation along ("[0x97]"): keep digits, letters and gaps.
      const text = seed.replace(/[^0-9a-zA-Z\s,;]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
      const f = fields.find((x) => x.base === guessBase(text))!;
      if (text) {
        f.input.value = text;
        from(f);
      }
      f.input.focus();
    },
  };
}

export interface ToolBodies {
  /** The content of each tool in a `.tool-body` box, hidden until it is shown. The wheel's floating panel holds them. */
  bodies: Record<ToolId, HTMLElement>;
  /** Puts `seed` into the converter and focuses the field it fits. */
  loadConverter(seed: string): void;
}

/** The three tools, built once per console: what is typed in one stays there while another is shown. */
export function toolBodies(store: ConsoleStore): ToolBodies {
  const conv = converter();
  const body = (id: ToolId, nodes: HTMLElement[]): HTMLElement => el('div', { class: 'tool-body', 'data-tool': id, hidden: true }, ...nodes);
  return {
    bodies: { notes: body('notes', notes(store)), calc: body('calc', calculator()), convert: body('convert', conv.nodes) },
    loadConverter: conv.load,
  };
}

/** The floating panel next to the Tools button: a title bar with a Close button over the tool bodies. Hidden until a tool is shown. */
export function toolWindow(bodies: Record<ToolId, HTMLElement>): { node: HTMLElement; title: HTMLElement; close: HTMLButtonElement } {
  const title = el('h4', { class: 'section-title tool-panel-title', id: 'tool-panel-title' });
  const close = el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Close', title: 'Close (Esc)' });
  const node = el(
    'section',
    { class: 'tool-panel', role: 'group', 'aria-labelledby': 'tool-panel-title', hidden: true },
    el('header', { class: 'panel-head tool-panel-head' }, title, el('span', { class: 'spacer' }), close),
    ...TOOL_INFO.map((t) => bodies[t.id]),
  );
  return { node, title, close };
}

export interface ToolsPanel {
  node: HTMLElement;
  /** Opens the converter and loads `seed` (the text the player selected) into it. */
  openConverter(seed: string): void;
}

export function toolsPanel(store: ConsoleStore): ToolsPanel {
  const { bodies, loadConverter } = toolBodies(store);
  const { node: panel, title, close } = toolWindow(bodies);
  const button = toolsButton();
  const node = el('section', { class: 'tools', 'aria-label': 'Tools' }, button, panel);

  /** Shows one tool in the floating panel (or none) and keeps which one in the console's store, so a reload brings it back. */
  const show = (id: ToolId | null, focus: boolean): void => {
    store.set('tool:open', id ?? undefined);
    panel.hidden = id === null;
    for (const t of TOOL_INFO) bodies[t.id].hidden = t.id !== id;
    if (id === null) return;
    title.textContent = TOOL_INFO.find((t) => t.id === id)!.label;
    if (focus) bodies[id].querySelector<HTMLElement>('textarea, input')?.focus();
  };
  const wheel = createWheel({ items: TOOL_INFO, host: node, button, onChoose: (id) => show(id, true) });
  button.addEventListener('click', (e) => wheel.open(e.detail === 0)); // detail 0: Enter or Space, not the mouse
  const hide = (): void => {
    show(null, false);
    button.focus();
  };
  close.addEventListener('click', hide);
  // Esc inside the panel closes the panel only; the console behind it stays open.
  panel.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    hide();
  });

  // T opens the wheel from anywhere in this console, unless the player is typing or the tutorial is on top.
  const onKey = (e: KeyboardEvent): void => {
    if (!node.isConnected) {
      document.removeEventListener('keydown', onKey); // this console was replaced or closed
      return;
    }
    if (e.key.toLowerCase() !== 't' || e.ctrlKey || e.metaKey || e.altKey || e.repeat || wheel.isOpen) return;
    const target = e.target;
    if (!(target instanceof Element) || !node.closest('.overlay')?.contains(target)) return;
    if (target.closest('input, textarea, select, [contenteditable="true"], .tutorial')) return;
    e.preventDefault();
    wheel.open(true);
  };
  document.addEventListener('keydown', onKey);

  const saved = TOOL_INFO.find((t) => t.id === store.get<string>('tool:open'))?.id;
  if (saved) show(saved, false);

  return {
    node,
    openConverter(seed) {
      wheel.close();
      show('convert', false);
      loadConverter(seed);
    },
  };
}
