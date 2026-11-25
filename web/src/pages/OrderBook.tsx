import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { fetchBook } from '../api';
import { KIND_LABEL, OPEN_STATES, STATE_LABEL } from '../components/bookParts';
import { BROKER_NAME, fmtClock, fmtDuration, fmtInt, fmtPrice, fmtRupee } from '../format';
import { usePolled } from '../hooks';
import { buildFlow } from './Flow';
import type { Account, Order, StateView, Trade } from '../types';

interface Props {
  view: StateView;
  token: string;
  onAuthLost: () => void;
}

type Book = 'orders' | 'trades';
type Status = 'all' | 'pending' | 'executed' | 'rejected' | 'cancelled';


interface Col {
  key: string;
  label: string;
  num?: boolean;
  cell: (o: Row) => ReactNode;
  cls?: (o: Row) => string | undefined;
  title?: (o: Row) => string | undefined;
}

const COLS: Col[] = [
  { key: 'time', label: 'Time', cell: (o) => fmtClock(o.order_ts) },
  { key: 'orderNo', label: 'Order no.', cell: (o) => o.broker_order_id, cls: () => 'mono' },
  { key: 'client', label: 'Client', cell: (o) => o.account.client_id },
  { key: 'broker', label: 'Broker', cell: (o) => BROKER_NAME[o.account.broker] },
  { key: 'exch', label: 'Exch', cell: (o) => o.exchange },
  { key: 'symbol', label: 'Symbol', cell: (o) => o.symbol, cls: () => 'ob-sym' },
  { key: 'side', label: 'B/S', cell: (o) => (o.side === 'BUY' ? 'B' : 'S'), cls: () => 'ob-side' },
  { key: 'buysell', label: 'Buy/Sell', cell: (o) => (o.side === 'BUY' ? 'Buy' : 'Sell'), cls: () => 'ob-side' },
  { key: 'product', label: 'Product', cell: (o) => o.product.slice(0, 4) },
  { key: 'type', label: 'Type', cell: (o) => KIND_LABEL[o.kind] ?? o.kind },
  { key: 'qty', label: 'Qty', num: true, cell: (o) => fmtInt(o.qty) },
  { key: 'traded', label: 'Traded', num: true, cell: (o) => fmtInt(o.filled_qty) },
  { key: 'pending', label: 'Pend.', num: true, cell: (o) => fmtInt(o.pending_qty) },
  { key: 'price', label: 'Price', num: true, cell: (o) => (o.price ? fmtPrice(o.price) : 'MKT') },
  { key: 'trigger', label: 'Trigger', num: true, cell: (o) => (o.trigger_price != null ? fmtPrice(o.trigger_price) : '–') },
  { key: 'value', label: 'Value', num: true, cell: (o) => fmtRupee(o.qty * o.price) },
  { key: 'status', label: 'Status', cell: (o) => <span className={`ob-state ob-state--${statusOf(o)}`}>{STATE_LABEL[o.state] ?? o.status_raw}</span> },
  { key: 'slIn', label: 'SL in', num: true, cell: (o) => (o.slGap !== null ? fmtDuration(o.slGap) : o.hasStop ? 'in' : '–') },
  { key: 'remark', label: 'Remark', cell: (o) => o.reject_reason ?? (OPEN_STATES.has(o.state) ? o.status_raw : ''), cls: () => 'ob-remark', title: (o) => o.reject_reason ?? o.status_raw },
];
const COL_BY_KEY = new Map(COLS.map((c) => [c.key, c]));

/**
 * Column sets in the order each terminal lays them out. These come from memory of those terminals, not from
 * a screenshot, so adjust any of them with the Columns menu; the choice is remembered.
 */
const PRESETS: Record<string, { label: string; keys: string[] }> = {
  desk: { label: 'RMS desk', keys: ['time', 'orderNo', 'client', 'exch', 'symbol', 'side', 'product', 'type', 'qty', 'traded', 'pending', 'price', 'trigger', 'status', 'slIn', 'remark'] },
  nest: { label: 'NEST', keys: ['exch', 'symbol', 'buysell', 'product', 'type', 'qty', 'price', 'trigger', 'traded', 'pending', 'status', 'orderNo', 'time', 'remark'] },
  odin: { label: 'ODIN', keys: ['time', 'orderNo', 'client', 'symbol', 'buysell', 'qty', 'price', 'trigger', 'traded', 'pending', 'status', 'product', 'type'] },
  next: { label: 'NEXT', keys: ['symbol', 'buysell', 'qty', 'traded', 'price', 'status', 'time', 'orderNo', 'product', 'type', 'remark'] },
};
const COLS_KEY = 'slg.ob.cols';

type Row = Order & { account: Account; slGap: number | null; hasStop: boolean };
type TradeRow = Trade & { account: Account };

const statusOf = (o: Order): Exclude<Status, 'all'> =>
  o.state === 'COMPLETE' ? 'executed' : o.state === 'REJECTED' ? 'rejected' : o.state === 'CANCELLED' ? 'cancelled' : 'pending';

const STATUS_TABS: [Status, string][] = [
  ['all', 'All'],
  ['pending', 'Pending'],
  ['executed', 'Executed'],
  ['rejected', 'Rejected'],
  ['cancelled', 'Cancelled'],
];

/** The order book and trade book in the dense grid layout of a broker trading terminal (NEST, ODIN, NEXT). */
export function OrderBook({ view, token, onAuthLost }: Props) {
  const [book, setBook] = useState<Book>('orders');
  const [status, setStatus] = useState<Status>('all');
  const [account, setAccount] = useState('ALL');
  const [side, setSide] = useState<'ALL' | 'BUY' | 'SELL'>('ALL');
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string | null>(null);
  const [colKeys, setColKeys] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(COLS_KEY) ?? 'null') as string[] | null;
      if (Array.isArray(saved) && saved.some((k) => COL_BY_KEY.has(k))) return saved.filter((k) => COL_BY_KEY.has(k));
    } catch {
      /* storage blocked or unreadable */
    }
    return PRESETS.desk.keys;
  });
  const [colMenu, setColMenu] = useState(false);
  const cols = colKeys.map((k) => COL_BY_KEY.get(k)!);
  const setCols = (keys: string[]) => {
    setColKeys(keys);
    try {
      localStorage.setItem(COLS_KEY, JSON.stringify(keys));
    } catch {
      /* storage blocked */
    }
  };
  const colsRef = useRef<HTMLDivElement>(null);
  // Click outside the menu, or press Escape, to close it.
  useEffect(() => {
    if (!colMenu) return;
    const onDown = (e: MouseEvent) => {
      if (colsRef.current && !colsRef.current.contains(e.target as Node)) setColMenu(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setColMenu(false);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [colMenu]);
  const toggleCol = (k: string) => {
    if (colKeys.includes(k)) return colKeys.length > 1 ? setCols(colKeys.filter((x) => x !== k)) : undefined;
    // A column added from the menu goes in its natural place among the others.
    const order = COLS.map((c) => c.key);
    setCols([...colKeys, k].sort((a, b) => order.indexOf(a) - order.indexOf(b)));
  };
  const ids = view.accounts.map((a) => a.account_id).join(',');
  const wrap = useRef<HTMLDivElement>(null);

  const { data, error, loading } = usePolled(
    async (signal) => {
      const books = await Promise.all(view.accounts.map(async (a) => ({ a, b: await fetchBook(token, a.account_id, signal) })));
      const orders: Row[] = [];
      const trades: TradeRow[] = [];
      for (const { a, b } of books) {
        const flow = new Map(buildFlow(a.account_id, b).map((r) => [r.entry.broker_order_id, r]));
        for (const o of b.orders) {
          const f = flow.get(o.broker_order_id);
          orders.push({ ...o, account: a, slGap: f?.stop && f.gapSecs !== null && f.gapSecs >= 0 ? f.gapSecs : null, hasStop: !!f?.stop });
        }
        for (const t of b.trades) trades.push({ ...t, account: a });
      }
      return { orders, trades };
    },
    [token, ids],
    2000,
    onAuthLost,
  );

  const needle = q.trim().toLowerCase();
  const inScope = <T extends { account: Account; symbol: string; side: 'BUY' | 'SELL' }>(r: T) =>
    (account === 'ALL' || r.account.account_id === account) && (side === 'ALL' || r.side === side) && (!needle || `${r.symbol} ${r.account.client_id}`.toLowerCase().includes(needle));

  const orders = useMemo(() => (data?.orders ?? []).filter(inScope).sort((x, y) => y.order_ts.localeCompare(x.order_ts)), [data, account, side, needle]); // eslint-disable-line react-hooks/exhaustive-deps
  const trades = useMemo(() => (data?.trades ?? []).filter(inScope).sort((x, y) => y.fill_ts.localeCompare(x.fill_ts)), [data, account, side, needle]); // eslint-disable-line react-hooks/exhaustive-deps
  const counts = useMemo(() => {
    const c = { all: orders.length, pending: 0, executed: 0, rejected: 0, cancelled: 0 };
    for (const o of orders) c[statusOf(o)] += 1;
    return c;
  }, [orders]);
  const shown = status === 'all' ? orders : orders.filter((o) => statusOf(o) === status);
  const tradedValue = trades.reduce((s, t) => s + t.qty * t.price, 0);

  // Arrow keys move the highlighted row, as in a terminal grid.
  const keys = book === 'orders' ? shown.map((o) => `${o.account.account_id}:${o.broker_order_id}`) : trades.map((t) => `${t.account.account_id}:${t.trade_id}`);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!['ArrowDown', 'ArrowUp'].includes(e.key) || ['INPUT', 'SELECT', 'TEXTAREA'].includes((e.target as HTMLElement).tagName)) return;
      e.preventDefault();
      const i = picked ? keys.indexOf(picked) : -1;
      const next = keys[Math.min(keys.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)))];
      if (next) {
        setPicked(next);
        wrap.current?.querySelector(`[data-k="${CSS.escape(next)}"]`)?.scrollIntoView({ block: 'nearest' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keys, picked]);

  if (loading && !data) return <div className="skeleton" aria-busy="true"><div style={{ height: '14rem' }} /></div>;
  if (error && !data) return <div className="banner banner--warn" role="alert"><span className="banner__text"><strong>Could not load the order book.</strong> {error}</span></div>;

  return (
    <section className="core ob" aria-label="Order book">
      <header className="ob-bar">
        <div className="ob-tabs" role="tablist" aria-label="Book">
          <button type="button" role="tab" aria-selected={book === 'orders'} onClick={() => setBook('orders')}>Order book <i>{orders.length}</i></button>
          <button type="button" role="tab" aria-selected={book === 'trades'} onClick={() => setBook('trades')}>Trade book <i>{trades.length}</i></button>
        </div>
        {book === 'orders' && (
          <div className="ob-status" role="group" aria-label="Order status">
            {STATUS_TABS.map(([id, label]) => (
              <button key={id} type="button" className={`ob-chip ob-chip--${id}`} aria-pressed={status === id} onClick={() => setStatus(id)}>
                {label} <i>{counts[id]}</i>
              </button>
            ))}
          </div>
        )}
        <div className="ob-filters">
          <select className="sel" aria-label="Account" value={account} onChange={(e) => setAccount(e.target.value)}>
            <option value="ALL">All accounts</option>
            {view.accounts.map((a) => <option key={a.account_id} value={a.account_id}>{a.client_id} · {BROKER_NAME[a.broker]}</option>)}
          </select>
          <select className="sel" aria-label="Buy or sell" value={side} onChange={(e) => setSide(e.target.value as 'ALL' | 'BUY' | 'SELL')}>
            <option value="ALL">Buy and sell</option>
            <option value="BUY">Buy</option>
            <option value="SELL">Sell</option>
          </select>
          <div className="ob-cols" ref={colsRef}>
            <button type="button" className="btn" aria-expanded={colMenu} onClick={() => setColMenu((v) => !v)}>Columns</button>
            {colMenu && (
              <div className="ob-cols__menu" role="dialog" aria-label="Choose columns">
                <div className="ob-cols__presets">
                  {Object.entries(PRESETS).map(([id, p]) => (
                    <button key={id} type="button" className="ob-chip" aria-pressed={p.keys.join() === colKeys.join()} onClick={() => setCols(p.keys)}>{p.label}</button>
                  ))}
                </div>
                <ul>
                  {COLS.map((c) => (
                    <li key={c.key}><label><input type="checkbox" checked={colKeys.includes(c.key)} onChange={() => toggleCol(c.key)} /> {c.label}</label></li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          <input className="ob-search" aria-label="Find a symbol or client" placeholder="Symbol or client" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </header>

      <div className="ob-scroll" ref={wrap} tabIndex={0} role="region" aria-label={book === 'orders' ? 'Orders grid' : 'Trades grid'}>
        {book === 'orders' ? (
          <table className="ob-grid">
            <thead>
              <tr>
                {cols.map((c) => <th key={c.key} className={c.num ? 'num' : undefined}>{c.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {shown.map((o) => {
                const k = `${o.account.account_id}:${o.broker_order_id}`;
                return (
                  <tr key={k} data-k={k} className={`${o.side === 'BUY' ? 'is-buy' : 'is-sell'}${picked === k ? ' is-picked' : ''}`} onClick={() => setPicked(k)}>
                    {cols.map((c) => <td key={c.key} className={c.cls?.(o)} title={c.title?.(o)}>{c.cell(o)}</td>)}
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <table className="ob-grid">
            <thead>
              <tr>
                <th>Time</th><th>Trade no.</th><th>Order no.</th><th>Client</th><th>Exch</th><th>Symbol</th><th>B/S</th><th>Product</th>
                <th className="num">Qty</th><th className="num">Price</th><th className="num">Value</th>
              </tr>
            </thead>
            <tbody>
              {trades.map((t) => {
                const k = `${t.account.account_id}:${t.trade_id}`;
                return (
                  <tr key={k} data-k={k} className={`${t.side === 'BUY' ? 'is-buy' : 'is-sell'}${picked === k ? ' is-picked' : ''}`} onClick={() => setPicked(k)}>
                    <td>{fmtClock(t.fill_ts)}</td>
                    <td className="mono">{t.trade_id}</td>
                    <td className="mono">{t.broker_order_id}</td>
                    <td title={BROKER_NAME[t.account.broker]}>{t.account.client_id}</td>
                    <td>{t.exchange}</td>
                    <td className="ob-sym">{t.symbol}</td>
                    <td className="ob-side">{t.side === 'BUY' ? 'B' : 'S'}</td>
                    <td>{t.product.slice(0, 4)}</td>
                    <td className="num">{fmtInt(t.qty)}</td>
                    <td className="num">{fmtPrice(t.price)}</td>
                    <td className="num">{fmtRupee(t.qty * t.price)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {(book === 'orders' ? shown.length : trades.length) === 0 && <p className="ob-empty">{view.accounts.length === 0 ? 'Connect a broker to see orders.' : book === 'orders' ? 'No orders match.' : 'No trades match.'}</p>}
      </div>

      <footer className="ob-foot">
        <span>Orders <b className="num">{counts.all}</b></span>
        <span>Pending <b className="num">{counts.pending}</b></span>
        <span>Executed <b className="num">{counts.executed}</b></span>
        <span>Rejected <b className="num">{counts.rejected}</b></span>
        <span>Cancelled <b className="num">{counts.cancelled}</b></span>
        <span className="ob-foot__end">Trades <b className="num">{trades.length}</b> · Traded value <b className="num">{fmtRupee(tradedValue)}</b></span>
      </footer>
    </section>
  );
}
