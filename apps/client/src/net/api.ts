// REST helpers. Same-origin only; errors carry the server's `{ error: "<code>" }` code.
// The session token lives in memory only, never in browser storage, so a reload logs in again.

export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(code);
  }
}

export async function api<T>(method: 'GET' | 'POST' | 'PUT', path: string, opts: { body?: unknown; token?: string | null } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  let res: Response;
  try {
    res = await fetch(path, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  } catch {
    throw new ApiError('network', 0);
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // non-JSON answer: handled by the status check below
  }
  if (!res.ok) {
    const code = (data as { error?: unknown } | null)?.error;
    throw new ApiError(typeof code === 'string' ? code : `http_${res.status}`, res.status);
  }
  return data as T;
}

export interface LoginResult {
  token: string;
  teamKey: string;
  teamName: string;
  username: string;
}

export const login = (email: string, password: string, username: string): Promise<LoginResult> =>
  api<LoginResult>('POST', '/api/login', { body: { email, password, username } });

/** Downloads a puzzle data file through the authenticated route and hands it to the browser as a save. */
export async function downloadFile(token: string, instanceId: string, name: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`/api/files/${encodeURIComponent(instanceId)}/${encodeURIComponent(name)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    throw new ApiError('network', 0);
  }
  if (!res.ok) throw new ApiError(res.status === 404 ? 'not_found' : `http_${res.status}`, res.status);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** Player-facing text for the protocol's error codes. Unknown codes are shown as they are. */
const ERROR_TEXT: Record<string, string> = {
  network: 'Cannot reach the server. Check the network.',
  timeout: 'The server did not answer in time.',
  unauthorized: 'Session expired. Log in again.',
  invalid_credentials: 'Wrong email or password.',
  team_full: 'This team already has its maximum number of players.',
  team_not_loaded: 'This team is not ready on the server yet. Ask an operator.',
  rate_limited: 'Too fast. Wait a moment and try again.',
  bad_request: 'Check the fields: something is not valid.',
  bad_payload: 'The server rejected that request.',
  stale_session: 'This session was replaced by a newer login.',
  internal: 'Server error. Nothing was changed.',
  not_found: 'Not available from this console.',
  not_a_member: 'You were removed from the team.',
  not_in_lobby: 'Only possible in the lobby.',
  room_closed: 'This room is closed. The operators will reopen it.',
  role_required: 'Claim a role first.',
  role_taken: 'A teammate already holds that role.',
  role_fixed_in_game: 'Roles cannot be changed during the game.',
  game_over: 'The game has ended.',
  not_playing: 'The game is not running.',
  paused: 'The game is paused.',
  no_console: 'You have no console. Claim a role or open an Aux Console.',
  console_locked: 'This console is locked by MURPHY.',
  console_shuffled: 'MURPHY shuffled the consoles. Everyone stays where they were put until it ends.',
  no_sabotage: 'Nothing is happening right now that needs that.',
  not_locked: 'You are not locked out.',
  wrong_sentence: 'Not exactly right. Type the whole sentence again: the count starts over.',
  lie_expired: 'Too late. The button is dead.',
  not_in_zone: 'Stand inside the glowing zone to hold.',
  detained: 'You are detained. Two teammates must hold at your cell.',
  role_claimed: 'That role belongs to a teammate.',
  console_occupied: 'A teammate is already on that Aux Console.',
  cooldown: 'Still cooling down.',
  not_open: 'That puzzle is not open.',
  locked_out: 'Too many wrong answers. Wait for the lockout to end.',
  wrong_step: 'That step is not the next one.',
  hint_pending: 'A hint for this puzzle is already on its way.',
  no_hints_left: 'All three hints for this puzzle were taken.',
  no_team_hints: 'Your team has no hints left.',
  wrong_console: 'That ability belongs to another console.',
  no_uses: 'No uses left.',
  nothing_locked: 'Nothing to override right now.',
  scram_not_ready: 'Not every zone key has been delivered yet.',
  no_key_for_role: 'This console holds no SCRAM key.',
  wrong_key: 'Wrong key! Instability rises and every key turn is reset.',
  keys_missing: 'Every key must be inserted before turning.',
  window_missed: 'The window closed before everyone turned.',
  no_pack: 'This team has no puzzle pack. Ask an operator.',
  bad_appearance: 'That outfit is not available.',
};

export const errorText = (code: string | undefined): string => (code ? (ERROR_TEXT[code] ?? code.replace(/_/g, ' ')) : 'Something went wrong.');
