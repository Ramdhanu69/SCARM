// The console wheel: a round pixel menu docked at the right edge of the console, in place of the old side
// column. It has stages (see side.ts): a small idle circle; the full ring to its left when the pointer
// enters the circle; one slice reaching out with its description when pointed at; and a square box with
// the chosen section. The sections are built and kept up to date by overlay.ts and tools.ts; this file
// only moves their nodes into its box.
import { el } from '../ui/dom';
import { ICON_BACK, ICON_HUB, IDLE, nextStage, sideSlices, TOOLS_SLICE, type RingName, type SideStatus, type Stage, type StageEvent } from './side';
import { createRing, drawDisc, iconSvg, RING, TOOL_INFO, type Ring } from './wheel';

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

export interface SideWheelOptions {
  /** The console panel. The wheel is fixed over the game, but lives in the panel so its focus trap and Esc reach it. */
  host: HTMLElement;
}

export interface SideWheel {
  /** New badges and descriptions from the live view. */
  update(s: SideStatus): void;
  /** Takes the wheel out of the console. */
  remove(): void;
}

export function createSideWheel({ host }: SideWheelOptions): SideWheel {
  const rings: Record<RingName, Ring<string>> = {
    side: createRing({ name: 'side', label: 'Console', slices: sideSlices(NO_STATUS), geometry: RING, hub: { icon: ICON_HUB, text: '', label: 'Close the wheel' } }),
    tools: createRing({ name: 'tools', label: 'Tools', slices: TOOL_INFO, geometry: RING, hub: { icon: ICON_BACK, text: 'Back', label: 'Back to the console wheel' } }),
  };
  const circle = idleCircle();
  const node = el('div', { class: 'side-wheel', 'data-stage': 'idle', 'data-ring': 'side' }, rings.side.node, rings.tools.node, circle.node, rings.side.tip, rings.tools.tip);
  host.append(node);

  let stage: Stage = IDLE;
  const expanded = (): boolean => stage.kind === 'ring' || stage.kind === 'preview';

  /** Shows the stage: which ring is out, which slice is lit. Everything is drawn already; this only flips classes and flags. */
  const render = (): void => {
    node.dataset.stage = stage.kind;
    node.dataset.ring = stage.ring;
    for (const name of ['side', 'tools'] as const) {
      const on = expanded() && stage.ring === name;
      rings[name].node.classList.toggle('is-shown', on);
      rings[name].light(on && stage.kind === 'preview' ? stage.slice : -1);
    }
    circle.node.setAttribute('aria-expanded', String(stage.kind !== 'idle'));
  };
  const go = (e: StageEvent): void => {
    const next = nextStage(stage, e, TOOLS_SLICE);
    if (next.kind === stage.kind && next.ring === stage.ring && next.slice === stage.slice) return;
    stage = next;
    render();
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
      go(at === null ? { type: 'outside' } : at < 0 ? { type: 'hub' } : { type: 'choose', slice: at });
    });
    r.items.forEach((b, i) => b.addEventListener('click', () => go({ type: 'choose', slice: i })));
    r.hub.addEventListener('click', () => go({ type: 'hub' }));
  }
  // A mouse click on the circle while the ring is out does nothing: the pointer brought it out on the way in.
  circle.node.addEventListener('click', (e) => {
    if (e.detail !== 0 && expanded()) return;
    go({ type: 'hub' });
  });
  const onDown = (e: PointerEvent): void => {
    if (expanded() && !node.contains(e.target as Node)) go({ type: 'outside' });
  };
  host.addEventListener('pointerdown', onDown);

  return {
    update(s) {
      rings.side.setTexts(sideSlices(s));
      circle.team.textContent = String(s.online);
      circle.hints.textContent = `${s.hintsLeft}/${s.hintsLimit}`;
      circle.dot.hidden = !(s.newHint || s.newRecord);
      circle.node.setAttribute('aria-label', circleLabel(s));
    },
    remove() {
      host.removeEventListener('pointerdown', onDown);
      node.remove();
    },
  };
}
