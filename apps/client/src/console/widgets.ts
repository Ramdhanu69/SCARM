// Click-to-answer widgets. A widget never holds the answer: the answer is the string in the text
// field. A click computes a new string and hands it to `set`; `sync` redraws the widget from the
// string, whether it came from a click or from typing.
import { clear, el } from '../ui/dom';
import { bitsOf, hasItem, moveItem, removeAt, splitItems, toggleBit, toggleItem, type AnswerSpec } from './answer';

export interface AnswerWidget {
  /** A fieldset, so one `disabled` switches every control in it off. */
  node: HTMLFieldSetElement;
  sync(value: string): void;
}

export interface WidgetOpts {
  /** Ids the console's own readings mention, offered as click targets. */
  candidates: string[];
  /** How many bit positions to start with. */
  bitCount: number;
  set(value: string): void;
}

const MAX_BITS = 64;

/** Focus the control with this key after a redraw, so the keyboard stays where the user was. */
function refocus(root: HTMLElement, key: string | null, fallback?: string): void {
  if (!key) return;
  const sel = (k: string): HTMLElement | null => root.querySelector<HTMLElement>(`[data-k="${CSS.escape(k)}"]:not(:disabled)`);
  (sel(key) ?? (fallback ? root.querySelector<HTMLElement>(fallback) : null))?.focus();
}

const focusedKey = (root: HTMLElement): string | null => {
  const a = document.activeElement as HTMLElement | null;
  return a && root.contains(a) ? (a.dataset.k ?? null) : null;
};

function bitsWidget(opts: WidgetOpts): AnswerWidget {
  const row = el('div', { class: 'aw-bits' });
  const count = el('span', { class: 'muted' });
  const fewer = el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: '- Fewer', 'data-k': 'fewer' });
  const more = el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: '+ More', 'data-k': 'more' });
  const node = el('fieldset', { class: 'aw' }, el('legend', { class: 'aw-label', text: 'Click a position to switch it between 0 and 1' }), row, el('div', { class: 'aw-tools' }, fewer, more, count));
  let n = Math.max(1, Math.min(MAX_BITS, opts.bitCount));
  let value = '';

  const sync = (v: string): void => {
    value = v;
    const bits = bitsOf(v);
    n = Math.min(MAX_BITS, Math.max(n, bits.length));
    const key = focusedKey(node);
    clear(row);
    for (let i = 0; i < n; i++) {
      const bit = bits[i] ?? '';
      const b = el(
        'button',
        { class: 'aw-bit', type: 'button', 'data-k': `bit:${i}`, 'data-bit': bit, 'aria-pressed': String(bit === '1'), 'aria-label': `Position ${i + 1}: ${bit || 'not set'}` },
        el('span', { class: 'aw-bit-pos', text: String(i + 1) }),
        el('span', { class: 'aw-bit-val', text: bit || '-' }),
      );
      b.addEventListener('click', () => opts.set(toggleBit(value, i, n)));
      row.append(b);
    }
    count.textContent = `${n} position${n === 1 ? '' : 's'}`;
    fewer.disabled = n <= 1;
    more.disabled = n >= MAX_BITS;
    refocus(node, key);
  };
  fewer.addEventListener('click', () => {
    n -= 1;
    const bits = bitsOf(value);
    if (bits.length > n) opts.set(bits.slice(0, n));
    else sync(value);
  });
  more.addEventListener('click', () => {
    const bits = bitsOf(value);
    n += 1;
    // A fully set row grows by an explicit 0; a row with unset positions just gains one more.
    if (bits.length === n - 1 && bits.length > 0) opts.set(`${bits}0`);
    else sync(value);
  });
  return { node, sync };
}

function orderedWidget(spec: AnswerSpec, opts: WidgetOpts): AnswerWidget {
  const chips = el('ol', { class: 'aw-chips' });
  const cands = el('div', { class: 'aw-cands' });
  const node = el('fieldset', { class: 'aw' }, el('legend', { class: 'aw-label', text: 'Your order' }), chips);
  if (opts.candidates.length > 0) node.append(el('div', { class: 'aw-label', text: 'Click to add, in order' }), cands);
  else node.append(el('p', { class: 'muted', text: `This console shows no ${spec.idPrefix ? `${spec.idPrefix}.. ids` : 'ready-made items'} to click. Type the list in the field below, or ask the console that has them.` }));
  let value = '';
  let next: string | null = null;

  const act = (k: string, v: string): void => {
    next = k;
    opts.set(v);
  };
  const sync = (v: string): void => {
    value = v;
    const items = splitItems(v);
    const key = next ?? focusedKey(node);
    next = null;
    clear(chips);
    if (items.length === 0) chips.append(el('li', { class: 'muted', text: 'Nothing added yet.' }));
    items.forEach((id, i) => {
      const btn = (k: string, text: string, label: string, to: () => void, off = false): HTMLButtonElement => {
        const b = el('button', { class: 'aw-chip-btn', type: 'button', text, 'data-k': k, 'aria-label': label, title: label, disabled: off });
        b.addEventListener('click', to);
        return b;
      };
      chips.append(
        el(
          'li',
          { class: 'aw-chip' },
          el('span', { class: 'aw-chip-n', text: `${i + 1}.` }),
          el('span', { class: 'aw-chip-id', text: id }),
          btn(`l:${i}`, '<', `Move ${id} earlier`, () => act(`l:${i - 1}`, moveItem(value, i, -1)), i === 0),
          btn(`r:${i}`, '>', `Move ${id} later`, () => act(`r:${i + 1}`, moveItem(value, i, 1)), i === items.length - 1),
          btn(`x:${i}`, 'x', `Remove ${id}`, () => act(`x:${Math.min(i, items.length - 2)}`, removeAt(value, i))),
        ),
      );
    });
    clear(cands);
    for (const id of opts.candidates) {
      const used = hasItem(v, id);
      const b = el('button', { class: 'aw-cand', type: 'button', text: id, 'data-k': `c:${id}`, disabled: used, 'aria-label': used ? `${id} (already added)` : `Add ${id}` });
      b.addEventListener('click', () => act(`c:${id}`, toggleItem(value, id)));
      cands.append(b);
    }
    // A used candidate is disabled, and a moved chip may sit at an end: fall back to something nearby.
    refocus(node, key, key?.startsWith('c:') ? '.aw-cand:not(:disabled)' : '.aw-chip-btn:not(:disabled)');
  };
  return { node, sync };
}

function setWidget(spec: AnswerSpec, opts: WidgetOpts): AnswerWidget {
  const box = el('div', { class: 'aw-checks' });
  const node = el('fieldset', { class: 'aw' }, el('legend', { class: 'aw-label', text: 'Tick every one that applies' }), box);
  let shown: string | null = null;
  let value = '';

  const sync = (v: string): void => {
    value = v;
    // Ids typed by hand that this console does not list still get a box, so nothing typed is hidden.
    const extra = splitItems(v).filter((t) => !opts.candidates.some((c) => c.toLowerCase() === t.toLowerCase()));
    const ids = [...opts.candidates, ...extra.filter((t, i) => extra.findIndex((u) => u.toLowerCase() === t.toLowerCase()) === i)];
    const sig = ids.join(',');
    if (sig !== shown) {
      shown = sig;
      const key = focusedKey(node);
      clear(box);
      if (ids.length === 0) box.append(el('p', { class: 'muted', text: `This console shows no ${spec.idPrefix ? `${spec.idPrefix}.. ids` : 'ready-made items'} to tick. Type the list in the field below, or ask the console that has them.` }));
      for (const id of ids) {
        const input = el('input', { type: 'checkbox', 'data-k': `s:${id}`, 'data-id': id });
        input.name = id;
        input.addEventListener('change', () => opts.set(toggleItem(value, id)));
        box.append(el('label', { class: 'aw-check' }, input, el('span', { text: id })));
      }
      refocus(node, key);
    }
    for (const input of box.querySelectorAll<HTMLInputElement>('input')) input.checked = hasItem(v, input.dataset.id!);
  };
  return { node, sync };
}

/** The widget for a step, or null when a plain field is all it needs (numbers and text). */
export function answerWidget(spec: AnswerSpec, opts: WidgetOpts): AnswerWidget | null {
  if (spec.kind === 'bits') return bitsWidget(opts);
  if (spec.kind === 'ordered') return orderedWidget(spec, opts);
  if (spec.kind === 'set') return setWidget(spec, opts);
  return null;
}
