// Player physics on a fixed timestep: run, jump, ladders and the lift. Pure functions over plain state.
import type { Anim, Facing } from '../net/sync';
import type { Ladder, Rect, Scene } from './world';

export const HALF_W = 4;
export const BODY_H = 14;
const RUN = 74;
const GRAVITY = 560;
const JUMP = 172;
const MAX_FALL = 260;
const CLIMB = 48;
const LIFT_SPEED = 84;

export interface Player {
  /** Feet centre. */
  x: number;
  y: number;
  vx: number;
  vy: number;
  facing: Facing;
  anim: Anim;
  mode: 'normal' | 'climb' | 'lift';
  onGround: boolean;
  liftTarget: number;
  /** Seconds of animation time; advances while the current animation is "moving". */
  animT: number;
}

export interface Controls {
  left: boolean;
  right: boolean;
  up: boolean;
  down: boolean;
  /** Edge-triggered this step. */
  upPressed: boolean;
  downPressed: boolean;
  jumpPressed: boolean;
}

export const NO_CONTROLS: Controls = { left: false, right: false, up: false, down: false, upPressed: false, downPressed: false, jumpPressed: false };

export function newPlayer(x: number, y: number): Player {
  return { x, y, vx: 0, vy: 0, facing: 'r', anim: 'idle', mode: 'normal', onGround: true, liftTarget: y, animT: 0 };
}

const hits = (x: number, y: number, s: Rect): boolean => x + HALF_W > s.x && x - HALF_W < s.x + s.w && y > s.y && y - BODY_H < s.y + s.h;
const blocked = (x: number, y: number, solids: Rect[]): boolean => solids.some((s) => hits(x, y, s));

const ladderAt = (scene: Scene, x: number): Ladder | undefined => scene.ladders.find((l) => Math.abs(x - l.x) <= 7);

export interface StepEvents {
  jumped: boolean;
  landed: boolean;
}

export function stepPlayer(p: Player, c: Controls, scene: Scene, dt: number): StepEvents {
  const ev: StepEvents = { jumped: false, landed: false };
  const move = (c.right ? 1 : 0) - (c.left ? 1 : 0);
  if (move !== 0) p.facing = move > 0 ? 'r' : 'l';

  if (p.mode === 'lift') {
    const dir = Math.sign(p.liftTarget - p.y);
    p.y += dir * LIFT_SPEED * dt;
    if (dir === 0 || (p.liftTarget - p.y) * dir <= 0) {
      p.y = p.liftTarget;
      p.mode = 'normal';
      p.onGround = true;
    }
    p.vx = p.vy = 0;
    p.anim = 'idle';
    p.animT += dt;
    return ev;
  }

  if (p.mode === 'climb') {
    const l = ladderAt(scene, p.x);
    const dir = (c.down ? 1 : 0) - (c.up ? 1 : 0);
    if (!l) p.mode = 'normal';
    else {
      p.x = l.x;
      p.vx = 0;
      p.y += dir * CLIMB * dt;
      if (dir !== 0) p.animT += dt;
      if (p.y <= l.top) {
        p.y = l.top;
        p.mode = 'normal';
      } else if (p.y >= l.bottom) {
        p.y = l.bottom;
        p.mode = 'normal';
      } else if ((move !== 0 || c.jumpPressed) && !blocked(p.x, p.y, scene.solids)) {
        p.mode = 'normal'; // step off between floors and drop
      }
      p.vy = 0;
      p.onGround = p.mode === 'normal' && (p.y === l.top || p.y === l.bottom);
      p.anim = p.mode === 'climb' ? 'climb' : 'idle';
      return ev;
    }
  }

  // ---- normal: decide on ladder / lift / jump first
  const ladder = ladderAt(scene, p.x);
  if (ladder && p.onGround) {
    const goUp = c.up && p.y > ladder.top + 0.5 && p.y <= ladder.bottom + 0.5;
    const goDown = c.down && p.y < ladder.bottom - 0.5 && p.y >= ladder.top - 0.5;
    if (goUp || goDown) {
      p.mode = 'climb';
      p.x = ladder.x;
      p.vx = p.vy = 0;
      p.y += goUp ? -1 : 1;
      p.onGround = false;
      p.anim = 'climb';
      return ev;
    }
  }
  const lift = scene.lift;
  const inLift = !!lift && p.onGround && p.x >= lift.x0 + 2 && p.x <= lift.x1 - 2;
  if (inLift && (c.upPressed || c.downPressed)) {
    const above = lift.levels.filter((y) => y < p.y - 1);
    const below = lift.levels.filter((y) => y > p.y + 1);
    const target = c.upPressed ? above[above.length - 1] : below[0];
    if (target !== undefined) {
      p.mode = 'lift';
      p.liftTarget = target;
      p.onGround = false;
      p.vx = p.vy = 0;
      return ev;
    }
  }
  const wantJump = c.jumpPressed || (c.upPressed && !ladder && !inLift);
  if (wantJump && p.onGround) {
    p.vy = -JUMP;
    p.onGround = false;
    ev.jumped = true;
  }

  // ---- integrate
  const target = move * RUN;
  p.vx += (target - p.vx) * Math.min(1, dt * (p.onGround ? 18 : 9));
  if (Math.abs(p.vx) < 1 && move === 0) p.vx = 0;
  p.vy = Math.min(MAX_FALL, p.vy + GRAVITY * dt);

  const nx = p.x + p.vx * dt;
  if (blocked(nx, p.y, scene.solids)) p.vx = 0;
  else p.x = nx;

  const wasGround = p.onGround;
  const ny = p.y + p.vy * dt;
  p.onGround = false;
  const hit = scene.solids.find((s) => hits(p.x, ny, s));
  if (!hit) p.y = ny;
  else if (p.vy >= 0) {
    p.y = hit.y;
    p.vy = 0;
    p.onGround = true;
    if (!wasGround) ev.landed = true;
  } else {
    p.y = hit.y + hit.h + BODY_H;
    p.vy = 0;
  }

  const anim: Anim = !p.onGround ? 'jump' : Math.abs(p.vx) > 10 ? 'run' : 'idle';
  if (anim !== p.anim) p.animT = 0;
  p.anim = anim;
  p.animT += dt;
  return ev;
}
