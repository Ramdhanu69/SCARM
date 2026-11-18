import type { Role } from './constants';

/**
 * The facility map (a side-on cross-section), shared so the server can judge positions for MURPHY's sabotages
 * (docs/SABOTAGE_SPEC.md) on the same geometry the client walks on. Units are world pixels; y grows downwards and a
 * floor value is the y the players' feet stand on.
 */
export const FACILITY = {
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

/** The two floors players work on. The SCRAM chamber below them is neither. */
export type Floor = 'upper' | 'lower';

export const FLOOR_Y: Record<Floor, number> = { upper: FACILITY.Y1, lower: FACILITY.Y2 };

/** The floor a feet position belongs to, or null in the SCRAM chamber. Someone on the ladder counts as on the floor below the slab they passed. */
export function floorOf(y: number): Floor | null {
  if (y <= FACILITY.Y1 + FACILITY.SLAB) return 'upper';
  if (y <= FACILITY.Y2 + FACILITY.SLAB) return 'lower';
  return null;
}

/** Where a player stands when the facility loads: just left of their console. */
export const spawnSpot = (role: Role): { x: number; y: number } => ({ x: FACILITY.CONSOLE_X[role] - 12, y: FACILITY.CONSOLE_Y[role] });
