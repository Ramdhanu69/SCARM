// Player surface: login, then the game. Owns the token and the single PlayClient.
import { Game } from './game/game';
import { showLogin } from './hud/login';
import { loadToken, saveToken } from './net/api';
import { PlayClient } from './net/play';

export function startPlay(app: HTMLElement): void {
  const client = new PlayClient();
  let game: Game | null = null;
  let closeLogin: (() => void) | null = null;

  const toLogin = (notice: string | null): void => {
    game?.dispose();
    game = null;
    client.disconnect();
    saveToken(null);
    closeLogin?.();
    closeLogin = showLogin(app, notice, (r) => enter(r.token));
  };

  const enter = (token: string): void => {
    saveToken(token);
    closeLogin?.();
    closeLogin = null;
    game?.dispose();
    client.connect(token);
    game = new Game(app, client, toLogin);
  };

  // A stored token that the server no longer accepts ends in `gone: unauthorized`, which lands on the login screen.
  const stored = loadToken();
  if (stored) enter(stored);
  else toLogin(null);
}
