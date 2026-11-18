// Draws both scenes. Static architecture is painted once into an offscreen canvas; everything that
// reflects game state (core glow, consoles, doors, actors, effects) is drawn every frame on top.
import type { AvatarState, Role } from '@scram/shared';
import { ctx2d, drawText, makeCanvas, textWidth, VIEW_H, VIEW_W } from '../engine/canvas';
import { gaugeColor, PAL } from '../gfx/palette';
import { drawCharacter, iconSprite, skullSprite } from '../gfx/sprites';
import type { Anim, Facing } from '../net/sync';
import type { Fx } from './fx';
import type { WorldFrame } from './sabotageWorld';
import { FAC, LOBBY, ROLE_LABEL, ROLE_ROOM, type SceneName } from './world';

type C2D = CanvasRenderingContext2D;

export interface Actor {
  name: string;
  x: number;
  y: number;
  anim: Anim;
  animT: number;
  facing: Facing;
  skin: number;
  hat: number;
  me: boolean;
  ready: boolean;
  online: boolean;
}

export type ConsoleState = 'mine' | 'aux' | 'aux-open' | 'taken' | 'locked';

export interface ConsoleMark {
  role: Role;
  state: ConsoleState;
  /** Aux switch cooldown still to run, 0..1. */
  cooldown: number;
}

export interface Frame {
  scene: SceneName;
  camX: number;
  camY: number;
  t: number;
  /** 0..100. */
  instability: number;
  actors: Actor[];
  prompt: { x: number; y: number; text: string } | null;
  consoles: ConsoleMark[];
  doors: { role: Role; owner: string | null; mine: boolean }[];
  lobby: { line1: string; line2: string; big: string | null; padLit: boolean; allReady: boolean };
  scram: { open: boolean; required: Role[]; inserted: Role[]; turned: Role[]; windowFrac: number | null };
  murphy: { state: AvatarState; talking: boolean };
  beacon: 'off' | 'warn' | 'alarm';
  fx: Fx;
  /** MURPHY's world sabotage on this team right now, if any. */
  world: WorldFrame | null;
}

const R = (c: C2D, x: number, y: number, w: number, h: number, color: string): void => {
  c.fillStyle = color;
  c.fillRect(x, y, w, h);
};

function box(c: C2D, x: number, y: number, w: number, h: number, color: string): void {
  R(c, x, y, w, 1, color);
  R(c, x, y + h - 1, w, 1, color);
  R(c, x, y, 1, h, color);
  R(c, x + w - 1, y, 1, h, color);
}

/** Thin white outline with a soft halo: the marker for anything the player can use. */
function glow(c: C2D, x: number, y: number, w: number, h: number, strength: number): void {
  c.globalAlpha = 0.1 * strength;
  box(c, x - 3, y - 3, w + 6, h + 6, PAL.white);
  c.globalAlpha = 0.28 * strength;
  box(c, x - 2, y - 2, w + 4, h + 4, PAL.white);
  c.globalAlpha = 0.4 + 0.6 * strength;
  box(c, x - 1, y - 1, w + 2, h + 2, PAL.white);
  c.globalAlpha = 1;
}

function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function wallPanel(c: C2D, x0: number, y0: number, x1: number, y1: number): void {
  R(c, x0, y0, x1 - x0, y1 - y0, PAL.ink1);
  for (let x = x0 + 23; x < x1; x += 24) R(c, x, y0, 1, y1 - y0, PAL.ink2);
  R(c, x0, y1 - 16, x1 - x0, 16, PAL.ink2);
  R(c, x0, y1 - 16, x1 - x0, 1, PAL.navy);
}

function slab(c: C2D, x: number, y: number, w: number, h = 8): void {
  R(c, x, y, w, h, PAL.navy);
  R(c, x, y, w, 1, PAL.azure);
  R(c, x, y + 1, w, 1, PAL.steel);
  R(c, x, y + h - 1, w, 1, PAL.ink0);
  for (let i = x + 5; i < x + w; i += 12) R(c, i, y + 4, 1, 1, PAL.steel);
}

function monitorFrame(c: C2D, x: number, y: number): void {
  R(c, x, y, 18, 14, PAL.steel);
  R(c, x + 1, y + 1, 16, 12, PAL.ink0);
  R(c, x + 8, y + 14, 2, 2, PAL.navy);
}

/** Positions of the MURPHY wall monitors, per scene. */
const MONITORS: Record<SceneName, [number, number][]> = {
  lobby: [[262, 44]],
  facility: [
    [124, 40],
    [372, 40],
    [56, 114],
    [312, 104],
    [292, 178],
  ],
};

const ROOMS: { name: string; x0: number; y0: number; x1: number; y1: number; label: number }[] = [
  { name: ROLE_ROOM.OPERATOR, x0: 8, y0: 24, x1: 160, y1: 88, label: 12 },
  { name: ROLE_ROOM.SAFETY_OFFICER, x0: 272, y0: 24, x1: 424, y1: 88, label: 276 },
  { name: ROLE_ROOM.ENGINEER, x0: 8, y0: 96, x1: 160, y1: 160, label: 12 },
  { name: ROLE_ROOM.HACKER, x0: 272, y0: 96, x1: 424, y1: 160, label: 276 },
];

const FLOORS = [FAC.Y1, FAC.Y2, FAC.Y3];
const PEDESTAL_X: Record<Role, number> = { ENGINEER: 124, OPERATOR: 150, SAFETY_OFFICER: 282, HACKER: 308 };
const CORE_CX = (FAC.CORE_X0 + FAC.CORE_X1) / 2;

function paintFacility(): HTMLCanvasElement {
  const F = FAC;
  const cv = makeCanvas(F.W, F.H);
  const c = ctx2d(cv);
  const rnd = prng(7);
  R(c, 0, 0, F.W, F.H, PAL.void);
  for (let i = 0; i < 300; i++) {
    R(c, Math.floor(rnd() * F.W), F.Y2 + 8 + Math.floor(rnd() * (F.H - F.Y2 - 8)), rnd() < 0.3 ? 2 : 1, 1, rnd() < 0.5 ? PAL.ink1 : PAL.ink2);
  }

  for (const r of ROOMS) wallPanel(c, r.x0, r.y0, r.x1, r.y1);
  wallPanel(c, F.CHAMBER_X0, F.Y2 + 8, F.CHAMBER_X1, F.Y3);

  // Shaft: dark void with girders.
  R(c, F.LWALL + 8, F.ROOF, F.RWALL - F.LWALL - 8, F.Y2 - F.ROOF, PAL.ink0);
  for (const y of [44, 116]) {
    R(c, F.LWALL + 8, y, F.RWALL - F.LWALL - 8, 2, PAL.ink2);
    R(c, F.LWALL + 8, y, F.RWALL - F.LWALL - 8, 1, PAL.navy);
  }
  for (let i = 0; i < 32; i++) {
    R(c, F.LWALL + 8 + i * 3, 24 + i * 2, 2, 1, PAL.ink2);
    R(c, F.RWALL - 2 - i * 3, 96 + i * 2, 2, 1, PAL.ink2);
  }

  // Room decor -------------------------------------------------------------
  // Control room: status boards (their bars are animated at draw time).
  for (const x of [22, 46, 108]) {
    R(c, x, 36, 20, 14, PAL.steel);
    R(c, x + 1, 37, 18, 12, PAL.ink0);
  }
  // Safety office: lockers, first-aid sign, shelf.
  for (let i = 0; i < 3; i++) {
    const x = 384 + i * 12;
    R(c, x, 54, 11, 34, PAL.navy);
    box(c, x, 54, 11, 34, PAL.steel);
    R(c, x + 3, 58, 5, 1, PAL.ink0);
    R(c, x + 3, 60, 5, 1, PAL.ink0);
    R(c, x + 8, 72, 1, 3, PAL.ice);
  }
  R(c, 288, 38, 11, 11, PAL.azure);
  R(c, 292, 40, 3, 7, PAL.white);
  R(c, 290, 42, 7, 3, PAL.white);
  R(c, 304, 62, 26, 2, PAL.steel);
  for (const x of [306, 314, 322]) {
    R(c, x, 57, 6, 5, PAL.ice);
    R(c, x, 61, 7, 1, PAL.azure);
  }
  // Engineering bay: pipes, valve, tank, workbench.
  R(c, 8, 102, 152, 4, PAL.navy);
  R(c, 8, 102, 152, 1, PAL.steel);
  for (let x = 20; x < 160; x += 28) R(c, x, 101, 3, 6, PAL.steel);
  R(c, 28, 106, 4, 54, PAL.navy);
  R(c, 28, 106, 1, 54, PAL.steel);
  box(c, 26, 128, 8, 8, PAL.azure);
  R(c, 29, 131, 2, 2, PAL.ice);
  R(c, 122, 122, 28, 38, PAL.navy);
  box(c, 122, 122, 28, 38, PAL.steel);
  R(c, 122, 132, 28, 1, PAL.steel);
  R(c, 122, 148, 28, 1, PAL.steel);
  R(c, 134, 138, 4, 4, PAL.ink0);
  R(c, 40, 148, 24, 2, PAL.steel);
  R(c, 42, 150, 2, 10, PAL.navy);
  R(c, 60, 150, 2, 10, PAL.navy);
  R(c, 46, 145, 6, 3, PAL.azure);
  // Server room: racks (LEDs are animated at draw time).
  for (const x of [280, 296, 390, 406]) {
    R(c, x, 114, 13, 46, PAL.ink2);
    box(c, x, 114, 13, 46, PAL.navy);
    for (let y = 118; y < 158; y += 6) R(c, x + 2, y, 9, 1, PAL.ink0);
  }
  R(c, 272, 108, 152, 2, PAL.navy);

  // Reactor vessel ---------------------------------------------------------
  const vw = F.CORE_X1 - F.CORE_X0;
  R(c, F.CORE_X0, F.ROOF, vw, F.Y3 - F.ROOF, PAL.navy);
  R(c, F.CORE_X0, F.ROOF, 3, F.Y3 - F.ROOF, PAL.ink2);
  R(c, F.CORE_X0 + 6, F.ROOF, 2, F.Y3 - F.ROOF, PAL.steel);
  R(c, F.CORE_X1 - 5, F.ROOF, 5, F.Y3 - F.ROOF, PAL.ink2);
  for (const fy of FLOORS) {
    R(c, F.CORE_X0 + 9, fy - 50, 22, 26, PAL.steel);
    R(c, F.CORE_X0 + 11, fy - 48, 18, 22, PAL.ink0);
    for (const dx of [8, 31]) for (const dy of [-52, -24]) R(c, F.CORE_X0 + dx, fy + dy, 1, 1, PAL.ice);
  }
  // Gauge tubes beside the vessel, one per floor.
  for (const fy of FLOORS) {
    R(c, 188, fy - 54, 6, 48, PAL.steel);
    R(c, 189, fy - 53, 4, 46, PAL.ink0);
  }

  // Lift tube --------------------------------------------------------------
  c.globalAlpha = 0.35;
  R(c, F.LIFT_X0, F.ROOF, F.LIFT_X1 - F.LIFT_X0, F.Y3 - F.ROOF, PAL.navy);
  c.globalAlpha = 1;
  R(c, F.LIFT_X0 - 1, F.ROOF, 1, F.Y3 - F.ROOF, PAL.steel);
  R(c, F.LIFT_X1, F.ROOF, 1, F.Y3 - F.ROOF, PAL.steel);
  R(c, F.LIFT_X0 + 3, F.ROOF, 1, F.Y3 - F.ROOF, PAL.ink2);

  // Structure --------------------------------------------------------------
  R(c, 0, 0, F.W, F.ROOF, PAL.ink2);
  R(c, 0, F.ROOF - 1, F.W, 1, PAL.navy);
  R(c, 0, 9, F.W, 3, PAL.navy);
  R(c, 0, 9, F.W, 1, PAL.steel);
  for (let x = 14; x < F.W; x += 40) R(c, x, 8, 3, 5, PAL.steel);
  R(c, 0, 0, F.WALL, F.H, PAL.ink2);
  R(c, F.W - F.WALL, 0, F.WALL, F.H, PAL.ink2);
  slab(c, 0, F.Y1, F.W);
  slab(c, 0, F.Y2, F.W);
  slab(c, 0, F.Y3, F.W, F.H - F.Y3);
  // Vessel collars over the slabs.
  for (const y of [F.Y1, F.Y2]) {
    R(c, F.CORE_X0 - 2, y - 3, vw + 4, 14, PAL.steel);
    R(c, F.CORE_X0 - 2, y - 3, vw + 4, 1, PAL.ice);
    R(c, F.CORE_X0 - 2, y + 10, vw + 4, 1, PAL.ink0);
    for (let x = F.CORE_X0 + 2; x < F.CORE_X1; x += 6) R(c, x, y + 3, 2, 2, PAL.navy);
  }
  // Holes in the upper slab for the ladder and the lift.
  R(c, F.LADDER_X - 6, F.Y1, 13, F.SLAB, PAL.ink0);
  R(c, F.LIFT_X0, F.Y1, F.LIFT_X1 - F.LIFT_X0, F.SLAB, PAL.ink0);
  // Ladder.
  R(c, F.LADDER_X - 5, F.Y1 - 6, 1, F.Y3 - F.Y1 + 6, PAL.azure);
  R(c, F.LADDER_X + 5, F.Y1 - 6, 1, F.Y3 - F.Y1 + 6, PAL.azure);
  for (let y = F.Y1 - 2; y < F.Y3; y += 4) R(c, F.LADDER_X - 4, y, 9, 1, PAL.blue);

  // Inner walls with doorways.
  for (const x of [F.LWALL, F.RWALL]) {
    for (const [ceil, floor] of [
      [F.ROOF, F.Y1],
      [F.Y1 + F.SLAB, F.Y2],
    ] as const) {
      R(c, x, ceil, F.WALL, floor - F.DOOR_H - ceil, PAL.ink2);
      R(c, x, ceil, 1, floor - F.DOOR_H - ceil, PAL.navy);
      R(c, x - 1, floor - F.DOOR_H - 1, F.WALL + 2, 2, PAL.steel);
      R(c, x, floor - F.DOOR_H + 1, 1, F.DOOR_H - 1, PAL.navy);
      R(c, x + F.WALL - 1, floor - F.DOOR_H + 1, 1, F.DOOR_H - 1, PAL.navy);
    }
  }
  // Chamber side walls and key pedestals.
  R(c, F.CHAMBER_X0 - 2, F.Y2 + 8, 2, F.Y3 - F.Y2 - 8, PAL.steel);
  R(c, F.CHAMBER_X1, F.Y2 + 8, 2, F.Y3 - F.Y2 - 8, PAL.steel);
  for (const role of Object.keys(PEDESTAL_X) as Role[]) {
    const x = PEDESTAL_X[role];
    R(c, x - 5, F.Y3 - 14, 10, 14, PAL.navy);
    box(c, x - 5, F.Y3 - 14, 10, 14, PAL.steel);
    R(c, x - 1, F.Y3 - 10, 2, 4, PAL.ink0);
  }
  // Lever housing in front of the vessel base.
  R(c, CORE_CX - 9, F.Y3 - 20, 18, 20, PAL.steel);
  box(c, CORE_CX - 9, F.Y3 - 20, 18, 20, PAL.ice);
  R(c, CORE_CX - 1, F.Y3 - 16, 2, 12, PAL.ink0);

  for (const r of ROOMS) drawText(c, r.name, r.label, r.y0 + 4, PAL.blue, { tiny: true });
  drawText(c, 'SCRAM CHAMBER', F.CHAMBER_X0 + 6, F.Y2 + 12, PAL.blue, { tiny: true });
  for (const [x, y] of MONITORS.facility) monitorFrame(c, x, y);
  return cv;
}

function paintLobby(): HTMLCanvasElement {
  const L = LOBBY;
  const cv = makeCanvas(L.W, L.H);
  const c = ctx2d(cv);
  R(c, 0, 0, L.W, L.H, PAL.void);
  wallPanel(c, 8, L.ROOF, L.W - 8, L.FLOOR);
  R(c, 0, 0, L.W, L.ROOF, PAL.ink2);
  R(c, 0, L.ROOF - 1, L.W, 1, PAL.navy);
  R(c, 0, 9, L.W, 3, PAL.navy);
  R(c, 0, 9, L.W, 1, PAL.steel);
  R(c, 0, 0, 8, L.H, PAL.ink2);
  R(c, L.W - 8, 0, 8, L.H, PAL.ink2);
  slab(c, 0, L.FLOOR, L.W, L.H - L.FLOOR);

  // Wall clock housing.
  R(c, L.CLOCK_X - 47, 30, 94, 30, PAL.steel);
  R(c, L.CLOCK_X - 46, 31, 92, 28, PAL.ink0);
  R(c, L.CLOCK_X - 20, 60, 2, 4, PAL.navy);
  R(c, L.CLOCK_X + 18, 60, 2, 4, PAL.navy);

  // Wardrobe with mirror.
  R(c, L.WARDROBE_X - 10, L.FLOOR - 34, 20, 34, PAL.navy);
  box(c, L.WARDROBE_X - 10, L.FLOOR - 34, 20, 34, PAL.steel);
  R(c, L.WARDROBE_X - 7, L.FLOOR - 31, 14, 20, PAL.blue);
  R(c, L.WARDROBE_X - 5, L.FLOOR - 29, 2, 8, PAL.ice);
  R(c, L.WARDROBE_X - 2, L.FLOOR - 27, 1, 4, PAL.ice);
  drawText(c, 'OUTFIT', L.WARDROBE_X, L.FLOOR - 42, PAL.azure, { tiny: true, align: 'center' });

  // Role doors.
  for (const role of Object.keys(L.DOOR_X) as Role[]) {
    const x = L.DOOR_X[role];
    R(c, x - 11, L.FLOOR - 34, 22, 34, PAL.steel);
    R(c, x - 9, L.FLOOR - 32, 18, 32, PAL.ink0);
    R(c, x - 16, L.FLOOR - 46, 32, 9, PAL.navy);
    box(c, x - 16, L.FLOOR - 46, 32, 9, PAL.steel);
  }

  // Ready pad.
  R(c, L.PAD_X0, L.FLOOR, L.PAD_X1 - L.PAD_X0, 3, PAL.ink0);
  box(c, L.PAD_X0, L.FLOOR, L.PAD_X1 - L.PAD_X0, 3, PAL.steel);
  drawText(c, 'READY', (L.PAD_X0 + L.PAD_X1) / 2, L.FLOOR - 50, PAL.azure, { tiny: true, align: 'center' });
  R(c, (L.PAD_X0 + L.PAD_X1) / 2 - 1, L.FLOOR - 42, 2, 8, PAL.navy);
  for (let i = 0; i < 3; i++) R(c, (L.PAD_X0 + L.PAD_X1) / 2 - 3 + i, L.FLOOR - 34 + i, 7 - i * 2, 1, PAL.navy);

  drawText(c, 'ASSEMBLY HALL', 12, L.ROOF + 4, PAL.blue, { tiny: true });
  for (const [x, y] of MONITORS.lobby) monitorFrame(c, x, y);
  return cv;
}

export class Renderer {
  private bg: Record<SceneName, HTMLCanvasElement | null> = { lobby: null, facility: null };

  draw(c: C2D, f: Frame): void {
    const bg = (this.bg[f.scene] ??= f.scene === 'lobby' ? paintLobby() : paintFacility());
    const cx = Math.round(f.camX) + f.fx.offX;
    const cy = Math.round(f.camY) + f.fx.offY;
    R(c, 0, 0, VIEW_W, VIEW_H, PAL.void);
    c.save();
    c.translate(-cx, -cy);
    c.drawImage(bg, 0, 0);
    if (f.scene === 'lobby') this.lobby(c, f);
    else this.facility(c, f);
    this.monitors(c, f);
    if (f.world && f.scene === 'facility') this.worldUnder(c, f.world, f.t);
    this.actors(c, f);
    if (f.world?.cell && f.scene === 'facility') this.cell(c, f.world.cell);
    for (const p of f.fx.particles) {
      c.globalAlpha = Math.max(0, 1 - p.life / p.max);
      R(c, Math.round(p.x), Math.round(p.y), p.size, p.size, p.color);
    }
    c.globalAlpha = 1;
    if (f.prompt) this.prompt(c, f.prompt, cx);
    c.restore();
    this.overlays(c, f);
  }

  // ---------------------------------------------------------------- lobby

  private lobby(c: C2D, f: Frame): void {
    const L = LOBBY;
    const pulse = 0.5 + 0.5 * Math.sin(f.t * 4);
    for (const d of f.doors) {
      const x = L.DOOR_X[d.role];
      const taken = d.owner !== null;
      // Door leaf: lit when claimed.
      R(c, x - 9, L.FLOOR - 32, 18, 32, taken ? PAL.navy : PAL.ink0);
      R(c, x - 1, L.FLOOR - 32, 1, 32, taken ? PAL.steel : PAL.ink2);
      R(c, x - 6, L.FLOOR - 27, 4, 5, taken ? PAL.cyan : PAL.ink2);
      R(c, x + 3, L.FLOOR - 27, 4, 5, taken ? PAL.cyan : PAL.ink2);
      R(c, x + 5, L.FLOOR - 16, 2, 2, taken ? PAL.ice : PAL.steel);
      drawText(c, ROLE_LABEL[d.role], x, L.FLOOR - 44, taken ? PAL.ice : PAL.azure, { tiny: true, align: 'center' });
      if (d.mine) glow(c, x - 11, L.FLOOR - 34, 22, 34, pulse);
      else if (!taken) glow(c, x - 11, L.FLOOR - 34, 22, 34, 0.15 + 0.2 * pulse);
      if (d.owner) drawText(c, d.owner.slice(0, 9), x, L.FLOOR - 54, d.mine ? PAL.white : PAL.cyan, { tiny: true, align: 'center', shadow: PAL.ink0 });
    }
    glow(c, L.WARDROBE_X - 10, L.FLOOR - 34, 20, 34, 0.15 + 0.2 * pulse);

    // Ready pad.
    const padW = L.PAD_X1 - L.PAD_X0;
    if (f.lobby.padLit) {
      R(c, L.PAD_X0 + 1, L.FLOOR + 1, padW - 2, 1, f.lobby.allReady && pulse > 0.5 ? PAL.white : PAL.cyan);
      c.globalAlpha = 0.12 + 0.08 * pulse;
      R(c, L.PAD_X0 + 2, L.FLOOR - 18, padW - 4, 18, PAL.cyan);
      c.globalAlpha = 1;
    } else {
      for (let x = L.PAD_X0 + 3; x < L.PAD_X1 - 3; x += 6) R(c, x, L.FLOOR + 1, 3, 1, pulse > 0.5 ? PAL.azure : PAL.blue);
    }
    glow(c, L.PAD_X0, L.FLOOR, padW, 3, f.lobby.padLit ? 0.9 : 0.25 + 0.3 * pulse);

    // Wall clock.
    if (f.lobby.big) {
      c.save();
      c.translate(L.CLOCK_X, 35);
      c.scale(2, 2);
      drawText(c, f.lobby.big, 0, 0, PAL.white, { align: 'center' });
      c.restore();
      drawText(c, f.lobby.line2, L.CLOCK_X, 52, PAL.cyan, { tiny: true, align: 'center' });
    } else {
      drawText(c, f.lobby.line1, L.CLOCK_X, 37, PAL.ice, { tiny: true, align: 'center' });
      drawText(c, f.lobby.line2, L.CLOCK_X, 47, PAL.cyan, { tiny: true, align: 'center' });
    }
  }

  // ---------------------------------------------------------------- facility

  private facility(c: C2D, f: Frame): void {
    const F = FAC;
    const t = f.t;
    const inst = f.instability;
    const color = gaugeColor(inst);
    const rate = 1.4 + (inst / 100) * 9;
    const pulse = 0.5 + 0.5 * Math.sin(t * rate);

    // Core glow behind each viewport, and the gauge tubes.
    for (const fy of FLOORS) {
      const x = F.CORE_X0 + 11;
      const y = fy - 48;
      R(c, x, y, 18, 22, PAL.ink0);
      c.globalAlpha = 0.35 + 0.45 * pulse;
      R(c, x, y, 18, 22, color);
      c.globalAlpha = 0.5 + 0.5 * pulse;
      R(c, x + 6, y + 3, 6, 16, PAL.white);
      c.globalAlpha = 1;
      // Control rods: fully in once the SCRAM succeeded.
      const rods = f.scram.turned.length >= 4 ? 20 : 4 + Math.round((1 - inst / 100) * 6);
      for (const dx of [2, 8, 14]) R(c, x + dx, y, 2, rods, PAL.ink2);
      c.globalAlpha = 0.07 + 0.1 * pulse * (0.4 + inst / 100);
      R(c, x - 6, y - 5, 30, 32, color);
      c.globalAlpha = 1;

      const fill = Math.round((46 * Math.min(100, Math.max(0, inst))) / 100);
      R(c, 189, fy - 53, 4, 46, PAL.ink0);
      R(c, 189, fy - 7 - fill, 4, fill, color);
      if (inst >= 80 && pulse > 0.5) R(c, 189, fy - 7 - fill, 4, 1, PAL.white);
      for (let k = 1; k < 4; k++) R(c, 188, fy - 7 - Math.round(46 * k * 0.25), 2, 1, PAL.ice);
      drawText(c, `${Math.round(inst)}%`, 191, fy - 61, color, { tiny: true, align: 'center', shadow: PAL.ink0 });
    }

    // Lift: travelling light bands.
    for (let i = 0; i < 6; i++) {
      const y = F.ROOF + ((i * 34 + t * 22) % (F.Y3 - F.ROOF));
      c.globalAlpha = 0.25;
      R(c, F.LIFT_X0, Math.round(y), F.LIFT_X1 - F.LIFT_X0, 1, PAL.cyan);
    }
    c.globalAlpha = 1;
    for (const fy of f.scram.open ? FLOORS : [F.Y1, F.Y2]) {
      R(c, F.LIFT_X0 + 1, fy - 1, F.LIFT_X1 - F.LIFT_X0 - 2, 1, PAL.cyan);
      drawText(c, 'LIFT', (F.LIFT_X0 + F.LIFT_X1) / 2, fy - 40, PAL.azure, { tiny: true, align: 'center' });
    }

    // Hatch to the SCRAM chamber.
    if (f.scram.open) {
      R(c, F.LADDER_X - 6, F.Y2, 13, F.SLAB, PAL.ink0);
      R(c, F.LADDER_X - 5, F.Y2, 1, F.SLAB, PAL.azure);
      R(c, F.LADDER_X + 5, F.Y2, 1, F.SLAB, PAL.azure);
      for (let y = F.Y2 + 2; y < F.Y2 + F.SLAB; y += 4) R(c, F.LADDER_X - 4, y, 9, 1, PAL.blue);
      R(c, F.LIFT_X0, F.Y2, F.LIFT_X1 - F.LIFT_X0, F.SLAB, PAL.ink0);
    } else {
      for (const [x, w] of [
        [F.LADDER_X - 7, 15],
        [F.LIFT_X0 - 1, F.LIFT_X1 - F.LIFT_X0 + 2],
      ] as const) {
        R(c, x, F.Y2, w, 3, PAL.steel);
        for (let i = 1; i < w - 2; i += 4) R(c, x + i, F.Y2 + 1, 2, 1, PAL.amber);
      }
    }

    // Animated room details.
    for (const [i, x] of [22, 46, 108].entries()) {
      for (let b = 0; b < 5; b++) {
        const h = 2 + Math.round(4 + 4 * Math.sin(t * (1.1 + b * 0.37) + i * 2 + b));
        R(c, x + 3 + b * 3, 48 - h, 2, h, b === 2 ? PAL.cyan : PAL.azure);
      }
    }
    for (const [i, x] of [280, 296, 390, 406].entries()) {
      for (let k = 0; k < 7; k++) {
        const on = Math.sin(t * (2 + ((i * 7 + k * 3) % 5)) + i + k * 1.7) > 0.2;
        R(c, x + 3, 116 + k * 6, 1, 1, on ? PAL.cyan : PAL.blue);
        R(c, x + 8, 116 + k * 6, 1, 1, !on && k % 2 ? PAL.ice : PAL.blue);
      }
    }

    // Ceiling beacons.
    for (const r of ROOMS) {
      const bx = (r.x0 + r.x1) / 2 + 30;
      const on = f.beacon !== 'off' && Math.sin(t * (f.beacon === 'alarm' ? 12 : 7)) > 0;
      const col = f.beacon === 'alarm' ? PAL.red : PAL.amber;
      R(c, bx - 3, r.y0, 6, 2, PAL.steel);
      R(c, bx - 2, r.y0 + 2, 4, 3, on ? col : PAL.blue);
      if (on) {
        c.globalAlpha = 0.07;
        for (let k = 0; k < 5; k++) R(c, bx - 6 - k * 5, r.y0 + 5 + k * 11, 12 + k * 10, 11, col);
        c.globalAlpha = 1;
      }
    }

    for (const m of f.consoles) this.console(c, m, t);
    this.chamber(c, f);
  }

  private console(c: C2D, m: ConsoleMark, t: number): void {
    const x = FAC.CONSOLE_X[m.role];
    const y = FAC.CONSOLE_Y[m.role];
    const pulse = 0.5 + 0.5 * Math.sin(t * 4);
    // Desk.
    R(c, x - 13, y - 10, 26, 10, PAL.navy);
    R(c, x - 14, y - 12, 28, 2, PAL.steel);
    R(c, x - 14, y - 12, 28, 1, PAL.ice);
    R(c, x - 11, y - 7, 22, 1, PAL.ink2);
    for (let i = 0; i < 4; i++) R(c, x - 9 + i * 6, y - 5, 2, 1, Math.sin(t * 3 + i * 2 + x) > 0 ? PAL.cyan : PAL.blue);
    // Screen.
    R(c, x - 1, y - 14, 2, 2, PAL.steel);
    R(c, x - 9, y - 28, 18, 14, PAL.steel);
    R(c, x - 8, y - 27, 16, 12, PAL.ink0);
    if (m.state === 'locked') {
      c.drawImage(iconSprite('lock'), x - 6, y - 27);
      if (pulse > 0.5) box(c, x - 9, y - 28, 18, 14, PAL.red);
    } else {
      const ink = m.state === 'taken' ? PAL.blue : PAL.cyan;
      for (let i = 0; i < 4; i++) {
        const w = 4 + Math.round(4 + 4 * Math.sin(t * 1.3 + i * 1.9 + x));
        R(c, x - 6, y - 25 + i * 3, w, 1, i === Math.floor(t * 2) % 4 ? PAL.white : ink);
      }
    }
    const label = m.state === 'aux' || m.state === 'aux-open' ? `AUX ${ROLE_LABEL[m.role]}` : ROLE_LABEL[m.role];
    const col = m.state === 'mine' || m.state === 'aux-open' ? PAL.white : m.state === 'locked' ? PAL.red : m.state === 'aux' ? PAL.cyan : PAL.azure;
    drawText(c, label, x, y - 36, col, { tiny: true, align: 'center', shadow: PAL.ink0 });
    if (m.state === 'mine' || m.state === 'aux-open') glow(c, x - 9, y - 28, 18, 14, pulse);
    else if (m.state === 'aux') glow(c, x - 9, y - 28, 18, 14, 0.2 + 0.25 * pulse);
    if (m.cooldown > 0 && (m.state === 'aux' || m.state === 'mine')) ring(c, x + 18, y - 22, 5, m.cooldown);
  }

  private chamber(c: C2D, f: Frame): void {
    const F = FAC;
    const pulse = 0.5 + 0.5 * Math.sin(f.t * 5);
    for (const role of Object.keys(PEDESTAL_X) as Role[]) {
      const x = PEDESTAL_X[role];
      const need = f.scram.required.includes(role);
      const inserted = f.scram.inserted.includes(role);
      const turned = f.scram.turned.includes(role);
      const lamp = !need ? PAL.ink2 : turned ? PAL.white : inserted ? PAL.cyan : f.scram.open && pulse > 0.5 ? PAL.azure : PAL.blue;
      R(c, x - 2, F.Y3 - 18, 4, 3, lamp);
      if (inserted) {
        const key = iconSprite('key');
        c.save();
        c.translate(x, F.Y3 - 8);
        if (turned) c.rotate(Math.PI / 2);
        c.drawImage(key, -6, -4);
        c.restore();
      }
      drawText(c, ROLE_LABEL[role].slice(0, 3), x, F.Y3 - 26, need ? PAL.ice : PAL.blue, { tiny: true, align: 'center' });
    }
    // Lever: down once every key is turned.
    const down = f.scram.required.length > 0 && f.scram.required.every((r) => f.scram.turned.includes(r));
    R(c, CORE_CX - 1, down ? F.Y3 - 8 : F.Y3 - 18, 2, 6, PAL.white);
    R(c, CORE_CX - 3, down ? F.Y3 - 4 : F.Y3 - 20, 6, 3, f.scram.open ? PAL.cyan : PAL.blue);
    if (f.scram.open) glow(c, CORE_CX - 9, F.Y3 - 20, 18, 20, 0.3 + 0.5 * pulse);
    if (f.scram.windowFrac !== null) {
      const w = Math.round(60 * f.scram.windowFrac);
      R(c, CORE_CX - 31, F.Y3 - 32, 62, 5, PAL.ink0);
      box(c, CORE_CX - 31, F.Y3 - 32, 62, 5, PAL.white);
      R(c, CORE_CX - 30, F.Y3 - 31, w, 3, f.scram.windowFrac < 0.35 ? PAL.red : PAL.cyan);
    }
  }

  // ---------------------------------------------------------------- shared layers

  private monitors(c: C2D, f: Frame): void {
    const open = f.murphy.talking && Math.floor(f.t * 9) % 2 === 0;
    const face = skullSprite(f.murphy.state, open);
    for (const [x, y] of MONITORS[f.scene]) {
      R(c, x + 1, y + 1, 16, 12, f.murphy.state === 'angry' ? PAL.redDark : PAL.ink0);
      const jitter = f.murphy.state === 'glitch' && Math.sin(f.t * 40) > 0.3 ? 1 : 0;
      c.drawImage(face, x + 3 + jitter, y + 1);
      if (f.murphy.talking) {
        c.globalAlpha = 0.18;
        R(c, x - 2, y - 2, 22, 18, f.murphy.state === 'angry' ? PAL.red : PAL.cyan);
        c.globalAlpha = 1;
      }
    }
  }

  private actors(c: C2D, f: Frame): void {
    const F = FAC;
    // Others first so the local player is always on top.
    const order = [...f.actors].sort((a, b) => Number(a.me) - Number(b.me));
    for (const a of order) {
      const inLift = f.scene === 'facility' && a.x >= F.LIFT_X0 && a.x <= F.LIFT_X1;
      if (inLift) {
        R(c, F.LIFT_X0 + 1, Math.round(a.y), F.LIFT_X1 - F.LIFT_X0 - 2, 2, PAL.ice);
        R(c, F.LIFT_X0 + 3, Math.round(a.y) + 2, F.LIFT_X1 - F.LIFT_X0 - 6, 1, PAL.cyan);
      }
      if (!a.online) c.globalAlpha = 0.4;
      if (a.me) {
        c.globalAlpha = 0.1;
        R(c, Math.round(a.x) - 8, Math.round(a.y) - 19, 16, 21, PAL.white);
        c.globalAlpha = 1;
      }
      drawCharacter(c, a.x, a.y, a, a.anim, a.animT, a.facing);
      c.globalAlpha = 1;
      const tagY = Math.round(a.y) - 26;
      const name = a.name.slice(0, 12);
      const w = textWidth(name, true);
      c.globalAlpha = 0.7;
      R(c, Math.round(a.x) - Math.floor(w / 2) - 2, tagY - 1, w + 4, 7, PAL.ink0);
      c.globalAlpha = 1;
      drawText(c, name, a.x, tagY, a.me ? PAL.white : a.online ? PAL.ice : PAL.azure, { tiny: true, align: 'center' });
      if (a.ready) {
        const tx = Math.round(a.x) + Math.floor(w / 2) + 4;
        R(c, tx, tagY + 2, 1, 2, PAL.cyan);
        R(c, tx + 1, tagY + 3, 1, 2, PAL.cyan);
        R(c, tx + 2, tagY + 1, 1, 3, PAL.cyan);
        R(c, tx + 3, tagY, 1, 2, PAL.cyan);
      }
    }
  }

  private prompt(c: C2D, p: { x: number; y: number; text: string }, camX: number): void {
    const w = textWidth(p.text, true) + 7;
    const x = Math.min(camX + VIEW_W - w - 2, Math.max(camX + 2, Math.round(p.x - w / 2)));
    const y = Math.round(p.y) + 4;
    c.globalAlpha = 0.9;
    R(c, x, y, w, 9, PAL.ink0);
    c.globalAlpha = 1;
    box(c, x, y, w, 9, PAL.white);
    drawText(c, p.text, x + 4, y + 2, PAL.white, { tiny: true });
  }

  // ---------------------------------------------------------------- MURPHY's world sabotages

  /** On the floor, under the actors: the fire, the hold zone with its ring, the plates. A few rects per frame. */
  private worldUnder(c: C2D, w: WorldFrame, t: number): void {
    const pulse = 0.5 + 0.5 * Math.sin(t * 5);
    if (w.fire) {
      const top = w.fire.y === FAC.Y1 ? FAC.ROOF : FAC.Y1 + FAC.SLAB;
      const h = w.fire.y - top;
      if (w.fire.burning) {
        c.globalAlpha = 0.16 + 0.08 * pulse;
        R(c, 0, top, FAC.W, h, PAL.red);
        c.globalAlpha = 0.85;
        for (let x = 0; x < FAC.W; x += 6) {
          const fh = 4 + Math.round(5 * (0.5 + 0.5 * Math.sin(x * 0.7 + t * 9)));
          R(c, x, w.fire.y - fh, 4, fh, (x / 6) % 2 ? PAL.amber : PAL.red);
          R(c, x + 1, w.fire.y - Math.round(fh / 2), 2, Math.round(fh / 2), PAL.white);
        }
      } else if (pulse > 0.5) {
        c.globalAlpha = 0.1;
        R(c, 0, top, FAC.W, h, PAL.amber);
        c.globalAlpha = 1;
        for (let x = 0; x < FAC.W; x += 8) R(c, x, w.fire.y - 1, 4, 1, PAL.amber);
      }
      c.globalAlpha = 1;
    }
    if (w.zone) {
      const z = w.zone;
      const color = z.kind === 'huddle' ? PAL.cyan : PAL.amber;
      const wd = z.x1 - z.x0;
      c.globalAlpha = 0.1 + 0.12 * pulse;
      R(c, z.x0, z.y - 24, wd, 24, color);
      c.globalAlpha = 1;
      R(c, z.x0, z.y, wd, 1, z.mine ? PAL.white : color);
      glow(c, z.x0, z.y - 24, wd, 25, 0.3 + 0.4 * pulse);
      // The hold ring: 24 dots, lit as far as the shared progress has come.
      const cx = (z.x0 + z.x1) / 2;
      const cy = z.y - 40;
      const lit = Math.round(z.frac * 24);
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2 - Math.PI / 2;
        R(c, Math.round(cx + Math.cos(a) * 8), Math.round(cy + Math.sin(a) * 8), 1, 1, i < lit ? PAL.white : PAL.steel);
      }
      drawText(c, `${z.holding}/${z.need}`, cx, cy - 2, z.holding >= z.need ? PAL.white : color, { tiny: true, align: 'center', shadow: PAL.ink0 });
    }
    for (const p of w.plates) {
      const color = p.state === 'done' ? PAL.white : p.state === 'next' ? (pulse > 0.5 ? PAL.amber : PAL.white) : PAL.azure;
      R(c, p.x - 6, p.y - 1, 12, 2, color);
      if (p.state !== 'wait') glow(c, p.x - 7, p.y - 3, 14, 4, p.state === 'next' ? 0.4 + 0.5 * pulse : 0.6);
      drawText(c, ROLE_LABEL[p.role].slice(0, 3), p.x, p.y - 10, color, { tiny: true, align: 'center', shadow: PAL.ink0 });
    }
  }

  /** The cell bars, in front of the prisoner. */
  private cell(c: C2D, cell: { x: number; y: number; name: string }): void {
    R(c, cell.x - 9, cell.y - 28, 19, 2, PAL.steel);
    for (let x = cell.x - 9; x <= cell.x + 9; x += 3) R(c, x, cell.y - 26, 1, 26, PAL.ice);
    drawText(c, 'DETAINED', cell.x, cell.y - 36, PAL.amber, { tiny: true, align: 'center', shadow: PAL.ink0 });
  }

  /** What to do and how long is left, across the top of the screen. */
  private worldBanner(c: C2D, b: NonNullable<WorldFrame['banner']>, t: number): void {
    const y = 32;
    c.globalAlpha = 0.8;
    R(c, 0, y, VIEW_W, 19, PAL.ink0);
    c.globalAlpha = 1;
    const hot = b.urgent && Math.sin(t * 12) > 0;
    R(c, 0, y, VIEW_W, 1, b.urgent ? PAL.red : PAL.amber);
    R(c, 0, y + 18, VIEW_W, 1, b.urgent ? PAL.red : PAL.amber);
    drawText(c, `${b.title}  ${b.secs}S`, VIEW_W / 2, y + 3, hot ? PAL.white : b.urgent ? PAL.red : PAL.amber, { tiny: true, align: 'center' });
    drawText(c, b.line, VIEW_W / 2, y + 11, PAL.ice, { tiny: true, align: 'center' });
  }

  private overlays(c: C2D, f: Frame): void {
    const fx = f.fx;
    if (fx.dark > 0.01) {
      c.globalAlpha = fx.dark;
      R(c, 0, 0, VIEW_W, VIEW_H, PAL.void);
    }
    if (fx.red > 0.01) {
      c.globalAlpha = fx.red;
      R(c, 0, 0, VIEW_W, VIEW_H, PAL.red);
    }
    if (fx.nearMeltdown && !fx.cine) {
      const a = 0.1 + 0.08 * Math.sin(f.t * 5);
      for (let i = 0; i < 4; i++) {
        c.globalAlpha = a * (1 - i / 4);
        const d = i * 5;
        R(c, d, d, VIEW_W - d * 2, 5, PAL.red);
        R(c, d, VIEW_H - d - 5, VIEW_W - d * 2, 5, PAL.red);
        R(c, d, d + 5, 5, VIEW_H - d * 2 - 10, PAL.red);
        R(c, VIEW_W - d - 5, d + 5, 5, VIEW_H - d * 2 - 10, PAL.red);
      }
    }
    c.globalAlpha = 1;
    if (fx.alarmT > 0 && !fx.cine) {
      const on = Math.sin(f.t * 16) > -0.3;
      R(c, 0, 70, VIEW_W, 30, PAL.redDark);
      R(c, 0, 70, VIEW_W, 1, PAL.red);
      R(c, 0, 99, VIEW_W, 1, PAL.red);
      c.save();
      c.translate(VIEW_W / 2, 74);
      c.scale(2, 2);
      drawText(c, 'ALARM', 0, 0, on ? PAL.white : PAL.red, { align: 'center' });
      c.restore();
      drawText(c, fx.alarmLabel, VIEW_W / 2, 91, PAL.white, { tiny: true, align: 'center' });
    }
    if (f.world?.banner && !fx.cine && f.scene === 'facility') this.worldBanner(c, f.world.banner, f.t);
    if (fx.cine) this.cinematic(c, f);
    if (fx.flash > 0.01) {
      c.globalAlpha = Math.min(1, fx.flash);
      R(c, 0, 0, VIEW_W, VIEW_H, PAL.white);
      c.globalAlpha = 1;
    }
  }

  private cinematic(c: C2D, f: Frame): void {
    const { kind, t } = f.fx.cine!;
    const big = (text: string, y: number, color: string, scale = 3): void => {
      c.save();
      c.translate(VIEW_W / 2, y);
      c.scale(scale, scale);
      drawText(c, text, 0, 0, color, { align: 'center', shadow: PAL.ink0 });
      c.restore();
    };
    if (kind === 'meltdown') {
      // The core breaches: an expanding blast, then everything burns out to black.
      const sx = CORE_CX - f.camX;
      const sy = FAC.Y2 - 40 - f.camY;
      const radius = Math.min(400, t * 150);
      for (let i = 0; i < 4; i++) {
        c.globalAlpha = Math.max(0, 0.5 - i * 0.1) * Math.max(0, 1 - t / 4.5);
        c.fillStyle = i === 0 ? PAL.white : i === 1 ? PAL.amber : PAL.red;
        const r = Math.max(0, radius - i * 14);
        c.fillRect(Math.round(sx - r), Math.round(sy - r * 0.7), Math.round(r * 2), Math.round(r * 1.4));
      }
      c.globalAlpha = Math.min(0.92, Math.max(0, (t - 1.2) / 2.5));
      R(c, 0, 0, VIEW_W, VIEW_H, PAL.void);
      c.globalAlpha = Math.min(0.35, Math.max(0, (t - 1.2) / 3)) * (0.7 + 0.3 * Math.sin(f.t * 9));
      R(c, 0, 0, VIEW_W, VIEW_H, PAL.red);
      c.globalAlpha = 1;
      if (t > 1.6) {
        big('MELTDOWN', 62, Math.sin(f.t * 10) > 0 ? PAL.red : PAL.white);
        drawText(c, 'THE CORE HAS BREACHED', VIEW_W / 2, 96, PAL.white, { tiny: true, align: 'center' });
      }
    } else if (kind === 'victory') {
      c.globalAlpha = Math.min(0.55, t / 3);
      R(c, 0, 0, VIEW_W, VIEW_H, PAL.ink1);
      c.globalAlpha = 1;
      if (t > 0.5) {
        big('SCRAM', 50, PAL.white, 4);
        drawText(c, 'REACTOR SHUT DOWN SAFELY', VIEW_W / 2, 92, PAL.cyan, { align: 'center', shadow: PAL.ink0 });
      }
    } else {
      c.globalAlpha = Math.min(0.85, t / 1.5);
      R(c, 0, 0, VIEW_W, VIEW_H, PAL.void);
      c.globalAlpha = 1;
      for (let i = 0; i < 40; i++) R(c, (i * 97 + Math.floor(f.t * 60) * 31) % VIEW_W, (i * 53 + Math.floor(f.t * 30) * 17) % VIEW_H, 6, 1, PAL.steel);
      if (t > 0.6) {
        big('ABORTED', 62, PAL.ice);
        drawText(c, 'SESSION ENDED BY THE OPERATORS', VIEW_W / 2, 96, PAL.white, { tiny: true, align: 'center' });
      }
    }
  }
}

/** Pixel cooldown ring: `frac` of the circle still to wait. */
function ring(c: C2D, cx: number, cy: number, r: number, frac: number): void {
  const steps = 28;
  for (let i = 0; i < steps; i++) {
    const a = -Math.PI / 2 + (i / steps) * Math.PI * 2;
    const lit = i / steps < frac;
    R(c, Math.round(cx + Math.cos(a) * r), Math.round(cy + Math.sin(a) * r), 1, 1, lit ? PAL.white : PAL.blue);
  }
}
