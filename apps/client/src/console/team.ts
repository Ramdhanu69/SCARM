// Who is at which console right now, from data the client already receives: `room:view` members
// (role, online) and `presence:state` (a client reports the `interact` animation while its console
// or SCRAM panel is open). No extra protocol.
import { ROLES, type PlayerView, type Role } from '@scram/shared';

export interface RoleStatus {
  role: Role;
  /** Null when nobody claimed the role: it is an Aux console anyone can open. */
  username: string | null;
  /** Who covers an unclaimed role as an Aux console right now, if anyone. */
  aux?: string;
  you: boolean;
  online: boolean;
  /**
   * True when this player has a panel open, false when their client says they are walking around,
   * null when there is no presence for them (offline, a bot, or a client that has not reported yet).
   */
  atConsole: boolean | null;
}

/** The facility rooms that hold a role console. The SCRAM chamber and the shaft do not. */
const CONSOLE_ROOMS = new Set(['control_room', 'safety_office', 'engineering_bay', 'server_room']);

export function teamStatus(view: Pick<PlayerView, 'you' | 'members'>, presence: ReadonlyMap<string, { anim: string; area: string }>): RoleStatus[] {
  return ROLES.map((role) => {
    const m = view.members.find((x) => x.role === role);
    if (!m) {
      // `console` is where a member works right now: an unclaimed role can be covered as an Aux console.
      const aux = view.you.console === role ? view.you.username : view.members.find((x) => x.console === role)?.username;
      if (aux === undefined) return { role, username: null, you: false, online: false, atConsole: null };
      const you = aux === view.you.username;
      return { role, username: null, aux, you, online: true, atConsole: you ? true : null };
    }
    const you = m.username === view.you.username;
    const p = presence.get(m.username);
    // The local player is only ever asked this while a console is open: theirs, or an Aux console.
    const home = (you ? view.you.console : m.console) === role;
    const atConsole = you ? home : !m.online || !p ? null : home && p.anim === 'interact' && CONSOLE_ROOMS.has(p.area);
    return { role, username: m.username, you, online: m.online, atConsole };
  });
}

export function statusText(s: RoleStatus): string {
  if (s.username === null) return s.aux === undefined ? 'Nobody. Open it as an Aux console.' : s.you ? 'You, at this console (Aux)' : 'Covering it as an Aux console';
  if (s.you) return s.atConsole ? 'You, at this console' : 'You, away at an Aux console';
  if (!s.online) return 'Offline';
  if (s.atConsole === true) return 'Online, console open';
  if (s.atConsole === false) return 'Online, away from the console';
  return 'Online';
}
