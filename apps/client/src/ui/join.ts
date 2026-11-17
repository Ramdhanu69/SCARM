// The join address for the login screen and the wall display: plain text that can be read across a
// room, selected and copied. The link itself is handed out in the participants' group.
import { api } from '../net/api';
import { copyButton, el } from './dom';

const LOOPBACK = /^(localhost|127(\.\d+){3}|\[?::1\]?)$/i;

/**
 * The address players should open. The page's own origin is known to work, unless it is a loopback
 * address, which only this machine can reach: then the server's first LAN address is used.
 */
export function joinAddress(origin: string, lanUrls: unknown): string {
  let host = '';
  try {
    host = new URL(origin).hostname;
  } catch {
    // not a URL: fall through to the LAN list
  }
  const lan = Array.isArray(lanUrls) ? lanUrls.find((u): u is string => typeof u === 'string' && /^https?:\/\//.test(u)) : undefined;
  if (host && !LOOPBACK.test(host)) return origin;
  return lan ?? origin;
}

/**
 * Fills `box` with the label and the address in large text on one line. With `copy`, a "Copy link"
 * button puts the full URL on the clipboard. Asks the server for its LAN addresses (a public
 * endpoint); if that fails the page's own address is shown.
 */
export function showJoin(box: HTMLElement, label: string, copy = false): void {
  const paint = (lan: unknown): void => {
    const url = joinAddress(location.origin, lan);
    const shown = url.replace(/^https?:\/\//, '');
    // The character count sizes the text in CSS so that any address stays on a single line.
    const text = el('div', { class: 'join-text' }, el('span', { class: 'join-label', text: label }), el('span', { class: 'join-url', text: shown, style: { '--chars': String(shown.length) } }));
    box.replaceChildren(...(copy ? [text, copyButton(() => url, 'Copy link')] : [text]));
  };
  api<{ urls: string[] }>('GET', '/api/join-info').then(
    (info) => paint(info?.urls),
    () => paint(null),
  );
}
