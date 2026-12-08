import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { fetchBook } from '../api';
import { KIND_LABEL, OPEN_STATES, STATE_LABEL, fillPrices, isMarketOrder } from '../components/bookParts';
import { BROKER_NAME, PRODUCT_LABEL, fmtClock, fmtDuration, fmtInt, fmtPrice, fmtRupee } from '../format';
import { usePolled } from '../hooks';
import { buildFlow } from './Flow';
import { parseContract, type Contract } from '../contract';
import { Strike } from '../components/Contract';
import type { Account, Order, StateView, Trade } from '../types';

interface Props {
  view: StateView;
  token: string;
  onAuthLost: () => void;
}

type Book = 'orders' | 'trades';
type Status = 'all' | 'pending' | 'executed' | 'rejected' | 'cancelled' | 'nosl' | 'badprod';


interface Col {
  key: string;
  label: string;
  num?: boolean;
  cell: (o: Row) => ReactNode;
  cls?: (o: Row) => string | undefined;
  title?: (o: Row) => string | undefined;
}

/** Where a row stands on stop-loss: the one question the desk asks of every order. */
type Sl = 'placed' | 'hit' | 'missing' | 'closed' | 'stop' | 'na';
const SL_TEXT: Record<Sl, string> = { placed: 'SL placed', hit: 'SL hit', missing: 'NO SL', closed: 'Closed', stop: 'SL order', na: '' };
const SL_TITLE: Record<Sl, string> = {
  placed: 'A stop-loss order is working for this entry',
  hit: 'The stop-loss for this entry has executed',
  missing: 'Filled and still open, with no working stop-loss',
  closed: 'Filled, but the position is already closed, so no stop is owed',
  stop: 'This order is itself a stop-loss',
  na: '',
};
const STOP_KINDS = new Set(['SL_LIMIT', 'SL_MARKET', 'GTT_SL']);

const SideTag = ({ side, long }: { side: 'BUY' | 'SELL'; long?: boolean }) => (
  <span className={`bs bs--${side === 'BUY' ? 'buy' : 'sell'}`}>{long ? side : side === 'BUY' ? 'B' : 'S'}</span>
);
const ProductTag = ({ product, bad }: { product: string; bad?: boolean }) => (
  <span className={`prod prod--${product.toLowerCase()}${bad ? ' prod--bad' : ''}`} title={bad ? `${PRODUCT_LABEL[product] ?? product}: not allowed by the risk settings` : PRODUCT_LABEL[product] ?? product}>
    {bad && <b aria-hidden="true">!</b>}
    {PRODUCT_LABEL[product] ?? product}
  </span>
);
/**
 * Live margin for the accounts in view. It comes with every poll, so it moves as orders fill and stops
 * trigger; the change since the last read shows for a few seconds beside it.
 */
function MarginReadout({ accounts, account }: { accounts: Account[]; account: string }) {
  const scope = account === 'ALL' ? accounts : accounts.filter((a) => a.account_id === account);
  const known = scope.filter((a) => a.funds);
  const available = known.reduce((s, a) => s + (a.funds?.available ?? 0), 0);
  const used = known.reduce((s, a) => s + (a.funds?.used ?? 0), 0);
  const asOf = known.map((a) => a.funds_at ?? '').sort().pop() || null;
  const prev = useRef<{ scope: string; value: number } | null>(null);
  const [delta, setDelta] = useState<{ v: number; n: number } | null>(null);
  useEffect(() => {
    const p = prev.current;
    prev.current = known.length ? { scope: account, value: available } : null;
    // Only a real move in the same scope counts; switching accounts is not a change in margin.
    if (!p || p.scope !== account || !known.length || Math.abs(available - p.value) < 1) return;
    setDelta((d) => ({ v: available - p.value, n: (d?.n ?? 0) + 1 }));
    const t = window.setTimeout(() => setDelta(null), 6000);
    return () => window.clearTimeout(t);
  }, [available, account, known.length]);
  if (!scope.length) return null;
  const total = available + used;
  const tone = !known.length ? 'none' : available < 0 ? 'neg' : total > 0 && available / total < 0.1 ? 'low' : 'ok';
  return (
    <div className={`ob-margin ob-margin--${tone}`} role="status" aria-live="polite" title={asOf ? `Updated ${fmtClock(asOf)} from the broker` : 'Waiting for the broker to report funds'}>
      <span className="ob-margin__label">Available margin</span>
      <b className="ob-margin__value">{known.length ? fmtRupee(available) : '—'}</b>
      {delta && (
        <span key={delta.n} className={`ob-margin__delta ob-margin__delta--${delta.v > 0 ? 'up' : 'down'}`}>
          {delta.v > 0 ? '▲' : '▼'} {fmtRupee(Math.abs(delta.v))}
        </span>
      )}
      <span className="ob-margin__sep" aria-hidden="true" />
      <span className="ob-margin__label">Used</span>
      <b className="ob-margin__used">{known.length ? fmtRupee(used) : '—'}</b>
      {known.length > 0 && known.length < scope.length && <small className="ob-margin__note">{known.length} of {scope.length} accounts</small>}
      <i className="ob-margin__live" aria-hidden="true" />
    </div>
  );
}

const OptTag = ({ kind }: { kind: string | null }) => (kind ? <i className={`ct-type ct-type--${kind.toLowerCase()}`}>{kind}</i> : null);

/**
 * Price column. A market order has no price of its own, so it shows the MKT tag and, once it has filled,
 * the average price it executed at (from the trade book). Limit and stop orders show their own price.
 */
function PriceCell({ o }: { o: Row }) {
  if (!isMarketOrder(o)) return <>{fmtPrice(o.price)}</>;
  return (
    <span className="ob-mktpx">
      <span className="ob-mktpx__tag">MKT</span>
      {o.fill != null ? <span className="ob-mktpx__px">{fmtPrice(o.fill)}</span> : o.filled_qty > 0 ? <span className="ob-mktpx__wait">…</span> : null}
    </span>
  );
}
const priceTitle = (o: Row): string | undefined =>
  o.fill != null
    ? `${isMarketOrder(o) ? 'Market order, executed' : 'Executed'} at an average of ${fmtPrice(o.fill)} for ${fmtInt(o.filled_qty)} qty`
    : isMarketOrder(o) && o.filled_qty > 0 ? 'Filled; the execution price arrives with the next trade-book read' : undefined;
/** Order value: limit price × quantity, or for a market order the traded quantity × its executed price. */
const orderValue = (o: Row): string =>
  isMarketOrder(o) ? (o.fill != null ? fmtRupee(o.filled_qty * o.fill) : '–') : fmtRupee(o.qty * o.price);

const COLS: Col[] = [
  { key: 'time', label: 'Time', cell: (o) => fmtClock(o.order_ts), cls: () => 'ob-time' },
  { key: 'orderNo', label: 'Order no.', cell: (o) => o.broker_order_id, cls: () => 'mono' },
  { key: 'client', label: 'Client', cell: (o) => o.cname, title: (o) => o.account.client_id, cls: () => 'ob-client' },
  { key: 'broker', label: 'Broker', cell: (o) => BROKER_NAME[o.account.broker] },
  { key: 'exch', label: 'Exch', cell: (o) => o.exchange, cls: () => 'ob-dim' },
  { key: 'side', label: 'B/S', cell: (o) => <SideTag side={o.side} long />, cls: () => 'ob-side' },
  { key: 'buysell', label: 'Buy/Sell', cell: (o) => <SideTag side={o.side} long />, cls: () => 'ob-side' },
  { key: 'symbol', label: 'Symbol', cell: (o) => o.symbol, cls: () => 'ob-sym' },
  { key: 'und', label: 'Instrument', cell: (o) => o.c.underlying, cls: () => 'ob-sym' },
  { key: 'expiry', label: 'Expiry', cell: (o) => o.c.expiry || '–', cls: () => 'ob-dim' },
  { key: 'strike', label: 'Strike', num: true, cell: (o) => o.c.strike ?? '–', cls: () => 'num ob-strike' },
  { key: 'opt', label: 'CE/PE', cell: (o) => <OptTag kind={o.c.kind} />, cls: () => 'ob-opt' },
  { key: 'contract', label: 'Strike', num: true, cell: (o) => <Strike strike={o.c.strike} kind={o.c.kind} />, cls: () => 'num ob-contract' },
  { key: 'sl', label: 'Stop-loss', cell: (o) => (o.sl === 'na' ? '' : <span className={`sl sl--${o.sl}`}>{SL_TEXT[o.sl]}</span>), title: (o) => SL_TITLE[o.sl] || undefined },
  { key: 'product', label: 'Product', cell: (o) => <ProductTag product={o.product} bad={o.badProd} /> },
  { key: 'type', label: 'Type', cell: (o) => KIND_LABEL[o.kind] ?? o.kind },
  { key: 'qty', label: 'Qty', num: true, cell: (o) => fmtInt(o.qty), cls: () => 'num ob-qty' },
  { key: 'traded', label: 'Traded', num: true, cell: (o) => fmtInt(o.filled_qty), cls: (o) => (o.filled_qty > 0 ? 'num ob-fill' : 'num ob-zero') },
  { key: 'pending', label: 'Pend.', num: true, cell: (o) => fmtInt(o.pending_qty), cls: (o) => (o.pending_qty > 0 ? 'num ob-pend' : 'num ob-zero') },
  { key: 'price', label: 'Price', num: true, cell: (o) => <PriceCell o={o} />, cls: (o) => (isMarketOrder(o) ? 'num ob-mkt' : 'num ob-px'), title: priceTitle },
  { key: 'trigger', label: 'Trigger', num: true, cell: (o) => (o.trigger_price != null ? fmtPrice(o.trigger_price) : '–'), cls: (o) => (o.trigger_price != null ? 'num ob-trig' : 'num ob-zero') },
  { key: 'value', label: 'Value', num: true, cell: orderValue, cls: () => 'num ob-val' },
  { key: 'avg', label: 'Avg. traded', num: true, cell: (o) => (o.fill != null ? fmtPrice(o.fill) : '–'), cls: (o) => (o.fill != null ? 'num ob-px' : 'num ob-zero') },
  { key: 'status', label: 'Status', cell: (o) => <span className={`ob-state ob-state--${statusOf(o)}`}>{STATE_LABEL[o.state] ?? o.status_raw}</span> },
  { key: 'slIn', label: 'SL in', num: true, cell: (o) => (o.slGap !== null ? fmtDuration(o.slGap) : o.hasStop ? 'in' : '–'), cls: () => 'num ob-dim' },
  { key: 'remark', label: 'Remark', cell: (o) => o.reject_reason ?? (OPEN_STATES.has(o.state) ? o.status_raw : ''), cls: () => 'ob-remark', title: (o) => o.reject_reason ?? o.status_raw },
];
const COL_BY_KEY = new Map(COLS.map((c) => [c.key, c]));

/**
 * Column sets in the order each terminal lays them out. These come from memory of those terminals, not from
 * a screenshot, so adjust any of them with the Columns menu; the choice is remembered.
 */
const PRESETS: Record<string, { label: string; keys: string[] }> = {
  desk: { label: 'RMS desk', keys: ['time', 'client', 'side', 'und', 'expiry', 'contract', 'sl', 'slIn', 'type', 'qty', 'traded', 'price', 'trigger', 'status', 'product', 'orderNo', 'remark'] },
  nest: { label: 'NEST', keys: ['exch', 'symbol', 'buysell', 'product', 'type', 'qty', 'price', 'trigger', 'traded', 'pending', 'status', 'orderNo', 'time', 'remark'] },
  odin: { label: 'ODIN', keys: ['time', 'orderNo', 'client', 'symbol', 'buysell', 'qty', 'price', 'trigger', 'traded', 'pending', 'status', 'product', 'type'] },
  next: { label: 'NEXT', keys: ['symbol', 'buysell', 'qty', 'traded', 'price', 'status', 'time', 'orderNo', 'product', 'type', 'remark'] },
};
// v3: strike and CE/PE share one column in the desk layout.
const COLS_KEY = 'slg.ob.cols.v3';

type Row = Order & { account: Account; cname: string; slGap: number | null; hasStop: boolean; sl: Sl; c: Contract; badProd: boolean; fill: number | null };
type TradeRow = Trade & { account: Account; cname: string; c: Contract };

const statusOf = (o: Order): Exclude<Status, 'all' | 'nosl' | 'badprod'> =>
  o.state === 'COMPLETE' ? 'executed' : o.state === 'REJECTED' ? 'rejected' : o.state === 'CANCELLED' ? 'cancelled' : 'pending';

/** Sections of the grouped view, in the order the desk works through them. */
type Group = 'nosl' | 'working' | 'done' | 'dead';
const GROUPS: { id: Group; label: string; hint: string }[] = [
  { id: 'nosl', label: 'Open without stop-loss', hint: 'Filled entries still open with no working stop. Act on these first.' },
  { id: 'working', label: 'Working', hint: 'Orders still live at the exchange' },
  { id: 'done', label: 'Executed', hint: 'Filled entries that are protected, closed, or are themselves stops' },
  { id: 'dead', label: 'Cancelled and rejected', hint: 'No longer live' },
];
const groupOf = (o: Row): Group => (o.sl === 'missing' ? 'nosl' : statusOf(o) === 'pending' ? 'working' : statusOf(o) === 'executed' ? 'done' : 'dead');
const VIEW_KEY = 'slg.ob.view';
const FOLD_KEY = 'slg.ob.folded';
const readJson = <T,>(key: string, fallback: T): T => {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? 'null') as T | null;
    return v ?? fallback;
  } catch {
    return fallback;
  }
};
const writeJson = (key: string, v: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* storage blocked */
  }
};

const STATUS_TABS: [Status, string][] = [
  ['all', 'All'],
  ['pending', 'Pending'],
  ['executed', 'Executed'],
  ['rejected', 'Rejected'],
  ['cancelled', 'Cancelled'],
  ['nosl', 'No SL'],
  ['badprod', 'Wrong product'],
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
  // Grouped by what needs doing (default) or one list by time, as a broker terminal shows it.
  const [grouped, setGrouped] = useState<boolean>(() => readJson<string>(VIEW_KEY, 'grouped') !== 'time');
  const [folded, setFolded] = useState<Group[]>(() => readJson<Group[]>(FOLD_KEY, ['dead']));
  const toggleFold = (g: Group) => {
    const next = folded.includes(g) ? folded.filter((x) => x !== g) : [...folded, g];
    setFolded(next);
    writeJson(FOLD_KEY, next);
  };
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
      const names = new Map(view.overview.map((c) => [c.client_id, c.name]));
      const orders: Row[] = [];
      const trades: TradeRow[] = [];
      for (const { a, b } of books) {
        const flow = new Map(buildFlow(a.account_id, b).map((r) => [r.entry.broker_order_id, r]));
        // Positions still open, by instrument and the side that opened them.
        const open = new Set(b.legs.filter((l) => l.net_qty !== 0).map((l) => `${l.exchange}|${l.symbol}|${l.product}|${l.net_qty > 0 ? 'BUY' : 'SELL'}`));
        const wrong = new Set(b.wrong_product ?? []);
        const fills = fillPrices(b.trades);
        for (const o of b.orders) {
          const f = flow.get(o.broker_order_id);
          const isOpen = open.has(`${o.exchange}|${o.symbol}|${o.product}|${o.side}`);
          const stop = f?.stop && f.stop.state !== 'CANCELLED' ? f.stop : null;
          const sl: Sl = STOP_KINDS.has(o.kind)
            ? 'stop'
            : !f
              ? 'na'
              : stop
                ? stop.state === 'COMPLETE' ? 'hit' : 'placed'
                : isOpen ? 'missing' : 'closed';
          orders.push({ ...o, account: a, slGap: f?.stop && f.gapSecs !== null && f.gapSecs >= 0 ? f.gapSecs : null, hasStop: !!f?.stop, sl, c: parseContract(o.symbol, a.broker), cname: names.get(a.client_id) ?? a.client_id, badProd: wrong.has(o.broker_order_id), fill: fills.get(o.broker_order_id) ?? null });
        }
        for (const t of b.trades) trades.push({ ...t, account: a, c: parseContract(t.symbol, a.broker), cname: names.get(a.client_id) ?? a.client_id });
      }
      return { orders, trades };
    },
    [token, ids],
    2000,
    onAuthLost,
  );

  const needle = q.trim().toLowerCase();
  const inScope = <T extends { account: Account; symbol: string; side: 'BUY' | 'SELL' }>(r: T) =>
    (account === 'ALL' || r.account.account_id === account) && (side === 'ALL' || r.side === side) && (!needle || `${r.symbol} ${r.account.client_id} ${(r as { cname?: string }).cname ?? ''}`.toLowerCase().includes(needle));

  const orders = useMemo(() => (data?.orders ?? []).filter(inScope).sort((x, y) => y.order_ts.localeCompare(x.order_ts)), [data, account, side, needle]); // eslint-disable-line react-hooks/exhaustive-deps
  const trades = useMemo(() => (data?.trades ?? []).filter(inScope).sort((x, y) => y.fill_ts.localeCompare(x.fill_ts)), [data, account, side, needle]); // eslint-disable-line react-hooks/exhaustive-deps
  const counts = useMemo(() => {
    const c = { all: orders.length, pending: 0, executed: 0, rejected: 0, cancelled: 0, nosl: 0, badprod: 0 };
    for (const o of orders) {
      c[statusOf(o)] += 1;
      if (o.sl === 'missing') c.nosl += 1;
      if (o.badProd) c.badprod += 1;
    }
    return c;
  }, [orders]);
  const shown = status === 'all' ? orders : status === 'nosl' ? orders.filter((o) => o.sl === 'missing') : status === 'badprod' ? orders.filter((o) => o.badProd) : orders.filter((o) => statusOf(o) === status);
  const tradedValue = trades.reduce((s, t) => s + t.qty * t.price, 0);
  const sections = grouped && status === 'all' ? GROUPS.map((g) => ({ ...g, rows: shown.filter((o) => groupOf(o) === g.id) })).filter((g) => g.rows.length > 0) : null;
  const visible = sections ? sections.flatMap((g) => (folded.includes(g.id) ? [] : g.rows)) : shown;

  // Arrow keys move the highlighted row, as in a terminal grid.
  const keys = book === 'orders' ? visible.map((o) => `${o.account.account_id}:${o.broker_order_id}`) : trades.map((t) => `${t.account.account_id}:${t.trade_id}`);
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

  const renderRow = (o: Row) => {
    const k = `${o.account.account_id}:${o.broker_order_id}`;
    return (
      <tr key={k} data-k={k} className={`${o.side === 'BUY' ? 'is-buy' : 'is-sell'}${o.sl === 'missing' ? ' is-nosl' : ''}${o.badProd ? ' is-badprod' : ''}${statusOf(o) === 'cancelled' || statusOf(o) === 'rejected' ? ' is-dead' : ''}${picked === k ? ' is-picked' : ''}`} onClick={() => setPicked(k)}>
        {cols.map((c) => <td key={c.key} className={c.cls?.(o)} title={c.title?.(o)}>{c.cell(o)}</td>)}
      </tr>
    );
  };

  if (loading && !data) return <div className="skeleton" aria-busy="true"><div style={{ height: '14rem' }} /></div>;
  if (error && !data) return <div className="banner banner--warn" role="alert"><span className="banner__text"><strong>Could not load the order book.</strong> {error}</span></div>;

  return (
    <section className="core ob" aria-label="Order book">
      <header className="ob-bar">
        <div className="ob-tabs" role="tablist" aria-label="Book">
          <button type="button" role="tab" aria-selected={book === 'orders'} onClick={() => setBook('orders')}>Order book <i>{orders.length}</i></button>
          <button type="button" role="tab" aria-selected={book === 'trades'} onClick={() => setBook('trades')}>Trade book <i>{trades.length}</i></button>
        </div>
        <MarginReadout accounts={view.accounts} account={account} />
        {book === 'orders' && (
          <div className="ob-status" role="group" aria-label="Order status">
            {STATUS_TABS.map(([id, label]) => (
              <button key={id} type="button" className={`ob-chip ob-chip--${id}${(id === 'nosl' || id === 'badprod') && counts[id] > 0 ? ' is-alert' : ''}`} aria-pressed={status === id} onClick={() => setStatus(id)}>
                {label} <i className={counts[id] ? undefined : 'is-zero'}>{counts[id]}</i>
              </button>
            ))}
          </div>
        )}
        <div className="ob-filters">
          <select className="sel" aria-label="Account" value={account} onChange={(e) => setAccount(e.target.value)}>
            <option value="ALL">All accounts</option>
            {view.accounts.map((a) => <option key={a.account_id} value={a.account_id}>{view.overview.find((c) => c.client_id === a.client_id)?.name ?? a.client_id} · {BROKER_NAME[a.broker]}</option>)}
          </select>
          <select className="sel" aria-label="Buy or sell" value={side} onChange={(e) => setSide(e.target.value as 'ALL' | 'BUY' | 'SELL')}>
            <option value="ALL">Buy and sell</option>
            <option value="BUY">Buy</option>
            <option value="SELL">Sell</option>
          </select>
          {book === 'orders' && (
            <div className="ob-view" role="group" aria-label="Arrange orders">
              {([['grouped', 'By action'], ['time', 'By time']] as const).map(([id, label]) => (
                <button key={id} type="button" aria-pressed={grouped === (id === 'grouped')} onClick={() => { setGrouped(id === 'grouped'); writeJson(VIEW_KEY, id); }}>{label}</button>
              ))}
            </div>
          )}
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
              {sections
                ? sections.map((g) => {
                    const open = !folded.includes(g.id);
                    return (
                      <Fragment key={g.id}>
                        <tr className={`ob-group ob-group--${g.id}`}>
                          <td colSpan={cols.length}>
                            <button type="button" aria-expanded={open} onClick={() => toggleFold(g.id)}>
                              <span className="ob-group__chev" aria-hidden="true">{open ? '▾' : '▸'}</span>
                              <b>{g.label}</b>
                              <i className={g.rows.length ? undefined : 'is-zero'}>{g.rows.length}</i>
                              <small>{g.hint}</small>
                            </button>
                          </td>
                        </tr>
                        {open && g.rows.map(renderRow)}
                      </Fragment>
                    );
                  })
                : shown.map(renderRow)}
            </tbody>
          </table>
        ) : (
          <table className="ob-grid">
            <thead>
              <tr>
                <th>Time</th><th>Client</th><th>B/S</th><th>Instrument</th><th>Expiry</th><th className="num">Strike</th><th>Product</th>
                <th className="num">Qty</th><th className="num">Price</th><th className="num">Value</th><th>Trade no.</th><th>Order no.</th>
              </tr>
            </thead>
            <tbody>
              {trades.map((t) => {
                const k = `${t.account.account_id}:${t.trade_id}`;
                return (
                  <tr key={k} data-k={k} className={`${t.side === 'BUY' ? 'is-buy' : 'is-sell'}${picked === k ? ' is-picked' : ''}`} onClick={() => setPicked(k)}>
                    <td className="ob-time">{fmtClock(t.fill_ts)}</td>
                    <td className="ob-client" title={`${t.account.client_id} · ${BROKER_NAME[t.account.broker]}`}>{t.cname}</td>
                    <td className="ob-side"><SideTag side={t.side} long /></td>
                    <td className="ob-sym" title={t.symbol}>{t.c.underlying}</td>
                    <td className="ob-dim">{t.c.expiry || '–'}</td>
                    <td className="num ob-contract"><Strike strike={t.c.strike} kind={t.c.kind} /></td>
                    <td><ProductTag product={t.product} /></td>
                    <td className="num ob-qty">{fmtInt(t.qty)}</td>
                    <td className="num ob-px">{fmtPrice(t.price)}</td>
                    <td className="num ob-val">{fmtRupee(t.qty * t.price)}</td>
                    <td className="mono">{t.trade_id}</td>
                    <td className="mono">{t.broker_order_id}</td>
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
        <span className={counts.nosl > 0 ? 'ob-foot__alert' : undefined}>Open without SL <b className="num">{counts.nosl}</b></span>
        <span className="ob-foot__end">Trades <b className="num">{trades.length}</b> · Traded value <b className="num">{fmtRupee(tradedValue)}</b></span>
      </footer>
    </section>
  );
}
