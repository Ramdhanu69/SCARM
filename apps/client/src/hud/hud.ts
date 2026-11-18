// In-game HUD: DOM layered over the canvas, so every number is real text and every control is a button.
import { ABILITY_IDS, type AbilityId, type AvatarState, type DirectorEventType, type MurphyLine, type PlayerView } from '@scram/shared';
import { sfx } from '../engine/audio';
import { ctx2d } from '../engine/canvas';
import { gaugeColor } from '../gfx/palette';
import { iconSprite, skullSprite, spriteCanvas } from '../gfx/sprites';
import { formatClock } from '../net/sync';
import type { ConnState } from '../net/play';
import { clear, el } from '../ui/dom';
import { ROLE_LABEL } from '../game/world';

export const ABILITY_INFO: Record<AbilityId, { name: string; what: string }> = {
  hold_the_line: { name: 'Hold the line', what: 'Freeze the instability drift for a while.' },
  forecast: { name: 'Forecast', what: 'Reveal what MURPHY is planning next.' },
  field_repair: { name: 'Field repair', what: 'Cancel the active crisis, or bleed off some instability.' },
  override: { name: 'Override', what: 'Break a console lock. Raises an alarm and costs instability.' },
};

export const EVENT_LABEL: Record<DirectorEventType, string> = {
  aftershock: 'Aftershock',
  pipe_burst: 'Pipe burst',
  panic_mode: 'Panic mode',
  locked_console: 'Console locked',
  flicker: 'Power flicker',
  fake_alarm: 'Alarm',
  bad_mother_advice: 'Interference',
  fake_victory: 'Victory',
  humiliation_lock: 'Humiliation lock',
  console_shuffle: 'Console shuffle',
  private_lies: 'Whisper',
  corner_huddle: 'Corner huddle',
  detained: 'Detained',
  plate_order: 'Plate order',
  fire_floor: 'Fire floor',
};

export type ToastKind = 'info' | 'good' | 'warn' | 'bad';

export interface HudTick {
  serverNow: number;
  remainingMs: number | null;
  instability: number | null;
  driftFrozen: boolean;
}

export interface HudHandlers {
  ability(id: AbilityId): void;
  /** The player pressed MURPHY's fake emergency button. */
  lie(): void;
  toggleMute(): boolean;
  help(): void;
  logout(): void;
}

interface AbilitySlot {
  btn: HTMLButtonElement;
  uses: HTMLElement;
  cd: HTMLElement;
  cooldownUntil: number;
  total: number;
  lastFrac: number;
}

const set = (node: HTMLElement, text: string): void => {
  if (node.textContent !== text) node.textContent = text;
};

// MURPHY popup timing, in ms.
const POP_IN_MS = 260;
const POP_OUT_MS = 200;
/** How long a finished line stays up when another one is already waiting. */
const QUEUED_HOLD_MS = 1800;
const MAX_QUEUED = 6;

interface Saying {
  line: MurphyLine;
  shown: number;
  at: number;
  typeMs: number;
  holdMs: number;
  /** When the pop-out started; 0 while the line is still up. */
  outAt: number;
}

export class Hud {
  readonly root: HTMLElement;
  private readonly teamName = el('span', { class: 'team-name' });
  private readonly role = el('span', { class: 'chip', hidden: true });
  private readonly aux = el('span', { class: 'chip chip-dim', hidden: true });
  private readonly timer = el('div', { class: 'timer', role: 'timer', 'aria-label': 'Time remaining' });
  private readonly gauge = el('div', { class: 'gauge', role: 'meter', 'aria-label': 'Core instability', 'aria-valuemin': '0', 'aria-valuemax': '100' });
  private readonly gaugeNum = el('span', { class: 'gauge-num' });
  private readonly zones = el('div', { class: 'zones', role: 'list', 'aria-label': 'Zones' });
  private readonly conn = el('span', { class: 'conn', role: 'status', 'data-state': 'connecting', title: 'Connection' });
  private readonly muteBtn: HTMLButtonElement;
  private readonly bannerEl = el('div', { class: 'hud-banner', role: 'alert', hidden: true });
  private readonly effects = el('div', { class: 'hud-effects' });
  private readonly toasts = el('div', { class: 'hud-toasts', role: 'log', 'aria-live': 'polite' });
  private readonly murphyFace: HTMLCanvasElement;
  private readonly murphyTyped = el('span');
  /** The part not typed yet: invisible but laid out, so the box has its final size from the start. */
  private readonly murphyRest = el('span', { class: 'murphy-rest' });
  /** Lives on <body>, above any open overlay; hidden until MURPHY speaks. */
  private readonly murphyPop = el('div', { class: 'murphy-pop', hidden: true, 'aria-hidden': 'true' });
  private readonly murphyLog = el('div', { class: 'sr-only', role: 'log', 'aria-live': 'polite' });
  private readonly hotbar = el('div', { class: 'hud-hotbar', role: 'toolbar', 'aria-label': 'Abilities' });
  /** MURPHY's fake emergency button: shown only to the one player he whispered to. */
  private readonly lieText = el('span', { class: 'lie-text' });
  private readonly lieTime = el('span', { class: 'lie-time' });
  private readonly lieBtn = el('button', { class: 'hud-lie', type: 'button', hidden: true }, this.lieText, this.lieTime);
  private lieEndsAt = 0;
  private readonly debug = el('pre', { class: 'hud-debug', hidden: true });
  private readonly core = el('div', { class: 'hud-core' });
  private readonly slots = new Map<AbilityId, AbilitySlot>();
  private zonesSig = '';
  private effectsSig = '';
  private effectChips: { node: HTMLElement; label: string; endsAt: number }[] = [];
  private frozenChip: HTMLElement | null = null;
  private auxReadyAt = 0;
  private telegraph: { label: string; at: number } | null = null;
  private banner: { text: string; kind: ToastKind } | null = null;
  private say: Saying | null = null;
  private sayQueue: MurphyLine[] = [];
  private nextSayAt = 0;
  private faceKey = '';
  /** MURPHY's face state for the in-world monitors. */
  murphy: { state: AvatarState; talking: boolean } = { state: 'idle', talking: false };

  constructor(parent: HTMLElement, on: HudHandlers) {
    this.muteBtn = el('button', { class: 'hud-btn', type: 'button', title: 'Mute (M)', on: { click: () => this.setMuted(on.toggleMute()) } });
    const help = el('button', { class: 'hud-btn', type: 'button', text: '?', title: 'Controls (H)', 'aria-label': 'Controls', on: { click: () => on.help() } });
    const out = el('button', { class: 'hud-btn', type: 'button', text: 'Exit', title: 'Log out', on: { click: () => on.logout() } });
    this.lieBtn.addEventListener('click', () => on.lie());
    this.gauge.append(el('div', { class: 'gauge-fill' }), this.gaugeNum);
    this.core.append(this.timer, this.gauge);
    this.murphyFace = spriteCanvas(skullSprite('idle', false), 'pix murphy-face');
    for (const [i, id] of ABILITY_IDS.entries()) {
      const info = ABILITY_INFO[id];
      const uses = el('span', { class: 'ab-uses' });
      const cd = el('span', { class: 'ab-cd' });
      const btn = el(
        'button',
        { class: 'ability', type: 'button', title: `${info.name} (${i + 1}): ${info.what}`, on: { click: () => on.ability(id) } },
        spriteCanvas(iconSprite(id)),
        el('span', { class: 'ab-key', text: String(i + 1) }),
        uses,
        cd,
      );
      this.slots.set(id, { btn, uses, cd, cooldownUntil: 0, total: 1, lastFrac: -1 });
      this.hotbar.append(btn);
    }
    this.root = el(
      'div',
      { class: 'hud' },
      el('div', { class: 'hud-top' }, el('div', { class: 'hud-team' }, this.teamName, this.role, this.aux), this.core, el('div', { class: 'hud-right' }, this.zones, this.conn, this.muteBtn, help, out)),
      this.bannerEl,
      this.effects,
      this.toasts,
      this.murphyLog,
      this.hotbar,
      this.lieBtn,
      this.debug,
    );
    parent.append(this.root);
    this.murphyPop.append(this.murphyFace, el('div', { class: 'murphy-bubble' }, this.murphyTyped, this.murphyRest));
    document.body.append(this.murphyPop);
  }

  setMuted(muted: boolean): void {
    this.muteBtn.textContent = muted ? 'Muted' : 'Sound';
    this.muteBtn.setAttribute('aria-pressed', String(muted));
  }

  setConn(state: ConnState): void {
    this.conn.dataset.state = state;
    this.conn.title = `Connection: ${state}`;
    this.conn.setAttribute('aria-label', `Connection ${state}`);
  }

  setView(v: PlayerView, serverNow: number): void {
    set(this.teamName, v.team.name);
    const con = v.you.console;
    this.role.hidden = !con;
    if (con) set(this.role, v.you.isAux ? `AUX ${ROLE_LABEL[con]}` : ROLE_LABEL[con]);
    this.auxReadyAt = v.you.auxSwitchReadyAt;

    const inGame = v.phase === 'PLAYING' || v.phase === 'ENDED';
    this.core.hidden = !inGame || !v.clock;
    this.hotbar.hidden = v.phase !== 'PLAYING';
    this.zones.hidden = !inGame;

    const zsig = v.zones.map((z) => `${z.id}:${z.status}`).join('|');
    if (zsig !== this.zonesSig) {
      this.zonesSig = zsig;
      clear(this.zones);
      v.zones.forEach((z, i) =>
        this.zones.append(el('span', { class: 'zone-pip', role: 'listitem', 'data-status': z.status, title: `Zone ${i + 1}: ${z.name} (${z.status})`, 'aria-label': `Zone ${i + 1} ${z.name}: ${z.status}` })),
      );
    }

    for (const a of v.abilities) {
      const slot = this.slots.get(a.id);
      if (!slot) continue;
      const mine = con === a.role;
      slot.btn.dataset.mine = String(mine);
      set(slot.uses, `x${a.usesLeft}`);
      if (a.cooldownUntil !== slot.cooldownUntil) {
        slot.cooldownUntil = a.cooldownUntil;
        slot.total = Math.max(1000, a.cooldownUntil - serverNow);
      }
      const ready = a.cooldownUntil <= serverNow;
      slot.btn.setAttribute('aria-disabled', String(!(mine && a.usesLeft > 0 && ready)));
      const info = ABILITY_INFO[a.id];
      slot.btn.setAttribute('aria-label', `${info.name}, ${ROLE_LABEL[a.role]} ability, ${a.usesLeft} uses left${ready ? '' : ', cooling down'}${mine ? '' : ', not your console'}`);
    }

    const esig = v.effects.map((e) => `${e.id}:${e.type}:${e.endsAt}:${e.targetRole}`).join('|');
    if (esig !== this.effectsSig) {
      this.effectsSig = esig;
      this.effectChips.forEach((c) => c.node.remove());
      // The Fake Victory is a cinematic, not a crisis: a chip for it would give it away.
      this.effectChips = v.effects.filter((e) => e.type !== 'fake_victory').map((e) => {
        const label = `${EVENT_LABEL[e.type] ?? e.type}${e.targetRole ? `: ${ROLE_LABEL[e.targetRole]}` : ''}`;
        const node = el('div', { class: `chip ${e.type === 'flicker' ? 'chip-warn' : 'chip-bad'}`, role: 'status' });
        this.effects.append(node);
        return { node, label, endsAt: e.endsAt };
      });
    }
    const lie = v.sabotage.lie;
    this.lieBtn.hidden = !lie;
    if (lie) {
      set(this.lieText, lie.button);
      this.lieEndsAt = lie.endsAt;
    }
    this.paused = v.alerts.paused;
  }

  private paused = false;

  /** Cheap per-frame updates: only touches the DOM when a displayed value changed. */
  tick(t: HudTick): void {
    if (t.remainingMs !== null) {
      set(this.timer, formatClock(t.remainingMs));
      this.timer.classList.toggle('is-low', t.remainingMs < 5 * 60000 && !this.paused);
      this.timer.classList.toggle('is-paused', this.paused);
    }
    if (t.instability !== null) {
      const pct = Math.round(t.instability);
      const label = `${pct}%`;
      if (this.gaugeNum.textContent !== label) {
        this.gaugeNum.textContent = label;
        this.gauge.setAttribute('aria-valuenow', String(pct));
        this.gauge.style.setProperty('--gcol', gaugeColor(t.instability));
      }
      this.gauge.style.setProperty('--level', `${t.instability.toFixed(1)}%`);
      this.gauge.classList.toggle('is-critical', t.instability >= 80);
      this.gauge.classList.toggle('is-frozen', t.driftFrozen);
    }
    if (t.driftFrozen && !this.frozenChip) {
      this.frozenChip = el('div', { class: 'chip chip-dim', text: 'Drift frozen', role: 'status' });
      this.effects.prepend(this.frozenChip);
    } else if (!t.driftFrozen && this.frozenChip) {
      this.frozenChip.remove();
      this.frozenChip = null;
    }

    for (const c of this.effectChips) set(c.node, `${c.label} ${Math.max(0, Math.ceil((c.endsAt - t.serverNow) / 1000))}s`);
    if (!this.lieBtn.hidden) set(this.lieTime, `${Math.max(0, Math.ceil((this.lieEndsAt - t.serverNow) / 1000))}s`);
    const auxLeft = Math.ceil((this.auxReadyAt - t.serverNow) / 1000);
    this.aux.hidden = auxLeft <= 0;
    if (auxLeft > 0) set(this.aux, `Aux switch ${auxLeft}s`);

    for (const slot of this.slots.values()) {
      const left = slot.cooldownUntil - t.serverNow;
      const frac = left > 0 ? Math.min(1, left / slot.total) : 0;
      if (Math.abs(frac - slot.lastFrac) > 0.004 || (frac === 0 && slot.lastFrac !== 0)) {
        slot.lastFrac = frac;
        slot.btn.style.setProperty('--cd', frac.toFixed(3));
      }
      set(slot.cd, left > 0 ? String(Math.ceil(left / 1000)) : '');
    }

    // Banner priority: telegraph countdown, then whatever was set explicitly.
    const now = performance.now();
    if (this.telegraph && now >= this.telegraph.at + 400) this.telegraph = null;
    if (this.telegraph) {
      const s = Math.max(0, (this.telegraph.at - now) / 1000);
      this.showBanner(`Warning: ${this.telegraph.label} in ${s.toFixed(1)}`, 'warn');
    } else if (this.banner) this.showBanner(this.banner.text, this.banner.kind);
    else this.bannerEl.hidden = true;

    this.tickMurphy(now);
  }

  private showBanner(text: string, kind: ToastKind): void {
    this.bannerEl.hidden = false;
    this.bannerEl.dataset.kind = kind;
    set(this.bannerEl, text);
  }

  /** A persistent banner (paused, reconnecting). Pass null to clear it. */
  setBanner(text: string | null, kind: ToastKind = 'warn'): void {
    this.banner = text ? { text, kind } : null;
  }

  showTelegraph(type: DirectorEventType, inMs: number): void {
    this.telegraph = { label: EVENT_LABEL[type] ?? 'Trouble', at: performance.now() + Math.max(0, inMs) };
  }

  /** The warned event has started: the countdown is over whatever the local clock says. */
  clearTelegraph(): void {
    this.telegraph = null;
  }

  toast(text: string, kind: ToastKind = 'info', ms = 5200): void {
    const node = el('div', { class: 'toast', 'data-kind': kind, text });
    this.toasts.append(node);
    while (this.toasts.childElementCount > 5) this.toasts.firstElementChild?.remove();
    window.setTimeout(() => node.remove(), ms);
  }

  /** Queues a line. Lines show one at a time; each pops in, types out, stays readable, pops out. */
  murphySay(line: MurphyLine): void {
    if (!line || typeof line.text !== 'string' || line.text.length === 0) return;
    this.sayQueue.push(line);
    if (this.sayQueue.length > MAX_QUEUED) this.sayQueue.shift();
  }

  private startSay(line: MurphyLine, now: number): void {
    const cps = Math.min(120, Math.max(8, Number(line.typeSpeedHint) || 30));
    const len = line.text.length;
    this.say = { line, shown: -1, at: now, typeMs: (len / cps) * 1000, holdMs: Math.min(9000, Math.max(2600, 1500 + len * 50)), outAt: 0 };
    const pop = this.murphyPop;
    // Just under the HUD's top bar, wherever the stage sits in the window.
    pop.style.top = `${Math.round(this.core.parentElement!.getBoundingClientRect().bottom + 8)}px`;
    pop.hidden = false;
    pop.classList.remove('is-out');
    pop.classList.add('is-in');
    this.murphyLog.textContent = `MURPHY: ${line.text}`;
    sfx.play('laugh');
  }

  private endSay(now: number): void {
    this.say = null;
    this.nextSayAt = now + 160;
    this.murphyPop.hidden = true;
    this.murphyPop.classList.remove('is-in', 'is-out');
    this.bannerEl.style.top = '';
  }

  private tickMurphy(now: number): void {
    if (!this.say && this.sayQueue.length > 0 && now >= this.nextSayAt) this.startSay(this.sayQueue.shift()!, now);
    const say = this.say;
    let state: AvatarState = 'idle';
    let talking = false;
    if (say) {
      const text = say.line.text;
      const typed = now - say.at - POP_IN_MS;
      const shown = typed <= 0 ? 0 : Math.min(text.length, Math.floor((typed / Math.max(1, say.typeMs)) * text.length));
      talking = shown < text.length;
      state = say.line.avatarState ?? 'talk';
      if (shown !== say.shown) {
        // The server's text goes out exactly as sent.
        this.murphyTyped.textContent = text.slice(0, shown);
        this.murphyRest.textContent = text.slice(shown);
        if (say.shown < 0) {
          // The box already has its final size: keep the HUD banner clear of it. Layout offsets, not
          // the bounding rect, because the pop-in animation is still scaling the box.
          const bottom = this.murphyPop.offsetTop + this.murphyPop.offsetHeight - this.root.getBoundingClientRect().top;
          this.bannerEl.style.top = `${Math.round(bottom + 6)}px`;
        }
        say.shown = shown;
      }
      const hold = this.sayQueue.length > 0 ? Math.min(say.holdMs, QUEUED_HOLD_MS) : say.holdMs;
      if (!say.outAt && now >= say.at + POP_IN_MS + say.typeMs + hold) {
        say.outAt = now;
        this.murphyPop.classList.replace('is-in', 'is-out');
      }
      if (say.outAt && now >= say.outAt + POP_OUT_MS) this.endSay(now);
    }
    this.murphy = { state, talking };
    const open = talking && Math.floor(now / 110) % 2 === 0;
    const key = `${state}|${open}`;
    if (key !== this.faceKey) {
      this.faceKey = key;
      const ctx = ctx2d(this.murphyFace);
      ctx.clearRect(0, 0, 12, 11);
      ctx.drawImage(skullSprite(state, open), 0, 0);
      this.murphyFace.dataset.state = state;
    }
  }

  setDebug(text: string | null): void {
    this.debug.hidden = text === null;
    if (text !== null) set(this.debug, text);
  }

  dispose(): void {
    this.root.remove();
    this.murphyPop.remove();
  }
}
