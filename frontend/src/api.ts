export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: 'ADMIN' | 'TEACHER' | 'STUDENT';
}

const TOKEN_KEY = 'lab_token';

export function getToken(): string | null {
  return sessionStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null): void {
  if (token) sessionStorage.setItem(TOKEN_KEY, token);
  else sessionStorage.removeItem(TOKEN_KEY);
}

export const SESSION_EXPIRED_EVENT = 'lab:session-expired';

function expireSession(): void {
  setToken(null);
  sessionStorage.removeItem('lab_user');
  window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
}

export async function signOut(everywhere = false): Promise<void> {
  if (getToken()) {
    await fetch(everywhere ? '/api/auth/logout-all' : '/api/auth/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${getToken()}` },
    }).catch(() => undefined);
  }
  setToken(null);
  sessionStorage.removeItem('lab_user');
}

export class ApiError extends Error {
  status: number;
  /** Seconds from the Retry-After header, when the server says the request can be repeated. */
  retryAfter: number | null;

  constructor(message: string, status: number, retryAfter: number | null) {
    super(message);
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

async function failure(response: Response, fallback: string): Promise<ApiError> {
  const payload = await response.json().catch(() => null) as { error?: unknown } | null;
  const message = typeof payload?.error === 'string' ? payload.error : '';
  const seconds = Number(response.headers.get('Retry-After'));
  const retryAfter = Number.isFinite(seconds) && seconds > 0 && seconds <= 60 ? seconds : null;
  return new ApiError(message || fallback, response.status, retryAfter);
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const response = await fetch(path, { ...options, headers });
  if (response.status === 401 && token) expireSession();
  if (!response.ok) throw await failure(response, response.statusText || 'Request failed');
  if (response.headers.get('content-type')?.includes('application/json')) {
    return response.json() as Promise<T>;
  }
  return response.text() as Promise<T>;
}

export async function apiBlob(path: string): Promise<Blob> {
  const headers = new Headers();
  const token = getToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(path, { headers });
  if (response.status === 401 && token) expireSession();
  if (!response.ok) throw await failure(response, 'Download failed');
  return response.blob();
}
