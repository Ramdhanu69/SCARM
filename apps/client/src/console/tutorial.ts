// The four-step tutorial shown over the console the first time a puzzle is opened in this tab.
import { clear, el, trapFocus } from '../ui/dom';

const DONE_KEY = 'scram.tutorialDone';

const STEPS: [string, string][] = [
  ['Four consoles, four pieces', 'Every puzzle is split between the four role consoles. Your console shows only your piece, and so does everyone else’s.'],
  ['Talk to your teammates', 'Say out loud what you see and ask what they see. The briefing at the top of each puzzle tells you who holds what.'],
  ['Combine the pieces', 'Nobody can solve a puzzle alone. Put the pieces together and work out the answer as a team.'],
  ['Enter the answer in the shown format', 'Each answer comes with an example. Click the answer buttons or type it, then press Submit. Wrong answers raise the core instability.'],
];

export function tutorialDone(): boolean {
  try {
    return sessionStorage.getItem(DONE_KEY) === '1';
  } catch {
    return true; // storage is blocked: never nag on every open
  }
}

/** Covers `panel` with the tutorial. `onClose` runs once, when it is finished or skipped. */
export function showTutorial(panel: HTMLElement, onClose: () => void): void {
  const title = el('h3', { class: 'tut-title', id: 'tut-title' });
  const text = el('p', { class: 'tut-text' });
  const count = el('span', { class: 'muted' });
  const dots = el('div', { class: 'tut-dots', 'aria-hidden': 'true' });
  const back = el('button', { class: 'btn btn-ghost', type: 'button', text: 'Back' });
  const next = el('button', { class: 'btn btn-primary', type: 'button' });
  const skip = el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Skip tutorial' });
  const card = el(
    'div',
    { class: 'tut-card', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'tut-title' },
    el('div', { class: 'tut-head' }, el('span', { class: 'tut-kicker', text: 'How this works' }), count, el('span', { class: 'spacer' }), skip),
    title,
    text,
    el('div', { class: 'tut-foot' }, dots, el('span', { class: 'spacer' }), back, next),
  );
  const root = el('div', { class: 'tutorial' }, card);
  // Everything under the tutorial is out of reach until it closes.
  const covered = [...panel.children] as HTMLElement[];
  let i = 0;

  const paint = (): void => {
    const [head, body] = STEPS[i]!;
    title.textContent = head;
    text.textContent = body;
    count.textContent = `Step ${i + 1} of ${STEPS.length}`;
    back.disabled = i === 0;
    next.textContent = i === STEPS.length - 1 ? 'Got it' : 'Next';
    clear(dots);
    STEPS.forEach((_, k) => dots.append(el('span', { class: 'tut-dot', 'data-on': String(k === i) })));
  };
  const close = (): void => {
    try {
      sessionStorage.setItem(DONE_KEY, '1');
    } catch {
      // not remembered; it simply shows again next time
    }
    for (const c of covered) c.removeAttribute('inert');
    release();
    root.remove();
    onClose();
  };
  back.addEventListener('click', () => {
    i = Math.max(0, i - 1);
    paint();
  });
  next.addEventListener('click', () => {
    if (i === STEPS.length - 1) return close();
    i += 1;
    paint();
  });
  skip.addEventListener('click', close);
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    // Esc dismisses the tutorial, not the console underneath.
    e.preventDefault();
    e.stopPropagation();
    close();
  });

  paint();
  const release = trapFocus(card);
  for (const c of covered) c.setAttribute('inert', '');
  panel.append(root);
  next.focus();
}
