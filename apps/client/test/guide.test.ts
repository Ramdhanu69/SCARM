import { describe, expect, it } from 'vitest';
import type { Role } from '@scram/shared';
import { briefingFor, templateOf, type TemplateId } from '../src/console/guide';

// Titles exactly as the server builds them: "<reactor name> (<CS name>)".
const TITLES: [string, TemplateId][] = [
  ['Control Rods (Topological Sort)', 'control_rods'],
  ['Coolant Network (Max Flow)', 'coolant_network'],
  ['Pump Standoff (OS Deadlock)', 'pump_standoff'],
  ['Power Budget (Knapsack)', 'power_budget'],
  ['Breaker Panel (Boolean Logic / SAT)', 'breaker_panel'],
  ['Incident Database (SQL)', 'incident_db'],
  ['Packet Forensics (Checksums and Bit Operations)', 'packet_forensics'],
  ['Door Lock (Finite Automata)', 'door_lock'],
  ['Sensor Drift (Data Analysis)', 'sensor_drift'],
  ['Zone Key Cipher (Vigenere Cipher)', 'meta_cipher'],
  ['Zone Key Ledger (Lookup Tables and Checksums)', 'meta_lookup'],
];

const ROLES: Role[] = ['ENGINEER', 'OPERATOR', 'SAFETY_OFFICER', 'HACKER'];

describe('templateOf', () => {
  it('reads the puzzle type from the server title', () => {
    for (const [title, id] of TITLES) expect(templateOf(title), title).toBe(id);
    expect(templateOf('  control rods (anything)')).toBe('control_rods');
  });

  it('falls back to block ids when the title is missing or unknown', () => {
    expect(templateOf(null, ['z1p1:notes', 'z1p1:wiremap'])).toBe('breaker_panel');
    expect(templateOf('Something New (Graphs)', ['z2p3:topology'])).toBe('coolant_network');
  });

  it('prefers the title over block ids', () => {
    expect(templateOf('Door Lock (Finite Automata)', ['z1p1:wiremap'])).toBe('door_lock');
  });

  it('returns null when nothing matches', () => {
    expect(templateOf('Something New (Graphs)', ['z9p9:mystery'])).toBeNull();
    expect(templateOf(undefined)).toBeNull();
    expect(templateOf('')).toBeNull();
  });
});

describe('briefingFor', () => {
  it('gives every role three job lines and the three other consoles for a core puzzle', () => {
    for (const role of ROLES) {
      const b = briefingFor('control_rods', role);
      expect(b.goal.length).toBeGreaterThan(0);
      expect(b.job).toHaveLength(3);
      expect(b.job.every((line) => line.length > 0)).toBe(true);
      expect(b.team.map((t) => t.role).sort()).toEqual(ROLES.filter((r) => r !== role).sort());
      expect(b.team.every((t) => t.holds.length > 0)).toBe(true);
    }
  });

  it('gives different roles different jobs', () => {
    expect(briefingFor('breaker_panel', 'ENGINEER').job).not.toEqual(briefingFor('breaker_panel', 'HACKER').job);
  });

  it('names no fixed holders for zone metas', () => {
    const b = briefingFor('meta_cipher', 'OPERATOR');
    expect(b.job).toHaveLength(3);
    expect(b.team).toEqual([]);
    expect(b.talk.length).toBeGreaterThan(0);
  });

  it('gives general advice for an unknown puzzle type', () => {
    const b = briefingFor(null, 'HACKER');
    expect(b.job).toHaveLength(3);
    expect(b.team).toEqual([]);
    expect(b.talk.length).toBeGreaterThan(0);
  });
});
