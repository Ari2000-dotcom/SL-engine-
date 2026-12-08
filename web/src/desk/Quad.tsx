import { useState } from 'react';
import { ChevronLeft, ChevronRight, Maximize } from './ico';
import { fetchBook } from '../api';
import { OPEN_STATES } from '../components/bookParts';
import { Tick } from '../components/Check';
import { Sym } from './Sym';
import { BROKER_NAME, fmtInt, fmtPnl, fmtPrice, fmtRupee } from '../format';
import { usePolled } from '../hooks';
import type { Lookups } from '../components/tables';
import type { Account, Leg } from '../types';
import { accountIssue, legChecks, legIssue } from './plain';

const PER_PAGE = 4;

/** One account in one quadrant: its positions with the SL check, and its working orders. */
function Quadrant({ a, look, token, now, onAuthLost, onExpand, onOpen }: { a: Account; look: Lookups; token: string; now: number; onAuthLost: () => void; onExpand: () => void; onOpen: (l: Leg) => void }) {
  const { data } = usePolled((signal) => fetchBook(token, a.account_id, signal), [token, a.account_id], 3000, onAuthLost);
  const legs = data?.legs ?? [];
  const checks = legs.map((l) => ({ l, c: legChecks(l) }));
  checks.sort((x, y) => Number(x.c.ok) - Number(y.c.ok) || x.l.symbol.localeCompare(y.l.symbol));
  const bad = checks.filter((r) => !r.c.ok).length;
  const working = (data?.orders ?? []).filter((o) => OPEN_STATES.has(o.state));
  const stops = working.filter((o) => o.kind === 'SL_LIMIT' || o.kind === 'SL_MARKET' || o.kind === 'GTT_SL').length;
  const accIssue = accountIssue(a, now);
  const fundsTotal = a.funds ? a.funds.available + a.funds.used : 0;
  const share = a.funds && fundsTotal > 0 ? Math.min(100, Math.max(0, (a.funds.used / fundsTotal) * 100)) : null;
  const tone = a.status === 'FAILED' || accIssue?.includes('stopped') ? 'bad' : bad ? 'warn' : a.status === 'OK' ? 'ok' : 'wait';

  return (
    <section className={`quad quad--${tone}`} aria-label={`${look.clientName(a.client_id)}, ${BROKER_NAME[a.broker]}`}>
      <header className="quad__head">
        <i className={`dot dot--${tone}`} aria-hidden="true" />
        <div className="quad__who">
          <h2>{look.clientName(a.client_id)}</h2>
          <small>
            {BROKER_NAME[a.broker]} · <span className="num">{a.label && a.label !== BROKER_NAME[a.broker] && a.label !== a.client_id ? a.label : a.account_id}</span>
          </small>
        </div>
        <span className={`quad__status quad__status--${bad ? 'bad' : legs.length ? 'ok' : 'none'}`}>
          {legs.length ? (bad ? `${bad} of ${legs.length} to fix` : `All ${legs.length} protected`) : 'No positions'}
        </span>
        <button type="button" className="iconbtn iconbtn--sm" onClick={onExpand} title="Open in Positions & SL" aria-label="Open in Positions & SL">
          <Maximize size={16} aria-hidden="true" />
        </button>
      </header>
      <dl className="quad__funds">
        <div>
          <dt>Day MTM</dt>
          <dd className={`num quad__mtm ${a.mtm == null ? '' : a.mtm >= 0 ? 'is-up' : 'is-down'}`}>{fmtPnl(a.mtm)}</dd>
        </div>
        <div>
          <dt>Available</dt>
          <dd className="num">{a.funds ? fmtRupee(a.funds.available) : '–'}</dd>
        </div>
        <div>
          <dt>Used</dt>
          <dd className="num">{a.funds ? fmtRupee(a.funds.used) : '–'}</dd>
        </div>
        <div className="quad__use">
          <dt>Margin in use <span className="num">{share == null ? '–' : `${share.toFixed(1)}%`}</span></dt>
          <dd aria-hidden="true">
            <span className={`quad__bar${share != null && share >= 90 ? ' is-bad' : share != null && share >= 80 ? ' is-warn' : ''}`}><i style={{ width: `${share ?? 0}%` }} /></span>
          </dd>
        </div>
      </dl>
      {accIssue && <p className="quad__alert">{accIssue}</p>}
      <div className="quad__body">
        {legs.length === 0 ? (
          <div className="panel__empty">{a.status === 'OK' ? 'No open positions.' : 'Waiting for this account to sign in.'}</div>
        ) : (
          <table className="grid-t grid-t--quad">
            <thead>
              <tr>
                <th>Contract</th>
                <th className="r w-qty">Qty</th>
                <th className="r w-qty head-check">SL qty</th>
                <th className="r w-px opt3 head-check">Trigger</th>
                <th className="c w-chk" title="A stop-loss order is placed">SL</th>
                <th className="c w-chk" title="The exchange has accepted the stop-loss">Exch.</th>
                <th className="c w-chk" title="Stop-loss quantity equals the position">Qty</th>
                <th className="c w-chk" title="Stop-loss sits inside the SL rule">Rule</th>
              </tr>
            </thead>
            <tbody>
              {checks.map(({ l, c }) => (
                <tr key={l.leg_key} className={`lvl-${c.level}`} onClick={() => onOpen(l)} tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(l); } }} title={legIssue(l) ?? 'Stop-loss matches the position'}>
                  <td><div className="cc"><Sym symbol={l.symbol} broker={l.broker} /></div></td>
                  <td className={`r num ${l.net_qty < 0 ? 'is-sell' : 'is-buy'}`}>{l.net_qty < 0 ? '−' : '+'}{fmtInt(Math.abs(l.net_qty))}</td>
                  <td className={`r num${c.qty === 'bad' ? ' is-bad' : ''}`}>{l.sl_order_ids.length ? fmtInt(l.sl_qty) : '–'}</td>
                  <td className="r num opt3">{fmtPrice(l.sl_trigger)}</td>
                  <td className="c chk"><Tick tone={c.placed} /></td>
                  <td className="c chk"><Tick tone={c.exchange} /></td>
                  <td className="c chk"><Tick tone={c.qty} /></td>
                  <td className="c chk"><Tick tone={c.rule} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <footer className="quad__foot">
        <span>Working orders <b className="num">{working.length}</b></span>
        <span>Stop-loss orders <b className="num">{stops}</b></span>
        {a.order_stream === true && <span className="is-ok">Live updates</span>}
        {a.order_stream === false && <span className="is-warn">Live updates down</span>}
      </footer>
    </section>
  );
}

export function Quad({ accounts, look, token, now, onAuthLost, onExpand, onOpen }: { accounts: Account[]; look: Lookups; token: string; now: number; onAuthLost: () => void; onExpand: (id: string) => void; onOpen: (l: Leg) => void }) {
  const [page, setPage] = useState(0);
  const pages = Math.max(1, Math.ceil(accounts.length / PER_PAGE));
  const at = Math.min(page, pages - 1);
  const shown = accounts.slice(at * PER_PAGE, at * PER_PAGE + PER_PAGE);

  if (!accounts.length) return <div className="panel__empty panel__empty--page">Add a broker account under Accounts to see it here.</div>;

  return (
    <div className="quads-wrap">
      {pages > 1 && (
        <div className="quads-pager">
          <span className="muted">Accounts {at * PER_PAGE + 1}–{Math.min(accounts.length, at * PER_PAGE + PER_PAGE)} of {accounts.length}</span>
          <button type="button" className="iconbtn iconbtn--sm" disabled={at === 0} onClick={() => setPage(at - 1)} aria-label="Previous accounts"><ChevronLeft size={16} aria-hidden="true" /></button>
          <button type="button" className="iconbtn iconbtn--sm" disabled={at >= pages - 1} onClick={() => setPage(at + 1)} aria-label="Next accounts"><ChevronRight size={16} aria-hidden="true" /></button>
        </div>
      )}
      <div className={`quads quads--${Math.min(shown.length, 4)}`}>
        {shown.map((a) => (
          <Quadrant key={a.account_id} a={a} look={look} token={token} now={now} onAuthLost={onAuthLost} onExpand={() => onExpand(a.account_id)} onOpen={onOpen} />
        ))}
      </div>
    </div>
  );
}
