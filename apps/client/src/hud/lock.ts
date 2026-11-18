// The Humiliation Lock prompt. MURPHY holds one player's console until they type his sentence out exactly, several times in a
// row. The server judges every attempt; this panel shows the sentence and sends what was typed. Pasting is refused.
import type { PlayerView } from '@scram/shared';
import { sfx } from '../engine/audio';
import { errorText } from '../net/api';
import type { PlayClient } from '../net/play';
import { el } from '../ui/dom';
import { openOverlay, type Overlay } from './panels';

export function openLock(client: PlayClient): { overlay: Overlay; update(v: PlayerView): void } {
  const overlay = openOverlay({ title: 'Humiliation lock', panelClass: 'panel-lock' });
  const sentence = el('p', { class: 'lock-sentence' });
  const count = el('p', { class: 'lock-count', role: 'status' });
  const status = el('p', { class: 'lock-status', role: 'alert' });
  const field = el('input', { class: 'input lock-input', type: 'text', 'aria-label': 'Type the sentence exactly' });
  field.autocomplete = 'off';
  field.spellcheck = false;
  field.maxLength = 200;
  const send = el('button', { class: 'btn btn-danger', type: 'button', text: 'Send' });
  overlay.body.append(
    el('div', { class: 'notice', 'data-kind': 'bad' }, 'MURPHY locked your console. Type his sentence exactly to get out. One mistake starts the count over. Pasting does not work.'),
    sentence,
    count,
    el('div', { class: 'lock-row' }, field, send),
    status,
  );

  // The sentence has to be typed: pasted and dropped text is refused.
  for (const ev of ['paste', 'drop'] as const) field.addEventListener(ev, (e) => e.preventDefault());
  field.addEventListener('beforeinput', (e) => {
    if (e.inputType.startsWith('insertFromPaste') || e.inputType === 'insertFromDrop') e.preventDefault();
  });

  let endsAt = 0;
  let busy = false;
  const submit = async (): Promise<void> => {
    if (busy || !field.value.trim()) return;
    busy = true;
    try {
      const ack = await client.send('sabotage:typed', { text: field.value });
      status.textContent = ack.ok ? '' : errorText(ack.error);
      sfx.play(ack.ok ? 'ok' : 'bad');
      field.value = '';
    } finally {
      busy = false;
      field.focus();
    }
  };
  field.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    void submit();
  });
  send.addEventListener('click', () => void submit());

  // The countdown stops by itself once the panel is gone.
  const tick = (): void => {
    if (!overlay.root.isConnected) return void window.clearInterval(timer);
    overlay.setSub(`MURPHY lets go in ${Math.max(0, Math.ceil((endsAt - client.clock.now(Date.now())) / 1000))}s`);
  };
  const timer = window.setInterval(tick, 500);

  field.focus();
  return {
    overlay,
    update(v) {
      const lock = v.sabotage.lock;
      if (!lock) return;
      endsAt = lock.endsAt;
      if (sentence.textContent !== lock.sentence) sentence.textContent = lock.sentence;
      count.textContent = `Typed correctly ${lock.done} of ${lock.repeats} times in a row.`;
      tick();
    },
  };
}
