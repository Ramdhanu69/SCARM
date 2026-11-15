// Modal overlay shell plus the small panels: outfit picker, controls help and the end-of-game debrief.
import type { Appearance, Leaderboard, PlayerView } from '@scram/shared';
import { ctx2d, makeCanvas } from '../engine/canvas';
import { sfx } from '../engine/audio';
import { characterSprite, HAT_COUNT, SKIN_COUNT } from '../gfx/sprites';
import { api } from '../net/api';
import type { PlayClient } from '../net/play';
import { formatClock } from '../net/sync';
import { clear, el, trapFocus } from '../ui/dom';

export interface Overlay {
  root: HTMLElement;
  head: HTMLElement;
  body: HTMLElement;
  setSub(text: string): void;
  close(): void;
  onClose: (() => void) | null;
}

export function openOverlay(opts: { title: string; sub?: string; panelClass?: string }): Overlay {
  const prev = document.activeElement as HTMLElement | null;
  const sub = el('span', { class: 'panel-sub', text: opts.sub ?? '' });
  const closeBtn = el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Close (Esc)' });
  const head = el('header', { class: 'panel-head' }, el('h2', { class: 'panel-title', text: opts.title }), sub, el('span', { class: 'spacer' }), closeBtn);
  const body = el('div', { class: 'panel-body' });
  const panel = el('section', { class: `panel ${opts.panelClass ?? ''}`, role: 'dialog', 'aria-modal': 'true', 'aria-label': opts.title, tabindex: -1 }, head, body);
  const root = el('div', { class: 'overlay' }, panel);
  let closed = false;
  const ov: Overlay = {
    root,
    head,
    body,
    onClose: null,
    setSub: (text) => {
      if (sub.textContent !== text) sub.textContent = text;
    },
    close() {
      if (closed) return;
      closed = true;
      release();
      root.remove();
      if (prev && prev !== document.body && document.contains(prev)) prev.focus();
      ov.onClose?.();
    },
  };
  closeBtn.addEventListener('click', () => ov.close());
  root.addEventListener('mousedown', (e) => {
    if (e.target === root) ov.close();
  });
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      ov.close();
    }
  });
  const release = trapFocus(panel);
  document.body.append(root);
  panel.focus();
  return ov;
}

// ---------------------------------------------------------------- outfit

function avatar(look: Appearance, frame = 0): HTMLCanvasElement {
  const c = makeCanvas(12, 18);
  c.className = 'pix';
  c.setAttribute('aria-hidden', 'true');
  ctx2d(c).drawImage(characterSprite(look.skin, look.hat, 'idle', frame, 'r'), 0, 0);
  return c;
}

const HAT_NAMES = ['No hat', 'Hard hat', 'Cap', 'Headset', 'Beanie', 'Goggles', 'Antenna helmet', 'Crown'];

export function openWardrobe(current: Appearance, apply: (look: Appearance) => Promise<void>): Overlay {
  const ov = openOverlay({ title: 'Outfit', sub: 'Pick a suit and a hat', panelClass: 'wardrobe-panel' });
  const look: Appearance = { skin: current.skin, hat: current.hat };
  const preview = makeCanvas(12, 18);
  preview.className = 'pix';
  preview.setAttribute('aria-hidden', 'true');
  const skins = el('div', { class: 'swatches', role: 'radiogroup', 'aria-label': 'Suit' });
  const hats = el('div', { class: 'swatches', role: 'radiogroup', 'aria-label': 'Hat' });

  const build = (group: HTMLElement, count: number, key: 'skin' | 'hat'): void => {
    const focused = group.contains(document.activeElement) ? look[key] : -1;
    clear(group);
    for (let i = 0; i < count; i++) {
      const option: Appearance = { ...look, [key]: i };
      const label = key === 'skin' ? `Suit ${i + 1}` : HAT_NAMES[i]!;
      const b = el('button', { class: 'swatch', type: 'button', role: 'radio', title: label, 'aria-label': label, 'aria-checked': String(look[key] === i), tabindex: look[key] === i ? 0 : -1 }, avatar(option));
      b.addEventListener('click', () => choose(key, i));
      b.addEventListener('keydown', (e) => {
        const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
        if (!d) return;
        e.preventDefault();
        choose(key, (i + d + count) % count);
      });
      group.append(b);
      if (i === focused) b.focus();
    }
  };
  const paint = (): void => {
    build(skins, SKIN_COUNT, 'skin');
    build(hats, HAT_COUNT, 'hat');
  };
  const choose = (key: 'skin' | 'hat', i: number): void => {
    if (look[key] === i) return;
    look[key] = i;
    sfx.play('ui');
    paint();
    (key === 'skin' ? skins : hats).querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    void apply({ ...look });
  };
  paint();

  let frame = 0;
  const timer = window.setInterval(() => {
    const ctx = ctx2d(preview);
    ctx.clearRect(0, 0, 12, 18);
    ctx.drawImage(characterSprite(look.skin, look.hat, 'idle', frame++, 'r'), 0, 0);
  }, 400);
  const done = el('button', { class: 'btn btn-primary', type: 'button', text: 'Done', on: { click: () => ov.close() } });
  ov.body.append(
    el(
      'div',
      { class: 'wardrobe' },
      el('div', { class: 'wardrobe-preview' }, preview, el('p', { text: 'Your teammates see this outfit in the facility. It can be changed until the game starts.' })),
      el('div', {}, el('h3', { text: 'Suit' }), skins),
      el('div', {}, el('h3', { text: 'Hat' }), hats),
      el('div', { class: 'row' }, done),
    ),
  );
  const prevClose = ov.close.bind(ov);
  ov.close = () => {
    window.clearInterval(timer);
    prevClose();
  };
  skins.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
  return ov;
}

// ---------------------------------------------------------------- help

const HELP: [string[], string][] = [
  [['A', 'D', 'Left', 'Right'], 'Walk'],
  [['Space'], 'Jump'],
  [['W', 'S', 'Up', 'Down'], 'Climb the ladder, ride the lift (stand in the tube)'],
  [['E', 'Enter'], 'Use what you stand at: role door, outfit locker, console, SCRAM panel'],
  [['Esc'], 'Close the open panel'],
  [['1', '2', '3', '4'], 'Abilities (only the one of your current console works)'],
  [['M'], 'Mute or unmute'],
  [['H'], 'This help'],
  [['F3'], 'Debug readout'],
];

export function openHelp(): Overlay {
  const ov = openOverlay({ title: 'Controls', panelClass: 'help-panel' });
  const grid = el('div', { class: 'help-grid' });
  for (const [keys, what] of HELP) {
    grid.append(el('div', { class: 'row' }, ...keys.map((k) => el('span', { class: 'kbd', text: k }))), el('div', { text: what }));
  }
  ov.body.append(
    el(
      'div',
      { class: 'stack', style: { 'max-width': '640px' } },
      grid,
      el('p', {
        class: 'muted',
        text: 'Each role has its own console in its own room. Consoles of roles nobody claimed work as Aux Consoles: walk up and press E to cover that role (switching has a cooldown). Stand on the ready pad in the hall to start.',
      }),
    ),
  );
  return ov;
}

// ---------------------------------------------------------------- ending

const ENDING_TEXT: Record<string, [string, string]> = {
  WIN: ['Reactor safe', 'The four-key SCRAM succeeded. The core is shut down.'],
  MELTDOWN_GAUGE: ['Meltdown', 'Core instability reached 100%. The containment failed.'],
  MELTDOWN_TIMER: ['Meltdown', 'Time ran out before the SCRAM.'],
  ADMIN_ABORT: ['Session ended', 'The operators ended this session.'],
};

interface BlackBox {
  wrongByPuzzle?: Record<string, number>;
  hints?: unknown[];
  directorEvents?: { type?: string }[];
  concepts?: { title?: string; concept?: string; by?: string }[];
}

export function openEnding(v: PlayerView, client: PlayClient, onLeave: () => void): Overlay {
  const ending = v.ending ?? 'ADMIN_ABORT';
  const [banner, line] = ENDING_TEXT[ending] ?? ENDING_TEXT.ADMIN_ABORT!;
  const ov = openOverlay({ title: 'Debrief', sub: v.team.name, panelClass: 'ending-panel' });
  const stat = (value: string, label: string): HTMLElement => el('div', { class: 'stat' }, el('b', { text: value }), el('span', { text: label }));
  const all = v.zones.flatMap((z) => [...z.puzzles, z.meta]);
  const solved = all.filter((p) => p.status === 'solved').length;
  const remaining = v.clock ? Math.max(0, v.clock.endsAt - v.clock.serverNow) : 0;
  const rank = stat('...', 'Rank');
  const stats = el(
    'div',
    { class: 'stat-grid' },
    stat(formatClock(remaining), 'Time left'),
    stat(`${Math.round(v.clock?.instability ?? 0)}%`, 'Instability'),
    stat(`${solved}/${all.length}`, 'Puzzles solved'),
    rank,
  );
  const report = el('div', { class: 'stack' }, el('p', { class: 'muted', text: 'Loading the Black Box report...' }));
  const leave = el('button', { class: 'btn', type: 'button', text: 'Log out', on: { click: onLeave } });
  ov.body.append(
    el('div', { class: 'ending stack', 'data-ending': ending }, el('h3', { class: 'ending-banner', text: banner }), el('p', { text: line }), stats, report, el('div', { class: 'row' }, leave)),
  );

  void api<Leaderboard>('GET', '/api/leaderboard').then(
    (lb) => {
      const row = lb.rows.find((r) => r.teamName === v.team.name);
      rank.firstElementChild!.textContent = row ? `#${row.rank}` : '-';
      if (lb.frozen) rank.lastElementChild!.textContent = 'Rank (frozen)';
    },
    () => (rank.firstElementChild!.textContent = '-'),
  );

  void api<BlackBox>('GET', `/api/blackbox/${encodeURIComponent(v.team.key)}`, { token: client.token }).then(
    (bb) => {
      clear(report);
      const wrongs = Object.values(bb.wrongByPuzzle ?? {}).reduce((a, b) => a + (Number(b) || 0), 0);
      const events = bb.directorEvents ?? [];
      const counts = new Map<string, number>();
      for (const e of events) counts.set(String(e.type), (counts.get(String(e.type)) ?? 0) + 1);
      report.append(
        el('h3', { class: 'section-title', text: 'Black Box' }),
        el('div', { class: 'stat-grid' }, stat(String(wrongs), 'Wrong answers'), stat(String(bb.hints?.length ?? 0), 'Hints taken'), stat(String(events.length), 'MURPHY events')),
      );
      if (counts.size) report.append(el('p', { class: 'muted', text: `What MURPHY really did: ${[...counts].map(([t, n]) => `${t.replace(/_/g, ' ')} x${n}`).join(', ')}.` }));
      const concepts = bb.concepts ?? [];
      if (concepts.length) {
        const list = el('ol', { class: 'concept-list' });
        for (const c of concepts) list.append(el('li', { text: `${c.title ?? '?'}: ${c.concept ?? '?'} (solved by ${c.by ?? '?'})` }));
        report.append(el('h3', { class: 'section-title', text: 'What you used' }), list);
      }
      const save = el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Download report (JSON)' });
      save.addEventListener('click', () => {
        const url = URL.createObjectURL(new Blob([JSON.stringify(bb, null, 2)], { type: 'application/json' }));
        const a = el('a', { href: url });
        a.download = `blackbox-${v.team.key}.json`;
        document.body.append(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 10000);
      });
      report.append(el('div', { class: 'row' }, save));
    },
    () => {
      clear(report);
      report.append(el('p', { class: 'muted', text: 'The Black Box report is not available right now.' }));
    },
  );
  leave.focus();
  return ov;
}
