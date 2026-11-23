import fs from 'node:fs';
import path from 'node:path';
import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks';
import {
  DEFAULT_SETTINGS,
  LeaderboardSchema,
  rankTeams,
  SettingsSchema,
  type Ack,
  type AdminAudit,
  type AdminMetrics,
  type AdminState,
  type Leaderboard,
  type PlayC2SEvent,
  type SabotageId,
  type SabotageStatus,
  type Settings,
  type SettingsPatch,
} from '@scram/shared';
import { log, pruneBackups, type Clock, type Db } from './base';
import { GAME, type Config, type GameConfig } from './config';
import { countLines, emptyDialogue, loadDialogue, type Dialogue } from './dialogue';
import { loadTeamPack, type LoadedPack } from './packs';
import { Room, type MemberState, type RoomState } from './room';
import { SABOTAGE } from './sabotage.config';
import { SabotageGate } from './sabotageGate';
import { exportSeeds, importTeams, signSession, toCsv, verifyPassword, verifySession, type ImportOutcome, type TeamRow } from './teams';

export interface Transport {
  /** `to` is a member key, or null for the whole team. */
  send(teamId: number, to: string | null, event: string, payload: unknown): void;
  presence?(teamId: number, payload: unknown): void;
  kick(teamId: number, key: string, reason: string): void;
  screen(event: string, payload: unknown): void;
  admin(event: string, payload: unknown): void;
}

const NO_TRANSPORT: Transport = { send() {}, kick() {}, screen() {}, admin() {} };
const ERR_NO_TEAM: Ack = { ok: false, error: 'unknown_team' };

export class RoomManager {
  readonly rooms = new Map<number, Room>();
  readonly byKey = new Map<string, Room>();
  readonly packs = new Map<string, LoadedPack | null>();
  settings: Settings = DEFAULT_SETTINGS;
  dialogue: Dialogue = emptyDialogue();
  transport: Transport = NO_TRANSPORT;
  readonly tickStats = { lastMs: 0, maxMs: 0, samples: [] as number[] };

  lastBackupAt: number | null = null;
  lastSnapshotTime = Date.now();
  readonly events: [number, number, string, string][] = [];
  private snapshotRev = new Map<number, number>();
  private frozenBoard: Leaderboard | null = null;
  private firstBlood = false;
  private timer: NodeJS.Timeout | null = null;
  private backupTimer: NodeJS.Timeout | null = null;
  private eventLoopHistogram: IntervalHistogram = monitorEventLoopDelay({ resolution: 20 });
  /** Server-wide sabotage valves: kill switch, start cap and load shedding. */
  readonly sabotageGate = new SabotageGate();
  /** Load shedding reads the lag from its own timer, so it can pool every sample of its window; the histogram above stays cumulative for the metrics. */
  private lagTimer: NodeJS.Timeout | null = null;
  /** Time between the beats of that timer since the last `sampleLag`, ms. */
  private lagBeats: number[] = [];
  private lagBase = Infinity;
  private last = { sync: 0, snapshot: 0, feed: 0 };
  private readonly bootAt = Date.now();

  constructor(readonly db: Db, readonly clock: Clock, readonly cfg: Config, readonly game: GameConfig = GAME) {}

  // ---------------------------------------------------------------- boot and persistence

  private meta<T>(key: string): T | undefined {
    const row = this.db.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key);
    return row ? (JSON.parse(row.value) as T) : undefined;
  }

  private setMeta(key: string, value: unknown): void {
    this.db.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
  }

  init(): void {
    const stored = this.meta<Partial<Settings>>('settings') ?? {};
    const merged = SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, ...stored, abilities: { ...DEFAULT_SETTINGS.abilities, ...stored.abilities } });
    this.settings = merged.success ? merged.data : DEFAULT_SETTINGS;
    this.frozenBoard = this.meta<Leaderboard>('frozenBoard') ?? null;
    this.firstBlood = this.meta<boolean>('firstBlood') ?? false;
    // The operator's kill switch survives a restart: a laptop that was struggling must not wake up with sabotages on.
    this.sabotageGate.restore(this.meta<string[]>('sabotageOff') ?? []);
    try {
      this.dialogue = loadDialogue(this.cfg.dialogueFile);
    } catch (e) {
      log.error('dialogue file is invalid; MURPHY will use the fallback line', { error: String(e) });
    }
    this.syncTeams();
    // A board frozen by an older build lacks fields the wall display now needs: take it again from the rooms.
    if (this.frozenBoard && !LeaderboardSchema.safeParse(this.frozenBoard).success) {
      this.frozenBoard = this.settings.leaderboardFrozen ? this.liveBoard() : null;
      this.setMeta('frozenBoard', this.frozenBoard);
    }
  }

  /** Create rooms for new teams (restoring snapshots) and (re)load packs. */
  syncTeams(): void {
    for (const row of this.db.all<TeamRow>('SELECT * FROM teams ORDER BY id')) {
      try {
        this.packs.set(row.team_key, loadTeamPack(this.cfg.packsDir, row.team_key, this.cfg.allowDevPack));
      } catch (e) {
        this.packs.set(row.team_key, null);
        log.error('pack rejected', { team: row.team_key, error: String(e) });
      }
      this.db.run('INSERT OR IGNORE INTO team_state (team_id) VALUES (?)', row.id);
      const existing = this.rooms.get(row.id);
      if (existing) {
        existing.team.name = row.name;
        continue;
      }
      const team = { id: row.id, key: row.team_key, name: row.name, seed: row.seed };
      const deps = {
        clock: this.clock,
        cfg: this.cfg,
        game: this.game,
        settings: () => this.settings,
        pack: () => this.packs.get(team.key) ?? null,
        dialogue: () => this.dialogue,
        send: (to: string | null, event: string, payload: unknown) => this.transport.send(team.id, to, event, payload),
        presence: (payload: any) => this.transport.presence?.(team.id, payload),
        record: (kind: string, payload: Record<string, unknown>) => void this.events.push([Math.round(this.clock.now()), team.id, kind, JSON.stringify(payload)]),
        screen: (type: string) => this.onScreen(team.name, type),
        kick: (key: string, reason: string) => this.transport.kick(team.id, key, reason),
        hints: {
          state: () => this.hintState(team.id),
          take: () => this.takeHint(team.id),
          reset: () => this.db.run('UPDATE team_state SET hints_used = 0 WHERE team_id = ?', team.id),
        },
        closed: {
          is: () => this.db.get<{ closed_at: number | null }>('SELECT closed_at FROM team_state WHERE team_id = ?', team.id)?.closed_at != null,
          set: (closed: boolean) => this.db.run('UPDATE team_state SET closed_at = ? WHERE team_id = ?', closed ? Math.round(this.clock.now()) : null, team.id),
        },
        sabotage: {
          // The kill switch and load shedding both hold back NEW sabotages; the cap spreads the ones that are allowed.
          allowed: (id: SabotageId) => this.sabotageGate.enabled(id) && !this.sabotageGate.shed(),
          slot: () => this.sabotageGate.slot(this.clock.now()),
          started: () => this.sabotageGate.started(this.clock.now()),
          fakeVictory: {
            done: () => this.db.get<{ fake_victory_at: number | null }>('SELECT fake_victory_at FROM team_state WHERE team_id = ?', team.id)?.fake_victory_at != null,
            mark: () => this.db.run('UPDATE team_state SET fake_victory_at = ? WHERE team_id = ?', Math.round(this.clock.now()), team.id),
          },
        },
      };
      const snap = this.db.get<{ ts: number; state_json: string }>('SELECT ts, state_json FROM snapshots WHERE team_id = ?', row.id);
      let room: Room | null = null;
      if (snap) {
        try {
          const state = JSON.parse(snap.state_json) as RoomState;
          if (state.v === 1) room = Room.restore(team, deps, state, snap.ts);
        } catch (e) {
          log.error('snapshot unreadable; team starts in the lobby', { team: team.key, error: String(e) });
        }
      }
      room ??= new Room(team, deps);
      this.rooms.set(team.id, room);
      this.byKey.set(team.key, room);
    }
  }

  // ---------------------------------------------------------------- hint budget

  /** Hints a team has used and may use in total (HINTS_PER_TEAM plus what the admin added). Read from the database. */
  hintState(teamId: number): { used: number; limit: number } {
    const row = this.db.get<{ hints_used: number; hints_bonus: number }>('SELECT hints_used, hints_bonus FROM team_state WHERE team_id = ?', teamId);
    return { used: row?.hints_used ?? 0, limit: this.cfg.hintsPerTeam + (row?.hints_bonus ?? 0) };
  }

  /**
   * Spend one of a team's hints. A single conditional UPDATE: it either takes a hint that is still
   * there or changes nothing, so two requests at the same moment can never both get the last one.
   */
  takeHint(teamId: number): boolean {
    const row = this.db.get<{ hints_used: number }>(
      'UPDATE team_state SET hints_used = hints_used + 1 WHERE team_id = ? AND hints_used < ? + hints_bonus RETURNING hints_used',
      teamId, this.cfg.hintsPerTeam,
    );
    return row !== undefined;
  }

  /** Admin: give a team `add` more hints on top of its budget. */
  addHints(teamKey: string, add: number): { ok: true; hintsUsed: number; hintsLimit: number } | { ok: false; error: string } {
    const room = this.byKey.get(teamKey);
    if (!room) return { ok: false, error: 'unknown_team' };
    this.db.run('UPDATE team_state SET hints_bonus = hints_bonus + ? WHERE team_id = ?', add, room.team.id);
    room.hintsGranted(add);
    const h = this.hintState(room.team.id);
    return { ok: true, hintsUsed: h.used, hintsLimit: h.limit };
  }

  missingPacks(): string[] {
    return [...this.byKey.keys()].filter((k) => !this.packs.get(k));
  }

  /** Batched Black Box write plus a snapshot of every room that changed or is running. */
  persist(snapshots = true): void {
    const events = this.events.splice(0);
    const now = Math.round(this.clock.now());
    if (snapshots) this.lastSnapshotTime = Date.now();
    this.db.tx(() => {
      for (const e of events) this.db.run('INSERT INTO events (ts, team_id, kind, payload) VALUES (?, ?, ?, ?)', ...e);
      if (!snapshots) return;
      for (const [id, room] of this.rooms) {
        if (room.s.phase !== 'PLAYING' && this.snapshotRev.get(id) === room.s.rev) continue;
        this.snapshotRev.set(id, room.s.rev);
        this.db.run(
          'INSERT INTO snapshots (team_id, ts, state_json) VALUES (?, ?, ?) ON CONFLICT(team_id) DO UPDATE SET ts = excluded.ts, state_json = excluded.state_json',
          id, now, JSON.stringify(room.s),
        );
      }
    });
  }

  runBackup(): string | null {
    try {
      this.persist();
      const dir = path.join(this.cfg.dataDir, 'backups');
      fs.mkdirSync(dir, { recursive: true });
      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      const file = path.join(dir, `scram-backup-${ts}.db`);
      this.db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
      this.lastBackupAt = Date.now();
      pruneBackups(dir, this.cfg.backupKeep);
      log.info('database backup completed', { file, keep: this.cfg.backupKeep });
      return file;
    } catch (e) {
      log.error('database backup failed', { error: e instanceof Error ? e.message : String(e) });
      return null;
    }
  }

  backup(): string {
    const file = this.runBackup();
    if (!file) throw new Error('database backup failed');
    return file;
  }

  // ---------------------------------------------------------------- scheduler

  start(): void {
    const every = Math.max(25, this.game.tickMs / this.cfg.timeScale);
    this.timer = setInterval(() => this.tick(), every);
    let beat = performance.now();
    this.lagTimer = setInterval(() => {
      const t = performance.now();
      this.lagBeats.push(t - beat);
      beat = t;
    }, SABOTAGE.loadShed.sampleMs);
    try {
      this.eventLoopHistogram.enable();
    } catch {}
    if (this.cfg.backupEveryMin > 0) {
      const backupMs = this.cfg.backupEveryMin * 60 * 1000;
      this.backupTimer = setInterval(() => this.runBackup(), backupMs);
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.backupTimer) clearInterval(this.backupTimer);
    this.backupTimer = null;
    if (this.lagTimer) clearInterval(this.lagTimer);
    this.lagTimer = null;
    this.lagBeats = [];
    try {
      this.eventLoopHistogram.disable();
    } catch {}
  }

  /** One scheduler pass over every room. Cadences for sync, feeds and persistence run on real time. */
  tick(): void {
    const t0 = performance.now();
    const now = this.clock.now();
    for (const room of this.rooms.values()) {
      try {
        room.tick(now);
      } catch (e) {
        log.error('room tick failed', { team: room.team.key, error: e instanceof Error ? (e.stack ?? e.message) : String(e) });
      }
    }
    if (t0 - this.last.sync >= this.game.clockSyncMs) {
      this.last.sync = t0;
      for (const room of this.rooms.values()) room.syncClock();
    }
    if (t0 - this.last.feed >= 1000) {
      this.last.feed = t0;
      this.sampleLag(t0);
      this.transport.screen('grid:snapshot', this.gridSnapshot());
      this.transport.screen('leaderboard', this.leaderboard());
      this.transport.admin('admin:state', this.adminState());
      const snapshots = t0 - this.last.snapshot >= this.game.snapshotMs;
      if (snapshots) this.last.snapshot = t0;
      this.persist(snapshots);
    }
    const ms = performance.now() - t0;
    const st = this.tickStats;
    st.lastMs = ms;
    st.maxMs = Math.max(st.maxMs, ms);
    st.samples.push(ms);
    if (st.samples.length > 2000) st.samples.splice(0, 1000);
    if (ms > this.game.tickBudgetMs) log.warn('tick over budget', { ms: Math.round(ms * 10) / 10, rooms: this.rooms.size });
  }

  tickSummary(): AdminState['tick'] {
    const sorted = [...this.tickStats.samples].sort((a, b) => a - b);
    const r = (x: number): number => Math.round(x * 100) / 100;
    return { lastMs: r(this.tickStats.lastMs), maxMs: r(this.tickStats.maxMs), p95Ms: r(sorted[Math.floor(sorted.length * 0.95)] ?? 0) };
  }

  // ---------------------------------------------------------------- sabotage valves

  /**
   * Once a second: hand the load shedder how late the lag timer's beats were in the last second. `at` is real time. A beat
   * takes the whole time between two ticks of the timer, so an idle loop reads about 20 ms on Linux and 30 ms on Windows;
   * the lag is what lies above the shortest beat seen since boot.
   */
  private sampleLag(at: number): void {
    const beats = this.lagBeats;
    this.lagBeats = [];
    if (beats.length === 0) return;
    for (const b of beats) if (b < this.lagBase) this.lagBase = b;
    this.sabotageGate.recordLag(beats.map((b) => b - this.lagBase), at);
  }

  /** Admin kill switch for MURPHY's sabotages (all, or one id). Effective at once for new starts and kept over a restart. */
  setSabotage(on: boolean, id?: SabotageId): void {
    this.sabotageGate.setEnabled(on, id);
    this.setMeta('sabotageOff', this.sabotageGate.disabled());
  }

  /** End every running sabotage (all, or one id) with no penalty and no line. Returns how many were running. */
  cancelSabotages(id?: SabotageId): number {
    let n = 0;
    for (const room of this.rooms.values()) if (room.cancelSabotage(id)) n++;
    return n;
  }

  sabotageStatus(): SabotageStatus {
    const now = this.clock.now();
    const running: SabotageStatus['running'] = [];
    for (const room of this.rooms.values()) {
      const r = room.sabotageStatus(now);
      if (r) running.push({ teamKey: room.team.key, ...r });
    }
    return { ...this.sabotageGate.status(now), running };
  }

  // ---------------------------------------------------------------- players

  async login(
    email: string,
    password: string,
    username: string,
  ): Promise<{ ok: true; token: string; teamKey: string; teamName: string; username: string } | { ok: false; status: number; error: string }> {
    const row = this.db.get<TeamRow>('SELECT * FROM teams WHERE leader_email = ?', email);
    if (!row || !(await verifyPassword(row, password, this.cfg.jwtSecret))) return { ok: false, status: 401, error: 'invalid_credentials' };
    const room = this.rooms.get(row.id);
    if (!room) return { ok: false, status: 503, error: 'team_not_loaded' };
    const r = room.login(username);
    if (!r.ok) return { ok: false, status: 409, error: r.error };
    const token = signSession({ teamId: row.id, teamKey: row.team_key, username: r.username, sid: r.sid }, this.cfg.jwtSecret);
    return { ok: true, token, teamKey: row.team_key, teamName: row.name, username: r.username };
  }

  /** Resolve a session token to its room and member. Stale session ids (taken over, removed) fail. */
  auth(token: unknown): { room: Room; member: MemberState } | null {
    const sess = verifySession(token, this.cfg.jwtSecret);
    const room = sess ? this.rooms.get(sess.teamId) : undefined;
    const member = room?.member(sess!.username.toLowerCase());
    return room && member && member.sid === sess!.sid ? { room, member } : null;
  }

  handle(teamId: number, key: string, event: PlayC2SEvent, data: unknown): Ack {
    return this.rooms.get(teamId)?.handle(key, event, data) ?? ERR_NO_TEAM;
  }

  // ---------------------------------------------------------------- admin

  patchSettings(patch: SettingsPatch): Settings {
    const prev = this.settings;
    const abilities = { ...prev.abilities };
    for (const [k, v] of Object.entries(patch.abilities ?? {})) (abilities as any)[k] = { ...(abilities as any)[k], ...v };
    this.settings = SettingsSchema.parse({ ...prev, ...patch, abilities });
    this.setMeta('settings', this.settings);
    if (prev.lobbyOpen !== this.settings.lobbyOpen) for (const room of this.rooms.values()) room.reevaluate();
    if (prev.globalPaused !== this.settings.globalPaused) for (const room of this.rooms.values()) room.applyPause();
    if (prev.leaderboardFrozen !== this.settings.leaderboardFrozen) {
      this.frozenBoard = this.settings.leaderboardFrozen ? this.liveBoard() : null;
      this.setMeta('frozenBoard', this.frozenBoard);
    }
    return this.settings;
  }

  pause(paused: boolean, teamKey?: string): Ack {
    if (teamKey === undefined) {
      this.patchSettings({ globalPaused: paused });
      return { ok: true };
    }
    const room = this.byKey.get(teamKey);
    if (!room) return ERR_NO_TEAM;
    room.applyPause(paused);
    return { ok: true };
  }

  teamOp(teamKey: string, op: (room: Room) => Ack): Ack {
    const room = this.byKey.get(teamKey);
    return room ? op(room) : ERR_NO_TEAM;
  }

  announce(message: string): void {
    for (const id of this.rooms.keys()) this.transport.send(id, null, 'system:notice', { code: 'announcement', level: 'info', message });
  }

  reloadDialogue(): number {
    this.dialogue = loadDialogue(this.cfg.dialogueFile);
    return countLines(this.dialogue);
  }

  importCsv(csv: string, reset = false): ImportOutcome {
    const out = importTeams(this.db, csv, { reset, rounds: this.cfg.bcryptRounds, credentialsFile: path.join(this.cfg.dataDir, 'credentials.csv') });
    exportSeeds(this.db, path.join(this.cfg.dataDir, 'team_seeds.csv'));
    this.syncTeams();
    return out;
  }

  // ---------------------------------------------------------------- feeds

  private onScreen(teamName: string, type: string): void {
    const ts = Math.round(this.clock.now());
    if (type === 'solve') {
      if (this.firstBlood) return;
      this.firstBlood = true;
      this.setMeta('firstBlood', true);
      type = 'first_blood';
    }
    this.transport.screen('grid:event', { type, teamName, ts });
  }

  gridSnapshot() {
    const now = this.clock.now();
    const teams = [...this.rooms.values()].map((room) => {
      const s = room.summary(now);
      const status =
        s.phase === 'ENDED'
          ? s.ending === 'WIN' ? 'won' : s.ending === 'ADMIN_ABORT' ? 'aborted' : 'meltdown'
          : s.phase === 'PLAYING'
            ? s.paused ? 'paused' : s.instability >= 85 ? 'critical' : 'playing'
            : s.phase === 'COUNTDOWN' ? 'countdown' : 'lobby';
      return {
        teamName: room.team.name, status, instability: s.instability, timeRemaining: s.timeRemainingMs,
        zoneIndex: s.zoneIndex, solvedCount: s.solved, phase: s.phase, ...(s.ending ? { ending: s.ending } : {}),
      };
    });
    return { serverNow: Math.round(now), teams };
  }

  private liveBoard(): Leaderboard {
    const now = this.clock.now();
    const totals = new Map<string, number>();
    const ranked = rankTeams(
      [...this.rooms.values()].map((room) => {
        const s = room.summary(now);
        totals.set(room.team.key, s.total);
        return { teamKey: room.team.key, teamName: room.team.name, ending: s.ending, timeRemainingMs: s.timeRemainingMs, solved: s.solved, instability: s.instability, lastSolveMs: s.lastSolveMs };
      }),
    );
    return {
      frozen: this.settings.leaderboardFrozen,
      updatedAt: Math.round(now),
      rows: ranked.map((r) => ({
        rank: r.rank, teamName: r.teamName, phase: this.byKey.get(r.teamKey)!.s.phase, ending: r.ending, solved: r.solved,
        total: totals.get(r.teamKey) ?? 0, lastSolveMs: r.lastSolveMs, instability: r.instability, timeRemainingMs: r.timeRemainingMs,
      })),
    };
  }

  leaderboard(): Leaderboard {
    return this.settings.leaderboardFrozen && this.frozenBoard ? this.frozenBoard : this.liveBoard();
  }

  adminState(): AdminState {
    const now = this.clock.now();
    return {
      serverNow: Math.round(now),
      settings: this.settings,
      tick: this.tickSummary(),
      lastBackupAt: this.lastBackupAt,
      teams: [...this.rooms.values()].map((room) => {
        const s = room.summary(now);
        const hints = this.hintState(room.team.id);
        return {
          teamKey: room.team.key, teamName: room.team.name, hasPack: !!this.packs.get(room.team.key), phase: s.phase, ending: s.ending,
          paused: s.paused, instability: s.instability, timeRemainingMs: s.timeRemainingMs, zoneIndex: s.zoneIndex, solved: s.solved,
          hintsUsed: hints.used, hintsLimit: hints.limit, closed: s.closed, members: s.members,
        };
      }),
    };
  }

  health() {
    return {
      ok: true,
      uptimeSec: Math.round((Date.now() - this.bootAt) / 1000),
      rooms: this.rooms.size,
      tick: this.tickSummary(),
      lastBackupAt: this.lastBackupAt,
    };
  }

  metrics(socketCounts: { play: number; screen: number; admin: number }): AdminMetrics {
    const mem = process.memoryUsage();
    const phaseCounts = { LOBBY: 0, COUNTDOWN: 0, PLAYING: 0, ENDED: 0 };
    for (const r of this.rooms.values()) {
      phaseCounts[r.s.phase] = (phaseCounts[r.s.phase] ?? 0) + 1;
    }
    let lagP95 = 0;
    try {
      lagP95 = this.eventLoopHistogram.percentile(95) / 1e6;
    } catch {}
    let dbSize = 0;
    if (this.cfg.dbFile !== ':memory:' && fs.existsSync(this.cfg.dbFile)) {
      try {
        dbSize = fs.statSync(this.cfg.dbFile).size;
      } catch {}
    }
    return {
      sockets: socketCounts,
      teamsByPhase: phaseCounts,
      memoryMb: {
        rss: Math.round((mem.rss / 1048576) * 10) / 10,
        heapUsed: Math.round((mem.heapUsed / 1048576) * 10) / 10,
        external: Math.round((mem.external / 1048576) * 10) / 10,
      },
      eventLoopLagP95Ms: Number.isFinite(lagP95) ? Math.round(lagP95 * 10) / 10 : 0,
      snapshotAgeSec: Math.max(0, Math.round((Date.now() - this.lastSnapshotTime) / 1000)),
      lastBackupAt: this.lastBackupAt,
      eventQueueLength: this.events.length,
      dbSizeBytes: dbSize,
    };
  }

  logAdminAudit(action: string, target?: string | null, params?: unknown, ip?: string | null, source = 'rest'): void {
    const ts = Date.now();
    try {
      this.db.run(
        'INSERT INTO admin_audit (ts, action, target, params_json, ip, source) VALUES (?, ?, ?, ?, ?, ?)',
        ts,
        action,
        target ?? null,
        params !== undefined && params !== null ? JSON.stringify(params) : null,
        ip ?? null,
        source,
      );
    } catch (e) {
      log.error('failed to write admin audit', { error: String(e) });
    }
  }

  getAdminAudit(limit = 200): AdminAudit {
    const n = Math.min(Math.max(1, limit), 1000);
    try {
      const rows = this.db.all<{ id: number; ts: number; action: string; target: string | null; params_json: string | null; ip: string | null; source: string }>(
        'SELECT id, ts, action, target, params_json, ip, source FROM admin_audit ORDER BY id DESC LIMIT ?',
        n,
      );
      return {
        entries: rows.map((r) => ({
          id: r.id,
          ts: r.ts,
          action: r.action,
          target: r.target,
          params: r.params_json ? JSON.parse(r.params_json) : null,
          ip: r.ip,
          source: r.source,
        })),
      };
    } catch (e) {
      log.error('failed to query admin audit', { error: String(e) });
      return { entries: [] };
    }
  }

  // ---------------------------------------------------------------- Black Box

  /** Per-team report built from the append-only events of the latest game. Honeypot flags are for the operators only. */
  blackbox(room: Room, admin = false) {
    this.persist(false);
    const id = room.team.id;
    const rows = this.db.all<{ ts: number; kind: string; payload: string }>(
      `SELECT ts, kind, payload FROM events WHERE team_id = ? AND id >= (SELECT COALESCE(MAX(id), 0) FROM events WHERE team_id = ? AND kind = 'game_start') ORDER BY id`,
      id, id,
    ).filter((r) => admin || r.kind !== 'honeypot_hit');
    const timeline: Record<string, any>[] = rows.map((r) => ({ ts: r.ts, kind: r.kind, ...(JSON.parse(r.payload) as Record<string, unknown>) }));
    const of = (kind: string) => timeline.filter((e) => e.kind === kind);
    const wrongByPuzzle: Record<string, number> = {};
    for (const e of of('submit_wrong')) wrongByPuzzle[e.puzzleId] = (wrongByPuzzle[e.puzzleId] ?? 0) + 1;
    return {
      teamKey: room.team.key,
      teamName: room.team.name,
      ending: room.s.ending,
      timeline,
      wrongByPuzzle,
      hints: of('hint_delivered').map((e) => ({ gt: e.gt, puzzleId: e.puzzleId, tier: e.tier, badAdvice: e.bad })),
      directorEvents: of('director_event').filter((e) => e.state === 'start').map((e) => ({ gt: e.gt, id: e.id, type: e.type, targetRole: e.targetRole, targetPuzzleId: e.targetPuzzleId, magnitude: e.magnitude, durationMs: e.durationMs })),
      murphyLines: of('murphy').map((e) => ({ gt: e.gt, id: e.id, category: e.category, reveal: e.reveal })),
      concepts: of('puzzle_solved').map((e) => ({ gt: e.gt, puzzleId: e.puzzleId, title: e.title, concept: e.concept, by: e.by })),
      final: of('game_end')[0] ?? null,
    };
  }

  /** Standings with final stats for every team. */
  report() {
    const now = this.clock.now();
    const stats = new Map([...this.rooms.values()].map((room) => [room.team.key, room]));
    return rankTeams(
      [...this.rooms.values()].map((room) => {
        const s = room.summary(now);
        return { teamKey: room.team.key, teamName: room.team.name, ending: s.ending, timeRemainingMs: s.timeRemainingMs, solved: s.solved, instability: s.instability, lastSolveMs: s.lastSolveMs };
      }),
    ).map((r) => {
      const room = stats.get(r.teamKey)!;
      const d = room.s.director;
      return {
        ...r, phase: room.s.phase, wrongs: room.s.stats.wrongs, hints: room.s.stats.hints, badHints: room.s.stats.badHints,
        directorEvents: d?.history.length ?? 0, directorPointsLeft: d?.budget.points ?? null, directorLockSecondsLeft: d?.budget.lockSeconds ?? null,
      };
    });
  }

  reportCsv(): string {
    const rows = this.report();
    const cols = ['rank', 'teamKey', 'teamName', 'phase', 'ending', 'solved', 'instability', 'timeRemainingMs', 'wrongs', 'hints', 'badHints', 'directorEvents'] as const;
    return toCsv([[...cols], ...rows.map((r) => cols.map((c) => r[c] ?? ''))]);
  }
}
