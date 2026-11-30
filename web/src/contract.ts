import type { Broker } from './types';

/** A trading symbol split into the parts a desk reads: underlying, expiry, strike and option type. */
export interface Contract {
  underlying: string;
  /** Expiry as the broker wrote it, spaced for reading: "26 NOV", "02 DEC 25", "24 D19". */
  expiry: string;
  strike: string | null;
  /** CE, PE or FUT; null for cash and anything not recognised. */
  kind: 'CE' | 'PE' | 'FUT' | null;
}

const MONTHS = 'JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC';
// DD MMM YY + strike (Angel One weekly and monthly): NIFTY02DEC2525900CE
const DDMMMYY = new RegExp(`^([A-Z][A-Z&-]*?)(\\d{2})(${MONTHS})(\\d{2})(\\d{3,}(?:\\.\\d+)?)(CE|PE)$`);
// YY MMM (or DD MMM) + strike (Kite monthly, and what Angel sends for SENSEX): SENSEX26NOV84300PE
const XXMMM = new RegExp(`^([A-Z][A-Z&-]*?)(\\d{2})(${MONTHS})(\\d+(?:\\.\\d+)?)(CE|PE)$`);
// YY M DD + strike (Kite weekly, month as 1-9, O, N, D): NIFTY24D1924000CE
const YYMDD = /^([A-Z][A-Z&-]*?)(\d{2})([1-9OND])(\d{2})(\d+(?:\.\d+)?)(CE|PE)$/;
// Futures: NIFTY26NOVFUT, NIFTY28NOV24FUT
const FUT = new RegExp(`^([A-Z][A-Z&-]*?)(\\d{2})(${MONTHS})(\\d{2})?FUT$`);

// Lowest strike an index option can plausibly have. Settles symbols that parse two ways, such as
// NIFTY26NOV23800PE: "26 NOV 23, strike 800" is impossible for NIFTY, so it must be "26 NOV, strike 23800".
const INDEX_MIN_STRIKE: Record<string, number> = {
  NIFTY: 5000,
  BANKNIFTY: 15000,
  FINNIFTY: 5000,
  MIDCPNIFTY: 3000,
  NIFTYNXT50: 20000,
  SENSEX: 20000,
  BANKEX: 20000,
};
const plausible = (underlying: string, strike: string) => Number(strike) >= (INDEX_MIN_STRIKE[underlying] ?? 0);

const cache = new Map<string, Contract>();

export function parseContract(symbol: string, broker?: Broker): Contract {
  const key = `${broker ?? ''}|${symbol}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const s = symbol.toUpperCase().replace(/\s+/g, '');
  let c: Contract = { underlying: symbol, expiry: '', strike: null, kind: null };
  let m: RegExpMatchArray | null;
  const yy = (v: string) => Number(v) >= 20 && Number(v) <= 40;
  // Kite and Kotak never use DD MMM YY, so that shape is only tried for Angel (or unknown).
  if (broker !== 'ZERODHA' && broker !== 'KOTAK' && (m = s.match(DDMMMYY)) && yy(m[4]) && plausible(m[1], m[5])) {
    c = { underlying: m[1], expiry: `${m[2]} ${m[3]} ${m[4]}`, strike: m[5], kind: m[6] as 'CE' | 'PE' };
  } else if ((m = s.match(XXMMM))) {
    c = { underlying: m[1], expiry: `${m[2]} ${m[3]}`, strike: m[4], kind: m[5] as 'CE' | 'PE' };
  } else if ((m = s.match(YYMDD))) {
    c = { underlying: m[1], expiry: `${m[2]} ${m[3]}${m[4]}`, strike: m[5], kind: m[6] as 'CE' | 'PE' };
  } else if ((m = s.match(FUT))) {
    c = { underlying: m[1], expiry: `${m[2]} ${m[3]}${m[4] ? ` ${m[4]}` : ''}`, strike: null, kind: 'FUT' };
  }
  cache.set(key, c);
  return c;
}
