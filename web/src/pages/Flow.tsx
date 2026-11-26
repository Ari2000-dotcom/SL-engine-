import { useMemo } from 'react';
import { Copy, ExternalLink } from 'lucide-react';
import { fetchBook } from '../api';
import { SwipeActions, SwipeActionsRow } from '../components/arc/swipe-actions/swipe-actions';
import { Side } from '../components/bookParts';
import { BROKER_NAME, fmtClock, fmtDuration, fmtInt, fmtPrice } from '../format';
import { usePolled } from '../hooks';
import type { BookView, Order, StateView } from '../types';
import type { OpenLeg } from '../components/tables';
import { ContractLabel } from '../components/Contract';

const cap = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();
const STOP_KINDS = new Set(['SL_LIMIT', 'SL_MARKET', 'GTT_SL']);

export interface FlowRow {
  key: string;
  accountId: string;
  entry: Order;
  fillTs: number;
  stop: Order | null;
  /** Seconds from the entry fill to the stop order being placed. Negative means the stop was already in. */
  gapSecs: number | null;
  /** No stop was placed and the position is no longer open, so no stop is owed. */
  closed: boolean;
}

/** Pairs each filled entry order with the exit-side stop order on the same instrument. */
export function buildFlow(accountId: string, book: BookView): FlowRow[] {
  const firstFill = new Map<string, number>();
  for (const t of book.trades) {
    const ts = new Date(t.fill_ts).getTime();
    const cur = firstFill.get(t.broker_order_id);
    if (cur === undefined || ts < cur) firstFill.set(t.broker_order_id, ts);
  }
  const open = new Set(book.legs.filter((l) => l.net_qty !== 0).map((l) => `${l.exchange}|${l.symbol}|${l.product}|${l.net_qty > 0 ? 'BUY' : 'SELL'}`));
  const stops = book.orders.filter((o) => STOP_KINDS.has(o.kind) && o.state !== 'REJECTED');
  const used = new Set<string>();
  const entries = book.orders
    .filter((o) => !STOP_KINDS.has(o.kind) && o.filled_qty > 0)
    .map((o) => ({ o, fillTs: firstFill.get(o.broker_order_id) ?? new Date(o.updated_ts).getTime() }))
    .sort((a, b) => a.fillTs - b.fillTs);
  return entries
    .map(({ o, fillTs }) => {
      const stop =
        stops
          .filter((s) => !used.has(s.broker_order_id) && s.exchange === o.exchange && s.symbol === o.symbol && s.product === o.product && s.side !== o.side && new Date(s.order_ts).getTime() >= new Date(o.order_ts).getTime() - 1000)
          .sort((a, b) => new Date(a.order_ts).getTime() - new Date(b.order_ts).getTime())[0] ?? null;
      if (stop) used.add(stop.broker_order_id);
      return { key: `${accountId}:${o.broker_order_id}`, accountId, entry: o, fillTs, stop, gapSecs: stop ? (new Date(stop.order_ts).getTime() - fillTs) / 1000 : null, closed: !stop && !open.has(`${o.exchange}|${o.symbol}|${o.product}|${o.side}`) };
    })
    .reverse();
}

interface Props {
  view: StateView;
  now: number;
  token: string;
  onAuthLost: () => void;
  onOpen: OpenLeg;
}

/** Executed orders with their stops across every account, refreshed every 3 seconds. */
export function useFlowRows(view: StateView, token: string, onAuthLost: () => void) {
  const ids = view.accounts.map((a) => a.account_id).join(',');
  const { data, error, loading } = usePolled(
    async (signal) => {
      const books = await Promise.all(view.accounts.map(async (a) => [a.account_id, await fetchBook(token, a.account_id, signal)] as const));
      return books.flatMap(([id, b]) => buildFlow(id, b));
    },
    [token, ids],
    3000,
    onAuthLost,
  );
  const rows = useMemo(() => [...(data ?? [])].sort((a, b) => b.fillTs - a.fillTs), [data]);
  return { rows, data, error, loading };
}

export function Flow({ view, now, token, onAuthLost, onOpen }: Props) {
  const { rows, data, error, loading } = useFlowRows(view, token, onAuthLost);
  const acct = (id: string) => view.accounts.find((a) => a.account_id === id);

  if (loading && !data) return <div className="skeleton" aria-busy="true"><div style={{ height: '14rem' }} /></div>;
  if (error && !data) return <div className="banner banner--warn" role="alert"><span className="banner__text"><strong>Could not load orders.</strong> {error}</span></div>;
  if (rows.length === 0) return <p className="acct__none">No executed orders yet today. They appear here the moment a fill is reported.</p>;

  return (
    <SwipeActions label="Executed orders and their stop-loss orders" className="flow">
      {rows.map((r) => {
        const waiting = r.stop === null && !r.closed;
        const closed = r.closed;
        const secs = waiting ? (now - r.fillTs) / 1000 : r.gapSecs ?? -1;
        const slow = waiting ? secs > 10 : secs > 10;
        const a = acct(r.accountId);
        return (
          <SwipeActionsRow
            key={r.key}
            label={`${r.entry.symbol} ${r.entry.side.toLowerCase()}`}
            leading={[{ label: 'Copy ID', icon: <Copy size={18} />, tone: 'neutral', keepRow: true, onSelect: () => void navigator.clipboard?.writeText(r.entry.broker_order_id) }]}
            trailing={[{ label: 'Open leg', icon: <ExternalLink size={18} />, tone: 'accent', keepRow: true, onSelect: () => onOpen(`${r.accountId}|${cap(r.entry.exchange)}|${r.entry.symbol}|${cap(r.entry.product)}`) }]}
          >
            <div className={`flow__row flow__row--${r.entry.side === 'BUY' ? 'buy' : 'sell'}${waiting ? ' is-waiting' : ''}`}>
              <div className="flow__main">
                <Side side={r.entry.side} />
                <b className="sym"><ContractLabel symbol={r.entry.symbol} broker={a?.broker} /></b>
                <span className="sub">{a ? BROKER_NAME[a.broker] : r.accountId} · {r.entry.exchange} · {r.entry.product.toLowerCase()}</span>
              </div>
              <div className="flow__cell">
                <small>Executed {fmtClock(new Date(r.fillTs).toISOString())}</small>
                <span className="num">{fmtInt(r.entry.filled_qty)} @ {fmtPrice(r.entry.price)}</span>
              </div>
              <div className="flow__cell">
                <small>{closed ? 'Stop-loss' : waiting ? 'Stop-loss' : `SL placed ${fmtClock(r.stop!.order_ts)}`}</small>
                <span className="num">{closed ? 'none (position closed)' : waiting ? 'not placed yet' : `trigger ${fmtPrice(r.stop!.trigger_price)}`}</span>
              </div>
              <div className={`flow__gap${slow ? ' is-slow' : ''}${waiting ? ' is-waiting' : ''}`} title="Time from execution to the stop-loss order">
                <small>{closed ? 'Exit / closed' : waiting ? 'Waiting for SL' : secs < 0 ? 'SL was already in' : 'Time to SL'}</small>
                <b className="num">{secs < 0 ? '—' : fmtDuration(secs)}</b>
              </div>
            </div>
          </SwipeActionsRow>
        );
      })}
    </SwipeActions>
  );
}
