// The role console: puzzle list, answer steps, the puzzle's blocks, MOTHER hints and the console's
// inventory. Re-rendered in pieces keyed by signatures so a new `room:view` never steals focus,
// typed text or scroll position.
import type { PlayerView, Role } from '@scram/shared';
import { sfx } from '../engine/audio';
import { ROLE_LABEL, ROLE_ROOM } from '../game/world';
import type { ToastKind } from '../hud/hud';
import { openOverlay, type Overlay } from '../hud/panels';
import { ApiError, downloadFile, errorText } from '../net/api';
import type { PlayClient } from '../net/play';
import { clear, confirmDialog, copyButton, el } from '../ui/dom';
import { renderBlock } from './blocks';

type Puzzle = PlayerView['zones'][number]['meta'];

/** Instability cost of hint tiers 1..3. Server default (`hintCosts`); the protocol does not carry it. */
export const HINT_COSTS = [1, 2.5, 5];

const FORMAT_HELP: Record<string, string> = {
  int: 'A whole number, for example 42.',
  float: 'A decimal number, for example 3.14.',
  string: 'Text. Upper/lower case and extra spaces do not matter.',
  ordered_list: 'Items in order, separated by commas or spaces, for example R204, R117, R310.',
  unordered_set: 'Items in any order, separated by commas or spaces.',
  bitstring: 'Only 0 and 1, for example 101100.',
};

const secs = (ms: number): number => Math.max(0, Math.ceil(ms / 1000));

export function openConsole(client: PlayClient, toast: (text: string, kind: ToastKind) => void): { overlay: Overlay; update(v: PlayerView): void } {
  const overlay = openOverlay({ title: 'Console', panelClass: 'console-panel' });
  overlay.body.className = 'console-body';
  const nav = el('nav', { class: 'console-nav', 'aria-label': 'Puzzles' });
  const main = el('div', { class: 'console-main' });
  const side = el('aside', { class: 'console-side', 'aria-label': 'Hints and inventory' });
  overlay.body.append(nav, main, side);
  const title = overlay.head.querySelector('.panel-title') as HTMLElement;

  const head = el('div', { class: 'stack' });
  const stepsBox = el('div', {});
  const blocksBox = el('div', { class: 'stack' });
  main.append(head, stepsBox, blocksBox);
  const hintsBox = el('section', {});
  const invBox = el('section', {});
  side.append(hintsBox, invBox);

  let view = client.view!;
  let selected: string | null = null;
  let consoleRole: Role | null = null;
  const drafts = new Map<string, string>();
  const feedback = new Map<string, { text: string; kind: 'good' | 'bad' | 'warn' }>();
  const sig = { nav: '', head: '', steps: '', blocks: '', hints: '', inv: '' };
  /** Countdown labels refreshed by the timer: each returns its text for the current server time. */
  let tickers: { node: HTMLElement; text: (now: number) => string }[] = [];
  const ticker = (group: string, node: HTMLElement, text: (now: number) => string): HTMLElement => {
    node.dataset.ticker = group;
    tickers.push({ node, text });
    node.textContent = text(now());
    return node;
  };
  const dropTickers = (group: string): void => {
    tickers = tickers.filter((t) => t.node.dataset.ticker !== group);
  };
  const now = (): number => client.clock.now(Date.now());

  const allPuzzles = (v: PlayerView): Puzzle[] => v.zones.flatMap((z) => [...z.puzzles, z.meta]);
  const find = (v: PlayerView, id: string | null): Puzzle | undefined => allPuzzles(v).find((p) => p.id === id);

  function pickDefault(v: PlayerView): string | null {
    const open = allPuzzles(v).filter((p) => p.status === 'open');
    const withData = open.find((p) => v.blocks.some((b) => b.puzzleId === p.id && b.blocks.length > 0));
    return (withData ?? open[0] ?? allPuzzles(v).find((p) => p.status !== 'locked'))?.id ?? null;
  }

  function select(id: string): void {
    if (selected === id) return;
    selected = id;
    sfx.play('ui');
    main.scrollTop = 0;
    render(view);
  }

  // ---- left: zones and puzzles
  function renderNav(v: PlayerView): void {
    const s = JSON.stringify([selected, v.zones.map((z) => [z.id, z.name, z.status, [...z.puzzles, z.meta].map((p) => [p.id, p.status, p.title, p.lockedUntil > now()])])]);
    if (s === sig.nav) return;
    sig.nav = s;
    const focusId = (document.activeElement as HTMLElement | null)?.dataset?.puzzle;
    clear(nav);
    v.zones.forEach((z, zi) => {
      const group = el('div', { class: 'zone-group' }, el('div', { class: 'zone-name', 'data-status': z.status }, el('span', { text: `Zone ${zi + 1}: ${z.name}` }), el('span', { class: 'badge', 'data-status': z.status, text: z.status })));
      for (const p of [...z.puzzles, z.meta]) {
        const locked = p.status === 'locked';
        const lockout = p.status === 'open' && p.lockedUntil > now();
        const label = locked ? (p.isMeta ? 'Zone meta (locked)' : 'Locked') : `${p.isMeta ? 'META: ' : ''}${p.title ?? p.id}`;
        const b = el(
          'button',
          { class: 'puzzle-tab', type: 'button', 'data-puzzle': p.id, 'aria-current': p.id === selected ? 'true' : undefined, disabled: locked },
          el('span', { text: label }),
          el('span', { class: 'badge', 'data-status': lockout ? 'lockout' : p.status, text: lockout ? 'lockout' : p.status }),
        );
        b.addEventListener('click', () => select(p.id));
        group.append(b);
      }
      nav.append(group);
    });
    if (focusId) nav.querySelector<HTMLElement>(`[data-puzzle="${CSS.escape(focusId)}"]`)?.focus();
  }

  // ---- centre top: title and console-wide notices
  function renderHead(v: PlayerView, p: Puzzle | undefined): void {
    const lock = v.effects.find((e) => e.type === 'locked_console' && e.targetRole === v.you.console);
    const flooded = v.blocks.some((b) => b.puzzleId === selected && b.flooded);
    const s = JSON.stringify([selected, p?.title, p?.status, p?.hintsTaken, v.consoleLocked, lock?.endsAt, v.alerts.paused, flooded, v.zones.length]);
    if (s === sig.head) return;
    sig.head = s;
    dropTickers('head');
    clear(head);
    if (v.alerts.paused) head.append(el('div', { class: 'notice', 'data-kind': 'warn', role: 'status', text: 'The game is paused by the operators. Nothing can be submitted.' }));
    if (v.consoleLocked) {
      const t = ticker('head', el('strong', {}), (n) => (lock ? `${secs(lock.endsAt - n)}s` : ''));
      head.append(el('div', { class: 'notice', 'data-kind': 'bad', role: 'alert' }, 'MURPHY locked this console. Its readings are gone until the lock ends ', t, ". The Hacker's Override breaks it at once."));
    }
    if (!p) {
      head.append(el('div', { class: 'notice', text: v.zones.length ? 'No puzzle is open on this console right now.' : 'Waiting for the facility systems to come online.' }));
      return;
    }
    head.append(
      el('div', { class: 'row' }, el('h3', { class: 'puzzle-title', text: `${p.isMeta ? 'META: ' : ''}${p.title ?? 'Locked puzzle'}` }), el('span', { class: 'badge', 'data-status': p.status, text: p.status }), el('span', { class: 'muted', text: `Hints ${p.hintsTaken}/3` })),
    );
    if (flooded) head.append(el('div', { class: 'notice', 'data-kind': 'bad', role: 'alert', text: 'A burst pipe flooded this console. The readings return when the leak stops or the Engineer repairs it.' }));
  }

  // ---- centre: answer steps
  async function submit(p: Puzzle, stepId: string, input: HTMLInputElement, btn: HTMLButtonElement): Promise<void> {
    const answer = input.value.trim();
    if (!answer) {
      feedback.set(p.id, { text: 'Type an answer first.', kind: 'warn' });
      return paintFeedback(p.id);
    }
    btn.disabled = true;
    const ack = await client.send('puzzle:submit', { puzzleId: p.id, stepId, answer: answer.slice(0, 512) });
    btn.disabled = false;
    // Game-rule outcomes arrive as `puzzle:result`; the ack only matters when that event cannot come.
    if (!ack.ok && ['network', 'timeout', 'bad_payload', 'internal'].includes(ack.error ?? '')) {
      feedback.set(p.id, { text: errorText(ack.error), kind: 'bad' });
      paintFeedback(p.id);
    }
  }

  function paintFeedback(puzzleId: string): void {
    if (puzzleId !== selected) return;
    const node = stepsBox.querySelector<HTMLElement>('.steps-feedback');
    const f = feedback.get(puzzleId);
    if (!node) return;
    node.textContent = f?.text ?? '';
    node.dataset.kind = f?.kind ?? '';
  }

  function renderSteps(v: PlayerView, p: Puzzle | undefined): void {
    const blocked = v.consoleLocked || v.alerts.paused || v.phase !== 'PLAYING';
    const s = JSON.stringify([selected, p?.status, p?.steps, p?.lockedUntil, blocked]);
    if (s === sig.steps) return;
    sig.steps = s;
    dropTickers('steps');
    const focused = (document.activeElement as HTMLElement | null)?.dataset?.step;
    clear(stepsBox);
    if (!p || p.status === 'locked') return;
    const box = el('div', { class: 'steps' }, el('h4', { class: 'section-title', text: p.steps.length > 1 ? `Answer (${p.steps.length} steps)` : 'Answer' }));
    const next = p.steps.findIndex((st) => !st.solved);
    p.steps.forEach((st, i) => {
      const row = el('div', { class: 'step', 'data-solved': String(st.solved) }, el('div', { class: 'step-prompt', text: `${p.steps.length > 1 ? `${i + 1}. ` : ''}${st.prompt}` }));
      if (st.solved) row.append(el('div', { class: 'step-format', text: 'Solved.' }));
      else if (i !== next || p.status !== 'open') row.append(el('div', { class: 'step-format', text: 'Solve the step above first.' }));
      else {
        const key = `${p.id}:${st.id}`;
        const id = `answer-${key}`;
        const input = el('input', { class: 'input', type: 'text', id, 'data-step': key, 'aria-label': `Answer: ${st.prompt}` });
        input.maxLength = 512;
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.value = drafts.get(key) ?? '';
        input.addEventListener('input', () => drafts.set(key, input.value));
        const btn = el('button', { class: 'btn btn-primary', type: 'submit', text: 'Submit' });
        const form = el('form', { class: 'step-row' }, input, btn);
        const lockMsg = el('div', { class: 'feedback', 'data-kind': 'bad' });
        const sync = (n: number): string => {
          const wait = p.lockedUntil - n;
          const off = blocked || wait > 0;
          input.disabled = off;
          btn.disabled = off;
          return wait > 0 ? `Locked out after too many wrong answers: ${secs(wait)}s.` : '';
        };
        ticker('steps', lockMsg, sync);
        form.addEventListener('submit', (e) => {
          e.preventDefault();
          void submit(p, st.id, input, btn);
        });
        row.append(el('div', { class: 'step-format', text: FORMAT_HELP[st.format] ?? `Format: ${st.format}` }), form, lockMsg);
      }
      box.append(row);
    });
    box.append(el('div', { class: 'feedback steps-feedback', role: 'status', 'aria-live': 'polite' }));
    stepsBox.append(box);
    paintFeedback(p.id);
    if (focused) stepsBox.querySelector<HTMLElement>(`[data-step="${CSS.escape(focused)}"]`)?.focus();
  }

  // ---- centre: blocks
  function renderBlocks(v: PlayerView, p: Puzzle | undefined): void {
    const entry = v.blocks.find((b) => b.puzzleId === selected);
    const s = JSON.stringify([selected, p?.status, v.consoleLocked, entry]);
    if (s === sig.blocks) return;
    const keepScroll = sig.blocks !== '' && JSON.parse(sig.blocks)[0] === selected ? main.scrollTop : 0;
    sig.blocks = s;
    clear(blocksBox);
    if (!p || p.status === 'locked' || v.consoleLocked) return;
    if (p.status === 'solved') return void blocksBox.append(el('div', { class: 'notice', 'data-kind': 'good', text: 'Solved. Its fragment or key is in the inventory of the console it was delivered to.' }));
    if (!entry || entry.blocks.length === 0) {
      return void blocksBox.append(el('div', { class: 'notice', text: 'This console has no readings for this puzzle. Ask the other rooms what they see.' }));
    }
    const token = client.token;
    for (const b of entry.blocks) {
      blocksBox.append(
        renderBlock(b, {
          download: token
            ? (name) =>
                downloadFile(token, entry.instanceId, name).catch((e: unknown) => {
                  throw new Error(errorText(e instanceof ApiError ? e.code : 'network'));
                })
            : undefined,
        }),
      );
    }
    main.scrollTop = keepScroll;
  }

  // ---- right: hints
  function renderHints(v: PlayerView, p: Puzzle | undefined): void {
    const mine = v.hints.delivered.filter((h) => h.puzzleId === selected);
    const pending = v.hints.pending.find((h) => h.puzzleId === selected);
    const s = JSON.stringify([selected, p?.status, p?.hintsTaken, mine, pending, v.hints.cooldownUntil, v.consoleLocked, v.alerts.paused]);
    if (s === sig.hints) return;
    sig.hints = s;
    dropTickers('hints');
    clear(hintsBox);
    hintsBox.append(el('h4', { class: 'section-title', text: 'MOTHER hints' }));
    if (!p || p.status === 'locked') return void hintsBox.append(el('p', { class: 'muted', text: 'Select an open puzzle.' }));
    for (const h of mine.sort((a, b) => a.tier - b.tier)) {
      hintsBox.append(
        el(
          'div',
          { class: 'hint-card', 'data-bad': String(h.revealedBad) },
          el('span', { class: 'hint-tier', text: `Hint ${h.tier + 1}${h.revealedBad ? ' (MURPHY tampered with this one)' : ''}` }),
          h.text,
        ),
      );
    }
    if (p.status !== 'open') return;
    const taken = p.hintsTaken + (pending ? 1 : 0);
    if (pending) hintsBox.append(ticker('hints', el('p', { class: 'notice', role: 'status' }), (n) => `MOTHER is thinking: ${secs(pending.readyAt - n)}s`));
    if (taken >= 3) return void hintsBox.append(el('p', { class: 'muted', text: 'All three hints were taken.' }));
    const cost = HINT_COSTS[taken] ?? HINT_COSTS[HINT_COSTS.length - 1]!;
    const btn = el('button', { class: 'btn', type: 'button' });
    const off = !!pending || v.consoleLocked || v.alerts.paused;
    ticker('hints', btn, (n) => {
      const wait = v.hints.cooldownUntil - n;
      btn.disabled = off || wait > 0;
      return wait > 0 ? `Next hint in ${secs(wait)}s` : `Request hint ${taken + 1}/3`;
    });
    btn.addEventListener('click', () => {
      void confirmDialog({
        title: `Request hint ${taken + 1}?`,
        body: `It costs the whole team +${cost} instability and arrives after a short delay. Later hints cost more.`,
        confirm: `Take hint (+${cost})`,
      }).then(async (yes) => {
        if (!yes) return;
        const ack = await client.send('hint:request', { puzzleId: p.id });
        if (!ack.ok) toast(`Hint: ${errorText(ack.error)}`, 'bad');
        else sfx.play('ability');
      });
    });
    hintsBox.append(btn, el('p', { class: 'muted', text: `Cost: +${cost} instability. Hints share one team cooldown.` }));
  }

  // ---- right: inventory
  function renderInventory(v: PlayerView): void {
    const s = JSON.stringify([v.inventory, v.you.console]);
    if (s === sig.inv) return;
    sig.inv = s;
    clear(invBox);
    invBox.append(el('h4', { class: 'section-title', text: 'Inventory of this console' }));
    if (v.inventory.length === 0) return void invBox.append(el('p', { class: 'muted', text: 'Nothing yet. Solved puzzles deliver fragments here; a solved zone meta delivers a SCRAM key.' }));
    const zoneNo = (id: string): number => v.zones.findIndex((z) => z.id === id) + 1;
    for (const item of v.inventory) {
      invBox.append(
        el(
          'div',
          { class: 'inv-item' },
          el('div', {}, el('code', { text: item.text }), el('small', { text: `${item.kind === 'key' ? 'SCRAM key' : 'Fragment'}, zone ${zoneNo(item.zoneId) || '?'}, from ${find(v, item.puzzleId)?.title ?? item.puzzleId}` })),
          copyButton(() => item.text),
        ),
      );
    }
  }

  function render(v: PlayerView): void {
    view = v;
    const con = v.you.console;
    if (con !== consoleRole) {
      // A different console: nothing from the previous one may linger.
      consoleRole = con;
      selected = null;
      drafts.clear();
      feedback.clear();
      for (const k of Object.keys(sig) as (keyof typeof sig)[]) sig[k] = '';
      title.textContent = con ? `${ROLE_LABEL[con]} console` : 'Console';
    }
    overlay.setSub(con ? `${v.you.isAux ? 'Aux console  /  ' : ''}${ROLE_ROOM[con]}` : '');
    const cur = find(v, selected);
    if (!cur || cur.status === 'locked') selected = pickDefault(v);
    const p = find(v, selected);
    renderNav(v);
    renderHead(v, p);
    renderSteps(v, p);
    renderBlocks(v, p);
    renderHints(v, p);
    renderInventory(v);
  }

  const offResult = client.on('puzzle:result', (r) => {
    if (!r || typeof r.puzzleId !== 'string') return;
    if (r.ok) {
      feedback.set(r.puzzleId, { text: 'Correct.', kind: 'good' });
      if (r.stepId) drafts.delete(`${r.puzzleId}:${r.stepId}`);
      sfx.play('ok');
    } else {
      const text = r.error ? errorText(r.error) : `Wrong answer. +${r.penalty} instability.${r.lockedUntil > 0 ? ' This puzzle is now locked out for a while.' : ''}`;
      feedback.set(r.puzzleId, { text, kind: 'bad' });
      sfx.play('bad');
    }
    paintFeedback(r.puzzleId);
  });
  const timer = window.setInterval(() => {
    const n = now();
    for (const t of tickers) {
      const text = t.text(n);
      if (t.node.textContent !== text) t.node.textContent = text;
    }
  }, 250);

  const baseClose = overlay.close.bind(overlay);
  overlay.close = () => {
    window.clearInterval(timer);
    offResult();
    baseClose();
  };

  render(view);
  (stepsBox.querySelector<HTMLElement>('input:not([disabled])') ?? nav.querySelector<HTMLElement>('[aria-current="true"]'))?.focus();
  return { overlay, update: render };
}
