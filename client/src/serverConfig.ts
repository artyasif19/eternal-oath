/**
 * Where the authoritative Node/Socket.IO server lives.
 *
 * - Same-origin mode (local dev via the Vite proxy, or the Render service
 *   serving dist/client itself): VITE_SERVER_URL is unset, so API calls use
 *   relative paths and Socket.IO connects to the page origin.
 * - Split mode (client + models on Cloudflare Pages, server on Render):
 *   the Pages build sets VITE_SERVER_URL=https://eternal-oath.onrender.com
 *   and every API/socket call goes cross-origin to that origin. The server
 *   must allow the Pages origin via its ALLOWED_ORIGINS env var.
 *
 * Invite links always use the page origin (see GameHUD), never this value,
 * so partners land on the fast static host rather than the API server.
 */
const raw = (import.meta.env.VITE_SERVER_URL || '').trim().replace(/\/+$/, '');

/** Server origin, or '' for same-origin. Invalid values fall back to ''. */
export const SERVER_ORIGIN: string = (() => {
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.origin;
  } catch {
    return '';
  }
})();

/** Absolute API URL in split mode, relative path in same-origin mode. */
export function apiUrl(path: string): string {
  const p = path.startsWith('/') ? path : `/${path}`;
  return SERVER_ORIGIN ? `${SERVER_ORIGIN}${p}` : p;
}
