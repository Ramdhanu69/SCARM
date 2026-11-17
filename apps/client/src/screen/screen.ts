// The venue wall display. The live leaderboard is the centre of the screen; a tile per team with
// that team's own clock sits on either side, and full-width banners mark wins and meltdowns.
// Read-only, no input. It reconnects on its own and keeps what it shows while it does.
import './screen.css';
import { io } from 'socket.io-client';
import { gaugeColor } from '../gfx/palette';
import { clear, el } from '../ui/dom';
import { showJoin } from '../ui/join';
import { batch, boardRows, standings, tileLayout, tileTime, type BoardRow, type TeamStatus as Status } from './board';
import { createLeaderboard } from './leaderboard';

interface GridTeam {
  teamName: string;
  status: Status;
  instability: number;
  timeRemaining: number;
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
/** Board updates that arrive within this window are drawn as one reorder. */
const BATCH_MS = 300;
/** How long each page of the places below the top ten stays up. */
const PAGE_MS = 8000;

const str = (v: unknown, max = 60): string => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export function startScreen(app: HTMLElement): void {
  document.title = 'SCRAM wall display';
  const counts = el('div', { class: 'wall-counts' });
  const sides = [el('section', { class: 'wall-tiles', 'aria-label': 'Teams' }), el('section', { class: 'wall-tiles', 'aria-label': 'More teams' })];
  const board = createLeaderboard();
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
      el('header', { class: 'wall-head' }, el('div', { class: 'wall-brand' }, el('h1', { text: 'SCRAM' }), counts), el('div', { class: 'wall-meta' }, join, conn)),
      el('main', { class: 'wall-main' }, sides[0], board.root, sides[1]),
      el('footer', { class: 'wall-foot' }, ticker),
      banner,
      notice,
    ),
  );

  let teams: GridTeam[] = [];
  let receivedAt = performance.now();
  let gridSig: string | null = null;
  const tiles = new Map<string, { root: HTMLElement; status: HTMLElement; time: HTMLElement; fill: HTMLElement; num: HTMLElement }>();
  const queue: WallEvent[] = [];
  const recent: string[] = [];
  let bannerUntil = 0;

  // ---- team tiles: half on each side of the board. Rebuilt only when the list of teams itself changes.
  function renderTiles(): void {
    const sig = teams.map((t) => t.teamName).join('\n');
    if (sig !== gridSig) {
      gridSig = sig;
      tiles.clear();
      const half = Math.ceil(teams.length / 2);
      sides.forEach((side, i) => {
        clear(side);
        const mine = i === 0 ? teams.slice(0, half) : teams.slice(half);
        const { cols, rows } = tileLayout(mine.length);
        side.style.setProperty('--cols', String(cols));
        side.style.setProperty('--rows', String(rows));
        for (const t of mine) {
          const status = el('span', { class: 'tile-status' });
          const time = el('span', { class: 'tile-time' });
          const fill = el('div', { class: 'tile-fill' });
          const n = el('span', { class: 'tile-num' });
          const root = el('div', { class: 'tile' }, el('div', { class: 'tile-name', text: t.teamName }), el('div', { class: 'tile-line' }, status, time), el('div', { class: 'tile-gauge', title: 'Instability' }, fill, n));
          tiles.set(t.teamName, { root, status, time, fill, num: n });
          side.append(root);
        }
      });
      if (teams.length === 0) sides[0].append(el('div', { class: 'wall-empty', text: 'No teams loaded yet' }));
    }
    const tally: Record<string, number> = {};
    for (const t of teams) {
      tally[t.status] = (tally[t.status] ?? 0) + 1;
      const tile = tiles.get(t.teamName);
      if (!tile) continue;
      const waiting = t.status === 'lobby' || t.status === 'countdown';
      const pct = Math.min(100, Math.max(0, t.instability));
      tile.root.dataset.status = t.status;
      tile.status.textContent = STATUS_TEXT[t.status];
      tile.fill.style.transform = `scaleX(${(pct / 100).toFixed(4)})`;
      tile.fill.style.background = gaugeColor(pct);
      tile.num.textContent = waiting ? '' : `${Math.round(pct)}%`;
    }
    renderTimes();
    const running = (tally.playing ?? 0) + (tally.critical ?? 0);
    const parts = [`${teams.length} teams`, `${running} running`];
    if (tally.critical) parts.push(`${tally.critical} critical`);
    if (tally.won) parts.push(`${tally.won} secured`);
    if (tally.meltdown) parts.push(`${tally.meltdown} lost`);
    counts.textContent = parts.join('  /  ');
  }

  // ---- each tile's own clock, counted down locally between snapshots. There is no event-wide clock.
  function renderTimes(): void {
    const since = performance.now() - receivedAt;
    for (const t of teams) {
      const node = tiles.get(t.teamName)?.time;
      const text = tileTime(t.status, t.timeRemaining, since);
      if (node && node.textContent !== text) node.textContent = text;
    }
  }

  // ---- leaderboard: the latest rows of each short window are drawn as one reorder
  let quiet = true;
  const drawBoard = batch((b: { rows: BoardRow[]; frozen: boolean }) => {
    board.update(standings(b.rows), { frozen: b.frozen, quiet });
    quiet = false;
  }, BATCH_MS);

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

  // ---- socket. Nothing on screen is cleared while the connection is away: the first snapshot after a
  // reconnect is applied to the tiles and rows that are already there, so the display never blanks.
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
    // Whatever changed while this display was away is shown as the new state, not as a fresh overtake.
    quiet = true;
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
      }));
    receivedAt = performance.now();
    renderTiles();
  });
  socket.on('leaderboard', (b: unknown) => {
    const rows = boardRows(b);
    if (rows) drawBoard({ rows, frozen: (b as { frozen?: unknown }).frozen === true });
  });
  socket.on('grid:event', (e: unknown) => {
    const type = str((e as { type?: unknown } | null)?.type);
    const teamName = str((e as { teamName?: unknown } | null)?.teamName);
    if (type in EVENT_TEXT && teamName) pushEvent({ type: type as EventType, teamName });
  });

  window.setInterval(() => {
    renderTimes();
    nextBanner(performance.now());
  }, 250);
  window.setInterval(() => board.turnPage(), PAGE_MS);

  // Where players point their browsers: the address in large text.
  showJoin(join, 'Join at');

  renderTiles();
}
