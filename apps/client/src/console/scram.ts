// The final SCRAM panel: every role inserts its key, then all turn within the shared window.
import { ROLES, type PlayerView, type Role } from '@scram/shared';
import { sfx } from '../engine/audio';
import { ROLE_LABEL } from '../game/world';
import { iconSprite, spriteCanvas } from '../gfx/sprites';
import { openOverlay, type Overlay } from '../hud/panels';
import { errorText } from '../net/api';
import type { PlayClient } from '../net/play';
import { clear, el } from '../ui/dom';

export function openScram(client: PlayClient): { overlay: Overlay; update(v: PlayerView): void } {
  const overlay = openOverlay({ title: 'SCRAM sequence', sub: 'Insert every key, then turn together', panelClass: 'scram-panel' });
  const slots = el('div', { class: 'scram-slots', role: 'list' });
  const status = el('p', { class: 'notice', role: 'status', 'aria-live': 'polite' });
  const windowBar = el('div', { class: 'scram-window', role: 'progressbar', 'aria-label': 'Turn window', hidden: true }, el('div'));
  const keyInput = el('input', { class: 'input', type: 'text', 'aria-label': 'SCRAM key for this console' });
  keyInput.maxLength = 128;
  keyInput.autocomplete = 'off';
  keyInput.spellcheck = false;
  keyInput.placeholder = 'KEY-XXXX-XXXX';
  const insertBtn = el('button', { class: 'btn btn-primary', type: 'submit', text: 'Insert key' });
  const insertForm = el('form', { class: 'row' }, keyInput, insertBtn);
  const keysHeld = el('div', { class: 'row' });
  const turnBtn = el('button', { class: 'btn btn-danger btn-turn', type: 'button', text: 'Turn key' });
  const feedback = el('div', { class: 'feedback', role: 'alert' });
  const auxRow = el('div', { class: 'row' });
  const auxNote = el('p', { class: 'muted' });
  overlay.body.append(el('div', { class: 'stack' }, status, slots, windowBar, keysHeld, insertForm, el('div', { class: 'scram-actions' }, turnBtn, feedback), auxRow, auxNote));

  let view = client.view!;
  let slotsSig = '';
  let auxSig = '';
  let windowTotal = 5000;
  let windowSeen: number | null = null;
  let lastEnd: number | null = client.view!.scram.windowEndsAt;
  let lastCon = client.view!.you.console;
  const now = (): number => client.clock.now(Date.now());

  const fail = (code: string | undefined): void => {
    feedback.dataset.kind = 'bad';
    feedback.textContent = errorText(code);
    sfx.play('bad');
  };

  insertForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const key = keyInput.value.trim();
    if (!key) return void fail('no_key_for_role');
    insertBtn.disabled = true;
    void client.send('scram:insertKey', { key }).then((ack) => {
      insertBtn.disabled = false;
      if (!ack.ok) return fail(ack.error);
      feedback.dataset.kind = 'good';
      feedback.textContent = 'Key accepted.';
      keyInput.value = '';
      sfx.play('key');
    });
  });
  turnBtn.addEventListener('click', () => {
    turnBtn.disabled = true;
    void client.send('scram:turn', {}).then((ack) => {
      if (!ack.ok) return fail(ack.error);
      feedback.dataset.kind = 'good';
      feedback.textContent = 'Turned. Hold on for the others.';
      sfx.play('turn');
    });
  });

  async function switchTo(role: Role | null): Promise<void> {
    const ack = await client.send('aux:open', { role });
    if (!ack.ok) fail(ack.error);
    else sfx.play('ui');
  }

  function render(v: PlayerView): void {
    view = v;
    const s = v.scram;
    const con = v.you.console;
    if (lastEnd !== null && s.windowEndsAt === null && s.turned.length === 0 && v.phase === 'PLAYING') {
      feedback.dataset.kind = 'bad';
      feedback.textContent = 'Too slow: the window closed. Instability rises and every key must be turned again.';
      sfx.play('bad');
    } else if (con !== lastCon) feedback.textContent = '';
    lastEnd = s.windowEndsAt;
    lastCon = con;
    const sig = JSON.stringify([s.requiredKeys, s.keysInserted, s.turned, con, v.members.map((m) => [m.username, m.role, m.console, m.online])]);
    if (sig !== slotsSig) {
      slotsSig = sig;
      clear(slots);
      for (const role of ROLES) {
        const need = s.requiredKeys.includes(role);
        const state = s.turned.includes(role) ? 'turned' : s.keysInserted.includes(role) ? 'inserted' : 'empty';
        const owner = v.members.find((m) => m.role === role);
        const aux = v.members.find((m) => m.console === role && m.role !== role);
        const who = owner ? `${owner.username}${owner.online ? '' : ' (offline)'}` : aux ? `${aux.username} (aux)` : 'Nobody: cover it from an Aux Console';
        const text = !need ? 'No key needed' : state === 'turned' ? 'Turned' : state === 'inserted' ? 'Key inserted' : 'Waiting for key';
        slots.append(
          el(
            'div',
            { class: 'scram-slot', role: 'listitem', 'data-state': need ? state : 'none', 'data-you': String(con === role), 'aria-label': `${ROLE_LABEL[role]}: ${text}, ${who}` },
            spriteCanvas(iconSprite(state === 'empty' ? 'lock' : 'key')),
            el('div', { class: 'slot-role', text: `${ROLE_LABEL[role]}${con === role ? ' (you)' : ''}` }),
            el('div', { text }),
            el('div', { class: 'muted', text: who }),
          ),
        );
      }
    }

    const mineNeeded = !!con && s.requiredKeys.includes(con);
    const mineIn = !!con && s.keysInserted.includes(con);
    const mineTurned = !!con && s.turned.includes(con);
    const allIn = s.requiredKeys.every((r) => s.keysInserted.includes(r));
    insertForm.hidden = !mineNeeded || mineIn;
    turnBtn.disabled = !allIn || mineTurned || !con;
    turnBtn.textContent = mineTurned ? 'Turned' : 'Turn key';
    const missing = s.requiredKeys.filter((r) => !s.keysInserted.includes(r)).map((r) => ROLE_LABEL[r]);
    status.textContent = !con
      ? 'You have no console. Claim a role or open an Aux Console to take part.'
      : !allIn
        ? `Waiting for keys: ${missing.join(', ')}. Each key is in the inventory of its own console.`
        : s.windowEndsAt === null
          ? 'All keys are in. Count down together, then everybody turns. The first turn starts the window.'
          : `Window open! Every console must turn before it closes. Turned: ${s.turned.length}/${ROLES.length}.`;

    // Keys delivered to this console: click one to fill the field.
    clear(keysHeld);
    const held = v.inventory.filter((i) => i.kind === 'key');
    if (!insertForm.hidden) {
      keysHeld.append(el('span', { class: 'muted', text: held.length ? 'Keys on this console:' : 'This console holds no key yet.' }));
      for (const k of held) {
        const b = el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: k.text, title: 'Use this key' });
        b.addEventListener('click', () => {
          keyInput.value = k.text;
          keyInput.focus();
        });
        keysHeld.append(b);
      }
    }

    // Roles nobody holds can only be covered through an Aux Console; offer the switch right here.
    const free = ROLES.filter((r) => !v.members.some((m) => m.role === r));
    const asig = JSON.stringify([free, con, v.you.role, v.members.map((m) => m.console)]);
    if (asig !== auxSig) {
      auxSig = asig;
      clear(auxRow);
      for (const r of free) {
        const taken = v.members.some((m) => m.console === r && m.username !== v.you.username);
        const b = el('button', { class: 'btn btn-ghost', type: 'button', text: con === r ? `On aux ${ROLE_LABEL[r]}` : `Aux: ${ROLE_LABEL[r]}`, disabled: con === r || taken });
        b.dataset.aux = r;
        b.addEventListener('click', () => void switchTo(r));
        auxRow.append(b);
      }
      if (v.you.isAux && v.you.role) {
        const back = el('button', { class: 'btn btn-ghost', type: 'button', text: `Back to ${ROLE_LABEL[v.you.role]}` });
        back.dataset.aux = 'home';
        back.addEventListener('click', () => void switchTo(null));
        auxRow.append(back);
      }
    }
    tick();
  }

  function tick(): void {
    const n = now();
    const end = view.scram.windowEndsAt;
    windowBar.hidden = end === null;
    if (end !== null) {
      if (windowSeen !== end) {
        windowSeen = end;
        windowTotal = Math.max(1000, end - n);
      }
      const frac = Math.min(1, Math.max(0, (end - n) / windowTotal));
      (windowBar.firstElementChild as HTMLElement).style.width = `${(frac * 100).toFixed(1)}%`;
      windowBar.dataset.low = String(frac < 0.35);
      windowBar.setAttribute('aria-valuenow', String(Math.round(frac * 100)));
    } else windowSeen = null;
    const wait = Math.ceil((view.you.auxSwitchReadyAt - n) / 1000);
    auxNote.textContent = auxRow.childElementCount === 0 ? '' : wait > 0 ? `Console switch ready in ${wait}s.` : 'Console switch ready. Switching starts a cooldown, so plan who covers which key.';
    for (const b of auxRow.querySelectorAll<HTMLButtonElement>('button[data-aux]')) {
      const r = b.dataset.aux;
      const here = r === view.you.console;
      const taken = r !== 'home' && view.members.some((m) => m.console === r && m.username !== view.you.username);
      b.disabled = here || taken || wait > 0;
    }
  }

  const timer = window.setInterval(tick, 100);
  const baseClose = overlay.close.bind(overlay);
  overlay.close = () => {
    window.clearInterval(timer);
    baseClose();
  };

  render(view);
  (insertForm.hidden ? turnBtn : keyInput).focus();
  return { overlay, update: render };
}
