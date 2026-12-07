import { Fragment, useMemo, useState } from 'react';
import { Activity, ArrowsHorizontal, Box, Calendar, Catalog, ChartCandlestick, CheckmarkOutline, ChevronDown, FilterRemove, ListBulleted, Search, Tag, Time, WarningAlt } from './ico';
import { fetchBook } from '../api';
import { OPEN_STATES, STATE_LABEL, KIND_LABEL } from '../components/bookParts';
import { Tick } from '../components/Check';
import { parseContract } from '../contract';
import { fmtClock, fmtInt, fmtMoney, fmtPnl, fmtPrice } from '../format';
import { usePolled } from '../hooks';
import type { Lookups } from '../components/tables';
import type { Account, Leg, Order, PositionRow, Trade } from '../types';
import { accountIssue, legChecks, legIssue, slAt } from './plain';
import { Sym } from './Sym';
import { AccountPicker } from './AccountPicker';

/** The selected account's live figures in one compact box: day MTM, booked and open P&L, margin in use, free margin. */
function AccountStats({ a }: { a: Account }) {
  const f = a.funds;
  const total = f ? f.available + f.used : 0;
  const share = f && total > 0 ? Math.min(100, Math.max(0, (f.used / total) * 100)) : null;
  const open = a.mtm != null && a.realised != null ? a.mtm - a.realised : null;
  const tone = (v: number | null | undefined) => (v == null ? '' : v >= 0 ? 'is-up' : 'is-down');
  return (
    <dl className="astats" title={a.funds_at ? `Updated ${fmtClock(a.funds_at)}` : 'Waiting for the broker'}>
      <div className="astats__mtm">
        <dt>Day MTM{a.mtm_partial ? '*' : ''}</dt>
        <dd className={`num ${tone(a.mtm)}`}>{fmtPnl(a.mtm)}</dd>
      </div>
      <div className="astats__opt">
        <dt>Booked</dt>
        <dd className={`num ${tone(a.realised)}`}>{fmtPnl(a.realised)}</dd>
      </div>
      <div className="astats__opt">
        <dt>Open</dt>
        <dd className={`num ${tone(open)}`}>{fmtPnl(open)}</dd>
      </div>
      <div className="astats__use">
        <dt>Margin used <span className="num">{share == null ? '–' : `${share.toFixed(1)}%`}</span></dt>
        <dd aria-hidden="true">
          <span className={`astats__bar${share != null && share >= 90 ? ' is-bad' : share != null && share >= 80 ? ' is-warn' : ''}`}><i style={{ width: `${share ?? 0}%` }} /></span>
        </dd>
      </div>
      <div>
        <dt>Free</dt>
        <dd className="num">{fmtMoney(f?.available)}</dd>
      </div>
    </dl>
  );
}

// ---------- Filters ----------

type Status = 'open' | 'closed' | 'all';
type Carry = 'all' | 'today' | 'carried';
type Kind = 'all' | 'CE' | 'PE' | 'FUT';
type Prod = 'all' | 'CARRYFORWARD' | 'INTRADAY';

interface PosFilter {
  status: Status;
  carry: Carry;
  kind: Kind;
  product: Prod;
  underlying: string;
  expiry: string;
  problems: boolean;
}

const POS_ALL: PosFilter = { status: 'all', carry: 'all', kind: 'all', product: 'all', underlying: '', expiry: '', problems: false };

type ChipIcon = typeof Activity;

/**
 * One filter as a chip: icon, name, and the current choice. It is a native select underneath, so it
 * works from the keyboard and opens the system list; a chip that filters something is drawn in accent.
 */
function Chip<T extends string>({ icon: Icon, label, value, all, options, onChange }: { icon: ChipIcon; label: string; value: T; all: T; options: [T, string][]; onChange: (v: T) => void }) {
  const set = value !== all;
  const text = options.find(([v]) => v === value)?.[1] ?? value;
  return (
    <label className={`fchip${set ? ' is-set' : ''}`} title={`${label}: ${text}`}>
      <Icon size={14} aria-hidden="true" />
      <span className="fchip__label">{label}</span>
      <span className="fchip__value">{text}</span>
      <ChevronDown size={12} aria-hidden="true" className="fchip__caret" />
      <select value={value} onChange={(e) => onChange(e.target.value as T)} aria-label={label}>
        {options.map(([v, t]) => (
          <option key={v} value={v}>{t}</option>
        ))}
      </select>
    </label>
  );
}


// ---------- Position book ----------

interface Row {
  key: string;
  p: PositionRow;
  leg: Leg | null;
  underlying: string;
  expiry: string;
  kind: string;
}

/** How much of the position the stop-loss covers: full green, short amber, over red. */
function Coverage({ sl, pos }: { sl: number; pos: number }) {
  const share = pos > 0 ? sl / pos : 0;
  const tone = sl === pos ? 'ok' : sl > pos ? 'over' : 'short';
  return (
    <span className={`cov cov--${tone}`} aria-hidden="true">
      <i style={{ width: `${Math.min(1, share) * 100}%` }} />
    </span>
  );
}

/** How far the price has travelled from entry toward the stop: 0 at the fill, 1 at the trigger. */
function closeness(l: Leg): number | null {
  if (l.sl_trigger == null || l.ltp == null || !(l.avg_price > 0)) return null;
  const span = l.sl_trigger - l.avg_price;
  if (span === 0) return null;
  return Math.max(0, Math.min(1, (l.ltp - l.avg_price) / span));
}

function proximityText(l: Leg): string | undefined {
  const k = closeness(l);
  if (k == null) return undefined;
  return `Price has moved ${(k * 100).toFixed(0)}% of the way from the fill to the stop-loss`;
}

/** A thin gauge under the trigger: fills as the price walks toward the stop. */
function Proximity({ leg }: { leg: Leg }) {
  const k = closeness(leg);
  if (k == null) return null;
  const tone = k >= 0.9 ? 'bad' : k >= 0.6 ? 'warn' : 'ok';
  return (
    <span className={`prox prox--${tone}`} aria-hidden="true">
      <i style={{ width: `${k * 100}%` }} />
    </span>
  );
}

function PositionsTable({ rows, hover, onHover, onOpen }: { rows: Row[]; hover: string | null; onHover: (k: string | null) => void; onOpen: (l: Leg) => void }) {
  if (!rows.length) return <div className="panel__empty">No positions match these filters.</div>;
  const total = rows.reduce((s, r) => s + (r.p.pnl ?? 0), 0);
  // Every P&L bar is drawn against the largest P&L in view, so the eye finds the big movers first.
  const maxAbs = Math.max(1, ...rows.map((r) => Math.abs(r.p.pnl ?? 0)));
  return (
    <table className="grid-t grid-t--book">
      <thead>
        <tr>
          <th className="w-prod">Product</th>
          <th className="w-inst">Instrument</th>
          <th className="r w-qty grp">Qty</th>
          <th className="r w-px opt2">Avg</th>
          <th className="r w-px opt1">LTP</th>
          <th className="r w-pnl grp pnlcol">P&amp;L</th>
          <th className="r w-qty grp">SL qty</th>
          <th className="r w-px">Trigger</th>
          <th className="r w-at opt2">SL at</th>
          <th className="c w-chk grp" title="A stop-loss order is placed for this position">SL</th>
          <th className="c w-chk" title="The exchange has accepted the stop-loss, not only received it">Exch.</th>
          <th className="c w-chk" title="Stop-loss quantity equals the position">Qty</th>
          <th className="c w-chk" title="Stop-loss sits inside the SL rule">Rule</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(({ key, p, leg }) => {
          const closed = p.net_qty === 0;
          const c = leg ? legChecks(leg) : null;
          const at = leg ? slAt(leg) : null;
          const warn = leg && c?.ok && (leg.warnings?.length ?? 0) > 0;
          const cls = closed ? 'is-closed' : c ? `lvl-${warn ? 'warn' : c.level}` : '';
          return (
            <tr
              key={key}
              className={`${cls}${hover === key ? ' is-hover' : ''}`}
              onMouseEnter={() => onHover(key)}
              onMouseLeave={() => onHover(null)}
              onFocus={() => onHover(key)}
              onBlur={() => onHover(null)}
              onClick={leg ? () => onOpen(leg) : undefined}
              tabIndex={leg ? 0 : undefined}
              onKeyDown={leg ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(leg); } } : undefined}
              title={closed ? 'Closed today' : leg ? (legIssue(leg) ?? leg.warnings?.[0] ?? 'Stop-loss matches the position') : undefined}
            >
              <td><span className={`ptag ptag--${p.product.toLowerCase()}`}>{BOOK_PRODUCT[p.product] ?? p.product}</span></td>
              <td>
                <div className="cc">
                  <Sym symbol={p.symbol} broker={leg?.broker} />
                  {p.overnight_qty !== 0 && <span className="tag" title={`Carried from the last session: ${fmtInt(p.overnight_qty)}`}>Carried</span>}
                  {warn && <span className="tag tag--warn" title={leg?.warnings?.join('\n')} aria-label={`Warning: ${leg?.warnings?.[0]}`}>!</span>}
                </div>
              </td>
              <td className={`r num grp ${closed ? '' : p.net_qty < 0 ? 'is-sell' : 'is-buy'}`}>{closed ? '0' : `${p.net_qty < 0 ? '−' : '+'}${fmtInt(Math.abs(p.net_qty))}`}</td>
              <td className="r num opt2">{closed ? '–' : fmtPrice(p.avg_price)}</td>
              <td className="r num opt1">{p.ltp != null && p.ltp > 0 ? fmtPrice(p.ltp) : '–'}</td>
              <td className={`r num grp pnlcol barcell ${p.pnl == null ? '' : p.pnl >= 0 ? 'is-up' : 'is-down'}`}>
                {p.pnl != null && <span className={`pbar pbar--${p.pnl >= 0 ? 'up' : 'down'}`} style={{ width: `${(Math.abs(p.pnl) / maxAbs) * 100}%` }} aria-hidden="true" />}
                <span className="barcell__v">{fmtPnl(p.pnl)}</span>
              </td>
              <td className={`r num grp barcell${c?.qty === 'bad' ? ' is-bad' : ''}`} title={leg && leg.sl_order_ids.length ? `Stop-loss covers ${fmtInt(leg.sl_qty)} of ${fmtInt(Math.abs(p.net_qty))}` : undefined}>
                <span className="barcell__v">{leg && leg.sl_order_ids.length ? fmtInt(leg.sl_qty) : '–'}</span>
                {leg && !closed && <Coverage sl={leg.sl_order_ids.length ? leg.sl_qty : 0} pos={Math.abs(p.net_qty)} />}
              </td>
              <td className="r num barcell" title={leg ? proximityText(leg) : undefined}>
                <span className="barcell__v">{leg ? fmtPrice(leg.sl_trigger) : '–'}</span>
                {leg && leg.sl_trigger != null && leg.ltp != null && <Proximity leg={leg} />}
              </td>
              <td className={`r num opt2${c?.rule === 'bad' ? ' is-bad' : ''}`} title={at ? `Rule: ${at.rule}` : undefined}>{at?.text ?? '–'}</td>
              {c ? (
                <>
                  <td className="c chk grp"><Tick tone={c.placed} label={c.placed === 'ok' ? 'SL placed' : c.placed === 'wait' ? 'Just opened, waiting for SL' : 'No SL placed'} /></td>
                  <td className="c chk"><Tick tone={c.exchange} label={c.exchange === 'ok' ? 'Held at the exchange' : c.exchange === 'wait' ? 'Sent, waiting for the exchange' : 'No SL'} /></td>
                  <td className="c chk"><Tick tone={c.qty} label={c.qty === 'ok' ? 'Same quantity' : c.qty === 'bad' ? `SL ${fmtInt(leg!.sl_qty)} vs position ${fmtInt(Math.abs(p.net_qty))}` : 'No SL'} /></td>
                  <td className="c chk"><Tick tone={c.rule} label={at ? `SL at ${at.text}; rule ${at.rule}` : ''} /></td>
                </>
              ) : (
                <td className="c muted grp" colSpan={4}>{closed ? 'Closed' : ''}</td>
              )}
            </tr>
          );
        })}
      </tbody>
      <tfoot>
        <tr>
          <td colSpan={2}>Total of {rows.length} {rows.length === 1 ? 'position' : 'positions'}</td>
          <td className="grp" />
          <td className="opt2" />
          <td className="opt1" />
          <td className={`r num grp pnlcol ${total >= 0 ? 'is-up' : 'is-down'}`}>{fmtPnl(total)}</td>
          <td className="grp" colSpan={2} />
          <td className="opt2" />
          <td className="grp" colSpan={4} />
        </tr>
      </tfoot>
    </table>
  );
}

// ---------- Order book ----------

type OrderView = 'working' | 'all' | 'trades';
type OrdSide = 'all' | 'BUY' | 'SELL';
type OrdType = 'all' | 'stop' | 'entry';
type OrdState = 'all' | 'done' | 'rejected' | 'cancelled';

/** Product names as the broker books print them. */
const BOOK_PRODUCT: Record<string, string> = { CARRYFORWARD: 'NRML', INTRADAY: 'MIS', DELIVERY: 'CNC', MTF: 'MTF' };

/**
 * Order type as a small mark, the way broker books show it: a circle for a plain order and a diamond
 * for a stop; filled when it executes at market, hollow when it rests at a price; dashed for GTT.
 */
function OrderType({ kind }: { kind: string }) {
  const stop = kind === 'SL_LIMIT' || kind === 'SL_MARKET' || kind === 'GTT_SL';
  const diamond = 'M4 .5 7.5 4 4 7.5 .5 4z';
  const glyph =
    kind === 'MARKET' ? <circle cx="4" cy="4" r="3.5" fill="currentColor" /> :
    kind === 'LIMIT' ? <circle cx="4" cy="4" r="3" fill="none" stroke="currentColor" strokeWidth="1.25" /> :
    kind === 'SL_MARKET' ? <path d={diamond} fill="currentColor" /> :
    kind === 'GTT_SL' ? <path d={diamond} fill="none" stroke="currentColor" strokeWidth="1.25" strokeDasharray="1.5 1.5" /> :
    <path d={diamond} fill="none" stroke="currentColor" strokeWidth="1.25" />;
  return (
    <span className={`otype${stop ? ' otype--stop' : ''}`} title={KIND_LABEL[kind] ?? kind}>
      <svg viewBox="0 0 8 8" width="8" height="8" aria-hidden="true">{glyph}</svg>
      {KIND_SHORT[kind] ?? kind}
    </span>
  );
}

const KIND_SHORT: Record<string, string> = { MARKET: 'MKT', LIMIT: 'LMT', SL_LIMIT: 'SL', SL_MARKET: 'SL-M', GTT_SL: 'GTT' };
const isStop = (kind: string) => kind === 'SL_LIMIT' || kind === 'SL_MARKET' || kind === 'GTT_SL';

function OrdersTable({ orders, linked }: { orders: Order[]; linked: Set<string> }) {
  if (!orders.length) return <div className="panel__empty">No orders match these filters.</div>;
  return (
    <table className="grid-t grid-t--book grid-t--orders">
      <thead>
        <tr>
          <th className="w-time">Time</th>
          <th className="w-side">Type</th>
          <th className="w-inst w-inst--ord">Instrument</th>
          <th className="w-oprod oprod">Product</th>
          <th className="r w-oqty grp">Qty.</th>
          <th className="r w-oprice">Price</th>
          <th className="w-state grp">Status</th>
        </tr>
      </thead>
      <tbody>
        {orders.map((o, i) => {
          const stop = isStop(o.kind);
          const live = OPEN_STATES.has(o.state);
          const hour = fmtClock(o.order_ts).slice(0, 2);
          const prevHour = i > 0 ? fmtClock(orders[i - 1].order_ts).slice(0, 2) : null;
          const detail = [KIND_LABEL[o.kind] ?? o.kind, o.price > 0 ? `limit ${fmtPrice(o.price)}` : null, o.trigger_price != null ? `trigger ${fmtPrice(o.trigger_price)}` : null, `order ${o.broker_order_id}`].filter(Boolean).join(' · ');
          return (
            <Fragment key={o.broker_order_id}>
            {hour !== prevHour && (
              <tr className="hourrow" aria-hidden="true">
                <td colSpan={7}><span>{hour}:00</span></td>
              </tr>
            )}
            <tr className={`${linked.has(o.broker_order_id) ? 'is-linked' : ''}${live ? '' : ' is-done'}`} title={o.reject_reason ?? detail}>
              <td className="num time tl">
                <i className={`tl__dot tl__dot--${o.state.toLowerCase()}`} aria-hidden="true" />
                {fmtClock(o.order_ts)}
              </td>
              <td><span className={`bs bs--${o.side.toLowerCase()}`}>{o.side}</span></td>
              <td>
                <div className="cc">
                  <Sym symbol={o.symbol} />
                  <OrderType kind={o.kind} />
                </div>
              </td>
              <td className="oprod"><span className={`ptag ptag--${o.product.toLowerCase()}`}>{BOOK_PRODUCT[o.product] ?? o.product}</span></td>
              <td className="r num grp">
                {live ? <><span className="muted qfill">{fmtInt(o.filled_qty)} / </span>{fmtInt(o.qty)}</> : fmtInt(o.filled_qty || o.qty)}
              </td>
              <td className="r num">
                {stop && o.trigger_price != null ? (
                  <><small className="trg">trg</small>{fmtPrice(o.trigger_price)}</>
                ) : o.kind === 'MARKET' || !(o.price > 0) ? (
                  <span className="muted">Market</span>
                ) : (
                  fmtPrice(o.price)
                )}
              </td>
              <td className="grp"><span className={`stag stag--${o.state.toLowerCase()}`}>{o.state === 'UNKNOWN' ? o.status_raw || 'Unknown' : STATE_LABEL[o.state] ?? o.state}</span></td>
            </tr>
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}

function TradesTable({ trades }: { trades: Trade[] }) {
  if (!trades.length) return <div className="panel__empty">No trades match these filters.</div>;
  return (
    <table className="grid-t grid-t--book grid-t--orders">
      <thead>
        <tr>
          <th className="w-time">Time</th>
          <th className="w-side">Side</th>
          <th className="w-inst w-inst--ord">Instrument</th>
          <th className="r w-qty">Qty</th>
          <th className="r w-px">Price</th>
        </tr>
      </thead>
      <tbody>
        {trades.map((t) => (
          <tr key={t.trade_id} title={`Trade ${t.trade_id} · order ${t.broker_order_id}`}>
            <td className="num time">{fmtClock(t.fill_ts)}</td>
            <td><span className={`bs bs--${t.side.toLowerCase()}`}>{t.side}</span></td>
            <td>
              <div className="cc">
                <Sym symbol={t.symbol} />
                <span className="tag tag--plain">{BOOK_PRODUCT[t.product] ?? t.product}</span>
              </div>
            </td>
            <td className="r num">{fmtInt(t.qty)}</td>
            <td className="r num">{fmtPrice(t.price)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ---------- Screen ----------

export function Positions({ accounts, account, onAccount, look, token, now, onAuthLost, onOpen, issues }: {
  accounts: Account[];
  account: string;
  onAccount: (id: string) => void;
  look: Lookups;
  token: string;
  now: number;
  onAuthLost: () => void;
  onOpen: (l: Leg) => void;
  issues: Map<string, number>;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const [pf, setPf] = useState<PosFilter>(POS_ALL);
  const [picked, setView] = useState<OrderView | null>(null);
  const [side, setSide] = useState<OrdSide>('all');
  const [otype, setOtype] = useState<OrdType>('all');
  const [ostate, setOstate] = useState<OrdState>('all');
  const [q, setQ] = useState('');
  const acc = accounts.find((a) => a.account_id === account);
  const { data, loading } = usePolled((signal) => (account ? fetchBook(token, account, signal) : Promise.resolve(null)), [token, account], 2500, onAuthLost);
  const book = data?.account_id === account ? data : null;

  // Every position of the day, each open one joined to its stop-loss check.
  const rows: Row[] = useMemo(() => {
    const legs = new Map((book?.legs ?? []).map((l) => [`${l.exchange}|${l.symbol}|${l.product}`, l]));
    const list = (book?.positions ?? []).map((p) => {
      const key = `${p.exchange}|${p.symbol}|${p.product}`;
      const c = parseContract(p.symbol, acc?.broker);
      return { key, p, leg: p.net_qty !== 0 ? legs.get(key) ?? null : null, underlying: c.underlying || p.symbol, expiry: c.expiry, kind: c.kind ?? '' };
    });
    const rank = (r: Row) => (r.p.net_qty === 0 ? 4 : r.leg ? { bad: 0, warn: 1, wait: 2, ok: 3 }[legChecks(r.leg).level] : 3);
    return list.sort((a, b) => rank(a) - rank(b) || a.p.symbol.localeCompare(b.p.symbol));
  }, [book, acc?.broker]);

  const underlyings = [...new Set(rows.map((r) => r.underlying))].sort();
  const expiries = [...new Set(rows.filter((r) => !pf.underlying || r.underlying === pf.underlying).map((r) => r.expiry).filter(Boolean))];
  const shownRows = rows.filter((r) => {
    const open = r.p.net_qty !== 0;
    if (pf.status === 'open' && !open) return false;
    if (pf.status === 'closed' && open) return false;
    if (pf.carry === 'today' && r.p.overnight_qty !== 0) return false;
    if (pf.carry === 'carried' && r.p.overnight_qty === 0) return false;
    if (pf.kind !== 'all' && r.kind !== pf.kind) return false;
    if (pf.product !== 'all' && r.p.product !== pf.product) return false;
    if (pf.underlying && r.underlying !== pf.underlying) return false;
    if (pf.expiry && r.expiry !== pf.expiry) return false;
    if (pf.problems && !(r.leg && (!legChecks(r.leg).ok || (r.leg.warnings?.length ?? 0) > 0))) return false;
    return true;
  });
  const filtered = JSON.stringify({ ...pf, status: 'all', problems: false }) !== JSON.stringify(POS_ALL);
  type PosTab = 'all' | 'open' | 'closed' | 'problems';
  const posTab: PosTab = pf.problems ? 'problems' : pf.status;
  const setPosTab = (t: PosTab) => setPf({ ...pf, status: t === 'problems' ? 'open' : t, problems: t === 'problems' });
  const problemCount = rows.filter((r) => r.leg && (!legChecks(r.leg).ok || (r.leg.warnings?.length ?? 0) > 0)).length;
  const posTabs: { id: PosTab; label: string; n: number; icon: typeof Time }[] = [
    { id: 'all', label: 'All positions', n: rows.length, icon: ListBulleted },
    { id: 'open', label: 'Open', n: rows.filter((r) => r.p.net_qty !== 0).length, icon: Activity },
    { id: 'closed', label: 'Closed', n: rows.filter((r) => r.p.net_qty === 0).length, icon: CheckmarkOutline },
    { id: 'problems', label: 'Problems', n: problemCount, icon: WarningAlt },
  ];

  const openLegs = rows.filter((r) => r.leg).map((r) => r.leg!);
  const problems = openLegs.map(legIssue).filter((x): x is string => !!x);
  const accProblem = acc ? accountIssue(acc, now) : null;
  const deskAlerts = acc?.alerts ?? [];
  const legWarnings = openLegs.filter((l) => legChecks(l).ok && (l.warnings?.length ?? 0) > 0);
  const hoverLeg = rows.find((r) => r.key === hover)?.leg;
  const linked = new Set(hoverLeg ? hoverLeg.sl_order_ids : openLegs.flatMap((l) => l.sl_order_ids));

  const working = (book?.orders ?? []).filter((o) => OPEN_STATES.has(o.state));
  const view: OrderView = picked ?? (working.length ? 'working' : 'all');
  const needle = q.trim().toUpperCase();
  const orderRows = (view === 'working' ? working : book?.orders ?? []).filter((o) => {
    if (side !== 'all' && o.side !== side) return false;
    if (otype === 'stop' && !isStop(o.kind)) return false;
    if (otype === 'entry' && isStop(o.kind)) return false;
    if (view === 'all' && ostate === 'done' && o.state !== 'COMPLETE') return false;
    if (view === 'all' && ostate === 'rejected' && o.state !== 'REJECTED') return false;
    if (view === 'all' && ostate === 'cancelled' && o.state !== 'CANCELLED') return false;
    if (needle && !o.symbol.includes(needle)) return false;
    return true;
  });
  const tradeRows = (book?.trades ?? []).filter((t) => (side === 'all' || t.side === side) && (!needle || t.symbol.includes(needle)));

  if (!accounts.length) return <div className="panel__empty panel__empty--page">Add a broker account under Accounts to see its positions here.</div>;

  const anyIssue = accProblem || problems.length || deskAlerts.length || legWarnings.length;
  // Every line, worst first; the worst one shows by default so the books keep the height.
  const lines: { key: string; text: string; tone: 'is-bad' | 'is-warn' }[] = [
    ...(accProblem ? [{ key: 'acc', text: accProblem, tone: 'is-bad' as const }] : []),
    ...deskAlerts.map((d) => ({ key: d.code + d.text, text: d.text, tone: d.level === 'RED' ? ('is-bad' as const) : ('is-warn' as const) })),
    ...problems.map((p) => ({ key: p, text: p, tone: 'is-bad' as const })),
    ...legWarnings.map((l) => ({ key: l.leg_key, text: `${l.symbol}: ${l.warnings![0]}`, tone: 'is-warn' as const })),
  ].sort((a, b) => Number(a.tone === 'is-warn') - Number(b.tone === 'is-warn'));
  return (
    <div className="pos">
      <div className="split">
        <section className="panel" aria-label="Position book">
          <div className="acctbar">
            <AccountPicker accounts={accounts} current={account} onPick={onAccount} look={look} issues={issues} now={now} />
            {acc && <AccountStats a={acc} />}
            {anyIssue ? (
              <button
                type="button"
                className={`acctbar__alert acctbar__alert--${problems.length || accProblem || deskAlerts.some((d) => d.level === 'RED') ? 'bad' : 'warn'}`}
                onClick={() => setPosTab('problems')}
                title={lines.map((l) => l.text).join(' · ')}
              >
                <WarningAlt size={14} aria-hidden="true" />
                {lines.length} {lines.length === 1 ? 'problem' : 'problems'}
              </button>
            ) : (
              <span className="acctbar__ok" title="Every open position has a stop-loss with the same quantity, inside the SL rule">
                <CheckmarkOutline size={14} aria-hidden="true" />
                All protected
              </span>
            )}
          </div>
          <header className="panel__head vtabs-head">
            <h2 className="sr-only">Positions</h2>
            <div className="vtabs" role="tablist" aria-label="Positions to show">
              {posTabs.map((t) => (
                <button key={t.id} type="button" role="tab" aria-selected={posTab === t.id} className={`vtab${t.id === 'problems' && t.n > 0 ? ' vtab--alert' : ''}`} onClick={() => setPosTab(t.id)}>
                  <t.icon size={14} aria-hidden="true" />
                  {t.label}
                  <span className="vtab__n num">{t.n}</span>
                </button>
              ))}
            </div>
          </header>
          <div className="filters" role="toolbar" aria-label="Filter positions">
            <Chip icon={Time} label="Taken" value={pf.carry} all="all" onChange={(v) => setPf({ ...pf, carry: v })} options={[['all', 'Any day'], ['today', 'Today'], ['carried', 'Carried']]} />
            <Chip icon={ChartCandlestick} label="Type" value={pf.kind} all="all" onChange={(v) => setPf({ ...pf, kind: v })} options={[['all', 'All'], ['CE', 'Calls (CE)'], ['PE', 'Puts (PE)'], ['FUT', 'Futures']]} />
            <Chip icon={Box} label="Product" value={pf.product} all="all" onChange={(v) => setPf({ ...pf, product: v })} options={[['all', 'All'], ['CARRYFORWARD', 'NRML'], ['INTRADAY', 'MIS']]} />
            <Chip icon={Catalog} label="Underlying" value={pf.underlying} all="" onChange={(v) => setPf({ ...pf, underlying: v, expiry: '' })} options={[['', 'All'], ...underlyings.map((u) => [u, u] as [string, string])]} />
            <Chip icon={Calendar} label="Expiry" value={pf.expiry} all="" onChange={(v) => setPf({ ...pf, expiry: v })} options={[['', 'All'], ...expiries.map((x) => [x, x] as [string, string])]} />
            {filtered && (
              <button type="button" className="fclear" onClick={() => setPf({ ...POS_ALL, status: pf.status, problems: pf.problems })} title="Clear filters">
                <FilterRemove size={14} aria-hidden="true" /> Clear
              </button>
            )}
          </div>
          <div className="panel__body">{loading && !book ? <div className="panel__empty">Loading…</div> : <PositionsTable rows={shownRows} hover={hover} onHover={setHover} onOpen={onOpen} />}</div>
        </section>

        <section className="panel" aria-label="Order book">
          <div className="acctbar acctbar--orders">
            <dl className="astats">
              <div>
                <dt>Open</dt>
                <dd className="num">{working.length}</dd>
              </div>
              <div>
                <dt>Executed</dt>
                <dd className="num is-up">{(book?.orders ?? []).filter((o) => o.state === 'COMPLETE').length}</dd>
              </div>
              <div>
                <dt>Rejected</dt>
                <dd className={`num${(book?.orders ?? []).some((o) => o.state === 'REJECTED') ? ' is-down' : ''}`}>{(book?.orders ?? []).filter((o) => o.state === 'REJECTED').length}</dd>
              </div>
              <div>
                <dt>Stop-loss live</dt>
                <dd className="num">{working.filter((o) => isStop(o.kind)).length}</dd>
              </div>
              <div className="astats__opt">
                <dt>Trades</dt>
                <dd className="num">{book?.trades.length ?? 0}</dd>
              </div>
            </dl>
          </div>
          <header className="panel__head vtabs-head">
            <h2 className="sr-only">Orders</h2>
            <div className="vtabs" role="tablist" aria-label="Order book">
              {([['working', 'Open orders', working.length, Time], ['all', 'All orders', book?.orders.length ?? 0, ListBulleted], ['trades', 'Trades', book?.trades.length ?? 0, CheckmarkOutline]] as const).map(([v, label, n, Icon]) => (
                <button key={v} type="button" role="tab" aria-selected={view === v} className="vtab" onClick={() => setView(v)}>
                  <Icon size={14} aria-hidden="true" />
                  {label}
                  <span className="vtab__n num">{n}</span>
                </button>
              ))}
            </div>
          </header>
          <div className="filters" role="toolbar" aria-label="Filter orders">
            <Chip icon={ArrowsHorizontal} label="Side" value={side} all="all" onChange={setSide} options={[['all', 'All'], ['BUY', 'Buy'], ['SELL', 'Sell']]} />
            {view !== 'trades' && <Chip icon={Tag} label="Order" value={otype} all="all" onChange={setOtype} options={[['all', 'All'], ['stop', 'Stop-loss'], ['entry', 'Entry']]} />}
            {view === 'all' && <Chip icon={Activity} label="Status" value={ostate} all="all" onChange={setOstate} options={[['all', 'Any'], ['done', 'Executed'], ['rejected', 'Rejected'], ['cancelled', 'Cancelled']]} />}
            <label className="search">
              <Search size={14} aria-hidden="true" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search, e.g. NIFTY…" aria-label="Search instrument" name="q" type="search" autoComplete="off" spellCheck={false} />
            </label>
          </div>
          <div className="panel__body">
            {loading && !book ? <div className="panel__empty">Loading…</div> : view === 'trades' ? <TradesTable trades={tradeRows} /> : <OrdersTable orders={orderRows} linked={linked} />}
          </div>
          <footer className="panel__foot muted">Point at or tab to a position to light up its stop-loss orders here.</footer>
        </section>
      </div>
    </div>
  );
}
