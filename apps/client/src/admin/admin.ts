// Operator dashboard. Every control maps to one route of the REST catalog; the team table follows
// the `/admin` socket stream. Destructive actions ask first.
import './admin.css';
import { ROLES, type AdminAudit, type AdminMetrics, type AdminState, type Settings } from '@scram/shared';
import { io, type Socket } from 'socket.io-client';
import { api, ApiError, errorText } from '../net/api';
import { formatClock } from '../net/sync';
import { clear, confirmDialog, el, trapFocus } from '../ui/dom';

type Team = AdminState['teams'][number];
type Kind = 'good' | 'bad' | 'info';

/** Settings with their own routes and controls; the generic editor leaves them alone. */
const DEDICATED: readonly string[] = ['lobbyOpen', 'globalPaused', 'directorEnabled', 'directorIntensity'];

const time = (ms: number): string => new Date(ms).toLocaleTimeString([], { hour12: false });
const bytes = (n: number): string => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.round(n / 1024)} kB`);
const label = (key: string): string => key.replace(/([A-Z])/g, ' $1').replace(/_/g, ' ').toLowerCase();

export function startAdmin(app: HTMLElement): void {
  document.title = 'SCRAM admin';
  // The admin token is kept in memory only (never in browser storage), so a reload asks for it again.
  gate(app, null);
}

function gate(app: HTMLElement, notice: string | null): void {
  clear(app);
  const input = el('input', { class: 'input', type: 'password', id: 'adm-token', 'aria-describedby': 'adm-gate-error' });
  input.autocomplete = 'off';
  input.required = true;
  const error = el('div', { class: 'login-error', id: 'adm-gate-error', role: 'alert', text: notice ?? '' });
  const btn = el('button', { class: 'btn btn-primary', type: 'submit', text: 'Open dashboard' });
  const form = el('form', { class: 'adm-gate-form' }, el('label', { class: 'field', for: 'adm-token' }, el('span', { text: 'Admin token' }), input), error, btn);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const token = input.value.trim();
    if (!token) return;
    btn.disabled = true;
    api<AdminState>('GET', '/api/admin/state', { token }).then(
      () => dashboard(app, token),
      (err: unknown) => {
        btn.disabled = false;
        error.textContent = err instanceof ApiError && err.status === 401 ? 'That token was not accepted.' : errorText(err instanceof ApiError ? err.code : 'network');
      },
    );
  });
  app.append(el('div', { class: 'adm-gate' }, el('h1', { text: 'SCRAM admin' }), form));
  input.focus();
}

function dashboard(app: HTMLElement, token: string): void {
  clear(app);
  let state: AdminState | null = null;
  let socket: Socket | null = null;
  let closed = false;
  const timers: number[] = [];

  // ---- shell
  const conn = el('span', { class: 'adm-conn', role: 'status', text: 'Connecting' });
  const tick = el('span', { class: 'adm-tick' });
  const status = el('div', { class: 'adm-status', role: 'status', 'aria-live': 'polite' });
  const logout = el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Log out' });
  const summary = el('div', { class: 'adm-cards' });
  const globals = el('section', { class: 'adm-panel', 'aria-label': 'Event controls' });
  const teamsPanel = el('section', { class: 'adm-panel adm-teams', 'aria-label': 'Teams' });
  const settingsPanel = el('section', { class: 'adm-panel', 'aria-label': 'Settings' });
  const metricsPanel = el('section', { class: 'adm-panel', 'aria-label': 'Metrics' });
  const auditPanel = el('section', { class: 'adm-panel', 'aria-label': 'Audit log' });
  const importPanel = el('section', { class: 'adm-panel', 'aria-label': 'Import teams' });
  const root = el(
    'div',
    { class: 'adm' },
    el('header', { class: 'adm-head' }, el('h1', { text: 'SCRAM admin' }), conn, tick, el('span', { class: 'adm-spacer' }), status, logout),
    summary,
    globals,
    teamsPanel,
    el('div', { class: 'adm-cols' }, metricsPanel, settingsPanel),
    importPanel,
    auditPanel,
  );
  app.append(root);

  const flash = (text: string, kind: Kind = 'info'): void => {
    status.textContent = `${time(Date.now())}  ${text}`;
    status.dataset.kind = kind;
  };

  const leave = (notice: string | null): void => {
    if (closed) return;
    closed = true;
    for (const t of timers) window.clearInterval(t);
    socket?.removeAllListeners();
    socket?.disconnect();
    gate(app, notice);
  };
  logout.addEventListener('click', () => leave(null));

  /** Runs one admin call, reports the outcome in the status line and refreshes the audit log. */
  async function call<T>(what: string, method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown): Promise<T | null> {
    try {
      const out = await api<T>(method, path, { token, body });
      flash(`${what}: done`, 'good');
      void loadAudit();
      return out;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) leave('The admin token is no longer accepted.');
      else flash(`${what}: ${errorText(e instanceof ApiError ? e.code : 'network')}`, 'bad');
      return null;
    }
  }

  const button = (text: string, onClick: () => void, cls = ''): HTMLButtonElement => {
    const b = el('button', { class: `btn btn-small ${cls}`.trim(), type: 'button', text });
    b.addEventListener('click', onClick);
    return b;
  };

  // ---- event-wide controls
  const gateBtn = button('', () => {
    const open = !state?.settings.lobbyOpen;
    void call(open ? 'Open lobby gate' : 'Close lobby gate', 'POST', '/api/admin/gate', { open });
  });
  const pauseBtn = button('', () => {
    const paused = !state?.settings.globalPaused;
    void confirmDialog({ title: paused ? 'Pause every team?' : 'Resume every team?', body: paused ? 'All clocks stop and nobody can submit until you resume.' : 'All clocks start running again.', confirm: paused ? 'Pause all' : 'Resume all' }).then(
      (yes) => yes && void call(paused ? 'Pause all' : 'Resume all', 'POST', '/api/admin/pause', { paused }),
    );
  });
  const directorBtn = button('', () => {
    const enabled = !state?.settings.directorEnabled;
    void call(enabled ? 'Director on' : 'Director off', 'POST', '/api/admin/director', { enabled });
  });
  const intensity = el('input', { class: 'input adm-num', type: 'number', id: 'adm-intensity', 'aria-label': 'Director intensity (0.1 to 5)' });
  intensity.min = '0.1';
  intensity.max = '5';
  intensity.step = '0.1';
  const intensityBtn = button('Set intensity', () => {
    const v = Number(intensity.value);
    if (!(v >= 0.1 && v <= 5)) return flash('Intensity must be between 0.1 and 5', 'bad');
    void call(`Director intensity ${v}`, 'POST', '/api/admin/director', { intensity: v });
  });
  const freezeBtn = button('', () => {
    const leaderboardFrozen = !state?.settings.leaderboardFrozen;
    void call(leaderboardFrozen ? 'Freeze leaderboard' : 'Unfreeze leaderboard', 'PUT', '/api/admin/settings', { leaderboardFrozen });
  });
  const announce = el('input', { class: 'input', type: 'text', 'aria-label': 'Announcement to every room' });
  announce.maxLength = 500;
  announce.placeholder = 'Announcement to every room';
  const announceForm = el('form', { class: 'adm-row adm-grow' }, announce, el('button', { class: 'btn btn-small', type: 'submit', text: 'Announce' }));
  announceForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const message = announce.value.trim();
    if (!message) return;
    void call('Announcement', 'POST', '/api/admin/announce', { message }).then((ok) => ok && (announce.value = ''));
  });
  const backupInfo = el('span', { class: 'adm-dim' });
  const backupBtn = button('Back up now', () => {
    void call<{ file: string }>('Backup', 'POST', '/api/admin/backup').then((r) => r && flash(`Backup written: ${r.file}`, 'good'));
  });
  const reportBtn = button('Report CSV', () => void downloadReport());
  const dialogueBtn = button('Reload MURPHY lines', () => {
    void call<{ lines: number }>('Reload dialogue', 'POST', '/api/admin/dialogue/reload').then((r) => r && flash(`Dialogue reloaded: ${r.lines} lines`, 'good'));
  });
  globals.append(
    el('h2', { text: 'Event' }),
    el('div', { class: 'adm-row' }, gateBtn, pauseBtn, freezeBtn, el('span', { class: 'adm-sep' }), directorBtn, intensity, intensityBtn),
    el('div', { class: 'adm-row' }, announceForm),
    el('div', { class: 'adm-row' }, backupBtn, backupInfo, el('span', { class: 'adm-sep' }), reportBtn, dialogueBtn),
  );

  async function downloadReport(): Promise<void> {
    try {
      const res = await fetch('/api/admin/report?format=csv', { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new ApiError(`http_${res.status}`, res.status);
      const url = URL.createObjectURL(await res.blob());
      const a = el('a', { href: url });
      a.download = 'scram-report.csv';
      document.body.append(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10000);
      flash('Report downloaded', 'good');
    } catch (e) {
      flash(`Report: ${errorText(e instanceof ApiError ? e.code : 'network')}`, 'bad');
    }
  }

  function renderGlobals(s: AdminState): void {
    const set = s.settings;
    gateBtn.textContent = set.lobbyOpen ? 'Close lobby gate' : 'Open lobby gate';
    gateBtn.dataset.on = String(set.lobbyOpen);
    pauseBtn.textContent = set.globalPaused ? 'Resume all' : 'Pause all';
    pauseBtn.dataset.warn = String(set.globalPaused);
    directorBtn.textContent = set.directorEnabled ? 'Director: on' : 'Director: off';
    directorBtn.dataset.on = String(set.directorEnabled);
    freezeBtn.textContent = set.leaderboardFrozen ? 'Unfreeze leaderboard' : 'Freeze leaderboard';
    freezeBtn.dataset.warn = String(set.leaderboardFrozen);
    if (document.activeElement !== intensity) intensity.value = String(set.directorIntensity);
    backupInfo.textContent = s.lastBackupAt ? `Last backup ${time(s.lastBackupAt)}` : 'No backup yet in this run';
    tick.textContent = `tick ${s.tick.lastMs.toFixed(1)} ms  /  p95 ${s.tick.p95Ms.toFixed(1)}  /  max ${s.tick.maxMs.toFixed(1)}`;
    tick.dataset.warn = String(s.tick.p95Ms > 50);
  }

  function renderSummary(s: AdminState): void {
    const count = (f: (t: Team) => boolean): number => s.teams.filter(f).length;
    const cards: [string, string | number, string?][] = [
      ['Teams', s.teams.length],
      ['Lobby', count((t) => t.phase === 'LOBBY' || t.phase === 'COUNTDOWN')],
      ['Playing', count((t) => t.phase === 'PLAYING')],
      ['Critical', count((t) => t.phase === 'PLAYING' && t.instability >= 80), 'bad'],
      ['Won', count((t) => t.ending === 'WIN')],
      ['Lost', count((t) => t.phase === 'ENDED' && t.ending !== 'WIN'), 'bad'],
      ['Players online', s.teams.reduce((n, t) => n + t.members.filter((m) => m.online).length, 0)],
      ['No pack', count((t) => !t.hasPack), 'bad'],
      ['Gate', s.settings.lobbyOpen ? 'open' : 'closed'],
    ];
    clear(summary);
    for (const [name, value, kind] of cards) summary.append(el('div', { class: 'adm-card', 'data-kind': kind && value !== 0 ? kind : undefined }, el('b', { text: String(value) }), el('span', { text: name })));
  }

  // ---- teams
  const filter = el('input', { class: 'input', type: 'search', 'aria-label': 'Filter teams by name, key or player' });
  filter.placeholder = 'Filter by team, key or player';
  const phaseSel = el('select', { class: 'input adm-select', 'aria-label': 'Filter by phase' });
  for (const [v, t] of [['', 'All phases'], ['LOBBY', 'Lobby'], ['COUNTDOWN', 'Countdown'], ['PLAYING', 'Playing'], ['ENDED', 'Ended']] as const) {
    const o = el('option', { text: t });
    o.value = v;
    phaseSel.append(o);
  }
  const sortSel = el('select', { class: 'input adm-select', 'aria-label': 'Sort teams' });
  for (const [v, t] of [['key', 'Sort: key'], ['instability', 'Sort: instability'], ['time', 'Sort: time left'], ['solved', 'Sort: solved']] as const) {
    const o = el('option', { text: t });
    o.value = v;
    sortSel.append(o);
  }
  const shown = el('span', { class: 'adm-dim' });
  const tbody = el('tbody');
  const table = el(
    'table',
    { class: 'adm-table' },
    el('thead', {}, el('tr', {}, ...['Team', 'Phase', 'Instability', 'Time left', 'Zone', 'Solved', 'Hints', 'Players', 'Actions'].map((h) => el('th', { text: h })))),
    tbody,
  );
  teamsPanel.append(el('h2', { text: 'Teams' }), el('div', { class: 'adm-row' }, filter, phaseSel, sortSel, shown), el('div', { class: 'adm-scroll' }, table));
  for (const c of [filter, phaseSel, sortSel]) c.addEventListener('input', () => state && renderTeams(state));

  interface Row {
    tr: HTMLTableRowElement;
    phase: HTMLElement;
    fill: HTMLElement;
    inst: HTMLElement;
    time: HTMLElement;
    zone: HTMLElement;
    solved: HTMLElement;
    hints: HTMLElement;
    members: HTMLElement;
    actions: HTMLElement;
    minutes: HTMLInputElement;
    sig: { members: string; actions: string };
  }
  const rows = new Map<string, Row>();
  let orderSig = '';

  const teamOp = (t: Team, op: string, what: string, body?: unknown): Promise<unknown> => call(`${what} (${t.teamName})`, 'POST', `/api/admin/teams/${encodeURIComponent(t.teamKey)}/${op}`, body);
  const confirmed = (title: string, body: string, confirm: string, run: () => void): void => {
    void confirmDialog({ title, body, confirm, danger: true }).then((yes) => yes && run());
  };

  function makeRow(t: Team): Row {
    const phase = el('span', { class: 'adm-phase' });
    const fill = el('div', {});
    const inst = el('span', {});
    const minutes = el('input', { class: 'input adm-num', type: 'number', 'aria-label': `Minutes to add for ${t.teamName} (negative removes)` });
    minutes.value = '5';
    minutes.min = '-600';
    minutes.max = '600';
    const row: Row = {
      tr: el('tr'),
      phase,
      fill,
      inst,
      time: el('td', { class: 'adm-mono' }),
      zone: el('td', { class: 'adm-mono' }),
      solved: el('td', { class: 'adm-mono' }),
      hints: el('td', { class: 'adm-mono', title: 'Hints used / team budget' }),
      members: el('td', { class: 'adm-members' }),
      actions: el('td', { class: 'adm-actions' }),
      minutes,
      sig: { members: '', actions: '' },
    };
    row.tr.append(
      el('td', {}, el('div', { class: 'adm-team', text: t.teamName }), el('div', { class: 'adm-dim', text: t.teamKey })),
      el('td', {}, phase),
      el('td', {}, el('div', { class: 'adm-gauge' }, fill), inst),
      row.time,
      row.zone,
      row.solved,
      row.hints,
      row.members,
      row.actions,
    );
    return row;
  }

  function renderActions(row: Row, t: Team): void {
    clear(row.actions);
    const add = (...nodes: Node[]): void => row.actions.append(...nodes);
    if (t.phase === 'LOBBY' || t.phase === 'COUNTDOWN') add(button('Force start', () => void teamOp(t, 'force-start', 'Force start'), 'btn-primary'));
    if (t.phase === 'PLAYING') {
      add(
        button(t.paused ? 'Resume' : 'Pause', () => void call(`${t.paused ? 'Resume' : 'Pause'} (${t.teamName})`, 'POST', '/api/admin/pause', { paused: !t.paused, team: t.teamKey })),
        row.minutes,
        button('Add min', () => {
          const minutes = Number(row.minutes.value);
          if (!Number.isFinite(minutes) || minutes === 0 || Math.abs(minutes) > 600) return flash('Minutes must be between -600 and 600, not 0', 'bad');
          const run = (): void => void teamOp(t, 'time', `${minutes > 0 ? '+' : ''}${minutes} min`, { minutes });
          if (minutes < 0) confirmed(`Remove ${-minutes} minutes?`, `${t.teamName} loses ${-minutes} minutes of clock.`, 'Remove time', run);
          else run();
        }),
        button('Force end', () => confirmed(`End the game for ${t.teamName}?`, 'The game ends at once as an admin abort. This cannot be undone without a reset.', 'Force end', () => void teamOp(t, 'force-end', 'Force end')), 'btn-danger'),
      );
    }
    if (t.phase === 'ENDED') add(button('Black box', () => void showBlackBox(t)));
    // A running game is not interrupted by closing, so the button waits until the team is back in the lobby or done.
    if (t.phase !== 'PLAYING') add(button(t.closed ? 'Reopen' : 'Close', () => void teamOp(t, 'closed', t.closed ? 'Reopen' : 'Close', { closed: !t.closed }), t.closed ? 'btn-primary' : undefined));
    add(button('Reset', () => confirmed(`Reset ${t.teamName} to the lobby?`, 'All progress of this team is wiped. Its members stay.', 'Reset team', () => void teamOp(t, 'reset', 'Reset')), 'btn-ghost'));
  }

  function renderMembers(row: Row, t: Team): void {
    clear(row.members);
    if (t.members.length === 0) return void row.members.append(el('span', { class: 'adm-dim', text: 'nobody' }));
    for (const m of t.members) {
      const kick = el('button', { class: 'adm-kick', type: 'button', text: 'x', title: `Kick ${m.username}`, 'aria-label': `Kick ${m.username} from ${t.teamName}` });
      kick.addEventListener('click', () => confirmed(`Kick ${m.username}?`, `${m.username} is removed from ${t.teamName} and must log in again.`, 'Kick player', () => void teamOp(t, 'kick', `Kick ${m.username}`, { username: m.username })));
      row.members.append(
        el('span', { class: 'adm-member', 'data-online': String(m.online), title: `${m.online ? 'online' : 'offline'}${m.ready ? ', ready' : ''}` }, `${m.username}${m.role ? ` [${m.role.slice(0, 3)}]` : ''}${m.ready && t.phase === 'LOBBY' ? ' (ready)' : ''}`, kick),
      );
    }
  }

  function renderTeams(s: AdminState): void {
    const q = filter.value.trim().toLowerCase();
    const list = s.teams.filter((t) => (!phaseSel.value || t.phase === phaseSel.value) && (!q || t.teamName.toLowerCase().includes(q) || t.teamKey.toLowerCase().includes(q) || t.members.some((m) => m.username.toLowerCase().includes(q))));
    const by = sortSel.value;
    if (by === 'instability') list.sort((a, b) => b.instability - a.instability);
    else if (by === 'time') list.sort((a, b) => a.timeRemainingMs - b.timeRemainingMs);
    else if (by === 'solved') list.sort((a, b) => b.solved - a.solved);
    else list.sort((a, b) => a.teamKey.localeCompare(b.teamKey, undefined, { numeric: true }));
    shown.textContent = `${list.length} of ${s.teams.length}`;

    for (const key of [...rows.keys()]) if (!s.teams.some((t) => t.teamKey === key)) rows.delete(key);
    for (const t of list) {
      let row = rows.get(t.teamKey);
      if (!row) rows.set(t.teamKey, (row = makeRow(t)));
      const phaseText = t.phase === 'ENDED' ? (t.ending ?? 'ENDED') : t.paused ? `${t.phase} (paused)` : t.phase;
      row.phase.textContent = `${phaseText}${t.hasPack ? '' : '  NO PACK'}${t.closed ? '  CLOSED' : ''}`;
      row.phase.dataset.phase = t.phase === 'ENDED' ? (t.ending ?? 'ENDED') : t.paused ? 'PAUSED' : t.phase;
      const pct = Math.min(100, Math.max(0, t.instability));
      row.fill.style.width = `${pct}%`;
      row.fill.dataset.level = pct >= 80 ? 'bad' : pct >= 50 ? 'warn' : 'ok';
      row.inst.textContent = pct.toFixed(1);
      row.time.textContent = t.phase === 'LOBBY' ? '-' : formatClock(t.timeRemainingMs);
      // One zone per role key: past the last zone the team is on the final SCRAM.
      row.zone.textContent = t.phase === 'LOBBY' ? '-' : t.zoneIndex >= ROLES.length ? 'final' : String(t.zoneIndex + 1);
      row.solved.textContent = String(t.solved);
      row.hints.textContent = `${t.hintsUsed}/${t.hintsLimit}`;
      const msig = JSON.stringify([t.members, t.phase]);
      if (msig !== row.sig.members) {
        row.sig.members = msig;
        renderMembers(row, t);
      }
      const asig = `${t.phase}|${t.paused}|${t.closed}|${t.teamName}`;
      if (asig !== row.sig.actions) {
        row.sig.actions = asig;
        renderActions(row, t);
      }
    }
    // Rows are only re-attached when the visible order changes, so focus and hover survive the 1 s stream.
    const sig = list.map((t) => t.teamKey).join('\n');
    if (sig !== orderSig) {
      orderSig = sig;
      clear(tbody);
      for (const t of list) tbody.append(rows.get(t.teamKey)!.tr);
      if (list.length === 0) tbody.append(el('tr', {}, el('td', { class: 'adm-dim', text: s.teams.length ? 'No team matches the filter.' : 'No teams imported yet.' })));
    }
  }

  async function showBlackBox(t: Team): Promise<void> {
    const report = await call<unknown>(`Black box (${t.teamName})`, 'GET', `/api/blackbox/${encodeURIComponent(t.teamKey)}`);
    if (report) modal(`Black box: ${t.teamName}`, el('pre', { class: 'adm-pre', text: JSON.stringify(report, null, 2) }));
  }

  function modal(title: string, content: HTMLElement): void {
    const prev = document.activeElement as HTMLElement | null;
    const close = el('button', { class: 'btn btn-ghost btn-small', type: 'button', text: 'Close' });
    const box = el('div', { class: 'dialog adm-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, el('div', { class: 'adm-row' }, el('h2', { class: 'dialog-title', text: title }), el('span', { class: 'adm-spacer' }), close), content);
    const back = el('div', { class: 'dialog-back' }, box);
    const release = trapFocus(box);
    const done = (): void => {
      release();
      back.remove();
      prev?.focus?.();
    };
    close.addEventListener('click', done);
    back.addEventListener('mousedown', (e) => e.target === back && done());
    back.addEventListener('keydown', (e) => e.key === 'Escape' && done());
    document.body.append(back);
    close.focus();
  }

  // ---- settings (everything without a dedicated control)
  const settingsForm = el('form', { class: 'adm-settings' });
  const settingsSave = el('button', { class: 'btn btn-small btn-primary', type: 'submit', text: 'Save settings' });
  const settingsReset = button('Discard edits', () => state && fillSettings(state.settings, true), 'btn-ghost');
  settingsPanel.append(el('h2', { text: 'Settings' }), settingsForm, el('div', { class: 'adm-row' }, settingsSave, settingsReset));
  settingsSave.setAttribute('form', 'adm-settings');
  settingsForm.id = 'adm-settings';
  const fields = new Map<string, HTMLInputElement>();
  let settingsDirty = false;

  function field(path: string, value: boolean | number): HTMLElement {
    const input = el('input', { class: typeof value === 'boolean' ? 'adm-check' : 'input adm-num', type: typeof value === 'boolean' ? 'checkbox' : 'number', id: `adm-set-${path}` });
    if (typeof value === 'number') input.step = 'any';
    input.addEventListener('input', () => (settingsDirty = true));
    fields.set(path, input);
    return el('label', { class: 'adm-field', for: input.id }, el('span', { text: label(path.split('.').pop()!) }), input);
  }

  function fillSettings(set: Settings, force = false): void {
    if (fields.size === 0) {
      const general = el('fieldset', {}, el('legend', { text: 'Game' }));
      for (const [k, v] of Object.entries(set)) if (!DEDICATED.includes(k) && (typeof v === 'boolean' || typeof v === 'number')) general.append(field(k, v));
      settingsForm.append(general);
      for (const [id, cfg] of Object.entries(set.abilities)) {
        const fs = el('fieldset', {}, el('legend', { text: `Ability: ${label(id)}` }));
        for (const [k, v] of Object.entries(cfg)) if (typeof v === 'number') fs.append(field(`abilities.${id}.${k}`, v));
        settingsForm.append(fs);
      }
    }
    // The stream must not overwrite what the operator is typing.
    if (settingsDirty && !force) return;
    settingsDirty = false;
    for (const [path, input] of fields) {
      const v = path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], set);
      if (input.type === 'checkbox') input.checked = v === true;
      else input.value = String(v ?? '');
    }
  }

  settingsForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!state) return;
    const patch: Record<string, unknown> = {};
    const changed: string[] = [];
    for (const [path, input] of fields) {
      const keys = path.split('.');
      const old = keys.reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], state.settings);
      const next = input.type === 'checkbox' ? input.checked : Number(input.value);
      if (next === old) continue;
      if (typeof next === 'number' && (input.value.trim() === '' || !Number.isFinite(next))) return flash(`Settings: ${label(keys[keys.length - 1]!)} is not a number`, 'bad');
      changed.push(`${label(keys[keys.length - 1]!)} = ${next}`);
      let at = patch;
      for (const k of keys.slice(0, -1)) at = (at[k] ??= {}) as Record<string, unknown>;
      at[keys[keys.length - 1]!] = next;
    }
    if (changed.length === 0) return flash('Settings: nothing changed');
    void confirmDialog({ title: 'Save settings?', body: `Applies to every team at once: ${changed.join(', ')}.`, confirm: 'Save' }).then(async (yes) => {
      if (!yes) return;
      const out = await call<Settings>('Save settings', 'PUT', '/api/admin/settings', patch);
      if (out) fillSettings(out, true);
    });
  });

  // ---- metrics
  const metricsBody = el('dl', { class: 'adm-metrics' });
  metricsPanel.append(el('h2', { text: 'Metrics' }), metricsBody);
  async function loadMetrics(): Promise<void> {
    let m: AdminMetrics;
    try {
      m = await api<AdminMetrics>('GET', '/api/admin/metrics', { token });
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) leave('The admin token is no longer accepted.');
      return;
    }
    const items: [string, string, boolean?][] = [
      ['Sockets', `${m.sockets.play} play  /  ${m.sockets.screen} screen  /  ${m.sockets.admin} admin`],
      ['Teams by phase', `${m.teamsByPhase.LOBBY} lobby  /  ${m.teamsByPhase.COUNTDOWN} countdown  /  ${m.teamsByPhase.PLAYING} playing  /  ${m.teamsByPhase.ENDED} ended`],
      ['Memory', `rss ${m.memoryMb.rss.toFixed(0)} MB  /  heap ${m.memoryMb.heapUsed.toFixed(0)} MB  /  external ${m.memoryMb.external.toFixed(0)} MB`],
      ['Event loop lag p95', `${m.eventLoopLagP95Ms.toFixed(1)} ms`, m.eventLoopLagP95Ms > 50],
      ['Snapshot age', `${m.snapshotAgeSec.toFixed(0)} s`, m.snapshotAgeSec > 120],
      ['Event queue', String(m.eventQueueLength), m.eventQueueLength > 500],
      ['Database size', bytes(m.dbSizeBytes)],
      ['Last backup', m.lastBackupAt ? time(m.lastBackupAt) : 'none in this run', !m.lastBackupAt],
    ];
    clear(metricsBody);
    for (const [k, v, warn] of items) metricsBody.append(el('dt', { text: k }), el('dd', { text: v, 'data-warn': warn ? 'true' : undefined }));
  }

  // ---- audit log
  const auditBody = el('tbody');
  auditPanel.append(
    el('h2', { text: 'Audit log' }),
    el('div', { class: 'adm-scroll adm-audit' }, el('table', { class: 'adm-table' }, el('thead', {}, el('tr', {}, ...['Time', 'Action', 'Target', 'Details', 'Source', 'IP'].map((h) => el('th', { text: h })))), auditBody)),
  );
  let auditSig = '';
  async function loadAudit(): Promise<void> {
    let a: AdminAudit;
    try {
      a = await api<AdminAudit>('GET', '/api/admin/audit?limit=100', { token });
    } catch {
      return;
    }
    const sig = `${a.entries.length}:${a.entries[0]?.id}`;
    if (sig === auditSig) return;
    auditSig = sig;
    clear(auditBody);
    for (const e of a.entries) {
      const details = e.params === null || e.params === undefined ? '' : JSON.stringify(e.params);
      auditBody.append(el('tr', {}, el('td', { class: 'adm-mono', text: time(e.ts) }), el('td', { text: e.action }), el('td', { text: e.target ?? '' }), el('td', { class: 'adm-mono adm-details', text: details.slice(0, 200), title: details.slice(0, 600) }), el('td', { text: e.source }), el('td', { class: 'adm-mono', text: e.ip ?? '' })));
    }
    if (a.entries.length === 0) auditBody.append(el('tr', {}, el('td', { class: 'adm-dim', text: 'No operator actions yet.' })));
  }

  // ---- import
  const csv = el('textarea', { class: 'input adm-csv', id: 'adm-csv', 'aria-label': 'Teams CSV' });
  csv.maxLength = 90000;
  csv.spellcheck = false;
  csv.placeholder = 'Paste the teams CSV here (same columns as npm run import-teams)';
  const resetBox = el('input', { class: 'adm-check', type: 'checkbox', id: 'adm-import-reset' });
  const importOut = el('div', { class: 'adm-dim', role: 'status' });
  const importBtn = button('Import teams', () => {
    const text = csv.value;
    if (!text.trim()) return flash('Import: paste a CSV first', 'bad');
    const run = async (): Promise<void> => {
      const r = await call<{ created: number; updated: number; unchanged: number; errors: { row: number; error: string }[] }>('Import teams', 'POST', '/api/admin/import-teams', { csv: text, reset: resetBox.checked });
      if (!r) return;
      importOut.textContent = `Created ${r.created}, updated ${r.updated}, unchanged ${r.unchanged}.${r.errors.length ? ` Errors: ${r.errors.map((x) => `row ${x.row}: ${x.error}`).join('; ')}` : ''}`;
    };
    if (resetBox.checked) confirmed('Import with reset?', 'Reset replaces the existing team list before importing. Teams missing from the CSV are removed.', 'Reset and import', () => void run());
    else void run();
  });
  importPanel.append(el('h2', { text: 'Import teams' }), csv, el('div', { class: 'adm-row' }, importBtn, el('label', { class: 'adm-field', for: 'adm-import-reset' }, resetBox, el('span', { text: 'reset existing teams first' })), importOut));

  // ---- stream
  function apply(s: AdminState): void {
    if (!s || !Array.isArray(s.teams) || !s.settings) return;
    state = s;
    renderGlobals(s);
    renderSummary(s);
    renderTeams(s);
    fillSettings(s.settings);
  }

  socket = io('/admin', { auth: { token }, transports: ['websocket', 'polling'], reconnectionDelay: 500, reconnectionDelayMax: 5000 });
  const live = socket;
  live.on('connect', () => {
    conn.textContent = 'Live';
    conn.dataset.state = 'on';
  });
  live.on('disconnect', (reason) => {
    conn.textContent = 'Reconnecting';
    conn.dataset.state = 'off';
    if (reason === 'io server disconnect') window.setTimeout(() => !closed && live.connect(), 1000);
  });
  live.on('connect_error', (err: Error) => {
    if (err.message === 'unauthorized') return leave('The admin token is no longer accepted.');
    conn.textContent = 'Reconnecting';
    conn.dataset.state = 'off';
  });
  live.on('admin:state', apply);

  void loadMetrics();
  void loadAudit();
  timers.push(window.setInterval(() => void loadMetrics(), 5000), window.setInterval(() => void loadAudit(), 10000));
}
