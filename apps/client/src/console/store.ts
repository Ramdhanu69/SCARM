// What a player leaves on a console: notes, checklist ticks, row marks, view modes. One JSON object
// per team and console in sessionStorage, so it survives a reload and ends with the tab. The login token is not kept there.
// Nothing here is ever sent to the server or shown to teammates.
import { ROLES } from '@scram/shared';
import type { BlockState } from './table';

type Box = Pick<Storage, 'getItem' | 'setItem'>;

const sessionBox = (): Storage | null => {
  try {
    return window.sessionStorage;
  } catch {
    return null; // storage blocked: everything still works, it just is not remembered
  }
};

export class ConsoleStore {
  private data: Record<string, unknown> = {};

  constructor(
    private readonly key: string,
    private readonly box: Box | null = sessionBox(),
  ) {
    try {
      const raw: unknown = JSON.parse(this.box?.getItem(key) ?? '{}');
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) this.data = raw as Record<string, unknown>;
    } catch {
      // unreadable or corrupt: start empty
    }
  }

  get<T>(key: string): T | undefined {
    return this.data[key] as T | undefined;
  }

  /** `undefined` removes the key. Saved at once. */
  set(key: string, value: unknown): void {
    if (value === undefined) delete this.data[key];
    else this.data[key] = value;
    try {
      this.box?.setItem(this.key, JSON.stringify(this.data));
    } catch {
      // full or blocked: keep working from memory
    }
  }

  /** A view of the store whose keys all start with `prefix` (one block, one puzzle). */
  scope(prefix: string): BlockState {
    return {
      get: <T>(key: string) => this.get<T>(`${prefix}:${key}`),
      set: (key, value) => this.set(`${prefix}:${key}`, value),
    };
  }

  /** The ticked steps of one checklist, as step indices. */
  ticks(id: string): Set<number> {
    const raw = this.get<unknown>(`ticks:${id}`);
    return new Set(Array.isArray(raw) ? raw.filter((n): n is number => Number.isInteger(n) && n >= 0) : []);
  }

  setTick(id: string, step: number, on: boolean): Set<number> {
    const t = this.ticks(id);
    if (on) t.add(step);
    else t.delete(step);
    this.set(`ticks:${id}`, t.size ? [...t].sort((a, b) => a - b) : undefined);
    return t;
  }
}

export const consoleStoreKey = (teamKey: string, role: string): string => `scram.console.${teamKey}.${role}`;

/** After a Console Shuffle: forget what was noted on every console but the player's own, so nothing borrowed stays in the tab. */
export function clearBorrowed(teamKey: string, ownRole: string | null, box: Pick<Storage, 'removeItem'> | null = sessionBox()): void {
  for (const role of ROLES) {
    if (role === ownRole) continue;
    try {
      box?.removeItem(consoleStoreKey(teamKey, role));
    } catch {
      // storage blocked: nothing was kept
    }
  }
}
