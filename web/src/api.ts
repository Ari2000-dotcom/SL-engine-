import type { BookView, LegPage, RiskBook, Session } from './types';

const KEY = 'slg.session';
const REMEMBER_PREF = 'slg.rememberMe';

// "Keep me signed in" puts the session in localStorage, so a reload, a second tab or a browser
// restart stays signed in. Without it the session lives in sessionStorage only: it survives a
// reload of the same tab, but a new tab or a restarted browser asks for the password again.
// The token inside is renewed while the desk is open (see useStayAwake).
export function loadSession(): Session | null {
  try {
    // A persistent session left from before the switch existed, or after it was turned off, is not kept.
    if (localStorage.getItem(REMEMBER_PREF) !== '1') localStorage.removeItem(KEY);
    const raw = localStorage.getItem(KEY) ?? sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}

/** Whether the stored session is the persistent kind. */
function rememberedNow(): boolean {
  try {
    return localStorage.getItem(KEY) !== null;
  } catch {
    return false;
  }
}

/** Store or clear the session. `remember` picks the storage; left out, it keeps the current one (token renewals). */
export function saveSession(s: Session | null, remember?: boolean): void {
  try {
    const keep = remember ?? rememberedNow();
    localStorage.removeItem(KEY);
    sessionStorage.removeItem(KEY);
    if (s) (keep ? localStorage : sessionStorage).setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage can be blocked; the session then lives only in memory */
  }
}

/** The last choice of the "Keep me signed in" switch; off unless the user turned it on. */
export function loadRememberPref(): boolean {
  try {
    return localStorage.getItem(REMEMBER_PREF) === '1';
  } catch {
    return false;
  }
}

export function saveRememberPref(on: boolean): void {
  try {
    if (on) localStorage.setItem(REMEMBER_PREF, '1');
    else localStorage.removeItem(REMEMBER_PREF);
  } catch {
    /* ignore */
  }
}

/** Swap the current token for a fresh one. Throws AuthExpired when the server will not renew it. */
export async function refreshSession(token: string): Promise<Session> {
  const res = await fetch('/api/session/refresh', { method: 'POST', headers: { authorization: `Bearer ${token}` } });
  await check(res);
  return (await res.json()) as Session;
}

export async function login(username: string, password: string): Promise<Session> {
  const res = await fetch('/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { error?: string }).error ?? 'Could not sign in');
  }
  return (await res.json()) as Session;
}

function authHeaders(token: string): HeadersInit {
  return { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
}

export class AuthExpired extends Error {}

async function check(res: Response): Promise<void> {
  if (res.status === 401) throw new AuthExpired('Session expired');
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error((body as { error?: string }).error ?? `Request failed (${res.status})`);
  }
}

export async function acknowledge(token: string, id: number): Promise<void> {
  await check(await fetch(`/api/incidents/${id}/ack`, { method: 'POST', headers: authHeaders(token) }));
}

export async function saveRisk(token: string, book: RiskBook): Promise<void> {
  await check(await fetch('/api/risk', { method: 'PUT', headers: authHeaders(token), body: JSON.stringify(book) }));
}

export function wsUrl(token: string): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws?token=${encodeURIComponent(token)}`;
}

async function getJson<T>(token: string, url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { headers: authHeaders(token), signal });
  await check(res);
  return (await res.json()) as T;
}

export const fetchBook = (token: string, accountId: string, signal?: AbortSignal) =>
  getJson<BookView>(token, `/api/accounts/${encodeURIComponent(accountId)}/book`, signal);

export const fetchMtm = (token: string, signal?: AbortSignal) =>
  getJson<{ accounts: Record<string, [number, number][]>; source?: Record<string, string> }>(token, '/api/mtm', signal);

export interface LegFilter {
  severity: string;
  client_id: string;
  broker: string;
  q: string;
  offset: number;
  limit: number;
}

export function fetchLegs(token: string, f: LegFilter, signal?: AbortSignal) {
  const p = new URLSearchParams();
  if (f.severity !== 'ALL') p.set('severity', f.severity);
  if (f.client_id !== 'ALL') p.set('client_id', f.client_id);
  if (f.broker !== 'ALL') p.set('broker', f.broker);
  if (f.q.trim()) p.set('q', f.q.trim());
  p.set('offset', String(f.offset));
  p.set('limit', String(f.limit));
  return getJson<LegPage>(token, `/api/legs?${p}`, signal);
}

// ---------- Broker accounts the administrator adds (keys are sent once and never returned) ----------
export interface ManagedAccount {
  account_id: string;
  client_id: string;
  broker: string;
  label: string;
  has_secret: boolean;
  has_token: boolean;
  auto_login: boolean;
  token_at: string | null;
  /** The broker's own login id: Angel client code, Kotak UCC or Kite user id. */
  login: string | null;
}

export interface NewAccount {
  client_id?: string;
  new_client?: { name: string; group: string };
  broker: 'ZERODHA' | 'ANGEL' | 'KOTAK';
  label?: string;
  api_key: string;
  api_secret?: string;
  access_token?: string;
  request_token?: string;
  /** Broker-specific secrets: user_id, password, client_code, pin, mobile, ucc, mpin, totp_secret. */
  extra?: Record<string, string>;
}

export const fetchManaged = (token: string, signal?: AbortSignal) => getJson<{ enabled: boolean; accounts: ManagedAccount[] }>(token, '/api/admin/accounts', signal);

export async function addAccount(token: string, body: NewAccount): Promise<{ account_id: string }> {
  const res = await fetch('/api/admin/accounts', { method: 'POST', headers: authHeaders(token), body: JSON.stringify(body) });
  await check(res);
  return (await res.json()) as { account_id: string };
}

export async function setAccountToken(token: string, id: string, body: { access_token?: string; request_token?: string }): Promise<void> {
  await check(await fetch(`/api/admin/accounts/${encodeURIComponent(id)}/session`, { method: 'PUT', headers: authHeaders(token), body: JSON.stringify(body) }));
}

export async function removeAccount(token: string, id: string): Promise<void> {
  await check(await fetch(`/api/admin/accounts/${encodeURIComponent(id)}`, { method: 'DELETE', headers: authHeaders(token) }));
}

// ---------- Client details (admin) ----------
export async function updateClient(token: string, id: string, body: { name: string; group: string }): Promise<void> {
  await check(await fetch(`/api/admin/clients/${encodeURIComponent(id)}`, { method: 'PUT', headers: authHeaders(token), body: JSON.stringify(body) }));
}

export async function updateAccountLabel(token: string, id: string, label: string): Promise<void> {
  await check(await fetch(`/api/admin/accounts/${encodeURIComponent(id)}/label`, { method: 'PUT', headers: authHeaders(token), body: JSON.stringify({ label }) }));
}

/** Move an account to another client, or to a new client made for it. */
export async function moveAccount(token: string, id: string, body: { client_id: string } | { new_client: { name: string; group: string } }): Promise<void> {
  await check(await fetch(`/api/admin/accounts/${encodeURIComponent(id)}/client`, { method: 'PUT', headers: authHeaders(token), body: JSON.stringify(body) }));
}

// ---------- Stored keys for one broker account (admin only) ----------
export interface Credentials {
  broker: string;
  api_key: string;
  api_secret: string | null;
  access_token: string;
  extra: Record<string, string>;
}

export const fetchCredentials = (token: string, id: string, signal?: AbortSignal) => getJson<Credentials>(token, `/api/admin/accounts/${encodeURIComponent(id)}/credentials`, signal);

export async function saveCredentials(token: string, id: string, body: { api_key?: string; api_secret?: string; extra?: Record<string, string> }): Promise<void> {
  await check(await fetch(`/api/admin/accounts/${encodeURIComponent(id)}/credentials`, { method: 'PUT', headers: authHeaders(token), body: JSON.stringify(body) }));
}
