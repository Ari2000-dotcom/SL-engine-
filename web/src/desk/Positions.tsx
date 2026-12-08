import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ArrowsHorizontal, Box, Calendar, Catalog, ChartCandlestick, CheckmarkOutline, ChevronDown, Close, Filter, ListBulleted, Search, Tag, Time, WarningAlt } from './ico';
import { createPortal } from 'react-dom';
import { fetchBook } from '../api';
import { OPEN_STATES, STATE_LABEL, KIND_LABEL, fillPrices } from '../components/bookParts';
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

/** One filter offered in a FilterMenu. `all` is the value that means "no filter". */
interface FilterDef {
  key: string;
  label: string;
  icon: ChipIcon;
  value: string;
  all: string;
  options: [string, string][];
  onChange: (v: string) => void;
}

/**
 * Every filter of a book behind one "Filters" button. The button shows how many are on and turns blue
 * when the list is narrowed; it opens a panel with one row per filter (short lists as buttons, long ones
 * as a select) and a Reset. Filters in use also sit beside the button as chips that remove themselves.
 */
function FilterMenu({ label, filters, onReset, compact }: { label: string; filters: FilterDef[]; onReset: () => void; compact?: boolean }) {
  // The panel is drawn at page level, under the button, so the book's clipped edges never cut it off.
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const open = at !== null;
  const box = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const active = filters.filter((f) => f.value !== f.all);
  const toggle = () => {
    if (open || !btn.current) return setAt(null);
    const r = btn.current.getBoundingClientRect();
    setAt({ top: r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - 348)) });
  };
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!box.current?.contains(t) && !panel.current?.contains(t)) setAt(null);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setAt(null);
        btn.current?.focus();
      }
    };
    const close = () => setAt(null);
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
      window.removeEventListener('resize', close);
    };
  }, [open]);
  const text = (f: FilterDef) => f.options.find(([v]) => v === f.value)?.[1] ?? f.value;
  return (
    <div className="fmenu" ref={box}>
      {compact ? (
        <button ref={btn} type="button" className={`fmenu__icon${active.length ? ' is-set' : ''}`} aria-expanded={open} aria-haspopup="dialog" onClick={toggle} title={active.length ? `${label}: ${active.map((f) => `${f.label} ${text(f)}`).join(', ')}` : label} aria-label={label}>
          <Filter size={12} aria-hidden="true" />
          {active.length > 0 && <i className="fmenu__dot" aria-hidden="true" />}
        </button>
      ) : (
        <button ref={btn} type="button" className={`fmenu__btn${active.length ? ' is-set' : ''}`} aria-expanded={open} aria-haspopup="dialog" onClick={toggle}>
          <Filter size={14} aria-hidden="true" />
          <span>Filters</span>
          {active.length > 0 && <span className="fmenu__n num">{active.length}</span>}
          <ChevronDown size={12} aria-hidden="true" className="fmenu__caret" />
        </button>
      )}
      {!compact && active.map((f) => (
        <button key={f.key} type="button" className="fmenu__chip" onClick={() => f.onChange(f.all)} title={`Remove the ${f.label.toLowerCase()} filter`}>
          <span className="fmenu__chip-k">{f.label}</span>
          <span className="fmenu__chip-v">{text(f)}</span>
          <Close size={12} aria-hidden="true" />
        </button>
      ))}
      {open && createPortal(
        <div ref={panel} className="fmenu__panel" role="dialog" aria-label={label} style={{ top: at.top, left: at.left }}>
          <div className="fmenu__head">
            <b>{label}</b>
            <button type="button" className="fmenu__reset" onClick={onReset} disabled={!active.length}>Reset</button>
          </div>
          {filters.map((f) => (
            <div key={f.key} className={`fmenu__row${f.value !== f.all ? ' is-set' : ''}`}>
              <span className="fmenu__label">
                <f.icon size={13} aria-hidden="true" />
                {f.label}
              </span>
              {f.options.length <= 4 ? (
                <div className="fmenu__seg" role="radiogroup" aria-label={f.label}>
                  {f.options.map(([v, t]) => (
                    <button key={v} type="button" role="radio" aria-checked={v === f.value} onClick={() => f.onChange(v)}>
                      {t}
                    </button>
                  ))}
                </div>
              ) : (
                <label className="fmenu__select">
                  <select value={f.value} onChange={(e) => f.onChange(e.target.value)} aria-label={f.label}>
                    {f.options.map(([v, t]) => (
                      <option key={v} value={v}>{t}</option>
                    ))}
                  </select>
                  <ChevronDown size={12} aria-hidden="true" />
                </label>
              )}
            </div>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
}


/** A column heading with its filters behind a small funnel icon. */
function ColHead({ title, filters, onReset }: { title: string; filters?: FilterDef[]; onReset?: () => void }) {
  if (!filters?.length || !onReset) return <>{title}</>;
  return (
    <span className="colhead">
      <span>{title}</span>
      <FilterMenu compact label={`Filter by ${title.toLowerCase()}`} filters={filters} onReset={onReset} />
    </span>
  );
}

/** Column filters a table shows in its headings, and how to clear all of them. */
interface HeadFilters {
  cols: Record<string, { filters: FilterDef[]; reset: () => void }>;
  active: boolean;
  resetAll: () => void;
}

/** Empty table: says so, and offers to clear the filters when they are what emptied it. */
function EmptyRows({ what, head }: { what: string; head?: HeadFilters }) {
  return (
    <div className="panel__empty">
      No {what} match these filters.
      {head?.active && (
        <button type="button" className="fmenu__reset fmenu__reset--empty" onClick={head.resetAll}>Reset filters</button>
      )}
    </div>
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

function PositionsTable({ rows, hover, onHover, onOpen, head }: { rows: Row[]; hover: string | null; onHover: (k: string | null) => void; onOpen: (l: Leg) => void; head?: HeadFilters }) {
  if (!rows.length) return <EmptyRows what="positions" head={head} />;
  const total = rows.reduce((s, r) => s + (r.p.pnl ?? 0), 0);
  // Every P&L bar is drawn against the largest P&L in view, so the eye finds the big movers first.
  const maxAbs = Math.max(1, ...rows.map((r) => Math.abs(r.p.pnl ?? 0)));
  return (
    <table className="grid-t grid-t--book">
      <thead>
        <tr>
          <th className="w-prod"><ColHead title="Product" filters={head?.cols.product?.filters} onReset={head?.cols.product?.reset} /></th>
          <th className="w-inst"><ColHead title="Instrument" filters={head?.cols.instrument?.filters} onReset={head?.cols.instrument?.reset} /></th>
          <th className="r w-qty grp">Qty</th>
          <th className="r w-px opt2">Avg</th>
          <th className="r w-px opt1">LTP</th>
          <th className="r w-pnl grp pnlcol">P&amp;L</th>
          <th className="r w-qty grp head-check">SL qty</th>
          <th className="r w-px head-check">Trigger</th>
          <th className="r w-at opt2 head-check">SL at</th>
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
                  {p.overnight_qty !== 0 && <span className="tag" title={`Carried forward from the last session: ${fmtInt(p.overnight_qty)}`}>CF</span>}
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
/**
 * Newest-placed first, then by order number. Placement time does not change when an order fills or is
 * modified, so rows hold their place; the server sends the same order, this only guards the screen.
 */
const byPlaced = (a: Order, b: Order): number =>
  Date.parse(b.order_ts) - Date.parse(a.order_ts) || b.broker_order_id.length - a.broker_order_id.length || b.broker_order_id.localeCompare(a.broker_order_id);
const isStop = (kind: string) => kind === 'SL_LIMIT' || kind === 'SL_MARKET' || kind === 'GTT_SL';

/**
 * A market order carries no price of its own: show MKT and, once it has filled, the average price it
 * executed at, taken from the trade book. Until the trade book catches up a filled order shows "MKT …".
 */
function MarketPrice({ fill, filled }: { fill: number | undefined; filled: number }) {
  return (
    <span className="mktpx" title={fill != null ? `Market order, executed at an average of ${fmtPrice(fill)} for ${fmtInt(filled)} qty` : filled > 0 ? 'Filled; the execution price arrives with the next trade-book read' : 'Market order, not filled yet'}>
      <span className="mktpx__tag">MKT</span>
      {fill != null ? <span className="mktpx__px">{fmtPrice(fill)}</span> : filled > 0 ? <span className="muted">…</span> : null}
    </span>
  );
}

function OrdersTable({ orders, linked, fills, head }: { orders: Order[]; linked: Set<string>; fills: Map<string, number>; head?: HeadFilters }) {
  if (!orders.length) return <EmptyRows what="orders" head={head} />;
  return (
    <table className="grid-t grid-t--book grid-t--orders">
      <thead>
        <tr>
          <th className="w-time">Time</th>
          <th className="w-side"><ColHead title="Type" filters={head?.cols.type?.filters} onReset={head?.cols.type?.reset} /></th>
          <th className="w-inst w-inst--ord">Instrument</th>
          <th className="w-oprod oprod">Product</th>
          <th className="r w-oqty grp">Qty.</th>
          <th className="r w-oprice">Price</th>
          <th className="w-state grp"><ColHead title="Status" filters={head?.cols.status?.filters} onReset={head?.cols.status?.reset} /></th>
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
                  <MarketPrice fill={fills.get(o.broker_order_id)} filled={o.filled_qty} />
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

function TradesTable({ trades, head }: { trades: Trade[]; head?: HeadFilters }) {
  if (!trades.length) return <EmptyRows what="trades" head={head} />;
  return (
    <table className="grid-t grid-t--book grid-t--orders">
      <thead>
        <tr>
          <th className="w-time">Time</th>
          <th className="w-side"><ColHead title="Side" filters={head?.cols.type?.filters} onReset={head?.cols.type?.reset} /></th>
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
  const fills = useMemo(() => fillPrices(book?.trades ?? []), [book]);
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
  }).sort(byPlaced);
  const tradeRows = (book?.trades ?? []).filter((t) => (side === 'all' || t.side === side) && (!needle || t.symbol.includes(needle)));

  // Column filters: each heading carries the filters for its own column.
  const posHead: HeadFilters = {
    active: pf.carry !== 'all' || pf.kind !== 'all' || pf.product !== 'all' || pf.underlying !== '' || pf.expiry !== '',
    resetAll: () => setPf((p) => ({ ...POS_ALL, status: p.status, problems: p.problems })),
    cols: {
      product: {
        reset: () => setPf((p) => ({ ...p, product: 'all' })),
        filters: [{ key: 'product', label: 'Product', icon: Box, value: pf.product, all: 'all', options: [['all', 'All'], ['CARRYFORWARD', 'NRML'], ['INTRADAY', 'MIS']], onChange: (v) => setPf((p) => ({ ...p, product: v as PosFilter['product'] })) }],
      },
      instrument: {
        reset: () => setPf((p) => ({ ...p, underlying: '', kind: 'all', expiry: '', carry: 'all' })),
        filters: [
          { key: 'underlying', label: 'Underlying', icon: Catalog, value: pf.underlying, all: '', options: [['', 'All'], ...underlyings.map((u) => [u, u] as [string, string])], onChange: (v) => setPf((p) => ({ ...p, underlying: v, expiry: '' })) },
          { key: 'kind', label: 'Type', icon: ChartCandlestick, value: pf.kind, all: 'all', options: [['all', 'All'], ['CE', 'CE'], ['PE', 'PE'], ['FUT', 'FUT']], onChange: (v) => setPf((p) => ({ ...p, kind: v as PosFilter['kind'] })) },
          { key: 'expiry', label: 'Expiry', icon: Calendar, value: pf.expiry, all: '', options: [['', 'All'], ...expiries.map((x) => [x, x] as [string, string])], onChange: (v) => setPf((p) => ({ ...p, expiry: v })) },
          { key: 'carry', label: 'Taken', icon: Time, value: pf.carry, all: 'all', options: [['all', 'Any day'], ['today', 'Today'], ['carried', 'Carried']], onChange: (v) => setPf((p) => ({ ...p, carry: v as PosFilter['carry'] })) },
        ],
      },
    },
  };
  const ordHead: HeadFilters = {
    active: side !== 'all' || otype !== 'all' || ostate !== 'all',
    resetAll: () => {
      setSide('all');
      setOtype('all');
      setOstate('all');
    },
    cols: {
      type: {
        reset: () => {
          setSide('all');
          setOtype('all');
        },
        filters: [
          { key: 'side', label: 'Side', icon: ArrowsHorizontal, value: side, all: 'all', options: [['all', 'All'], ['BUY', 'Buy'], ['SELL', 'Sell']], onChange: (v) => setSide(v as OrdSide) },
          ...(view !== 'trades' ? [{ key: 'otype', label: 'Order', icon: Tag, value: otype, all: 'all', options: [['all', 'All'], ['stop', 'Stop-loss'], ['entry', 'Entry']] as [string, string][], onChange: (v: string) => setOtype(v as OrdType) }] : []),
        ],
      },
      status: {
        reset: () => setOstate('all'),
        filters: view === 'all' ? [{ key: 'ostate', label: 'Status', icon: Activity, value: ostate, all: 'all', options: [['all', 'Any'], ['done', 'Executed'], ['rejected', 'Rejected'], ['cancelled', 'Cancelled']], onChange: (v) => setOstate(v as OrdState) }] : [],
      },
    },
  };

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
        <section className="panel" aria-labelledby="position-book-title">
          <header className="book-heading">
            <h2 id="position-book-title">Position book</h2>
            <AccountPicker accounts={accounts} current={account} onPick={onAccount} look={look} issues={issues} now={now} />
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
          </header>
          <div className="acctbar">{acc && <AccountStats a={acc} />}</div>
          <header className="panel__head vtabs-head">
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
          <div className="panel__body">{loading && !book ? <div className="panel__empty">Loading…</div> : <PositionsTable rows={shownRows} hover={hover} onHover={setHover} onOpen={onOpen} head={posHead} />}</div>
        </section>

        <section className="panel" aria-labelledby="order-book-title">
          <header className="book-heading">
            <h2 id="order-book-title">Order book</h2>
          </header>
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
            <div className="vtabs" role="tablist" aria-label="Order book">
              {([['working', 'Open orders', working.length, Time], ['all', 'All orders', book?.orders.length ?? 0, ListBulleted], ['trades', 'Trades', book?.trades.length ?? 0, CheckmarkOutline]] as const).map(([v, label, n, Icon]) => (
                <button key={v} type="button" role="tab" aria-selected={view === v} className="vtab" onClick={() => setView(v)}>
                  <Icon size={14} aria-hidden="true" />
                  {label}
                  <span className="vtab__n num">{n}</span>
                </button>
              ))}
            </div>
            <label className="search search--tabs">
              <Search size={14} aria-hidden="true" />
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" aria-label="Search instrument" name="q" type="search" autoComplete="off" spellCheck={false} />
            </label>
          </header>
          <div className="panel__body">
            {loading && !book ? <div className="panel__empty">Loading…</div> : view === 'trades' ? <TradesTable trades={tradeRows} head={ordHead} /> : <OrdersTable orders={orderRows} linked={linked} fills={fills} head={ordHead} />}
          </div>
          <footer className="panel__foot muted">Point at or tab to a position to light up its stop-loss orders here.</footer>
        </section>
      </div>
    </div>
  );
}
