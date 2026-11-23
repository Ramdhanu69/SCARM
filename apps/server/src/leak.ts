import { ABILITY_IDS, ROLES, VARIANTS, type AnswersDev, type Role } from '@scram/shared';
import type { LoadedPack } from './packs';

/** Protocol vocabulary that may legitimately coincide with a pack string. */
const VOCAB = new Set([...ABILITY_IDS, 'locked', 'solved', 'essential', 'supplemental', 'ENGINEER', 'OPERATOR', 'SAFETY_OFFICER', 'HACKER', 'PLAYING', 'file_link', 'keyvalue', 'hexdump', 'fragment', 'switch', 'indicator', 'readout']);
const MIN_LEN = 6;

function leaves(v: unknown, out: string[]): void {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) for (const x of v) leaves(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) leaves(x, out);
}

/**
 * Dev/test instrument for the information silos. For every outbound payload it asserts that
 * (a) no string that belongs to another role's console (block ids, block text, file names, fragments, keys) is present,
 * (b) no answer plaintext and no answer or key hash is present.
 * Used by the vitest leak test and by `npm run sim:full`; never part of the production path.
 */
export class LeakChecker {
  private owners = new Map<number, Map<string, Set<Role>>>();
  private hashes = new Set<string>();
  private answers = new Map<number, Set<string>>();
  readonly violations: string[] = [];
  checked = 0;

  addTeam(teamId: number, lp: LoadedPack, dev?: AnswersDev): void {
    const owners = new Map<string, Set<Role>>();
    const own = (s: string, role: Role): void => {
      if (s.length < MIN_LEN || VOCAB.has(s)) return;
      let set = owners.get(s);
      if (!set) owners.set(s, (set = new Set()));
      set.add(role);
    };
    for (const zone of lp.pack.zones) {
      this.hashes.add(zone.keyHash);
      for (const slot of [...zone.puzzles, zone.meta]) {
        for (const v of VARIANTS) {
          const inst = slot.variants[v];
          own(inst.fragment.text, inst.fragment.role);
          for (const step of inst.answer.steps) for (const h of step.hashes) this.hashes.add(h);
          for (const role of ROLES) {
            const found: string[] = [];
            leaves(inst.views[role].blocks, found);
            for (const s of found) own(s, role);
            // The decoy may reach only the consoles that see the puzzle (have readings for it).
            if (inst.answer.decoy && inst.views[role].blocks.length > 0) own(inst.answer.decoy, role);
          }
          const decoy = inst.answer.decoy?.trim().toLowerCase();
          if (decoy && Object.values(dev?.answers[inst.instanceId] ?? {}).some((a) => a.trim().toLowerCase() === decoy)) {
            this.violations.push(`${inst.instanceId}: the honeypot decoy equals a real answer`);
          }
        }
      }
    }
    for (const h of Object.values(lp.pack.final.keyHashesByRole)) if (h) this.hashes.add(h);
    this.owners.set(teamId, owners);
    const plain = new Set<string>();
    for (const steps of Object.values(dev?.answers ?? {})) for (const a of Object.values(steps)) if (a.trim().length >= 4) plain.add(a.trim().toLowerCase());
    this.answers.set(teamId, plain);
  }

  /** `consoleRole` is the console the recipient is on (room:view carries it); null means "no role data allowed". */
  check(teamId: number | undefined, event: string, payload: unknown, consoleRole: Role | null): void {
    this.checked++;
    const found: string[] = [];
    leaves(payload, found);
    const owners = teamId === undefined ? undefined : this.owners.get(teamId);
    const plain = teamId === undefined ? undefined : this.answers.get(teamId);
    for (const s of found) {
      const set = owners?.get(s);
      if (set && (consoleRole === null || !set.has(consoleRole))) {
        this.violations.push(`${event} to ${consoleRole ?? 'team'} carries "${s.slice(0, 60)}" owned by ${[...set].join('/')}`);
      }
      if (plain?.has(s.trim().toLowerCase())) this.violations.push(`${event} carries an answer plaintext`);
      for (const hex of s.match(/[0-9a-f]{64}/g) ?? []) if (this.hashes.has(hex)) this.violations.push(`${event} carries an answer or key hash`);
    }
  }

  /** Convenience for transport/tap records. */
  checkRecord(rec: { teamId?: number; event: string; payload: unknown }): void {
    const view = rec.event === 'room:view' ? (rec.payload as { you?: { console?: Role | null } }) : null;
    this.check(rec.teamId, rec.event, rec.payload, view?.you?.console ?? null);
  }
}
