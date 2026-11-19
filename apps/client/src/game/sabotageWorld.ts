// MURPHY's world sabotages on this screen: what to draw, where the player may hold, and which marker the player
// stands on. Everything is read from the view (the server decides); this only turns it into pixels and inputs.
import type { PlayerView, Role } from '@scram/shared';
import { FAC } from './world';

type World = PlayerView['sabotage'];
type HoldView = NonNullable<World['huddle']>['hold'];
type ZoneView = NonNullable<World['huddle']>['zone'];

/** Feet this close to the zone's floor count as standing on it (the server allows the same). */
const FLOOR_SLACK = 2;
/** Half the width of a plate as the server judges it. */
const PLATE_HALF_W = 6;

export interface WorldFrame {
  /** The hold zone: the glowing corner, or the cell door. `frac` is the shared hold progress, 0..1. */
  zone: { x0: number; x1: number; y: number; kind: 'huddle' | 'rescue'; frac: number; holding: number; need: number; mine: boolean } | null;
  cell: { x: number; y: number; name: string } | null;
  plates: { x: number; y: number; role: Role; state: 'done' | 'next' | 'wait' }[];
  fire: { y: number; burning: boolean } | null;
  /** The top banner: what to do and how long is left. */
  banner: { title: string; line: string; secs: number; urgent: boolean } | null;
}

export const inZone = (x: number, y: number, z: ZoneView): boolean => x >= z.x0 && x <= z.x1 && Math.abs(y - z.y) <= FLOOR_SLACK;

/** The shared progress now, from the view's snapshot of it. */
export function holdFrac(h: HoldView, serverNow: number): number {
  const dt = Math.max(0, serverNow - h.at);
  const p = h.filling ? h.progressMs + dt : h.progressMs - dt * h.drainPerSec;
  return Math.min(1, Math.max(0, p / Math.max(1, h.holdMs)));
}

/** The zone this player may hold in right now, or null. The prisoner holds nothing. */
export function holdZone(v: PlayerView): ZoneView | null {
  const w = v.sabotage;
  if (w.huddle) return w.huddle.zone;
  if (w.detained && w.detained.username !== v.you.username) return w.detained.zone;
  return null;
}

export const isPrisoner = (v: PlayerView): boolean => v.sabotage.detained?.username === v.you.username;

/**
 * Which world marker the player stands on: a hold zone or one of the plates. When it changes the client reports its
 * position at once (reliably), so a step is not lost with a dropped presence update.
 */
export function markerAt(v: PlayerView, x: number, y: number): string {
  const z = holdZone(v);
  if (z && inZone(x, y, z)) return 'zone';
  const plate = v.sabotage.plates?.plates.find((p) => Math.abs(x - p.x) <= PLATE_HALF_W && Math.abs(y - p.y) <= FLOOR_SLACK);
  return plate ? `plate:${plate.role}` : '';
}

const SHORT: Record<Role, string> = { ENGINEER: 'ENG', OPERATOR: 'OPR', SAFETY_OFFICER: 'SAF', HACKER: 'HAC' };

export function worldFrame(v: PlayerView, serverNow: number): WorldFrame | null {
  const w = v.sabotage;
  if (v.phase !== 'PLAYING' || (!w.huddle && !w.detained && !w.plates && !w.fire)) return null;
  const secs = (endsAt: number): number => Math.max(0, Math.ceil((endsAt - serverNow) / 1000));
  const f: WorldFrame = { zone: null, cell: null, plates: [], fire: null, banner: null };

  if (w.huddle) {
    const h = w.huddle.hold;
    f.zone = { ...w.huddle.zone, kind: 'huddle', frac: holdFrac(h, serverNow), holding: h.holding.length, need: h.need, mine: h.holding.includes(v.you.username) };
    const s = secs(w.huddle.endsAt);
    f.banner = { title: 'CORNER HUDDLE', line: `ALL IN THE GLOWING CORNER, HOLD E  ${h.holding.length}/${h.need}`, secs: s, urgent: s <= 5 };
  } else if (w.detained) {
    const d = w.detained;
    const h = d.hold;
    f.cell = { x: d.x, y: d.y, name: d.username };
    f.zone = { ...d.zone, kind: 'rescue', frac: holdFrac(h, serverNow), holding: h.holding.length, need: h.need, mine: h.holding.includes(v.you.username) };
    const s = secs(d.endsAt);
    const line = isPrisoner(v) ? 'YOU ARE DETAINED. WAIT FOR TWO TEAMMATES' : `FREE ${d.username.toUpperCase()}: HOLD E AT THE CELL  ${h.holding.length}/${h.need}`;
    f.banner = { title: 'DETAINED', line, secs: s, urgent: s <= 5 };
  } else if (w.plates) {
    const pl = w.plates;
    // Only the reader has the order; for everyone else no plate is marked as next.
    const seq = w.order;
    const next = seq?.find((r) => !pl.done.includes(r)) ?? null;
    f.plates = pl.plates.map((p) => ({ x: p.x, y: p.y, role: p.role, state: pl.done.includes(p.role) ? 'done' : p.role === next ? 'next' : 'wait' }));
    const s = secs(pl.endsAt);
    const line = seq ? `${seq.map((r) => (pl.done.includes(r) ? `[${SHORT[r]}]` : SHORT[r])).join(' > ')}  TELL YOUR TEAM` : 'ASK YOUR TEAMMATE FOR THE ORDER';
    f.banner = { title: 'PLATE ORDER', line, secs: s, urgent: s <= 5 };
  } else if (w.fire) {
    const fire = w.fire;
    const burning = serverNow >= fire.burnAt;
    f.fire = { y: fire.floor === 'upper' ? FAC.Y1 : FAC.Y2, burning };
    const s = secs(burning ? fire.endsAt : fire.burnAt);
    const where = fire.floor === 'upper' ? 'UPPER' : 'LOWER';
    f.banner = burning
      ? { title: 'FIRE FLOOR', line: `${where} FLOOR IS BURNING. GET OFF IT`, secs: s, urgent: true }
      : { title: 'FIRE WARNING', line: `${where} FLOOR BURNS SOON. TAKE THE LADDER OR LIFT`, secs: s, urgent: s <= 3 };
  }
  return f;
}
