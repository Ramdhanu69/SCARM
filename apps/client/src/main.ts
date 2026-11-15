// Entry point. One static bundle serves three surfaces, chosen by the path (the server falls back to
// index.html for every non-API route): the player game, the wall display and the admin dashboard.
import './styles.css';
import { loadPixelFont } from './ui/dom';

const app = document.getElementById('app')!;
const path = location.pathname.replace(/\/+$/, '');

loadPixelFont();

if (path === '/screen') {
  void import('./screen/screen').then((m) => m.startScreen(app));
} else if (path === '/admin') {
  void import('./admin/admin').then((m) => m.startAdmin(app));
} else {
  void import('./play').then((m) => m.startPlay(app));
}
