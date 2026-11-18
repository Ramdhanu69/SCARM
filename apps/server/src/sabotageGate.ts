import { SABOTAGE_IDS, type SabotageId } from '@scram/shared';
import { SABOTAGE } from './sabotage.config';

/**
 * The server-wide valves for sabotages, shared by every room: the operator kill switch, the start cap and load
 * shedding. Plain bookkeeping on the manager's clock; a room with no sabotage costs it nothing.
 */
export class SabotageGate {
  private on = Object.fromEntries(SABOTAGE_IDS.map((id) => [id, true])) as Record<SabotageId, boolean>;
  private second = -1;
  private startsThisSecond = 0;
  private lag: { at: number; ms: number }[] = [];
  private shedding = false;
  private calmSince: number | null = null;
  private lagP95 = 0;

  // ---------------------------------------------------------------- kill switch

  /** Switch every sabotage, or just `id`, on or off. Effective at once: the Director checks it on every tick. */
  setEnabled(on: boolean, id?: SabotageId): void {
    for (const k of id ? [id] : SABOTAGE_IDS) this.on[k] = on;
  }

  enabled(id: SabotageId): boolean {
    return this.on[id];
  }

  /** The ids that are switched off, for persisting the switch across a restart. */
  disabled(): SabotageId[] {
    return SABOTAGE_IDS.filter((id) => !this.on[id]);
  }

  restore(disabled: readonly string[]): void {
    for (const id of SABOTAGE_IDS) this.on[id] = !disabled.includes(id);
  }

  // ---------------------------------------------------------------- start cap

  private roll(now: number): void {
    const s = Math.floor(now / 1000);
    if (s !== this.second) {
      this.second = s;
      this.startsThisSecond = 0;
    }
  }

  /** Is there room for one more start in this second? */
  slot(now: number): boolean {
    this.roll(now);
    return this.startsThisSecond < SABOTAGE.startCapPerSecond;
  }

  /** A sabotage started: it uses up one slot of this second. */
  started(now: number): void {
    this.roll(now);
    this.startsThisSecond++;
  }

  // ---------------------------------------------------------------- load shedding

  /**
   * Feed one event-loop lag reading (ms), about once a second. The p95 of the readings of the last `windowSec` seconds
   * above `lagMs` stops all new starts; they resume once it has stayed below the limit for `calmSec`.
   */
  recordLag(ms: number, now: number): void {
    const q = SABOTAGE.loadShed;
    this.lag.push({ at: now, ms });
    this.lag = this.lag.filter((x) => now - x.at < q.windowSec * 1000);
    const sorted = this.lag.map((x) => x.ms).sort((a, b) => a - b);
    this.lagP95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
    if (this.lagP95 > q.lagMs) {
      this.shedding = true;
      this.calmSince = null;
    } else if (this.shedding) {
      this.calmSince ??= now;
      if (now - this.calmSince >= q.calmSec * 1000) {
        this.shedding = false;
        this.calmSince = null;
      }
    }
  }

  /** True while no new sabotage may start anywhere. */
  shed(): boolean {
    return this.shedding;
  }

  status(now: number): { enabled: Record<SabotageId, boolean>; shedding: boolean; lagP95Ms: number; startsThisSecond: number; startCapPerSecond: number } {
    this.roll(now);
    return {
      enabled: { ...this.on },
      shedding: this.shedding,
      lagP95Ms: Math.round(this.lagP95 * 10) / 10,
      startsThisSecond: this.startsThisSecond,
      startCapPerSecond: SABOTAGE.startCapPerSecond,
    };
  }
}
