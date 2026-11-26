import { parseContract } from '../contract';
import type { Broker } from '../types';

/** Strike and option type read as one unit: the strike in bold, then CE (green) or PE (orange). */
export function Strike({ strike, kind }: { strike: string | null; kind: string | null }) {
  if (!strike && !kind) return <span className="ct-strike ct-strike--none">–</span>;
  return (
    <span className="ct-strike">
      {strike && <b>{strike}</b>}
      {kind && <i className={`ct-type ct-type--${kind.toLowerCase()}`}>{kind}</i>}
    </span>
  );
}

/**
 * A trading symbol laid out for reading: underlying, expiry, then strike and CE/PE.
 * "SENSEX26NOV84300PE" becomes SENSEX · 26 NOV · 84300 PE. Anything not recognised is shown as sent.
 */
export function ContractLabel({ symbol, broker }: { symbol: string; broker?: Broker }) {
  const c = parseContract(symbol, broker);
  if (!c.kind) return <span className="ct" title={symbol}><span className="ct__und">{symbol}</span></span>;
  return (
    <span className="ct" title={symbol}>
      <span className="ct__und">{c.underlying}</span>
      {c.expiry && <span className="ct__exp">{c.expiry}</span>}
      <Strike strike={c.strike} kind={c.kind} />
    </span>
  );
}
