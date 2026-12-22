import { API_URL } from './api';
export function getArchiveUrl(raw?: string, download = false) {
  if (!raw) return '';
  try {
    const origin = window.location.origin;
    const url = new URL(raw, origin);
    const base = new URL(`${API_URL.replace(/\/$/, '')}/uploads/`, origin);
    const local = url.origin === origin && /^\/api\/uploads\/[^/]+$/.test(url.pathname);
    const configured = url.origin === base.origin && url.pathname.startsWith(base.pathname) && /^[^/]+$/.test(url.pathname.slice(base.pathname.length));
    if ((!local && !configured) || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return '';
    if (download) url.searchParams.set('download', '1');
    return url.href;
  } catch {
    return '';
  }
}
