import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/base';
import { exportSeeds, importTeams, parseCsv, type TeamRow } from '../src/teams';
import { harness, tmpDir } from './helpers';

describe('database migration', () => {
  it('adds team_state.fake_victory_at to an older database, keeps its rows, and is harmless the second time', () => {
    const file = path.join(tmpDir(), 'older.db');
    const old = new Database(file);
    old.exec('CREATE TABLE team_state (team_id INTEGER PRIMARY KEY, hints_used INTEGER NOT NULL DEFAULT 0, hints_bonus INTEGER NOT NULL DEFAULT 0, closed_at INTEGER)');
    old.exec('INSERT INTO team_state (team_id, hints_used, hints_bonus, closed_at) VALUES (7, 3, 2, 12345)');
    old.close();
    for (let pass = 0; pass < 2; pass++) {
      const db = openDb(file);
      expect(db.all<{ name: string }>('PRAGMA table_info(team_state)').map((c) => c.name)).toContain('fake_victory_at');
      expect(db.get('SELECT * FROM team_state WHERE team_id = 7')).toEqual({ team_id: 7, hints_used: 3, hints_bonus: 2, closed_at: 12345, fake_victory_at: null });
      db.close();
    }
  });

  it('gives a brand new database the column too', () => {
    const db = openDb(':memory:');
    expect(db.all<{ name: string }>('PRAGMA table_info(team_state)').map((c) => c.name)).toEqual(['team_id', 'hints_used', 'hints_bonus', 'closed_at', 'fake_victory_at']);
  });
});

describe('CSV team import', () => {
  const csv = [
    'team_name,leader_email,password',
    'Alpha Squad,alpha@x.io,',
    ',empty@x.io,',
    'Beta,not-an-email,',
    'alpha  squad,other@x.io,',
    'Gamma,ALPHA@x.io,',
    '"Delta, Inc",delta@x.io,my-pass',
  ].join('\n');

  it('validates rows, reports per-row errors and stores only bcrypt hashes', () => {
    const db = openDb(':memory:');
    const file = path.join(tmpDir(), 'credentials.csv');
    const out = importTeams(db, csv, { rounds: 4, credentialsFile: file });
    expect(out.created).toBe(2);
    expect(out.errors.map((e) => e.row)).toEqual([3, 4, 5, 6]);
    expect(out.errors.map((e) => e.error).join('|')).toMatch(/empty team_name.*malformed.*duplicate team_name.*duplicate leader_email/);
    const teams = db.all<TeamRow>('SELECT * FROM teams ORDER BY team_key');
    expect(teams.map((t) => t.team_key)).toEqual(['alpha-squad', 'delta-inc']);
    expect(teams.every((t) => t.password_hash.startsWith('$2') && t.seed >= 0 && t.seed < 2 ** 32)).toBe(true);
    const creds = parseCsv(fs.readFileSync(file, 'utf8'));
    expect(creds[1][3]).toMatch(/^[a-z]+-[a-z]+-\d\d$/);
    expect(creds[2]).toEqual(['delta-inc', 'Delta, Inc', 'delta@x.io', 'my-pass']);
  });

  it('is idempotent: passwords survive a re-import and change only with reset', () => {
    const db = openDb(':memory:');
    const file = path.join(tmpDir(), 'credentials.csv');
    importTeams(db, csv, { rounds: 4, credentialsFile: file });
    const before = db.all<TeamRow>('SELECT * FROM teams ORDER BY id');
    const first = fs.readFileSync(file, 'utf8');
    const again = importTeams(db, csv, { rounds: 4, credentialsFile: file });
    expect(again).toMatchObject({ created: 0, updated: 0, unchanged: 2 });
    expect(db.all<TeamRow>('SELECT * FROM teams ORDER BY id')).toEqual(before);
    expect(fs.readFileSync(file, 'utf8')).toBe(first);
    const reset = importTeams(db, csv, { rounds: 4, credentialsFile: file, reset: true });
    expect(reset.updated).toBe(2);
    const after = db.all<TeamRow>('SELECT * FROM teams ORDER BY id');
    expect(after[0].password_hash).not.toBe(before[0].password_hash);
    expect(after.map((t) => t.seed)).toEqual(before.map((t) => t.seed));
  });

  it('exports team seeds for the generator', () => {
    const db = openDb(':memory:');
    importTeams(db, csv, { rounds: 4, credentialsFile: null });
    const file = path.join(tmpDir(), 'team_seeds.csv');
    expect(exportSeeds(db, file)).toBe(2);
    const rows = parseCsv(fs.readFileSync(file, 'utf8'));
    expect(rows[0]).toEqual(['team_key', 'seed']);
    expect(rows[1][0]).toBe('alpha-squad');
  });
});

describe('login and sessions', () => {
  it('rejects bad credentials and accepts good ones', async () => {
    const h = harness();
    expect(await h.mgr.login('lead1@x.io', 'wrong', 'Asha')).toMatchObject({ ok: false, status: 401 });
    expect(await h.mgr.login('nobody@x.io', 'pw-1', 'Asha')).toMatchObject({ ok: false, status: 401 });
    const r = await h.mgr.login('lead1@x.io', 'pw-1', 'Asha');
    expect(r.ok && h.mgr.auth(r.token)?.member.username).toBe('Asha');
  });

  it('treats usernames case-insensitively and takes over a connected session', async () => {
    const h = harness();
    const first = await h.mgr.login('lead1@x.io', 'pw-1', 'Asha');
    h.room().connect('asha');
    const second = await h.mgr.login('lead1@x.io', 'pw-1', 'ASHA');
    expect(h.room().s.members).toHaveLength(1);
    expect(h.kicked).toEqual([{ key: 'asha', reason: 'logged_in_elsewhere' }]);
    expect(first.ok && h.mgr.auth(first.token)).toBeNull();
    expect(second.ok && h.mgr.auth(second.token)?.member.key).toBe('asha');
  });

  it('caps the team at MAX_TEAM_SIZE', async () => {
    const h = harness();
    for (const u of ['p1', 'p2', 'p3', 'p4']) await h.join(u);
    expect(await h.mgr.login('lead1@x.io', 'pw-1', 'p5')).toMatchObject({ ok: false, status: 409, error: 'team_full' });
  });
});

describe('lobby', () => {
  it('allows at most one member per role', async () => {
    const h = harness();
    const a = await h.join('aa', 'ENGINEER');
    const b = await h.join('bb');
    expect(h.act(b, 'lobby:claimRole', { role: 'ENGINEER' })).toMatchObject({ ok: false, error: 'role_taken' });
    expect(h.act(a, 'lobby:releaseRole')).toEqual({ ok: true });
    expect(h.act(b, 'lobby:claimRole', { role: 'ENGINEER' })).toEqual({ ok: true });
    expect(h.act(a, 'lobby:ready', { ready: true })).toMatchObject({ ok: false, error: 'role_required' });
  });

  it('starts a 5 s countdown only with the gate open and everyone present ready, and cancels on any change', async () => {
    const h = harness();
    const a = await h.join('aa', 'ENGINEER');
    const b = await h.join('bb', 'HACKER');
    h.act(a, 'lobby:ready', { ready: true });
    h.act(b, 'lobby:ready', { ready: true });
    expect(h.room().s.phase).toBe('LOBBY'); // gate closed
    h.mgr.patchSettings({ lobbyOpen: true });
    expect(h.room().s.phase).toBe('COUNTDOWN');
    expect(h.last('lobby:countdown').endsAt).toBe(h.clock.now() + 5000);

    h.act(b, 'lobby:ready', { ready: false });
    expect(h.room().s.phase).toBe('LOBBY');
    expect(h.last('lobby:countdown')).toEqual({ endsAt: null });
    h.act(b, 'lobby:ready', { ready: true });
    h.run(3000);

    const c = await h.join('cc'); // a join cancels, and the newcomer is not ready
    expect(h.room().s.phase).toBe('LOBBY');
    h.act(c, 'lobby:claimRole', { role: 'OPERATOR' });
    h.act(c, 'lobby:ready', { ready: true });
    expect(h.room().s.phase).toBe('COUNTDOWN');
    h.mgr.patchSettings({ lobbyOpen: false }); // closing the gate cancels
    expect(h.room().s.phase).toBe('LOBBY');
    h.mgr.patchSettings({ lobbyOpen: true });
    h.run(4750);
    expect(h.room().s.phase).toBe('COUNTDOWN');
    h.run(250);
    expect(h.room().s.phase).toBe('PLAYING');
    expect(h.room().s.startedAt).toBe(h.clock.now());
  });

  it('needs MIN_TEAM_SIZE connected members', async () => {
    const h = harness();
    const a = await h.join('aa', 'ENGINEER');
    h.mgr.patchSettings({ lobbyOpen: true });
    h.act(a, 'lobby:ready', { ready: true });
    expect(h.room().s.phase).toBe('LOBBY');
  });

  it('removes disconnected lobby players after the 30 s grace and frees their role', async () => {
    const h = harness();
    await h.join('aa', 'ENGINEER');
    const b = await h.join('bb', 'HACKER');
    h.room().disconnect(b);
    h.run(29000, 1000);
    expect(h.room().s.members).toHaveLength(2);
    h.room().connect(b); // reconnect inside the grace keeps the slot and role
    h.run(60000, 1000);
    expect(h.room().member(b)?.role).toBe('HACKER');
    h.room().disconnect(b);
    h.run(31000, 1000);
    expect(h.room().s.members.map((m) => m.key)).toEqual(['aa']);
  });

  it('keeps disconnected players in their slot during PLAYING and resumes them on reconnect', async () => {
    const h = harness();
    const p = await h.startGame();
    const token = await h.mgr.login('lead1@x.io', 'pw-1', 'playera');
    h.room().disconnect(p.ENGINEER);
    h.run(120000, 1000);
    expect(h.room().member(p.ENGINEER)?.role).toBe('ENGINEER');
    expect(h.view(p.OPERATOR).members.find((m) => m.username === 'playera')?.online).toBe(false);
    h.room().connect(p.ENGINEER);
    expect(token.ok && h.mgr.auth(token.token)?.member.role).toBe('ENGINEER');
    expect(h.last('room:view', p.ENGINEER).you.role).toBe('ENGINEER');
  });
});
