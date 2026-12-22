import { API_BASE, isNativeApp, loadRefreshToken, saveRefreshToken } from './platform.js';

// Access token lives only in memory (never localStorage) to limit XSS exposure.
// Website: the refresh token is an HttpOnly cookie the JS cannot read.
// App: the refresh token is in the phone's secure storage (see platform.js).
let accessToken = null;
let refreshPromise = null;
let onSessionExpired = () => {};

export function setAccessToken(token) {
  accessToken = token;
}

export function setSessionExpiredHandler(fn) {
  onSessionExpired = fn;
}

export class ApiError extends Error {
  constructor(status, message, data) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

// De-duplicated: concurrent callers share one in-flight refresh, which matters
// because the server rotates refresh tokens and detects reuse.
export function refreshSession() {
  if (!refreshPromise) {
    refreshPromise = (async () => {
      const headers = {};
      if (isNativeApp) {
        const rt = await loadRefreshToken();
        if (!rt) throw new ApiError(401, 'Session expired');
        headers['X-Client'] = 'stakora-app';
        headers['X-Refresh-Token'] = rt;
      }
      const res = await fetch(`${API_BASE}/api/auth/refresh`, { method: 'POST', credentials: 'same-origin', headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(res.status, data.error || 'Session expired');
      accessToken = data.access_token;
      await saveRefreshToken(data.refresh_token); // the token rotates on every refresh
      return data;
    })()
      .finally(() => {
        refreshPromise = null;
      });
  }
  return refreshPromise;
}

export async function api(path, { method = 'GET', body, retry = true } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (isNativeApp) {
    headers['X-Client'] = 'stakora-app';
    if (path === '/auth/logout') {
      const rt = await loadRefreshToken();
      if (rt) headers['X-Refresh-Token'] = rt;
    }
  }

  const res = await fetch(`${API_BASE}/api${path}`, {
    method,
    headers,
    credentials: 'same-origin',
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (res.status === 401 && retry && !path.startsWith('/auth/')) {
    try {
      await refreshSession();
    } catch {
      accessToken = null;
      onSessionExpired();
      throw new ApiError(401, 'Your session has expired, please sign in again');
    }
    return api(path, { method, body, retry: false });
  }

  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error || res.statusText, data);
  if (data && data.refresh_token) await saveRefreshToken(data.refresh_token); // app: login / password change
  return data;
}

// Fetches a protected image (e.g. a deposit screenshot) and returns it as a
// data: URL, which <img> can show without sending the access token itself.
export async function apiImage(path, retry = true) {
  const headers = {};
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (isNativeApp) headers['X-Client'] = 'stakora-app';
  const res = await fetch(`${API_BASE}/api${path}`, { headers, credentials: 'same-origin' });
  if (res.status === 401 && retry) {
    try {
      await refreshSession();
    } catch {
      accessToken = null;
      onSessionExpired();
      throw new ApiError(401, 'Your session has expired, please sign in again');
    }
    return apiImage(path, false);
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, data.error || res.statusText, data);
  }
  const blob = await res.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new ApiError(0, 'Could not read the image'));
    reader.readAsDataURL(blob);
  });
}

// ---------- formatting helpers ----------

export function fmtAmount(value) {
  if (value === null || value === undefined || value === '') return '0';
  const s = String(value);
  if (!s.includes('.')) return s;
  const trimmed = s.replace(/0+$/, '').replace(/\.$/, '');
  return trimmed === '' || trimmed === '-' ? '0' : trimmed;
}

export function fmtDate(value) {
  if (!value) return '—';
  return new Date(value).toLocaleString();
}
