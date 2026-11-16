// Player surface: login, then the game. Owns the token and the single PlayClient.
import { Game } from './game/game';
import { showLogin } from './hud/login';
import { PlayClient } from './net/play';

// The session token lives only in memory (the PlayClient and the login callback), never in browser storage.
// A reload therefore starts at the login screen.
export function startPlay(app: HTMLElement): void {
  const client = new PlayClient();
  let game: Game | null = null;
  let closeLogin: (() => void) | null = null;

  const toLogin = (notice: string | null): void => {
    game?.dispose();
    game = null;
    client.disconnect();
    closeLogin?.();
    closeLogin = showLogin(app, notice, (r) => enter(r.token));
  };

  const enter = (token: string): void => {
    closeLogin?.();
    closeLogin = null;
    game?.dispose();
    client.connect(token);
    game = new Game(app, client, toLogin);
  };

  toLogin(null);
}
