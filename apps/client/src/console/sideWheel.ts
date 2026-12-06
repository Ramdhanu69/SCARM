// The console wheel: a round pixel menu docked at the right edge of the console, in place of the old side
// column. It has stages (see side.ts): a small idle circle; the full ring to its left when the pointer
// enters the circle; one slice reaching out with its description when pointed at; and a square box with
// the chosen section. The sections are built and kept up to date by overlay.ts and tools.ts; this file
// only moves their nodes into its box.
import { el, trapFocus } from '../ui/dom';
import { ICON_BACK, ICON_CLOSE, ICON_HUB, IDLE, nextStage, pageCount, pageOfItem, PAGING, SIDE_INFO, sideSlices, TOOLS_SLICE, type Paging, type RingName, type SideId, type SideStatus, type Stage, type StageEvent } from './side';
import type { ConsoleStore } from './store';
import { toolBodies } from './tools';
import { createRing, drawDisc, iconSvg, RING, ringKey, stepSlice, TOOL_INFO, type Ring, type RingKey } from './wheel';

/** Diameter of the idle circle, in logical pixels. It is shown at twice that: 64 px. */
const CIRCLE_SIZE = 32;

/** A status with nothing in it, for the texts until the first update. */
const NO_STATUS: SideStatus = { online: 0, seats: 4, hintsLeft: 0, hintsLimit: 0, items: 0, records: 0, newHint: false, newRecord: false };

interface Circle {
  node: HTMLButtonElement;
  /** Teammates online, top left. */
  team: HTMLElement;
  /** Team hints left, like 7/10, under the circle. */
  hints: HTMLElement;
  /** Top right, when MOTHER has a new hint or the Manual a new record. */
  dot: HTMLElement;
}

/**
 * The idle circle: a calm pixel disc with the wheel's icon and three badges, and the lit disc that CSS
 * shows on hover, focus and while the wheel is out. The badges are read out through the button's label.
 */
function idleCircle(): Circle {
  const idle = drawDisc(CIRCLE_SIZE, false);
  idle.className = 'side-fab-disc pix';
  const lit = drawDisc(CIRCLE_SIZE, true);
  lit.className = 'side-fab-disc side-fab-lit pix';
  const team = el('span', { class: 'side-badge side-badge-team', 'aria-hidden': 'true' });
  const hints = el('span', { class: 'side-badge side-badge-hints', 'aria-hidden': 'true' });
  const dot = el('span', { class: 'side-dot', 'aria-hidden': 'true', hidden: true });
  const node = el('button', { class: 'side-fab', type: 'button', 'aria-label': 'Console wheel', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, idle, lit, iconSvg(ICON_HUB), team, hints, dot);
  return { node, team, hints, dot };
}

/** What a screen reader says for the idle circle: its name and what its badges show. */
function circleLabel(s: SideStatus): string {
  const news = [s.newHint && 'new hint from MOTHER', s.newRecord && 'new Manual record'].filter(Boolean);
  return `Console wheel: ${s.online} of ${s.seats} online, ${s.hintsLeft} of ${s.hintsLimit} hints left${news.length ? `, ${news.join(', ')}` : ''}`;
}

interface Box {
  node: HTMLElement;
  title: HTMLElement;
  body: HTMLElement;
  back: HTMLButtonElement;
  close: HTMLButtonElement;
  /** The page controls under the section: PREV, one dot per page, NEXT. Hidden for a section of one page. */
  pager: HTMLElement;
  prev: HTMLButtonElement;
  next: HTMLButtonElement;
  dots: HTMLElement;
  /** "Page 2 of 3", for screen readers. */
  where: HTMLElement;
}

/** The square box a section opens in: BACK at the top left, the section's name, a close button, the section, and its pages. */
function sectionBox(): Box {
  const back = el('button', { class: 'btn btn-small side-box-back', type: 'button', title: 'Back to the wheel (Esc)' }, iconSvg(ICON_BACK), el('span', { text: 'Back' }));
  const title = el('h4', { class: 'side-box-title', id: 'side-box-title' });
  const close = el('button', { class: 'btn btn-ghost btn-small side-box-close', type: 'button', title: 'Close', 'aria-label': 'Close' }, iconSvg(ICON_CLOSE));
  const body = el('div', { class: 'side-box-body' });
  const prev = el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Prev' });
  const next = el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Next' });
  const dots = el('span', { class: 'side-dots', 'aria-hidden': 'true' });
  const where = el('span', { class: 'sr-only', 'aria-live': 'polite' });
  const pager = el('div', { class: 'side-pager', hidden: true }, prev, dots, where, next);
  const node = el('section', { class: 'side-box', role: 'group', 'aria-labelledby': 'side-box-title', tabindex: -1, hidden: true }, el('header', { class: 'side-box-head' }, back, title, close), body, pager);
  return { node, title, body, back, close, pager, prev, next, dots, where };
}

/**
 * Shows page `page` of `section` by hiding what is on other pages: the items `p` matches, and with lead
 * pages the rest of the section too. Returns the page shown, clamped when the section got shorter, and the count.
 */
function showPage(section: HTMLElement, p: Paging | undefined, page: number): { page: number; count: number } {
  if (!p) return { page: 0, count: 1 };
  const items = [...section.querySelectorAll<HTMLElement>(p.items)];
  const count = pageCount(items.length, p);
  const at = Math.min(Math.max(page, 0), count - 1);
  items.forEach((n, i) => (n.hidden = pageOfItem(i, p) !== at));
  if (p.lead > 0) for (const n of section.children) if (!items.includes(n as HTMLElement)) (n as HTMLElement).hidden = at >= p.lead;
  return { page: at, count };
}

/** The sections of the console ring that open in the box. Tools opens the tools ring instead. */
export type SectionId = Exclude<SideId, 'tools'>;

export interface SideWheelOptions {
  /** The console panel. The wheel is fixed over the game, but lives in the panel so its focus trap and Esc reach it. */
  host: HTMLElement;
  /** The sections the console builds and keeps up to date. The box shows them as they are. */
  sections: Record<SectionId, HTMLElement>;
  /** The console's store, for the tools. */
  store: ConsoleStore;
  /** A section was shown in the box, so what is new in it has been seen. */
  onShow(id: SectionId): void;
}

export interface SideWheel {
  /** New badges and descriptions from the live view. */
  update(s: SideStatus): void;
  /** The section the box shows, if any. */
  readonly shown: SectionId | null;
  /** Opens the converter in the box and loads `seed` (the text the player selected) into it. */
  openConverter(seed: string): void;
  /** Takes the wheel out of the console. */
  remove(): void;
}

export function createSideWheel({ host, sections, store, onShow }: SideWheelOptions): SideWheel {
  const { bodies, loadConverter } = toolBodies(store);
  const rings: Record<RingName, Ring<string>> = {
    side: createRing({ name: 'side', label: 'Console', slices: sideSlices(NO_STATUS), geometry: RING, hub: { icon: ICON_HUB, text: '', label: 'Close the wheel' } }),
    tools: createRing({ name: 'tools', label: 'Tools', slices: TOOL_INFO, geometry: RING, hub: { icon: ICON_BACK, text: 'Back', label: 'Back to the console wheel' } }),
  };
  const circle = idleCircle();
  const box = sectionBox();
  const node = el('div', { class: 'side-wheel', 'data-stage': 'idle', 'data-ring': 'side' }, rings.side.node, rings.tools.node, circle.node, rings.side.tip, rings.tools.tip, box.node);
  host.append(node);

  let stage: Stage = IDLE;
  const expanded = (): boolean => stage.kind === 'ring' || stage.kind === 'preview';
  const shownSection = (): SectionId | null => (stage.kind === 'open' && stage.ring === 'side' ? (SIDE_INFO[stage.slice]!.id as SectionId) : null);

  let page = 0;
  /** Shows the page the box is on again, after a page turn or after the console re-rendered the section. */
  const repage = (): void => {
    const section = shownSection();
    const content = box.body.firstElementChild as HTMLElement | null;
    const r = section && content ? showPage(content, PAGING[section], page) : { page: 0, count: 1 };
    page = r.page;
    box.pager.hidden = r.count < 2;
    box.prev.disabled = page === 0;
    box.next.disabled = page >= r.count - 1;
    box.dots.replaceChildren(...Array.from({ length: r.count }, (_, i) => el('span', { class: i === page ? 'side-dot-on' : 'side-dot-off' })));
    box.where.textContent = r.count > 1 ? `Page ${page + 1} of ${r.count}` : '';
  };
  box.prev.addEventListener('click', () => {
    page -= 1;
    repage();
  });
  box.next.addEventListener('click', () => {
    page += 1;
    repage();
  });

  /** Puts the open section, or the open tool, into the box. The node is moved, not copied: it keeps what was typed in it. */
  const fillBox = (): void => {
    const tool = stage.ring === 'tools' ? TOOL_INFO[stage.slice]! : null;
    const section = shownSection();
    const content = tool ? bodies[tool.id] : sections[section!];
    content.hidden = false;
    if (box.body.firstElementChild !== content) {
      box.body.replaceChildren(content);
      page = 0; // a section opens on its first page
    }
    box.title.textContent = tool ? tool.fullName : SIDE_INFO[stage.slice]!.fullName;
    repage();
    if (section) onShow(section);
  };

  /** Shows the stage: which ring is out, which slice is lit, what the box holds. Everything is drawn already; this only flips classes and flags. */
  const render = (): void => {
    node.dataset.stage = stage.kind;
    node.dataset.ring = stage.ring;
    for (const name of ['side', 'tools'] as const) {
      const on = expanded() && stage.ring === name;
      rings[name].node.classList.toggle('is-shown', on);
      rings[name].light(on && stage.kind === 'preview' ? stage.slice : -1);
    }
    circle.node.setAttribute('aria-expanded', String(stage.kind !== 'idle'));
    box.node.hidden = stage.kind !== 'open';
    if (stage.kind === 'open') fillBox();
    // The open tool is kept in the console's store, so a reload brings it back.
    const tool = stage.kind === 'open' && stage.ring === 'tools' ? TOOL_INFO[stage.slice]!.id : undefined;
    if (store.get<string>('tool:open') !== tool) store.set('tool:open', tool);
  };
  /**
   * Focus follows the stage only when the player is using the wheel from the keyboard, or asked for a
   * box: a ring the pointer brought out never takes focus from the field the player is typing in.
   */
  const placeFocus = (prev: Stage): void => {
    if (stage.kind === 'idle') circle.node.focus();
    else if (stage.kind === 'open') {
      const field = stage.ring === 'tools' ? box.body.querySelector<HTMLElement>('textarea, input') : null;
      (field ?? box.back).focus();
    } else if (prev.kind === 'idle' || prev.kind === 'open' || prev.ring !== stage.ring) rings[stage.ring].menu.focus(); // stage 2: no slice lit until an arrow is pressed
  };
  /** Moves the wheel on by `e`. `focus`: whether focus goes with it; by default when focus is in the wheel already. */
  const go = (e: StageEvent, focus = node.contains(document.activeElement)): void => {
    const prev = stage;
    const next = nextStage(stage, e, TOOLS_SLICE);
    if (next.kind === prev.kind && next.ring === prev.ring && next.slice === prev.slice) return;
    stage = next;
    render();
    if (focus) placeFocus(prev);
  };

  // The pointer: entering the circle brings the ring out; moving only works out an angle; leaving the
  // wheel's box (the ring, the circle and the gap between them) puts it away.
  circle.node.addEventListener('pointerenter', () => go({ type: 'enter' }));
  node.addEventListener('pointerleave', () => go({ type: 'leave' }));
  node.addEventListener('pointermove', (e) => {
    if (!expanded()) return;
    const at = rings[stage.ring].pointed(e);
    if (at !== null) go({ type: 'point', slice: at });
  });
  for (const name of ['side', 'tools'] as const) {
    const r = rings[name];
    r.node.addEventListener('click', (e) => {
      // A click that comes up from a slice or the hub button is the keyboard: those buttons act for themselves.
      if (e.target !== r.node) return;
      const at = r.pointed(e);
      if (at === null) go({ type: 'outside' });
      else if (at < 0) go({ type: 'hub' });
      else go({ type: 'choose', slice: at }, true);
    });
    r.items.forEach((b, i) => {
      b.addEventListener('click', () => go({ type: 'choose', slice: i }, true));
      b.addEventListener('focus', () => go({ type: 'point', slice: i })); // stage 3 on focus
    });
    r.hub.addEventListener('click', () => go({ type: 'hub' }));
  }
  // A mouse click on the circle while the ring is out does nothing: the pointer brought it out on the way in.
  circle.node.addEventListener('click', (e) => {
    if (e.detail !== 0 && expanded()) return;
    go({ type: 'hub' });
  });
  box.back.addEventListener('click', () => go({ type: 'back' }));
  box.close.addEventListener('click', () => go({ type: 'close' }));
  // Tab stays inside an open box once focus is in it. On a ring, Tab walks the slices (ringKey).
  trapFocus(box.node);

  // Keys inside the wheel: on a ring the shared ring keys (arrows and Tab walk the slices, a number
  // chooses, Esc goes back); anywhere else in it Esc goes back one stage. Handled keys stop here, so they
  // reach neither the console behind (whose Esc would close it) nor the game.
  node.addEventListener('keydown', (e) => {
    const r = rings[stage.ring];
    const key: RingKey | null = expanded() && r.node.contains(e.target as Node) ? ringKey(e, r.items.length) : e.key === 'Escape' && stage.kind !== 'idle' ? 'back' : null;
    if (!key) return;
    if (key === 'back') go({ type: 'back' });
    else if ('choose' in key) go({ type: 'choose', slice: key.choose });
    else r.items[stepSlice(stage.kind === 'preview' ? stage.slice : -1, key.move, r.items.length)]!.focus();
    e.preventDefault();
    e.stopPropagation();
  });
  // Shortcuts from anywhere in the console, unless the player is typing or the tutorial is on top:
  // 1 to 5 open a section, T the tools ring, Esc goes back one stage while the wheel is out.
  const onKey = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable="true"], .tutorial')) return;
    const digit = Number(e.key);
    if (e.key === 'Escape' && stage.kind !== 'idle') go({ type: 'back' });
    else if (Number.isInteger(digit) && digit >= 1 && digit <= SIDE_INFO.length) go({ type: 'jump', slice: digit - 1 }, true);
    else if (e.key.toLowerCase() === 't') go({ type: 'tools' }, true);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  host.addEventListener('keydown', onKey);

  const onDown = (e: PointerEvent): void => {
    if (expanded() && !node.contains(e.target as Node)) go({ type: 'outside' });
  };
  host.addEventListener('pointerdown', onDown);

  /** Opens tool `i` of the tools ring in the box, from outside the wheel. */
  const openTool = (i: number): void => {
    stage = { kind: 'open', ring: 'tools', slice: i };
    render();
  };
  const saved = TOOL_INFO.findIndex((t) => t.id === store.get<string>('tool:open'));
  if (saved >= 0) openTool(saved);

  return {
    openConverter(seed) {
      openTool(TOOL_INFO.findIndex((t) => t.id === 'convert'));
      loadConverter(seed);
    },
    update(s) {
      rings.side.setTexts(sideSlices(s));
      circle.team.textContent = String(s.online);
      circle.hints.textContent = `${s.hintsLeft}/${s.hintsLimit}`;
      circle.dot.hidden = !(s.newHint || s.newRecord);
      circle.node.setAttribute('aria-label', circleLabel(s));
      if (stage.kind === 'open') repage();
    },
    get shown() {
      return shownSection();
    },
    remove() {
      host.removeEventListener('keydown', onKey);
      host.removeEventListener('pointerdown', onDown);
      node.remove();
    },
  };
}
