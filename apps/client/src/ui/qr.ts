// The join address and its QR code, for the login screen and the wall display. The code is drawn in
// the browser as one SVG path: no image request, no canvas, nothing the CSP has to allow.
import { correction, generate } from 'lean-qr';
import { api } from '../net/api';
import { el, svg } from './dom';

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

/** The QR modules of `text`, `true` for dark, without the quiet zone. Medium error correction or better. */
export function qrMatrix(text: string): boolean[][] {
  const code = generate(text, { minCorrectionLevel: correction.M });
  return Array.from({ length: code.size }, (_, y) => Array.from({ length: code.size }, (_, x) => code.get(x, y)));
}

/** SVG path data for the dark modules, one rectangle per horizontal run, offset by `quiet` modules. */
export function qrPath(m: boolean[][], quiet = 4): string {
  let d = '';
  m.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (!row[x]) continue;
      let end = x;
      while (row[end + 1]) end++;
      d += `M${x + quiet},${y + quiet}h${end - x + 1}v1h-${end - x + 1}z`;
      x = end;
    }
  });
  return d;
}

/** A QR code as an SVG: dark on white with the standard four-module quiet zone. Sized by CSS. */
export function qrSvg(text: string): SVGSVGElement {
  const m = qrMatrix(text);
  const size = m.length + 8;
  return svg(
    'svg',
    { viewBox: `0 0 ${size} ${size}`, class: 'qr', role: 'img', 'aria-label': `QR code for ${text}`, 'shape-rendering': 'crispEdges' },
    svg('rect', { width: size, height: size, fill: '#fff' }),
    svg('path', { d: qrPath(m), fill: '#000' }),
  );
}

/**
 * Fills `box` with the QR code and the address in large text. Asks the server for its LAN addresses
 * (a public endpoint); if that fails the page's own address is shown.
 */
export function showJoin(box: HTMLElement, label: string): void {
  const paint = (lan: unknown): void => {
    const url = joinAddress(location.origin, lan);
    box.replaceChildren(
      qrSvg(url),
      el('div', { class: 'join-text' }, el('span', { class: 'join-label', text: label }), el('span', { class: 'join-url', text: url.replace(/^https?:\/\//, '') })),
    );
  };
  api<{ urls: string[] }>('GET', '/api/join-info').then(
    (info) => paint(info?.urls),
    () => paint(null),
  );
}
