import fs from 'node:fs';
import path from 'node:path';
import {
  answerHashInput,
  keyHashInput,
  PACK_SCHEMA_VERSION,
  PackSchema,
  ROLES,
  type Instance,
  type Pack,
  type Slot,
  type Variant,
  type Zone,
  VARIANTS,
} from '@scram/shared';
import { sha256Hex } from './teams';

export interface SlotRef {
  slot: Slot;
  zone: Zone;
  /** Index in play order. */
  zoneIdx: number;
  isMeta: boolean;
}

export interface LoadedPack {
  pack: Pack;
  dir: string;
  /** Zones in play order. */
  zones: Zone[];
  slots: Map<string, SlotRef>;
  instances: Map<string, { ref: SlotRef; variant: Variant; instance: Instance }>;
}

export const hashAnswer = (salt: string, instanceId: string, stepId: string, normalized: string): string =>
  sha256Hex(answerHashInput(salt, instanceId, stepId, normalized));
export const hashKey = (salt: string, role: string, key: string): string => sha256Hex(keyHashInput(salt, role, key));

export const DEV_PACK_KEY = '_dev';

/** Structural rules zod cannot express. Returns human-readable violations. */
export function lintPack(pack: Pack, dir: string | null): string[] {
  const errs: string[] = [];
  const zoneIds = pack.zones.map((z) => z.id);
  if ([...pack.zoneOrder].sort().join() !== [...zoneIds].sort().join() || new Set(zoneIds).size !== zoneIds.length) {
    errs.push('zoneOrder must be a permutation of the zone ids');
  }
  const slotIds = new Set<string>();
  const blockIds = new Set<string>();
  const instanceIds = new Set<string>();
  for (const zone of pack.zones) {
    for (const slot of [...zone.puzzles, zone.meta]) {
      if (slotIds.has(slot.slotId)) errs.push(`duplicate slotId ${slot.slotId}`);
      slotIds.add(slot.slotId);
      for (const v of VARIANTS) {
        const inst = slot.variants[v];
        const at = `${slot.slotId}.${v}`;
        if (instanceIds.has(inst.instanceId)) errs.push(`${at}: duplicate instanceId`);
        instanceIds.add(inst.instanceId);
        if (new Set(inst.requiredRoles).size < 2) errs.push(`${at}: needs at least 2 requiredRoles`);
        const names = new Set(inst.files.map((f) => f.name));
        if (names.size !== inst.files.length) errs.push(`${at}: duplicate file name`);
        for (const role of ROLES) {
          for (const b of inst.views[role].blocks) {
            if (blockIds.has(b.id)) errs.push(`${at}: duplicate block id ${b.id}`);
            blockIds.add(b.id);
            if (b.kind === 'file_link' && !inst.files.some((f) => f.name === b.data.name && f.roles.includes(role))) {
              errs.push(`${at}: file_link ${b.data.name} is not a file of ${role}`);
            }
          }
        }
        if (dir) {
          for (const f of inst.files) {
            if (!fs.existsSync(path.join(dir, 'files', f.sha256))) errs.push(`${at}: missing file ${f.name}`);
          }
        }
      }
    }
  }
  return errs;
}

export function indexPack(pack: Pack, dir: string): LoadedPack {
  const zones = pack.zoneOrder.map((id) => pack.zones.find((z) => z.id === id)!);
  const slots = new Map<string, SlotRef>();
  const instances: LoadedPack['instances'] = new Map();
  zones.forEach((zone, zoneIdx) => {
    for (const slot of [...zone.puzzles, zone.meta]) {
      const ref: SlotRef = { slot, zone, zoneIdx, isMeta: slot === zone.meta };
      slots.set(slot.slotId, ref);
      for (const variant of VARIANTS) instances.set(slot.variants[variant].instanceId, { ref, variant, instance: slot.variants[variant] });
    }
  });
  return { pack, dir, zones, slots, instances };
}

/** Reads and validates `<dir>/pack.json`. Never touches answers.dev.json. */
export function loadPack(dir: string): LoadedPack {
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'pack.json'), 'utf8'));
  if (raw?.schemaVersion !== PACK_SCHEMA_VERSION) {
    throw new Error(`pack in ${dir} has schema version ${raw?.schemaVersion}, this server needs ${PACK_SCHEMA_VERSION}: regenerate the packs (npm run gen:event)`);
  }
  const pack = PackSchema.parse(raw);
  const errs = lintPack(pack, dir);
  if (errs.length) throw new Error(`invalid pack in ${dir}: ${errs.slice(0, 5).join('; ')}`);
  return indexPack(pack, dir);
}

/** Refuse to start in production if any dev packs or dev answer files are present. */
export function assertProductionPacksClean(packsDir: string): void {
  if (!fs.existsSync(packsDir)) return;
  const entries = fs.readdirSync(packsDir, { withFileTypes: true });
  for (const e of entries) {
    if (e.isDirectory() && e.name === DEV_PACK_KEY) {
      throw new Error('REFUSING TO RUN PRODUCTION EVENT: dev packs/answers detected. Delete them or re-run generator in event mode.');
    }
  }
  const checkDir = (dir: string): void => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        checkDir(full);
      } else if (ent.name === 'answers.dev.json') {
        throw new Error('REFUSING TO RUN PRODUCTION EVENT: dev packs/answers detected. Delete them or re-run generator in event mode.');
      }
    }
  };
  checkDir(packsDir);
}

/** The team's own pack, or the shared dev pack when allowed. Null when neither exists. */
export function loadTeamPack(packsDir: string, teamKey: string, allowDevPack: boolean): LoadedPack | null {
  const own = path.join(packsDir, teamKey);
  if (fs.existsSync(path.join(own, 'pack.json'))) {
    const loaded = loadPack(own);
    if (loaded.pack.teamKey !== teamKey) throw new Error(`pack in ${own} belongs to ${loaded.pack.teamKey}`);
    return loaded;
  }
  const dev = path.join(packsDir, DEV_PACK_KEY);
  return allowDevPack && fs.existsSync(path.join(dev, 'pack.json')) ? loadPack(dev) : null;
}
