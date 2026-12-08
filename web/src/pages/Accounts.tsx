import { useState } from 'react';
import { fetchManaged, setAccountToken } from '../api';
import { AddAccount, ManagedList } from '../components/AccountAdmin';
import { Tick, type Tone } from '../components/Check';
import { Add, ConnectionSignal } from '../desk/ico';
import { BROKER_NAME, fmtAgo, fmtInt, fmtPnl, fmtRupee } from '../format';
import { usePolled } from '../hooks';
import { Empty, type Lookups } from '../components/tables';
import type { Account, StateView } from '../types';

/** A read older than this means the account has stopped answering, whatever its status says. */
const FRESH_MS = 20_000;

interface Health {
  login: { tone: Tone; text: string };
  orders: { tone: Tone; text: string };
  prices: { tone: Tone; text: string };
  read: { tone: Tone; text: string };
  funds: { tone: Tone; text: string };
  ok: boolean;
  /** The worst early warning on the account: margin, rejections, stuck orders. */
  watch: 'bad' | 'warn' | null;
  needsSignIn: boolean;
}

/** Everything about one account's connection, in plain words: what works, what does not, what to do. */
function health(a: Account, now: number): Health {
  const fresh = a.last_ok != null && now - Date.parse(a.last_ok) < FRESH_MS;
  const signedIn = a.status === 'OK';
  const login: Health['login'] =
    a.status === 'OK'
      ? { tone: 'ok', text: 'Signed in' }
      : a.status === 'CONNECTING'
        ? { tone: 'wait', text: 'Connecting' }
        : { tone: 'bad', text: a.last_error ?? 'Not signed in' };
  const orders: Health['orders'] = !signedIn
    ? { tone: 'none', text: 'Waits for sign-in' }
    : a.order_stream === true
      ? { tone: 'ok', text: 'Live over websocket' }
      : a.order_stream === false
        ? { tone: 'warn', text: 'Websocket down, reading the book every few seconds' }
        : { tone: 'ok', text: 'Read every few seconds' };
  const total = a.prices_total ?? 0;
  const live = a.prices_live ?? 0;
  const prices: Health['prices'] = !signedIn
    ? { tone: 'none', text: 'Waits for sign-in' }
    : total === 0
      ? { tone: 'ok', text: 'No open positions to price' }
      : live === total
        ? { tone: 'ok', text: `All ${total} open positions priced` }
        : { tone: 'warn', text: `${live} of ${total} open positions priced` };
  const read: Health['read'] = !a.last_ok
    ? { tone: signedIn ? 'wait' : 'none', text: 'No read yet' }
    : fresh
      ? { tone: 'ok', text: `${fmtAgo(a.last_ok, now)}${a.latency_ms != null ? `, ${fmtInt(a.latency_ms)}\u00a0ms` : ''}` }
      : { tone: 'bad', text: `Last good read ${fmtAgo(a.last_ok, now)}` };
  const funds: Health['funds'] = a.funds
    ? { tone: 'ok', text: '' }
    : { tone: signedIn ? 'wait' : 'none', text: signedIn ? 'Waiting for the broker' : 'Waits for sign-in' };
  const alerts = a.alerts ?? [];
  const watch = alerts.some((d) => d.level === 'RED') ? 'bad' : alerts.length ? 'warn' : null;
  const ok = signedIn && fresh && orders.tone === 'ok' && prices.tone === 'ok' && !watch;
  return { login, orders, prices, read, funds, ok, watch, needsSignIn: a.status === 'FAILED' };
}

/** Every account as one row: who, how each feed is doing, money, warnings, and the action it needs. */
function AccountsGrid({ rows, look, admin, busy, onSignIn }: { rows: { a: Account; h: Health }[]; look: Lookups; admin: boolean; busy: string | null; onSignIn: (id: string) => void }) {
  // Short words in the cell; the full sentence is in the tooltip.
  const feed = (t: { tone: Tone; text: string }, short: string) => (
    <span className={`fcell fcell--${t.tone}`} title={t.text}>
      <Tick tone={t.tone} label={t.text} />
      <span>{short}</span>
    </span>
  );
  const loginShort = (a: Account) => (a.status === 'OK' ? 'Signed in' : a.status === 'CONNECTING' ? 'Connecting' : 'Not signed in');
  const orderShort = (a: Account) => (a.status !== 'OK' ? '–' : a.order_stream === true ? 'Live' : a.order_stream === false ? 'Polling' : 'Polled');
  const priceShort = (a: Account) => (a.status !== 'OK' ? '–' : (a.prices_total ?? 0) === 0 ? 'No positions' : `${a.prices_live ?? 0}/${a.prices_total} priced`);
  // The action column appears only when an account actually needs a Sign in.
  const act = admin && rows.some((r) => r.h.needsSignIn);
  return (
    <div className="atable-wrap">
      <table className="grid-t atable">
        <thead>
          <tr>
            <th className="w-acct">Account</th>
            <th className="w-state2">State</th>
            <th className="grp">Login</th>
            <th>Orders feed</th>
            <th>Prices</th>
            <th>Last read</th>
            <th className="r grp pnlcol">Day MTM</th>
            <th className="r">Available</th>
            <th className="r">Used</th>
            <th className="w-use head-value">Margin in use</th>
            <th className="grp head-check">Warnings</th>
            {act && <th className="w-act" />}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ a, h }) => {
            const state = h.ok ? 'ok' : h.login.tone === 'bad' || h.read.tone === 'bad' || h.watch === 'bad' ? 'bad' : 'warn';
            const total = a.funds ? a.funds.available + a.funds.used : 0;
            const share = a.funds && total > 0 ? Math.min(100, Math.max(0, (a.funds.used / total) * 100)) : null;
            const alerts = a.alerts ?? [];
            return (
              <tr key={a.account_id} className={state === 'bad' ? 'lvl-bad' : state === 'warn' ? 'lvl-warn' : ''}>
                <td>
                  <div className="acell">
                    <span className={`acct__broker acct__broker--${a.broker.toLowerCase()}`} aria-hidden="true">{BROKER_NAME[a.broker].slice(0, 1)}</span>
                    <span className="acell__who">
                      <b>{look.clientName(a.client_id)}</b>
                      <small>{BROKER_NAME[a.broker]} · <span className="num">{a.account_id}</span></small>
                    </span>
                  </div>
                </td>
                <td><span className={`stag stag--${state === 'ok' ? 'complete' : state === 'bad' ? 'rejected' : 'open'}`}>{state === 'ok' ? 'All good' : h.login.tone === 'bad' ? 'Down' : state === 'bad' ? 'Act now' : 'Check'}</span></td>
                <td className="grp">{feed(h.login, loginShort(a))}</td>
                <td>{feed(h.orders, orderShort(a))}</td>
                <td>{feed(h.prices, priceShort(a))}</td>
                <td className="muted" title={h.read.text}>{a.last_ok ? h.read.text.split(',')[0] : '–'}</td>
                <td className={`r num grp pnlcol ${a.mtm == null ? '' : a.mtm >= 0 ? 'is-up' : 'is-down'}`}>{fmtPnl(a.mtm)}</td>
                <td className="r num">{a.funds ? fmtRupee(a.funds.available) : '–'}</td>
                <td className="r num">{a.funds ? fmtRupee(a.funds.used) : '–'}</td>
                <td>
                  {share == null ? <span className="muted">–</span> : (
                    <span className="usecell">
                      <span className={`usecell__bar${share >= 90 ? ' is-bad' : share >= 80 ? ' is-warn' : ''}`} aria-hidden="true"><i style={{ width: `${share}%` }} /></span>
                      <span className="num">{share.toFixed(1)}%</span>
                    </span>
                  )}
                </td>
                <td className="grp wcell" title={alerts.map((d) => d.text).join(' · ') || undefined}>
                  {alerts.length ? <span className={alerts.some((d) => d.level === 'RED') ? 'is-bad' : 'is-warn'}>{alerts[0].text}{alerts.length > 1 ? ` (+${alerts.length - 1})` : ''}</span> : <span className="muted">None</span>}
                </td>
                {act && (
                  <td className="r">
                    {h.needsSignIn && (
                      <button type="button" className="btn btn--primary btn--sm" onClick={() => onSignIn(a.account_id)} disabled={busy === a.account_id}>
                        {busy === a.account_id ? 'Signing in…' : 'Sign in'}
                      </button>
                    )}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function Accounts({ view, now, look, token, admin, onAuthLost }: { view: StateView; now: number; look: Lookups; token: string; admin: boolean; onAuthLost: () => void }) {
  const [adding, setAdding] = useState(false);
  const [manage, setManage] = useState(false);
  const [rev, setRev] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { data: managed } = usePolled((signal) => (admin ? fetchManaged(token, signal) : Promise.resolve(null)), [token, admin, rev], 10000, onAuthLost);

  const rows = view.accounts.map((a) => ({ a, h: health(a, now) }));
  // Accounts that need a person come first.
  rows.sort((x, y) => Number(x.h.ok) - Number(y.h.ok) || look.clientName(x.a.client_id).localeCompare(look.clientName(y.a.client_id)));
  const bad = rows.filter((r) => !r.h.ok);
  const free = view.accounts.reduce((s, a) => s + (a.funds?.available ?? 0), 0);
  const used = view.accounts.reduce((s, a) => s + (a.funds?.used ?? 0), 0);

  const signIn = async (id: string) => {
    setBusy(id);
    setError(null);
    try {
      await setAccountToken(token, id, {});
      setRev((n) => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not sign in');
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <div className="pagebar">
        <span className="muted">{rows.length} {rows.length === 1 ? 'account' : 'accounts'} · {rows.length - bad.length} connected</span>
        {admin && managed?.enabled && (
          <div className="pagebar__actions">
            <button type="button" className="btn" onClick={() => setManage((v) => !v)} aria-expanded={manage}>
              {manage ? 'Hide login settings' : 'Login settings'}
            </button>
            <button type="button" className="btn btn--primary" onClick={() => setAdding((v) => !v)} aria-expanded={adding}>
              {adding ? 'Close form' : <><Add size={16} aria-hidden="true" /> Add account</>}
            </button>
          </div>
        )}
      </div>

      {rows.length > 0 && (
        <div className={`verdict verdict--${bad.length ? 'bad' : 'ok'}`} role="status">
          <strong>{bad.length ? `${bad.length} of ${rows.length} accounts need attention` : `All ${rows.length} accounts connected, feeds live`}</strong>
          <span>
            {bad.length
              ? bad.map((r) => `${look.clientName(r.a.client_id)} (${BROKER_NAME[r.a.broker]})`).join(', ')
              : 'Logins, order feeds and prices are all reporting.'}
          </span>
          <span className="verdict__side num">
            Free {fmtRupee(free)} · Used {fmtRupee(used)}
          </span>
        </div>
      )}
      {error && <div className="banner banner--warn" role="alert">{error}</div>}

      {adding && (
        <AddAccount
          token={token}
          clients={view.overview}
          onCancel={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            setRev((n) => n + 1);
          }}
        />
      )}

      {rows.length > 0 ? (
        <AccountsGrid rows={rows} look={look} admin={admin} busy={busy} onSignIn={(id) => void signIn(id)} />
      ) : (
        <Empty icon={ConnectionSignal} title="No broker accounts">
          {admin && managed?.enabled ? 'Press Add account to connect the first Angel One, Kotak or Zerodha login.' : 'Connected accounts will appear here.'}
        </Empty>
      )}

      {manage && admin && managed?.enabled && managed.accounts.length > 0 && (
        <ManagedList token={token} rows={managed.accounts} clients={view.overview} now={now} onChanged={() => setRev((n) => n + 1)} />
      )}
    </>
  );
}
