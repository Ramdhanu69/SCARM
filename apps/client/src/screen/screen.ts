// The venue wall display: team grid, leaderboard with a top-three spotlight, the event clock and
// full-width banners for wins and meltdowns. Read-only, no input, reconnects on its own.
import './screen.css';
import { ROLES, type Leaderboard } from '@scram/shared';
import { io } from 'socket.io-client';
import { gaugeColor } from '../gfx/palette';
import { api } from '../net/api';
import { formatClock } from '../net/sync';
import { clear, el } from '../ui/dom';

type Status = 'lobby' | 'countdown' | 'playing' | 'critical' | 'paused' | 'won' | 'meltdown' | 'aborted';
interface GridTeam {
  teamName: string;
  status: Status;
  instability: number;
  timeRemaining: number;
  zoneIndex: number;
  solvedCount: number;
}
type EventType = 'meltdown' | 'zone_clear' | 'win' | 'first_blood' | 'near_meltdown';
interface WallEvent {
  type: EventType;
  teamName: string;
}

const STATUS_TEXT: Record<Status, string> = {
  lobby: 'Lobby',
  countdown: 'Starting',
  playing: 'Running',
  critical: 'Critical',
  paused: 'Paused',
  won: 'Secured',
  meltdown: 'Meltdown',
  aborted: 'Aborted',
};
const EVENT_TEXT: Record<EventType, { title: string; kind: 'good' | 'bad' | 'warn' | 'info'; ms: number }> = {
  win: { title: 'Reactor secured', kind: 'good', ms: 8000 },
  meltdown: { title: 'Meltdown', kind: 'bad', ms: 8000 },
  near_meltdown: { title: 'Core critical', kind: 'warn', ms: 4000 },
  zone_clear: { title: 'Zone cleared', kind: 'info', ms: 4000 },
  first_blood: { title: 'First solve of the night', kind: 'info', ms: 5000 },
};
const RUNNING: readonly Status[] = ['playing', 'critical'];
const LIST_ROWS = 9;

const str = (v: unknown, max = 60): string => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export function startScreen(app: HTMLElement): void {
  document.title = 'SCRAM wall display';
  const clock = el('div', { class: 'wall-clock', role: 'timer', 'aria-label': 'Time left' });
  const clockLabel = el('div', { class: 'wall-clock-label' });
  const counts = el('div', { class: 'wall-counts' });
  const grid = el('section', { class: 'wall-grid', 'aria-label': 'Teams' });
  const spotlight = el('div', { class: 'wall-spot' });
  const list = el('div', { class: 'wall-list' });
  const frozen = el('span', { class: 'wall-frozen', text: 'Standings frozen', hidden: true });
  const ticker = el('div', { class: 'wall-ticker', 'aria-live': 'off' });
  const join = el('div', { class: 'wall-join' });
  const conn = el('div', { class: 'wall-conn', role: 'status' });
  const bannerTeam = el('div', { class: 'wall-banner-team' });
  const bannerTitle = el('div', { class: 'wall-banner-title' });
  const banner = el('div', { class: 'wall-banner', role: 'status', hidden: true }, bannerTeam, bannerTitle);
  const notice = el('div', { class: 'wall-notice', hidden: true });
  app.append(
    el(
      'div',
      { class: 'wall' },
      el('header', { class: 'wall-head' }, el('div', { class: 'wall-brand' }, el('h1', { text: 'SCRAM' }), counts), el('div', { class: 'wall-time' }, clockLabel, clock), el('div', { class: 'wall-meta' }, join, conn)),
      el('main', { class: 'wall-main' }, grid, el('aside', { class: 'wall-side', 'aria-label': 'Leaderboard' }, el('div', { class: 'wall-side-head' }, el('h2', { text: 'Leaderboard' }), frozen), spotlight, list)),
      el('footer', { class: 'wall-foot' }, ticker),
      banner,
      notice,
    ),
  );

  let teams: GridTeam[] = [];
  let receivedAt = performance.now();
  let gridSig = '';
  let boardSig = '';
  const tiles = new Map<string, { root: HTMLElement; status: HTMLElement; fill: HTMLElement; num: HTMLElement; info: HTMLElement }>();
  const queue: WallEvent[] = [];
  const recent: string[] = [];
  let bannerUntil = 0;

  // ---- grid
  function layout(n: number): void {
    const cols = Math.min(10, Math.max(2, Math.ceil(Math.sqrt(n * 2))));
    grid.style.setProperty('--cols', String(cols));
    grid.style.setProperty('--rows', String(Math.max(1, Math.ceil(n / cols))));
  }

  function renderGrid(): void {
    const sig = teams.map((t) => t.teamName).join('\n');
    if (sig !== gridSig) {
      gridSig = sig;
      tiles.clear();
      clear(grid);
      layout(teams.length);
      for (const t of teams) {
        const status = el('span', { class: 'tile-status' });
        const fill = el('div', { class: 'tile-fill' });
        const n = el('span', { class: 'tile-num' });
        const info = el('div', { class: 'tile-info' });
        const root = el('div', { class: 'tile' }, el('div', { class: 'tile-name', text: t.teamName }), status, el('div', { class: 'tile-gauge' }, fill, n), info);
        tiles.set(t.teamName, { root, status, fill, num: n, info });
        grid.append(root);
      }
      if (teams.length === 0) grid.append(el('div', { class: 'wall-empty', text: 'No teams loaded yet' }));
    }
    const tally: Record<string, number> = {};
    for (const t of teams) {
      tally[t.status] = (tally[t.status] ?? 0) + 1;
      const tile = tiles.get(t.teamName);
      if (!tile) continue;
      const pct = Math.min(100, Math.max(0, t.instability));
      tile.root.dataset.status = t.status;
      tile.status.textContent = STATUS_TEXT[t.status];
      tile.fill.style.width = `${pct.toFixed(1)}%`;
      tile.fill.style.background = gaugeColor(pct);
      tile.num.textContent = t.status === 'lobby' || t.status === 'countdown' ? '' : `${Math.round(pct)}%`;
      tile.info.textContent = t.status === 'lobby' || t.status === 'countdown' ? 'Waiting' : `${t.zoneIndex >= ROLES.length ? 'Final' : `Zone ${t.zoneIndex + 1}`}  /  ${t.solvedCount} solved`;
    }
    const running = (tally.playing ?? 0) + (tally.critical ?? 0);
    const parts = [`${teams.length} teams`, `${running} running`];
    if (tally.critical) parts.push(`${tally.critical} critical`);
    if (tally.won) parts.push(`${tally.won} secured`);
    if (tally.meltdown) parts.push(`${tally.meltdown} lost`);
    counts.textContent = parts.join('  /  ');
  }

  // ---- clock: the longest time any running team still has, counted down locally between snapshots
  function renderClock(): void {
    const running = teams.filter((t) => RUNNING.includes(t.status));
    if (running.length > 0) {
      const left = Math.max(...running.map((t) => t.timeRemaining)) - (performance.now() - receivedAt);
      clock.textContent = formatClock(left);
      clockLabel.textContent = 'Time left';
      clock.dataset.low = String(left < 10 * 60000);
      return;
    }
    clock.dataset.low = 'false';
    const any = (s: Status): boolean => teams.some((t) => t.status === s);
    if (any('paused')) {
      clock.textContent = formatClock(Math.max(...teams.filter((t) => t.status === 'paused').map((t) => t.timeRemaining)));
      clockLabel.textContent = 'Paused';
    } else if (any('countdown')) {
      clock.textContent = 'GO';
      clockLabel.textContent = 'Teams are starting';
    } else if (teams.length > 0 && teams.every((t) => t.status === 'won' || t.status === 'meltdown' || t.status === 'aborted')) {
      clock.textContent = 'FINAL';
      clockLabel.textContent = 'All reactors accounted for';
    } else {
      clock.textContent = 'STAND BY';
      clockLabel.textContent = teams.length ? 'Waiting for teams to start' : 'Connecting';
    }
  }

  // ---- leaderboard
  function renderBoard(b: Leaderboard): void {
    frozen.hidden = !b.frozen;
    const rows = b.rows.slice(0, 3 + LIST_ROWS);
    const sig = JSON.stringify(rows.map((r) => [r.rank, r.teamName, r.ending, r.solved, Math.round(r.instability), Math.floor(r.timeRemainingMs / 1000)]));
    if (sig === boardSig) return;
    boardSig = sig;
    clear(spotlight);
    clear(list);
    const endText = (e: string | null): string => (e === 'WIN' ? 'Secured' : e === null ? '' : e === 'ADMIN_ABORT' ? 'Aborted' : 'Meltdown');
    for (const r of rows.slice(0, 3)) {
      spotlight.append(
        el(
          'div',
          { class: 'spot', 'data-rank': String(r.rank), 'data-ending': r.ending ?? '' },
          el('div', { class: 'spot-rank', text: String(r.rank) }),
          el('div', { class: 'spot-body' }, el('div', { class: 'spot-name', text: r.teamName }), el('div', { class: 'spot-stats', text: `${r.solved} solved  /  ${Math.round(r.instability)}%  /  ${r.ending ? endText(r.ending) : formatClock(r.timeRemainingMs)}` })),
        ),
      );
    }
    for (const r of rows.slice(3)) {
      list.append(
        el('div', { class: 'row-lb', 'data-ending': r.ending ?? '' }, el('span', { class: 'lb-rank', text: String(r.rank) }), el('span', { class: 'lb-name', text: r.teamName }), el('span', { class: 'lb-solved', text: `${r.solved}` }), el('span', { class: 'lb-state', text: r.ending ? endText(r.ending) : `${Math.round(r.instability)}%` })),
      );
    }
    if (rows.length === 0) spotlight.append(el('div', { class: 'wall-empty', text: 'No standings yet' }));
  }

  // ---- banners
  function nextBanner(now: number): void {
    if (now < bannerUntil) return;
    const ev = queue.shift();
    if (!ev) {
      banner.hidden = true;
      return;
    }
    const info = EVENT_TEXT[ev.type];
    bannerTeam.textContent = ev.teamName;
    bannerTitle.textContent = info.title;
    banner.dataset.kind = info.kind;
    banner.hidden = false;
    // Restart the entry animation for back-to-back banners.
    banner.classList.remove('is-in');
    void banner.offsetWidth;
    banner.classList.add('is-in');
    bannerUntil = now + info.ms;
  }

  function pushEvent(ev: WallEvent): void {
    const big = ev.type === 'win' || ev.type === 'meltdown';
    // A burst of small events must never delay an ending by more than a few seconds.
    if (!big && queue.length >= 4) return;
    // Endings go ahead of any small events still waiting.
    const firstSmall = queue.findIndex((q) => q.type !== 'win' && q.type !== 'meltdown');
    if (big && firstSmall >= 0) queue.splice(firstSmall, 0, ev);
    else queue.push(ev);
    recent.unshift(`${ev.teamName}: ${EVENT_TEXT[ev.type].title}`);
    recent.length = Math.min(recent.length, 4);
    clear(ticker);
    for (const line of recent) ticker.append(el('span', { text: line }));
  }

  // ---- socket
  const key = new URLSearchParams(location.search).get('key');
  const socket = io('/screen', { auth: key ? { key } : {}, transports: ['websocket', 'polling'], reconnectionDelay: 500, reconnectionDelayMax: 5000 });
  const setConn = (text: string, state: 'on' | 'off'): void => {
    conn.textContent = text;
    conn.dataset.state = state;
  };
  setConn('Connecting', 'off');
  socket.on('connect', () => {
    setConn('Live', 'on');
    notice.hidden = true;
  });
  socket.on('disconnect', (reason) => {
    setConn('Reconnecting', 'off');
    if (reason === 'io server disconnect') window.setTimeout(() => socket.connect(), 1000);
  });
  socket.on('connect_error', (err: Error) => {
    if (err.message !== 'unauthorized') return setConn('Reconnecting', 'off');
    socket.io.opts.reconnection = false;
    setConn('Locked', 'off');
    notice.hidden = false;
    notice.textContent = 'This display needs its key. Open /screen?key=YOUR_SCREEN_KEY';
  });
  socket.on('grid:snapshot', (p: unknown) => {
    const raw = (p as { teams?: unknown } | null)?.teams;
    if (!Array.isArray(raw)) return;
    teams = raw
      .filter((t): t is Record<string, unknown> => !!t && typeof t === 'object' && typeof (t as { teamName?: unknown }).teamName === 'string')
      .map((t) => ({
        teamName: str(t.teamName),
        status: (str(t.status) in STATUS_TEXT ? str(t.status) : 'lobby') as Status,
        instability: num(t.instability),
        timeRemaining: num(t.timeRemaining),
        zoneIndex: num(t.zoneIndex),
        solvedCount: num(t.solvedCount),
      }));
    receivedAt = performance.now();
    renderGrid();
    renderClock();
  });
  socket.on('leaderboard', (b: Leaderboard) => {
    if (b && Array.isArray(b.rows)) renderBoard(b);
  });
  socket.on('grid:event', (e: unknown) => {
    const type = str((e as { type?: unknown } | null)?.type);
    const teamName = str((e as { teamName?: unknown } | null)?.teamName);
    if (type in EVENT_TEXT && teamName) pushEvent({ type: type as EventType, teamName });
  });

  window.setInterval(() => {
    renderClock();
    nextBanner(performance.now());
  }, 250);

  // Where players point their browsers. Public endpoint; failure just leaves the corner empty.
  api<{ urls: string[] }>('GET', '/api/join-info').then(
    (info) => {
      const url = Array.isArray(info?.urls) ? info.urls[0] : undefined;
      if (typeof url === 'string') join.append(el('span', { class: 'wall-join-label', text: 'Join at' }), el('span', { class: 'wall-join-url', text: url.replace(/^https?:\/\//, '') }));
    },
    () => undefined,
  );

  renderGrid();
  renderClock();
}
