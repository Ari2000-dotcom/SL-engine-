import { parseContract } from '../contract';
import type { Broker } from '../types';

/**
 * A contract the way a dealer reads it: underlying, strike and CE/PE first, the expiry after in grey.
 * "NIFTY09DEC2525800CE" becomes NIFTY 25800 CE · 09 DEC 25. The full symbol is in the tooltip.
 */
// Short underlying names dealers use, shown only where a book is too narrow for the full one.
const SHORT: Record<string, string> = { BANKNIFTY: 'BNF', FINNIFTY: 'FIN', MIDCPNIFTY: 'MIDCP', NIFTYNXT50: 'NXT50' };

export function Sym({ symbol, broker }: { symbol: string; broker?: Broker }) {
  const c = parseContract(symbol, broker);
  if (!c.kind) return <span className="sym" title={symbol}><b>{symbol}</b></span>;
  return (
    <span className="sym" title={symbol}>
      <b className="sym__u" data-short={SHORT[c.underlying] ?? c.underlying}>{c.underlying}</b>
      {c.strike && <b className="num">{c.strike}</b>}
      <i className={`sym__k sym__k--${c.kind.toLowerCase()}`}>{c.kind}</i>
      {c.expiry && <small>{c.expiry}</small>}
    </span>
  );
}
