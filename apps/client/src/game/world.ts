// Level geometry for the two scenes. Pure data and functions: no canvas, no DOM.
import type { Role } from '@scram/shared';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Ladder {
  /** Centre x. */
  x: number;
  /** Floor y at the top and at the bottom of the ladder. */
  top: number;
  bottom: number;
}

export interface Lift {
  x0: number;
  x1: number;
  /** Floor y of every stop, top to bottom. */
  levels: number[];
}

export type InteractKind = 'console' | 'door' | 'wardrobe' | 'scram';

export interface Interactable {
  id: string;
  kind: InteractKind;
  role?: Role;
  /** Centre x and floor y of the spot the player stands on. */
  x: number;
  y: number;
  /** Half width of the activation zone. */
  reach: number;
}

export type SceneName = 'lobby' | 'facility';

export interface Scene {
  name: SceneName;
  w: number;
  h: number;
  solids: Rect[];
  ladders: Ladder[];
  lift: Lift | null;
  interactables: Interactable[];
  areaAt(x: number, y: number): string;
}

export const ROLE_LABEL: Record<Role, string> = {
  ENGINEER: 'ENGINEER',
  OPERATOR: 'OPERATOR',
  SAFETY_OFFICER: 'SAFETY',
  HACKER: 'HACKER',
};

export const ROLE_ROOM: Record<Role, string> = {
  OPERATOR: 'CONTROL ROOM',
  SAFETY_OFFICER: 'SAFETY OFFICE',
  ENGINEER: 'ENGINEERING BAY',
  HACKER: 'SERVER ROOM',
};

// ---------------------------------------------------------------- lobby hall

export const LOBBY = {
  W: 400,
  H: 180,
  ROOF: 24,
  FLOOR: 140,
  WARDROBE_X: 44,
  SPAWN_X: 78,
  DOOR_X: { ENGINEER: 120, OPERATOR: 176, SAFETY_OFFICER: 232, HACKER: 288 } as Record<Role, number>,
  PAD_X0: 334,
  PAD_X1: 370,
  CLOCK_X: 204,
} as const;

export function lobbyScene(): Scene {
  const L = LOBBY;
  return {
    name: 'lobby',
    w: L.W,
    h: L.H,
    solids: [
      { x: 0, y: L.FLOOR, w: L.W, h: L.H - L.FLOOR },
      { x: 0, y: 0, w: L.W, h: L.ROOF },
      { x: 0, y: 0, w: 8, h: L.H },
      { x: L.W - 8, y: 0, w: 8, h: L.H },
    ],
    ladders: [],
    lift: null,
    interactables: [
      { id: 'wardrobe', kind: 'wardrobe', x: L.WARDROBE_X, y: L.FLOOR, reach: 12 },
      ...(Object.entries(L.DOOR_X) as [Role, number][]).map(([role, x]) => ({ id: `door:${role}`, kind: 'door' as const, role, x, y: L.FLOOR, reach: 12 })),
    ],
    areaAt: () => 'lobby',
  };
}

export const onReadyPad = (x: number, y: number): boolean => x >= LOBBY.PAD_X0 && x <= LOBBY.PAD_X1 && Math.abs(y - LOBBY.FLOOR) < 2;

// ---------------------------------------------------------------- facility cross-section

export const FAC = {
  W: 432,
  H: 240,
  ROOF: 24,
  /** Floor y of the upper floor, the lower floor and the SCRAM chamber. */
  Y1: 88,
  Y2: 160,
  Y3: 224,
  SLAB: 8,
  WALL: 8,
  /** Inner walls between the rooms and the shaft. */
  LWALL: 160,
  RWALL: 264,
  DOOR_H: 28,
  LADDER_X: 180,
  LIFT_X0: 244,
  LIFT_X1: 262,
  CORE_X0: 196,
  CORE_X1: 236,
  /** The SCRAM chamber only spans the middle of the basement. */
  CHAMBER_X0: 104,
  CHAMBER_X1: 328,
  CONSOLE_X: { OPERATOR: 84, ENGINEER: 84, SAFETY_OFFICER: 348, HACKER: 348 } as Record<Role, number>,
  CONSOLE_Y: { OPERATOR: 88, SAFETY_OFFICER: 88, ENGINEER: 160, HACKER: 160 } as Record<Role, number>,
} as const;

/** `scramOpen` unseals the hatch to the SCRAM chamber (ladder and lift reach the basement). */
export function facilityScene(scramOpen: boolean): Scene {
  const F = FAC;
  const wallAbove = (x: number, floorY: number, ceilY: number): Rect => ({ x, y: ceilY, w: F.WALL, h: floorY - F.DOOR_H - ceilY });
  const roles = Object.keys(F.CONSOLE_X) as Role[];
  return {
    name: 'facility',
    w: F.W,
    h: F.H,
    solids: [
      { x: 0, y: 0, w: F.W, h: F.ROOF },
      { x: 0, y: 0, w: F.WALL, h: F.H },
      { x: F.W - F.WALL, y: 0, w: F.WALL, h: F.H },
      { x: 0, y: F.Y1, w: F.W, h: F.SLAB },
      { x: 0, y: F.Y2, w: F.W, h: F.SLAB },
      { x: 0, y: F.Y3, w: F.W, h: F.H - F.Y3 },
      { x: 0, y: F.Y2 + F.SLAB, w: F.CHAMBER_X0, h: F.Y3 - F.Y2 - F.SLAB },
      { x: F.CHAMBER_X1, y: F.Y2 + F.SLAB, w: F.W - F.CHAMBER_X1, h: F.Y3 - F.Y2 - F.SLAB },
      wallAbove(F.LWALL, F.Y1, F.ROOF),
      wallAbove(F.RWALL, F.Y1, F.ROOF),
      wallAbove(F.LWALL, F.Y2, F.Y1 + F.SLAB),
      wallAbove(F.RWALL, F.Y2, F.Y1 + F.SLAB),
    ],
    ladders: [{ x: F.LADDER_X, top: F.Y1, bottom: scramOpen ? F.Y3 : F.Y2 }],
    lift: { x0: F.LIFT_X0, x1: F.LIFT_X1, levels: scramOpen ? [F.Y1, F.Y2, F.Y3] : [F.Y1, F.Y2] },
    interactables: [
      ...roles.map((role) => ({ id: `console:${role}`, kind: 'console' as const, role, x: F.CONSOLE_X[role], y: F.CONSOLE_Y[role], reach: 14 })),
      { id: 'scram', kind: 'scram', x: (F.CORE_X0 + F.CORE_X1) / 2, y: F.Y3, reach: 112 },
    ],
    areaAt: facilityArea,
  };
}

export function facilityArea(x: number, y: number): string {
  const F = FAC;
  if (y > F.Y2 + F.SLAB) return 'scram_chamber';
  if (x >= F.LWALL && x <= F.RWALL + F.WALL) return 'shaft';
  const upper = y <= F.Y1 + F.SLAB;
  if (x < F.LWALL) return upper ? 'control_room' : 'engineering_bay';
  return upper ? 'safety_office' : 'server_room';
}

const FACILITY_AREAS = new Set(['control_room', 'safety_office', 'engineering_bay', 'server_room', 'shaft', 'scram_chamber']);

/** Which scene a presence `area` belongs to; null for areas this client does not know (other clients, bots). */
export function sceneOfArea(area: string): SceneName | null {
  return area === 'lobby' ? 'lobby' : FACILITY_AREAS.has(area) ? 'facility' : null;
}

/** Where a member with no presence data is drawn: at their console, or by their role door in the lobby. */
export function homeSpot(scene: SceneName, role: Role | null, index: number): { x: number; y: number } {
  if (scene === 'lobby') return { x: role ? LOBBY.DOOR_X[role] + 9 : LOBBY.SPAWN_X + index * 9, y: LOBBY.FLOOR };
  if (role) return { x: FAC.CONSOLE_X[role] - 12, y: FAC.CONSOLE_Y[role] };
  return { x: (FAC.LWALL + FAC.RWALL) / 2 - 20 + index * 9, y: FAC.Y1 };
}

export function nearestInteractable(scene: Scene, x: number, y: number): Interactable | null {
  let best: Interactable | null = null;
  let bestD = Infinity;
  for (const it of scene.interactables) {
    if (Math.abs(y - it.y) > 3) continue;
    const d = Math.abs(x - it.x);
    if (d <= it.reach && d < bestD) {
      best = it;
      bestD = d;
    }
  }
  return best;
}
