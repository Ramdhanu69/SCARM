// Login screen: team leader email, team password, own username.
import { USERNAME_RE } from '@scram/shared';
import { ctx2d, drawText, makeCanvas } from '../engine/canvas';
import { sfx } from '../engine/audio';
import { PAL } from '../gfx/palette';
import { drawCharacter, skullSprite } from '../gfx/sprites';
import { ApiError, errorText, login, type LoginResult } from '../net/api';
import { el } from '../ui/dom';
import { showJoin } from '../ui/qr';

const REMEMBER_KEY = 'scram.login';

function remembered(): { email: string; username: string } {
  try {
    const raw = JSON.parse(localStorage.getItem(REMEMBER_KEY) ?? '{}') as Record<string, unknown>;
    return { email: typeof raw.email === 'string' ? raw.email : '', username: typeof raw.username === 'string' ? raw.username : '' };
  } catch {
    return { email: '', username: '' };
  }
}

/** Shows the login screen inside `parent`. `notice` explains why the player is back here, if they were kicked. */
export function showLogin(parent: HTMLElement, notice: string | null, onDone: (r: LoginResult) => void): () => void {
  const prev = remembered();
  const email = el('input', { class: 'input', type: 'email', id: 'login-email', 'aria-describedby': 'login-error' });
  email.autocomplete = 'username';
  email.required = true;
  email.maxLength = 254;
  email.placeholder = 'lead@college.edu';
  email.value = prev.email;
  const password = el('input', { class: 'input', type: 'password', id: 'login-password' });
  password.autocomplete = 'current-password';
  password.required = true;
  password.maxLength = 128;
  const username = el('input', { class: 'input', type: 'text', id: 'login-username' });
  username.autocomplete = 'off';
  username.required = true;
  username.maxLength = 16;
  username.placeholder = 'Your own handle';
  username.value = prev.username;
  const error = el('div', { class: 'login-error', id: 'login-error', role: 'alert', text: notice ?? '' });
  const submit = el('button', { class: 'btn btn-primary', type: 'submit', text: 'Enter facility' });

  const art = makeCanvas(96, 30);
  art.className = 'pix login-art';
  art.setAttribute('aria-hidden', 'true');
  const actx = ctx2d(art);
  const cast = [0, 1, 2, 3].map((i) => ({ skin: (i * 3 + 1) % 8, hat: (i * 5 + 1) % 8 }));
  let raf = 0;
  const paint = (ms: number): void => {
    const t = ms / 1000;
    actx.fillStyle = PAL.ink0;
    actx.fillRect(0, 0, 96, 30);
    actx.fillStyle = PAL.navy;
    actx.fillRect(0, 26, 96, 4);
    actx.fillStyle = PAL.azure;
    actx.fillRect(0, 26, 96, 1);
    cast.forEach((look, i) => drawCharacter(actx, 12 + i * 15, 26, look, 'idle', t + i * 0.3, 'r'));
    actx.globalAlpha = 0.18 + 0.12 * Math.sin(t * 3);
    actx.fillStyle = PAL.cyan;
    actx.fillRect(74, 8, 18, 17);
    actx.globalAlpha = 1;
    actx.drawImage(skullSprite(Math.sin(t * 0.7) > 0.93 ? 'glitch' : 'idle', false), 77, 10);
    drawText(actx, 'MURPHY IS WATCHING', 3, 2, PAL.blue, { tiny: true });
    raf = requestAnimationFrame(paint);
  };
  raf = requestAnimationFrame(paint);

  const form = el(
    'form',
    { class: 'login-form' },
    el('label', { class: 'field', for: 'login-email' }, el('span', { text: 'Team email' }), email),
    el('label', { class: 'field', for: 'login-password' }, el('span', { text: 'Team password' }), password),
    el('label', { class: 'field', for: 'login-username' }, el('span', { text: 'Your username' }), username),
    el('div', { class: 'login-hint', text: '2 to 16 characters: letters, digits, space, dash or underscore. Everyone on the team uses the same email and password.' }),
    error,
    submit,
  );
  form.noValidate = true;

  let busy = false;
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    sfx.unlock();
    if (busy) return;
    const name = username.value.trim();
    if (!email.value.trim() || !password.value) return void (error.textContent = 'Enter the team email and password.');
    if (!USERNAME_RE.test(name)) {
      error.textContent = 'Username: 2 to 16 letters, digits, spaces, dashes or underscores.';
      username.focus();
      return;
    }
    busy = true;
    submit.disabled = true;
    submit.textContent = 'Connecting';
    error.textContent = '';
    login(email.value.trim(), password.value, name)
      .then((r) => {
        try {
          localStorage.setItem(REMEMBER_KEY, JSON.stringify({ email: email.value.trim(), username: name }));
        } catch {
          // not being able to remember the fields is harmless
        }
        sfx.play('ok');
        onDone(r);
      })
      .catch((err: unknown) => {
        sfx.play('bad');
        error.textContent = errorText(err instanceof ApiError ? err.code : 'network');
        busy = false;
        submit.disabled = false;
        submit.textContent = 'Enter facility';
      });
  });

  // The address and its QR code, so a teammate can join from their own device by pointing a phone here.
  const join = el('div', { class: 'login-join' });
  showJoin(join, 'Teammates join at');

  const root = el(
    'main',
    { class: 'login' },
    el('div', { class: 'login-card' }, el('div', { class: 'login-brand' }, el('h1', { class: 'login-title', text: 'SCRAM' }), el('p', { class: 'login-sub', text: 'Reactor emergency shutdown drill' }), art), form, join),
  );
  parent.append(root);
  (prev.email ? (prev.username ? password : username) : email).focus();

  return () => {
    cancelAnimationFrame(raf);
    root.remove();
  };
}
