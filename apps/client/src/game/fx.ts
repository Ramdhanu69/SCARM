// Screen and world effects: particles, shake, light flicker, alarm strobe and the end-of-game cinematics.
import { PAL } from '../gfx/palette';

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  color: string;
  size: number;
  grav: number;
}

export type BurstKind = 'spark' | 'steam' | 'dust' | 'confetti' | 'drip';
export type CineKind = 'meltdown' | 'victory' | 'abort';

const MAX_PARTICLES = 320;
/** Players who ask for reduced motion get steady dimming and tints: no shake, strobe, flash or light dropouts. */
const CALM = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export class Fx {
  readonly particles: Particle[] = [];
  /** Camera offset from screen shake, in whole pixels. */
  offX = 0;
  offY = 0;
  /** Overlay strengths 0..1, recomputed every update. */
  dark = 0;
  red = 0;
  flash = 0;
  /** Set from the latest view. */
  flicker = false;
  panic = false;
  nearMeltdown = false;
  /** Seconds left of the full-screen alarm strobe, and its banner text. */
  alarmT = 0;
  alarmLabel = '';
  cine: { kind: CineKind; t: number } | null = null;
  private shakeT = 0;
  private shakeMag = 0;
  private t = 0;

  shake(seconds: number, magnitude: number): void {
    if (CALM) return;
    this.shakeT = Math.max(this.shakeT, seconds);
    this.shakeMag = Math.max(this.shakeMag, magnitude);
  }

  alarm(seconds: number, label: string): void {
    this.alarmT = Math.max(this.alarmT, seconds);
    this.alarmLabel = label;
  }

  startCine(kind: CineKind): void {
    this.cine = { kind, t: 0 };
    if (kind === 'meltdown') {
      this.flash = 1;
      this.shake(3.2, 4);
    } else if (kind === 'victory') {
      this.flash = 0.6;
      this.shake(0.5, 2);
    }
  }

  burst(kind: BurstKind, x: number, y: number, n: number): void {
    for (let i = 0; i < n && this.particles.length < MAX_PARTICLES; i++) {
      const r = Math.random;
      switch (kind) {
        case 'spark':
          this.particles.push({ x, y, vx: (r() - 0.5) * 90, vy: -r() * 80 - 10, life: 0, max: 0.25 + r() * 0.35, color: r() < 0.5 ? PAL.white : PAL.cyan, size: 1, grav: 300 });
          break;
        case 'steam':
          this.particles.push({ x: x + (r() - 0.5) * 3, y, vx: (r() - 0.5) * 16, vy: 18 + r() * 34, life: 0, max: 0.7 + r() * 0.7, color: r() < 0.5 ? PAL.ice : PAL.white, size: r() < 0.4 ? 2 : 1, grav: -30 });
          break;
        case 'dust':
          this.particles.push({ x: x + (r() - 0.5) * 60, y, vx: (r() - 0.5) * 8, vy: 10 + r() * 30, life: 0, max: 0.6 + r() * 0.8, color: r() < 0.5 ? PAL.steel : PAL.azure, size: 1, grav: 60 });
          break;
        case 'drip':
          this.particles.push({ x: x + (r() - 0.5) * 20, y, vx: 0, vy: 30 + r() * 20, life: 0, max: 0.9, color: PAL.cyan, size: 1, grav: 240 });
          break;
        case 'confetti':
          this.particles.push({ x: x + (r() - 0.5) * 300, y: y + r() * 20, vx: (r() - 0.5) * 30, vy: -20 - r() * 50, life: 0, max: 1.6 + r() * 1.6, color: [PAL.white, PAL.ice, PAL.cyan, PAL.azure][Math.floor(r() * 4)]!, size: r() < 0.3 ? 2 : 1, grav: 34 });
          break;
      }
    }
  }

  update(dt: number): void {
    this.t += dt;
    const t = this.t;
    if (this.shakeT > 0) {
      this.shakeT -= dt;
      this.offX = Math.round((Math.random() - 0.5) * 2 * this.shakeMag);
      this.offY = Math.round((Math.random() - 0.5) * 2 * this.shakeMag);
      if (this.shakeT <= 0) this.shakeMag = 0;
    } else {
      this.offX = this.offY = 0;
    }

    // Flicker: lights mostly on, with irregular dropouts.
    const dropout = Math.sin(t * 23) + Math.sin(t * 7.3 + 1) + Math.sin(t * 41.7) > 1.1;
    const darkTarget = this.flicker ? (CALM ? 0.3 : dropout ? 0.62 : 0.12) : 0;
    this.dark += (darkTarget - this.dark) * Math.min(1, dt * 30);

    if (this.alarmT > 0) this.alarmT -= dt;
    const strobe = this.alarmT > 0 ? 0.16 + (CALM ? 0 : 0.14 * Math.sin(t * 16)) : 0;
    const panic = this.panic ? 0.07 + (CALM ? 0 : 0.06 * Math.sin(t * 6)) : 0;
    this.red = Math.max(strobe, panic);
    this.flash = CALM ? 0 : Math.max(0, this.flash - dt * 1.4);

    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i]!;
      p.life += dt;
      if (p.life >= p.max) {
        this.particles[i] = this.particles[this.particles.length - 1]!;
        this.particles.pop();
        continue;
      }
      p.vy += p.grav * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    if (this.cine) this.cine.t += dt;
  }

  reset(): void {
    this.particles.length = 0;
    this.cine = null;
    this.alarmT = 0;
    this.shakeT = 0;
    this.flash = 0;
    this.flicker = this.panic = this.nearMeltdown = false;
  }
}
