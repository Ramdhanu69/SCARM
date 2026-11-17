import { describe, expect, it } from 'vitest';
import type { Role } from '@scram/shared';
import { briefingFor, nameRoles, stepsFor, templateOf, type TemplateId } from '../src/console/guide';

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
  ['Gauge Check (find the gauge outside its limits)', 'gauge_check'],
  ['Rod Order (insert the rods in the right order)', 'rod_order'],
  ['Power Cut (find the first load to switch off)', 'power_cut'],
  ['Pump Circle (find the pumps that wait for each other)', 'pump_circle'],
  ['Door Log (follow the door through its events)', 'door_state'],
  ['Alarm Count (count the alarms in one area)', 'alarm_count'],
  ['Zone Key Join (build the zone key from three fragments)', 'meta_key_join'],
  ['Zone Key Swap (build the zone key and swap its letters)', 'meta_key_swap'],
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

  it('knows the easy-zone puzzles by a block id of their own', () => {
    expect(templateOf(null, ['z1p1:job_safety_officer', 'z1p1:gaugelimits'])).toBe('gauge_check');
    expect(templateOf(undefined, ['z1p2:rodcodes'])).toBe('rod_order');
    expect(templateOf('', ['z1p3:loadcodes'])).toBe('power_cut');
    expect(templateOf(null, ['z2p1:restartcodes'])).toBe('pump_circle');
    expect(templateOf(null, ['z2p2:doorcodes'])).toBe('door_state');
    expect(templateOf(null, ['z2p3:countcodes'])).toBe('alarm_count');
    expect(templateOf(null, ['z1m:end'])).toBe('meta_key_join');
    expect(templateOf(null, ['z2m:swap'])).toBe('meta_key_swap');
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

const ALL_TEMPLATES: TemplateId[] = [
  'control_rods', 'coolant_network', 'pump_standoff', 'power_budget', 'breaker_panel', 'incident_db', 'packet_forensics',
  'door_lock', 'sensor_drift', 'legacy_controller', 'meta_taps', 'meta_cipher', 'meta_lookup',
  'gauge_check', 'rod_order', 'power_cut', 'pump_circle', 'door_state', 'alarm_count', 'meta_key_join', 'meta_key_swap',
];

describe('stepsFor', () => {
  it('gives every puzzle type and role three to five plain steps', () => {
    for (const template of [...ALL_TEMPLATES, null]) {
      for (const role of ROLES) {
        const steps = stepsFor(template, role);
        const where = `${template} ${role}`;
        expect(steps.length, where).toBeGreaterThanOrEqual(3);
        expect(steps.length, where).toBeLessThanOrEqual(5);
        for (const s of steps) {
          expect(s.length, where).toBeGreaterThan(10);
          expect(s.length, `${where}: ${s}`).toBeLessThanOrEqual(140);
          expect(/[.:]$/.test(s), `${where}: ${s}`).toBe(true);
        }
      }
    }
  });

  it('gives each role of a core puzzle its own steps', () => {
    for (const template of ALL_TEMPLATES.filter((t) => !t.startsWith('meta_'))) {
      const lists = ROLES.map((r) => stepsFor(template, r).join('|'));
      expect(new Set(lists).size, template).toBe(ROLES.length);
    }
  });

  it('shares one checklist between the consoles of a zone meta', () => {
    expect(stepsFor('meta_taps', 'ENGINEER')).toEqual(stepsFor('meta_cipher', 'HACKER'));
  });

  it('only names other roles, never the console it is written for', () => {
    for (const template of ALL_TEMPLATES) {
      for (const role of ROLES) {
        for (const s of stepsFor(template, role)) {
          const named = [...s.matchAll(/\{([A-Z_]+)\}/g)].map((m) => m[1]);
          expect(named, `${template} ${role}: ${s}`).not.toContain(role);
          for (const n of named) expect(ROLES, s).toContain(n);
        }
      }
    }
  });

  it('makes every core checklist talk to a teammate', () => {
    for (const template of ALL_TEMPLATES.filter((t) => !t.startsWith('meta_'))) {
      for (const role of ROLES) expect(stepsFor(template, role).some((s) => /\{[A-Z_]+\}|the team/.test(s)), `${template} ${role}`).toBe(true);
    }
  });
});

describe('nameRoles', () => {
  const who = (r: Role): string => `<${r.toLowerCase()}>`;

  it('replaces role tokens, also several in one step', () => {
    expect(nameRoles('Tell the {OPERATOR} and the {SAFETY_OFFICER}.', who)).toBe('Tell the <operator> and the <safety_officer>.');
    expect(nameRoles("With the {HACKER}'s log.", who)).toBe("With the <hacker>'s log.");
  });

  it('leaves unknown tokens and plain text alone', () => {
    expect(nameRoles('Ask the {JANITOR}.', who)).toBe('Ask the {JANITOR}.');
    expect(nameRoles('Read the table.', who)).toBe('Read the table.');
  });
});
