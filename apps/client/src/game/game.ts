// The game orchestrator: owns the loop, the local player, the scene, and wires server events to the
// HUD, the effects and the overlays. All authoritative state is read from `client.view` each frame.
import { ABILITY_IDS, ROLES, type AbilityId, type PlayerView, type Role } from '@scram/shared';
import { sfx } from '../engine/audio';
import { Stage, VIEW_H, VIEW_W } from '../engine/canvas';
import { Input } from '../engine/input';
import { newManualEntry } from '../console/manual';
import { openConsole } from '../console/overlay';
import { openScram } from '../console/scram';
import { clearBorrowed } from '../console/store';
import { ABILITY_INFO, EVENT_LABEL, Hud } from '../hud/hud';
import { openLock } from '../hud/lock';
import { openEnding, openHelp, openWardrobe, type Overlay } from '../hud/panels';
import { errorText } from '../net/api';
import type { PlayClient, S2C } from '../net/play';
import { formatClock, Stepper } from '../net/sync';
import { Fx } from './fx';
import { newPlayer, NO_CONTROLS, stepPlayer, type Controls, type Player } from './player';
import { Renderer, type Actor, type ConsoleMark, type Frame } from './render';
import { holdZone, inZone, isPrisoner, markerAt, worldFrame } from './sabotageWorld';
import { FAC, facilityScene, homeSpot, LOBBY, lobbyScene, nearestInteractable, onReadyPad, ROLE_LABEL, sceneOfArea, type Interactable, type Scene } from './world';

interface Open {
  kind: 'console' | 'scram' | 'wardrobe' | 'help' | 'ending' | 'lock';
  overlay: Overlay;
  update?: (v: PlayerView) => void;
}

const GONE_TEXT: Record<string, string> = {
  unauthorized: 'Your session expired. Log in again.',
  stale_session: 'This session was replaced by a newer login.',
  logged_in_elsewhere: 'This username logged in somewhere else.',
  replaced: 'This game was opened in another tab.',
  kicked_by_admin: 'An operator removed you from the team.',
  removed: 'You were removed from the team.',
};

/** Director events MURPHY laughs at. A fake alarm arrives as `aftershock`, so it laughs too. */
const CRISES: ReadonlySet<string> = new Set(['aftershock', 'pipe_burst', 'panic_mode', 'locked_console']);
/** MURPHY's world sabotages: beating one is worth a toast. */
const WORLD_EVENTS: ReadonlySet<string> = new Set(['corner_huddle', 'detained', 'plate_order', 'fire_floor']);

export class Game {
  private readonly el: HTMLDivElement;
  private readonly stage: Stage;
  private readonly input = new Input();
  private readonly hud: Hud;
  private readonly renderer = new Renderer();
  private readonly fx = new Fx();
  private readonly stepper = new Stepper();
  private readonly offs: (() => void)[] = [];
  private scene: Scene = lobbyScene();
  private scramOpen = false;
  private player: Player = newPlayer(LOBBY.SPAWN_X, LOBBY.FLOOR);
  private cam = { x: 0, y: 0 };
  private t = 0;
  private raf = 0;
  private lastFrame = 0;
  private open: Open | null = null;
  private near: Interactable | null = null;
  private pendingConsole: { role: Role; until: number } | null = null;
  private readyBusy = false;
  private readyRetryAt = 0;
  /** The Humiliation Lock prompt has been opened for the lock that is running: it opens by itself once. */
  private lockShown = false;
  /** A Console Shuffle is running: when it stops, what was noted on the borrowed consoles is cleared. */
  private shuffling = false;
  /** The Fake Victory cinematic that is playing, by its effect id. */
  private fakeVictoryId: number | null = null;
  /** The world sabotage seen last, so its start is noticed once. */
  private worldId: string | null = null;
  /** Where this player's cell is while detained: the character stands there and cannot move. */
  private cellAt: { x: number; y: number } | null = null;
  /** Hold input: whether a hold is on at the server as far as this client knows, and the mouse held on the game. */
  private holdSent = false;
  private holdRetryAt = 0;
  private pointerHeld = false;
  /** The world marker (hold zone or plate) the player stood on at the last position report. */
  private marker = '';
  private lastCountdownSec = -1;
  private beaconWarnUntil = 0;
  private endingAt = 0;
  private auxTotal = { readyAt: 0, total: 1 };
  /** Manual entries already shown to this player (null until the first view), for the "New Manual entry" toast. */
  private manualSeen: Set<string> | null = null;
  private emitAcc = 0;
  private debugOn = false;
  private fps = 60;
  private disposed = false;

  constructor(
    root: HTMLElement,
    private readonly client: PlayClient,
    private readonly onExit: (notice: string | null) => void,
  ) {
    this.el = document.createElement('div');
    this.el.className = 'game';
    root.append(this.el);
    this.stage = new Stage(this.el);
    this.hud = new Hud(this.stage.el, {
      ability: (id) => void this.useAbility(id),
      lie: () => void this.pressLie(),
      toggleMute: () => sfx.toggleMute(),
      help: () => this.showHelp(),
      logout: () => this.onExit(null),
    });
    this.hud.setMuted(sfx.muted);
    this.hud.setConn(client.state);
    const unlock = (): void => sfx.unlock();
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    // The mouse held down on the game holds too; letting go anywhere, or losing focus, lets go.
    const press = (): void => void (this.pointerHeld = true);
    const release = (): void => void (this.pointerHeld = false);
    this.stage.canvas.addEventListener('pointerdown', press);
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    window.addEventListener('blur', release);
    this.offs.push(
      () => window.removeEventListener('pointerdown', unlock),
      () => window.removeEventListener('keydown', unlock),
      () => this.stage.canvas.removeEventListener('pointerdown', press),
      () => window.removeEventListener('pointerup', release),
      () => window.removeEventListener('pointercancel', release),
      () => window.removeEventListener('blur', release),
    );
    this.wire();
    if (client.view) this.onView(client.view, true);
    this.raf = requestAnimationFrame((ms) => this.frame(ms));
  }

  dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.closeOverlay();
    for (const off of this.offs) off();
    this.input.dispose();
    this.hud.dispose();
    this.stage.dispose();
    this.el.remove();
    sfx.alarm(0);
  }

  // ---------------------------------------------------------------- server events

  private wire(): void {
    const c = this.client;
    const on = <K extends Parameters<PlayClient['on']>[0]>(ev: K, fn: Parameters<typeof c.on<K>>[1]): void => void this.offs.push(c.on(ev, fn));

    on('view', (v) => this.onView(v, false));
    on('state', (s) => {
      this.hud.setConn(s);
      this.syncBanner();
    });
    on('gone', (reason) => this.onExit(GONE_TEXT[reason] ?? `Disconnected: ${reason.replace(/_/g, ' ')}.`));
    on('murphy:say', (line) => this.hud.murphySay(line));
    on('murphy:whisper', (line) => this.hud.murphySay(line));
    on('director:telegraph', (p) => {
      this.hud.showTelegraph(p.type, p.inMs);
      this.beaconWarnUntil = performance.now() + Math.max(0, p.inMs) + 300;
      sfx.play('telegraph');
    });
    on('director:event', (e) => this.onDirectorEvent(e));
    on('alarm', (a) => {
      this.fx.alarm(3.2, a.kind === 'override' ? `OVERRIDE BY ${String(a.by ?? 'A TEAMMATE').toUpperCase()}` : 'CORE CRITICAL');
      sfx.alarm(3200);
    });
    on('puzzle:solved', (p) => {
      this.hud.toast(`${p.by} solved ${p.title}. You just used: ${p.concept}`, 'good', 8000);
      sfx.play('solved');
    });
    on('zone:complete', (z) => {
      this.hud.toast(`Zone ${z.zoneIndex + 1} clear: ${z.name}. Its key went to the ${ROLE_LABEL[z.keyOwnerRole] ?? z.keyOwnerRole} console.`, 'good', 9000);
      if (z.final) this.hud.toast('All zones clear. The SCRAM chamber below the reactor is unsealed!', 'good', 12000);
      sfx.play('zone');
      this.fx.flash = Math.max(this.fx.flash, 0.35);
    });
    on('ability:result', (r) => this.onAbilityResult(r));
    on('system:notice', (n) => {
      this.hud.toast(String(n.message ?? ''), n.level === 'warn' ? 'warn' : 'info', n.code === 'announcement' ? 12000 : 5200);
      sfx.play('notice');
    });
    on('meltdown:begin', (m) => this.beginEnding(m.cause === 'ADMIN_ABORT' ? 'abort' : 'meltdown'));
    on('victory:begin', () => this.beginEnding('victory'));
  }

  private onView(v: PlayerView, first: boolean): void {
    const wantScene = v.phase === 'LOBBY' || v.phase === 'COUNTDOWN' ? 'lobby' : 'facility';
    const wantScram = v.scram.ready || (v.phase === 'ENDED' && v.ending === 'WIN');
    if (wantScene !== this.scene.name || first) {
      this.closeOverlay();
      this.scene = wantScene === 'lobby' ? lobbyScene() : facilityScene(wantScram);
      this.scramOpen = wantScram;
      const spot = wantScene === 'lobby' ? { x: LOBBY.SPAWN_X + Math.round(Math.random() * 16), y: LOBBY.FLOOR } : homeSpot('facility', v.you.role, 0);
      this.player = newPlayer(spot.x, spot.y);
      this.cam = this.camTarget();
      this.fx.reset();
      if (!first) {
        this.fx.flash = 0.7;
        if (wantScene === 'facility') sfx.play('go');
      }
    } else if (wantScene === 'facility' && wantScram !== this.scramOpen) {
      this.scramOpen = wantScram;
      this.scene = facilityScene(wantScram);
      if (wantScram) this.fx.shake(0.5, 1);
    }
    if (v.phase !== 'ENDED') this.endingAt = 0;
    else if (!this.endingAt) this.endingAt = performance.now() + (this.fx.cine ? 5200 : 400);

    this.fx.flicker = v.alerts.flicker;
    this.fx.panic = v.alerts.panic;
    this.fx.nearMeltdown = v.alerts.nearMeltdown;
    if (v.you.auxSwitchReadyAt !== this.auxTotal.readyAt) {
      const now = this.client.clock.now(Date.now());
      this.auxTotal = { readyAt: v.you.auxSwitchReadyAt, total: Math.max(1000, v.you.auxSwitchReadyAt - now) };
    }
    this.hud.setView(v, this.client.clock.now(Date.now()));
    this.syncBanner();
    const manual = newManualEntry(this.manualSeen, v.manual);
    this.manualSeen = manual.seen;
    if (manual.fresh) this.hud.toast('New Manual entry', 'info');

    // An overlay that no longer matches the state closes itself.
    if (this.open?.kind === 'console' && (v.phase !== 'PLAYING' || !v.you.console)) this.closeOverlay();
    if (this.open?.kind === 'scram' && (v.phase !== 'PLAYING' || !v.scram.ready)) this.closeOverlay();
    if (this.open?.kind === 'wardrobe' && wantScene !== 'lobby') this.closeOverlay();
    if (this.open?.kind === 'lock' && !v.sabotage.lock) this.closeOverlay();
    this.open?.update?.(v);
    this.sabotageView(v);

    const p = this.pendingConsole;
    if (p && v.you.console === p.role && v.phase === 'PLAYING') {
      this.pendingConsole = null;
      this.showConsole();
    }
  }

  private syncBanner(): void {
    const v = this.client.view;
    if (this.client.state === 'reconnecting' || this.client.state === 'connecting') this.hud.setBanner('Reconnecting', 'warn');
    else if (v?.alerts.paused) this.hud.setBanner('Paused by the operators', 'warn');
    else if (v?.phase === 'ENDED' && this.endingAt === Infinity && !this.open) this.hud.setBanner('Game over. Press E for the debrief', 'info');
    else if (v && v.phase !== 'PLAYING' && v.lobby.closed) this.hud.setBanner('Room closed. The operators will reopen it', 'warn');
    else this.hud.setBanner(null);
  }

  private onDirectorEvent(e: S2C['director:event']): void {
    const label = EVENT_LABEL[e.type] ?? 'Crisis';
    if (e.state === 'end') {
      if (e.reason === 'repaired') this.hud.toast(`${label} repaired.`, 'good');
      else if (e.reason === 'overridden') this.hud.toast(`${label} overridden.`, 'good');
      else if (e.reason === 'cleared' && WORLD_EVENTS.has(e.type)) this.hud.toast(`${label} beaten.`, 'good');
      return;
    }
    this.hud.clearTelegraph();
    if (CRISES.has(e.type)) sfx.play('laughLong');
    switch (e.type) {
      case 'aftershock':
        this.fx.shake(1.5, 3);
        sfx.play('quake');
        for (const y of [FAC.ROOF, FAC.Y1 + FAC.SLAB, FAC.Y2 + FAC.SLAB]) this.fx.burst('dust', this.player.x, y, 22);
        this.hud.toast(e.magnitude > 0 ? `Aftershock! Instability +${e.magnitude}` : 'Aftershock!', 'bad');
        break;
      case 'pipe_burst':
        sfx.play('steam');
        this.hud.toast('Pipe burst! Operator readings for one puzzle are flooded.', 'bad', 7000);
        break;
      case 'panic_mode':
        sfx.alarm(2400);
        this.hud.toast('Panic mode: wrong answers cost more.', 'bad', 7000);
        break;
      case 'locked_console':
        sfx.play('bad');
        this.hud.toast(`${e.targetRole ? ROLE_LABEL[e.targetRole] : 'A'} console locked by MURPHY.`, 'bad', 7000);
        break;
      case 'humiliation_lock':
        sfx.play('bad');
        this.hud.toast(`MURPHY locked ${e.targetRole ? `the ${ROLE_LABEL[e.targetRole]}` : 'a'} console until its player types his sentence.`, 'bad', 7000);
        break;
      case 'console_shuffle':
        this.fx.shake(0.6, 1.5);
        sfx.play('notice');
        this.hud.toast('Console shuffle! Everyone moved one seat. Read your panels out loud.', 'warn', 7000);
        break;
      case 'fake_victory':
        // The cinematic comes from the view, and a toast here would give the game away.
        break;
      case 'corner_huddle':
        this.fx.shake(0.6, 1.5);
        sfx.play('bad');
        this.hud.toast('Corner huddle! Everyone into the glowing corner and hold E together.', 'bad', 7000);
        break;
      case 'detained':
        sfx.play('bad');
        this.hud.toast(`${e.targetRole ? `The ${ROLE_LABEL[e.targetRole]}` : 'A player'} is detained! Two teammates hold E at the cell.`, 'bad', 7000);
        break;
      case 'plate_order':
        sfx.play('bad');
        this.hud.toast('Plate order! Step on your own plate in the order shown, then stay on it.', 'bad', 7000);
        break;
      case 'fire_floor':
        sfx.alarm(1600);
        this.hud.toast('Fire! A floor is about to burn. Get off it by the ladder or the lift.', 'bad', 7000);
        break;
      default:
        this.hud.toast(`${label}.`, 'warn');
    }
  }

  private onAbilityResult(r: S2C['ability:result']): void {
    const name = ABILITY_INFO[r.ability]?.name ?? r.ability;
    if (!r.ok) {
      this.hud.toast(`${name}: ${errorText(r.error)}`, 'bad');
      sfx.play('bad');
      return;
    }
    sfx.play('ability');
    if (r.forecast) {
      const f = r.forecast;
      const text = f.quiet || !f.type ? 'Forecast: nothing on the horizon.' : `Forecast: ${EVENT_LABEL[f.type] ?? f.type} in about ${formatClock(f.etaMs ?? 0).slice(2)}.`;
      this.hud.toast(text, 'good', 12000);
    } else if (r.cancelled) this.hud.toast(`${name} cancelled: ${EVENT_LABEL[r.cancelled] ?? r.cancelled}.`, 'good');
    else this.hud.toast(`${name} active. ${r.usesLeft} uses left.`, 'good');
  }

  private beginEnding(kind: 'meltdown' | 'victory' | 'abort'): void {
    this.closeOverlay();
    this.fx.startCine(kind);
    sfx.alarm(0);
    if (kind === 'victory') {
      sfx.play('victory');
      this.fx.burst('confetti', this.cam.x + VIEW_W / 2, this.cam.y + VIEW_H, 140);
    } else if (kind === 'meltdown') sfx.play('meltdown');
    else sfx.play('bad');
    this.endingAt = performance.now() + 5200;
  }

  // ---------------------------------------------------------------- overlays

  private setOverlay(o: Open): void {
    this.closeOverlay();
    this.open = o;
    this.input.enabled = false;
    this.input.release();
    o.overlay.onClose = () => {
      if (this.open === o) {
        this.open = null;
        this.input.enabled = true;
        this.input.release();
        sfx.play('close');
      }
    };
    sfx.play('open');
  }

  private closeOverlay(): void {
    this.open?.overlay.close();
    this.open = null;
    this.input.enabled = true;
  }

  private showConsole(): void {
    const v = this.client.view;
    if (!v || !v.you.console || this.open?.kind === 'console') return;
    if (v.sabotage.lock) return this.showLock();
    const con = openConsole(this.client, (text, kind) => this.hud.toast(text, kind));
    this.setOverlay({ kind: 'console', overlay: con.overlay, update: con.update });
  }

  /** What MURPHY's sabotages change on this screen. Read from the view, so a reload in the middle of one looks the same. */
  private sabotageView(v: PlayerView): void {
    // Humiliation Lock: the prompt opens by itself once; E at the console brings it back if it was closed.
    if (!v.sabotage.lock) this.lockShown = false;
    else if (!this.lockShown) {
      this.lockShown = true;
      this.showLock();
    }
    // Console Shuffle: when it ends, what was noted on the borrowed consoles goes with it.
    const shuffling = v.effects.some((e) => e.type === 'console_shuffle');
    if (this.shuffling && !shuffling) clearBorrowed(v.team.key, v.you.role);
    this.shuffling = shuffling;
    // Fake Victory: it looks exactly like the real ending until MURPHY takes it back.
    const fake = v.effects.find((e) => e.type === 'fake_victory');
    if (fake && this.fakeVictoryId !== fake.id) {
      this.fakeVictoryId = fake.id;
      this.beginFakeVictory();
    } else if (!fake && this.fakeVictoryId !== null) {
      this.fakeVictoryId = null;
      this.endFakeVictory(v);
    }
    // World sabotages: a hold sabotage that starts closes the console, so nobody sits through it unaware.
    const w = v.sabotage;
    const id = w.huddle ? `h${w.huddle.id}` : w.detained ? `d${w.detained.id}` : w.plates ? `p${w.plates.id}` : w.fire ? `f${w.fire.id}` : null;
    if (id !== this.worldId) {
      this.worldId = id;
      if ((w.huddle || w.detained) && (this.open?.kind === 'console' || this.open?.kind === 'scram')) this.closeOverlay();
    }
    // Detained: the prisoner is moved into the cell and stays there until let go.
    const cell = w.detained && isPrisoner(v) ? { x: w.detained.x, y: w.detained.y } : null;
    if (cell && (this.cellAt?.x !== cell.x || this.cellAt?.y !== cell.y)) this.player = newPlayer(cell.x, cell.y);
    this.cellAt = cell;
  }

  /**
   * Hold E (or the mouse on the game) inside the zone to hold; stepping out, letting go or opening an overlay lets
   * go. Standing on a world marker or stepping off it is reported at once and reliably, so the server never misses a
   * step for a dropped presence update. Both only on change, well inside the server's input limit.
   */
  private worldInput(v: PlayerView, holdHere: boolean, frozen: boolean): void {
    const p = this.player;
    const marker = v.phase === 'PLAYING' ? markerAt(v, p.x, p.y) : '';
    if (marker !== this.marker) {
      this.marker = marker;
      void this.client.send('sabotage:pos', { x: p.x, y: p.y });
    }
    const want = holdHere && !frozen && (this.input.isHeld('interact') || this.pointerHeld);
    if (want === this.holdSent || (want && performance.now() < this.holdRetryAt)) return;
    this.holdSent = want;
    // Once the sabotage is over the server has let go already.
    if (!want) return void (holdZone(v) && this.client.send('hold:end', {}));
    void this.client.send('hold:start', { x: p.x, y: p.y }).then((ack) => {
      if (ack.ok) return;
      // Try again shortly while still held (the server may not have seen the step into the zone yet).
      this.holdSent = false;
      this.holdRetryAt = performance.now() + 600;
      if (ack.error !== 'rate_limited' && ack.error !== 'not_in_zone') this.fail(ack.error);
    });
  }

  private showLock(): void {
    const v = this.client.view;
    if (!v?.sabotage.lock || this.open?.kind === 'lock') return;
    const lock = openLock(this.client);
    this.setOverlay({ kind: 'lock', overlay: lock.overlay, update: lock.update });
    lock.update(v);
  }

  /** MURPHY's fake ending. Everything the real victory does on this screen, except the ending itself. */
  private beginFakeVictory(): void {
    this.closeOverlay();
    this.fx.startCine('victory');
    sfx.alarm(0);
    sfx.play('victory');
    this.fx.burst('confetti', this.cam.x + VIEW_W / 2, this.cam.y + VIEW_H, 140);
  }

  private endFakeVictory(v: PlayerView): void {
    // A real ending that has begun since is not MURPHY's to take back.
    if (v.phase === 'ENDED') return;
    this.fx.cine = null;
    this.fx.shake(0.8, 2);
    this.fx.flash = Math.max(this.fx.flash, 0.5);
    sfx.play('laughLong');
  }

  private showHelp(): void {
    if (this.open?.kind === 'help') return this.closeOverlay();
    if (this.open) return;
    this.setOverlay({ kind: 'help', overlay: openHelp() });
  }

  private fail(code: string | undefined): void {
    this.hud.toast(errorText(code), 'bad');
    sfx.play('bad');
  }

  /** The player pressed MURPHY's fake red button. The server decides what it costs; this only sends the press. */
  private async pressLie(): Promise<void> {
    const ack = await this.client.send('sabotage:press', {});
    if (!ack.ok) this.fail(ack.error);
  }

  private async useConsole(role: Role): Promise<void> {
    const v = this.client.view;
    if (!v || v.phase !== 'PLAYING') return void this.hud.toast('Consoles are offline.', 'warn');
    if (v.you.console === role) return this.showConsole();
    const owner = v.members.find((m) => m.role === role);
    let ack;
    if (role === v.you.role) ack = await this.client.send('aux:open', { role: null });
    else if (owner) return void this.hud.toast(`${owner.username} runs the ${ROLE_LABEL[role]} console.`, 'info');
    else if (v.you.role === null) ack = await this.client.send('lobby:claimRole', { role });
    else ack = await this.client.send('aux:open', { role });
    if (!ack.ok) return this.fail(ack.error);
    if (this.client.view?.you.console === role) this.showConsole();
    else this.pendingConsole = { role, until: performance.now() + 3000 };
  }

  private async useDoor(role: Role): Promise<void> {
    const v = this.client.view;
    if (!v) return;
    const owner = v.members.find((m) => m.role === role);
    if (owner && owner.username !== v.you.username) return void this.hud.toast(`${ROLE_LABEL[role]} is taken by ${owner.username}.`, 'info');
    const ack = owner ? await this.client.send('lobby:releaseRole', {}) : await this.client.send('lobby:claimRole', { role });
    if (!ack.ok) return this.fail(ack.error);
    sfx.play(owner ? 'close' : 'ok');
  }

  private interact(it: Interactable): void {
    const v = this.client.view;
    if (!v) return;
    if (it.kind === 'door' && it.role) void this.useDoor(it.role);
    else if (it.kind === 'console' && it.role) void this.useConsole(it.role);
    else if (it.kind === 'wardrobe') {
      const me = v.members.find((m) => m.username === v.you.username);
      const w = openWardrobe(me?.appearance ?? { skin: 0, hat: 0 }, async (look) => {
        const ack = await this.client.send('lobby:setAppearance', look);
        if (!ack.ok) this.fail(ack.error);
      });
      this.setOverlay({ kind: 'wardrobe', overlay: w });
    } else if (it.kind === 'scram') {
      if (!v.scram.ready) return void this.hud.toast('The SCRAM sequence is not armed yet.', 'warn');
      const s = openScram(this.client);
      this.setOverlay({ kind: 'scram', overlay: s.overlay, update: s.update });
    }
  }

  private async useAbility(id: AbilityId): Promise<void> {
    const v = this.client.view;
    const a = v?.abilities.find((x) => x.id === id);
    if (!v || !a || v.phase !== 'PLAYING') return;
    if (v.you.console !== a.role) {
      this.hud.toast(`${ABILITY_INFO[id].name} belongs to the ${ROLE_LABEL[a.role]} console.`, 'warn');
      return sfx.play('bad');
    }
    const ack = await this.client.send('ability:use', { ability: id });
    // A rejected use has no `ability:result`; say why here.
    if (!ack.ok) this.fail(ack.error);
  }

  private promptFor(it: Interactable, v: PlayerView, serverNow: number): string {
    if (it.kind === 'wardrobe') return 'E  CHANGE OUTFIT';
    if (it.kind === 'scram') return v.scram.ready ? 'E  SCRAM PANEL' : '';
    const role = it.role!;
    const owner = v.members.find((m) => m.role === role);
    const mine = owner?.username === v.you.username;
    if (it.kind === 'door') {
      if (mine) return `E  RELEASE ${ROLE_LABEL[role]}`;
      if (owner) return `${ROLE_LABEL[role]}: ${owner.username.toUpperCase()}`;
      return `E  CLAIM ${ROLE_LABEL[role]}`;
    }
    if (v.phase !== 'PLAYING') return '';
    if (v.effects.some((e) => e.type === 'locked_console' && e.targetRole === role)) return 'LOCKED BY MURPHY';
    if (this.shuffling && v.you.console !== role) return 'SHUFFLED BY MURPHY';
    if (v.sabotage.lock && v.you.console === role) return 'E  TYPE THE SENTENCE';
    if (v.you.console === role) return 'E  OPEN CONSOLE';
    if (owner && !mine) return `${owner.username.toUpperCase()}'S CONSOLE`;
    const wait = Math.ceil((v.you.auxSwitchReadyAt - serverNow) / 1000);
    if (wait > 0 && v.you.role !== null) return `SWITCH IN ${wait}S`;
    if (mine) return 'E  RETURN TO CONSOLE';
    return v.you.role === null ? `E  CLAIM ${ROLE_LABEL[role]}` : `E  AUX ${ROLE_LABEL[role]}`;
  }

  // ---------------------------------------------------------------- loop

  private camTarget(): { x: number; y: number } {
    return {
      x: Math.min(this.scene.w - VIEW_W, Math.max(0, this.player.x - VIEW_W / 2)),
      y: Math.min(this.scene.h - VIEW_H, Math.max(0, this.player.y - 112)),
    };
  }

  private frame(ms: number): void {
    if (this.disposed) return;
    const dtMs = this.lastFrame ? ms - this.lastFrame : 16.7;
    this.lastFrame = ms;
    this.fps += (1000 / Math.max(1, dtMs) - this.fps) * 0.05;
    const steps = this.stepper.advance(dtMs);
    for (let i = 0; i < steps; i++) this.step(this.stepper.stepMs / 1000);
    this.render();
    this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  private step(dt: number): void {
    this.t += dt;
    const v = this.client.view;
    const inp = this.input;
    if (inp.pressed('cancel')) this.closeOverlay();
    if (inp.pressed('mute')) this.hud.setMuted(sfx.toggleMute());
    if (inp.pressed('help')) this.showHelp();
    if (inp.pressed('debug')) {
      this.debugOn = !this.debugOn;
      this.client.validate = this.debugOn;
      if (!this.debugOn) this.hud.setDebug(null);
    }
    ABILITY_IDS.forEach((id, i) => {
      if (inp.pressed(`ability${i + 1}` as 'ability1')) void this.useAbility(id);
    });

    const frozen = this.open !== null || !!this.fx.cine || v?.phase === 'ENDED' || this.cellAt !== null;
    const controls: Controls = frozen
      ? NO_CONTROLS
      : {
          left: inp.isHeld('left'),
          right: inp.isHeld('right'),
          up: inp.isHeld('up'),
          down: inp.isHeld('down'),
          upPressed: inp.pressed('up'),
          downPressed: inp.pressed('down'),
          jumpPressed: inp.pressed('jump'),
        };
    const ev = stepPlayer(this.player, controls, this.scene, dt);
    if (ev.jumped) sfx.play('jump');
    if (ev.landed) sfx.play('land');
    if (this.open?.kind === 'console' || this.open?.kind === 'scram') this.player.anim = 'interact';

    const p = this.player;
    // Inside a hold zone E holds, so it opens nothing there.
    const zone = v?.phase === 'PLAYING' ? holdZone(v) : null;
    const holdHere = !!zone && inZone(p.x, p.y, zone);
    this.near = !frozen && !holdHere && p.onGround && p.mode === 'normal' ? nearestInteractable(this.scene, p.x, p.y) : null;
    if (this.near && inp.pressed('interact')) this.interact(this.near);
    if (v) this.worldInput(v, holdHere, frozen);
    // The debrief can be closed to look around; E brings it back.
    if (v?.phase === 'ENDED' && this.endingAt === Infinity && !this.open && inp.pressed('interact')) this.endingAt = 1;
    inp.endStep();

    if (v) this.lobbyReady(v);
    if (this.pendingConsole && performance.now() > this.pendingConsole.until) this.pendingConsole = null;

    const target = this.camTarget();
    const k = Math.min(1, dt * 8);
    this.cam.x += (target.x - this.cam.x) * k;
    this.cam.y += (target.y - this.cam.y) * k;

    this.emit(dt, v);
    this.fx.update(dt);
    // Any overlay (a console, the help, a prompt) means reading: presence slows down.
    this.client.sendPresence({ x: p.x, y: p.y, facing: p.facing, anim: p.anim, area: this.scene.areaAt(p.x, p.y) }, performance.now(), !!this.open);

    this.syncBanner();
    if (this.endingAt && performance.now() >= this.endingAt && v?.phase === 'ENDED' && this.open?.kind !== 'ending') {
      this.endingAt = Infinity;
      this.setOverlay({ kind: 'ending', overlay: openEnding(v, this.client, () => this.onExit(null)) });
    }
  }

  /** Standing on the ready pad means ready; stepping off means not ready. */
  private lobbyReady(v: PlayerView): void {
    if (this.scene.name !== 'lobby' || this.readyBusy || performance.now() < this.readyRetryAt) return;
    const me = v.members.find((m) => m.username === v.you.username);
    if (!me || me.role === null) return;
    const want = onReadyPad(this.player.x, this.player.y);
    // Mid-jump over the pad does not count as leaving it.
    if (!want && !this.player.onGround) return;
    if (want === me.ready) return;
    this.readyBusy = true;
    void this.client.send('lobby:ready', { ready: want }).then((ack) => {
      this.readyBusy = false;
      this.readyRetryAt = performance.now() + (ack.ok ? 250 : 1500);
      if (ack.ok) sfx.play(want ? 'ok' : 'close');
    });
  }

  /** Continuous particle emitters for effects that last a while. */
  private emit(dt: number, v: PlayerView | null): void {
    if (!v || this.scene.name !== 'facility') return;
    this.emitAcc += dt;
    if (this.emitAcc < 0.06) return;
    this.emitAcc = 0;
    for (const e of v.effects) {
      if (e.type === 'pipe_burst') {
        this.fx.burst('steam', 62, FAC.ROOF + 1, 2);
        this.fx.burst('steam', 118, FAC.ROOF + 1, 1);
        this.fx.burst('steam', 30, FAC.Y1 + FAC.SLAB + 12, 1);
        if (Math.random() < 0.3) this.fx.burst('drip', 84, FAC.ROOF + 1, 1);
      } else if (e.type === 'locked_console' && e.targetRole && Math.random() < 0.12) {
        this.fx.burst('spark', FAC.CONSOLE_X[e.targetRole], FAC.CONSOLE_Y[e.targetRole] - 22, 6);
      }
    }
    if (v.alerts.nearMeltdown && Math.random() < 0.1) {
      this.fx.burst('spark', FAC.CORE_X0 + Math.random() * (FAC.CORE_X1 - FAC.CORE_X0), Math.random() < 0.5 ? FAC.Y1 - 2 : FAC.Y2 - 2, 4);
    }
  }

  private render(): void {
    const v = this.client.view;
    const now = Date.now();
    const clock = this.client.clock;
    const serverNow = clock.now(now);
    const inFacility = this.scene.name === 'facility';
    const instability = inFacility ? (clock.instability(now) ?? 0) : 0;
    const p = this.player;

    const actors: Actor[] = [];
    let myLook = { skin: 0, hat: 0 };
    if (v) {
      const samples = this.client.presence.sample(serverNow);
      let idx = 0;
      for (const m of v.members) {
        const look = m.appearance ?? { skin: 0, hat: 0 };
        if (m.username === v.you.username) {
          myLook = look;
          continue;
        }
        idx++;
        const s = samples.get(m.username);
        if (s && m.online && sceneOfArea(s.area) === this.scene.name) {
          actors.push({ name: m.username, x: s.x, y: s.y, anim: s.anim, animT: this.t, facing: s.facing, ...look, me: false, ready: !inFacility && m.ready, online: true });
        } else if (m.online || !inFacility) {
          // No usable presence (a bot, or a client still loading): show them at their post.
          const spot = homeSpot(this.scene.name, m.role, idx);
          const anim = inFacility && m.role ? 'interact' : 'idle';
          actors.push({ name: m.username, x: spot.x, y: spot.y, anim, animT: this.t + idx, facing: 'r', ...look, me: false, ready: !inFacility && m.ready, online: m.online });
        }
      }
    }
    const meReady = !!v && !inFacility && !!v.members.find((m) => m.username === v.you.username)?.ready;
    actors.push({ name: v?.you.username ?? '', x: p.x, y: p.y, anim: p.anim, animT: p.animT, facing: p.facing, ...myLook, me: true, ready: meReady, online: true });

    let prompt: Frame['prompt'] = null;
    if (v && !this.open) {
      const lift = this.scene.lift;
      if (this.near) {
        const text = this.promptFor(this.near, v, serverNow);
        const y = this.near.kind === 'scram' ? p.y - 44 : this.near.y - (this.near.kind === 'console' ? 62 : 72);
        if (text) prompt = { x: this.near.kind === 'scram' ? p.x : this.near.x, y, text };
      } else if (lift && p.onGround && p.x >= lift.x0 + 2 && p.x <= lift.x1 - 2) {
        const up = lift.levels.some((y) => y < p.y - 1);
        const down = lift.levels.some((y) => y > p.y + 1);
        prompt = { x: p.x, y: p.y - 44, text: up && down ? 'UP / DOWN  LIFT' : up ? 'UP  LIFT' : down ? 'DOWN  LIFT' : 'CHAMBER SEALED' };
      } else if (v.phase === 'PLAYING' && holdZone(v) && inZone(p.x, p.y, holdZone(v)!)) {
        prompt = { x: p.x, y: p.y - 44, text: this.holdSent ? 'HOLDING' : 'HOLD E' };
      } else if (this.scene.name === 'lobby' && onReadyPad(p.x, p.y) && v.you.role === null) {
        prompt = { x: p.x, y: p.y - 44, text: 'CLAIM A ROLE DOOR FIRST' };
      }
    }

    const frame: Frame = {
      scene: this.scene.name,
      camX: this.cam.x,
      camY: this.cam.y,
      t: this.t,
      instability,
      actors,
      prompt,
      consoles: v && inFacility ? this.consoleMarks(v, serverNow) : [],
      doors: v ? ROLES.map((role) => {
        const owner = v.members.find((m) => m.role === role);
        return { role, owner: owner?.username ?? null, mine: owner?.username === v.you.username };
      }) : [],
      lobby: this.lobbyBoard(v, serverNow, meReady),
      scram: {
        open: this.scramOpen,
        required: v?.scram.requiredKeys ?? [],
        inserted: v?.scram.keysInserted ?? [],
        turned: v?.scram.turned ?? [],
        windowFrac: v?.scram.windowEndsAt ? Math.min(1, Math.max(0, (v.scram.windowEndsAt - serverNow) / 5000)) : null,
      },
      murphy: this.hud.murphy,
      beacon: this.fx.alarmT > 0 || this.fx.panic || this.fx.nearMeltdown ? 'alarm' : performance.now() < this.beaconWarnUntil ? 'warn' : 'off',
      fx: this.fx,
      world: v && inFacility ? worldFrame(v, serverNow) : null,
    };
    this.renderer.draw(this.stage.ctx, frame);

    this.hud.tick({
      serverNow,
      remainingMs: v?.clock ? clock.remainingMs(now) : null,
      instability: v?.clock ? clock.instability(now) : null,
      driftFrozen: v?.phase === 'PLAYING' && clock.driftFrozen(now),
    });
    if (this.debugOn) this.hud.setDebug(this.debugText(serverNow));
  }

  private consoleMarks(v: PlayerView, serverNow: number): ConsoleMark[] {
    const cooldown = Math.min(1, Math.max(0, (v.you.auxSwitchReadyAt - serverNow) / this.auxTotal.total));
    return ROLES.map((role) => {
      const locked = v.phase === 'PLAYING' && v.effects.some((e) => e.type === 'locked_console' && e.targetRole === role);
      const owner = v.members.find((m) => m.role === role);
      const state = locked ? 'locked' : v.you.role === role ? 'mine' : v.you.console === role ? 'aux-open' : owner ? 'taken' : 'aux';
      // The ring shows on consoles a switch would lead to: free Aux Consoles, and your own while you are away.
      const showRing = state === 'aux' || (state === 'mine' && v.you.isAux);
      return { role, state, cooldown: showRing ? cooldown : 0 };
    });
  }

  private lobbyBoard(v: PlayerView | null, serverNow: number, meReady: boolean): Frame['lobby'] {
    const board = { line1: 'CONNECTING', line2: '', big: null as string | null, padLit: meReady, allReady: false };
    if (!v || this.scene.name !== 'lobby') return board;
    const withRole = v.members.filter((m) => m.role !== null);
    const ready = withRole.filter((m) => m.ready).length;
    board.allReady = withRole.length > 0 && ready === withRole.length;
    const ends = v.lobby.countdownEndsAt;
    if (ends !== null) {
      const sec = Math.max(0, Math.ceil((ends - serverNow) / 1000));
      board.big = String(sec);
      board.line2 = 'REACTOR ONLINE IN';
      if (sec !== this.lastCountdownSec) {
        this.lastCountdownSec = sec;
        sfx.play('tick');
      }
      return board;
    }
    this.lastCountdownSec = -1;
    board.line1 = `READY ${ready}/${withRole.length}  PLAYERS ${v.members.length}/${v.lobby.maxTeamSize}`;
    if (!v.lobby.open) board.line2 = 'GATE CLOSED: STAND BY';
    else if (v.members.length < v.lobby.minTeamSize) board.line2 = `NEED ${v.lobby.minTeamSize} PLAYERS`;
    else if (v.you.role === null) board.line2 = 'CLAIM A ROLE DOOR';
    else if (!meReady) board.line2 = 'STAND ON THE READY PAD';
    else board.line2 = 'WAITING FOR THE TEAM';
    return board;
  }

  private debugText(serverNow: number): string {
    const c = this.client;
    const p = this.player;
    const v = c.view;
    return [
      `fps ${this.fps.toFixed(0)}  scale ${this.stage.scale.toFixed(2)}  conn ${c.state}`,
      `rev ${c.lastRev}  applied ${c.stats.applied}  dropped ${c.stats.dropped}`,
      `rtt ${c.stats.rttMs}ms  clock offset ${c.clock.offset.toFixed(0)}ms  server ${new Date(serverNow).toISOString().slice(11, 23)}`,
      `presence out ${c.stats.presenceOut}  in ${c.stats.presenceIn}  tracks ${c.presence.tracks.size}`,
      `pos ${p.x.toFixed(1)},${p.y.toFixed(1)}  ${p.mode}/${p.anim}  area ${this.scene.areaAt(p.x, p.y)}`,
      `phase ${v?.phase ?? '-'}  role ${v?.you.role ?? '-'}  console ${v?.you.console ?? '-'}${v?.you.isAux ? ' (aux)' : ''}`,
      `particles ${this.fx.particles.length}`,
      `schema ${c.stats.schemaIssue || 'ok'}`,
    ].join('\n');
  }
}
