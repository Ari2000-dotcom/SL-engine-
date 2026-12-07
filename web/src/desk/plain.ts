// Plain-language reading of the rule engine's result. Every sentence here is what an RMS person
// should read on screen: what is wrong, on which position, and nothing technical.

import type { Tone } from '../components/Check';
import { parseContract } from '../contract';
import { BROKER_NAME, fmtInt } from '../format';
import type { Account, Leg } from '../types';

export interface LegChecks {
  placed: Tone;
  exchange: Tone;
  qty: Tone;
  rule: Tone;
  clash: Tone;
  /** Everything matches: SL placed, held at the exchange, same quantity, inside the rule, no clash. */
  ok: boolean;
  /** Needs a person now (red), or should be looked at (amber). */
  level: 'ok' | 'bad' | 'warn' | 'wait';
}

export function legChecks(l: Leg): LegChecks {
  const abs = Math.abs(l.net_qty);
  const has = l.sl_order_ids.length > 0;
  const placed: Tone = has ? 'ok' : l.status === 'GRACE' ? 'wait' : 'bad';
  const exchange: Tone = !has ? 'none' : l.sl_confirmed ? 'ok' : 'wait';
  const qty: Tone = !has ? 'none' : l.sl_qty === abs ? 'ok' : 'bad';
  const rule: Tone = !has
    ? 'none'
    : l.status === 'TOO_FAR' || l.status === 'WRONG_SIDE'
      ? 'bad'
      : l.status === 'UNVERIFIED' || l.sl_trigger == null
        ? 'warn'
        : 'ok';
  const clash: Tone = (l.warnings?.length ?? 0) > 0 ? 'warn' : 'ok';
  const ok = l.severity === 'GREEN' && clash === 'ok';
  const level = ok ? 'ok' : l.severity === 'RED' ? 'bad' : l.severity === 'GREY' ? 'wait' : 'warn';
  return { placed, exchange, qty, rule, clash, ok, level };
}

/** "NIFTY 25800 CE 15 DEC" style name for a sentence. */
export function contractName(l: Pick<Leg, 'symbol' | 'broker'>): string {
  const c = parseContract(l.symbol, l.broker);
  if (!c.kind) return l.symbol;
  return [c.underlying, c.strike, c.kind, c.expiry].filter(Boolean).join(' ');
}

const side = (l: Leg) => (l.net_qty < 0 ? 'sold' : 'bought');

/** One sentence that says what is wrong with a position, or null when nothing is. */
export function legIssue(l: Leg): string | null {
  const abs = Math.abs(l.net_qty);
  const what = `${contractName(l)} (${side(l)} ${fmtInt(abs)})`;
  switch (l.status) {
    case 'NO_SL':
      return l.detail?.startsWith('The stop is placed as') ? `${what}: ${l.detail.toLowerCase().replace('the stop', 'the stop-loss')}, so it will not close this position` : `${what} has no stop-loss`;
    case 'SL_REJECTED':
      return `${what}: the broker rejected the stop-loss${l.detail ? ` (${l.detail})` : ''}`;
    case 'SL_CANCELLED':
      return `${what}: the stop-loss was cancelled`;
    case 'PARTIAL_SL':
      return `${what}: stop-loss covers only ${fmtInt(l.sl_qty)} of ${fmtInt(abs)}`;
    case 'OVER_COVERED':
      return `${what}: stop-loss is for ${fmtInt(l.sl_qty)}. When it hits it will open a new ${l.net_qty < 0 ? 'buy' : 'sell'} of ${fmtInt(l.sl_qty - abs)}`;
    case 'WRONG_SIDE':
      return `${what}: stop-loss trigger is on the wrong side of the market price`;
    case 'TOO_FAR':
      return `${what}: stop-loss is further than the SL rule allows`;
    case 'UNVERIFIED':
      return `${what}: no live price, so the stop-loss distance could not be checked`;
    case 'STALE_DATA':
      return `${what}: this account has stopped updating`;
    case 'GRACE':
      return `${what}: just opened, waiting for a stop-loss`;
    default:
      return l.warnings?.length ? `${what}: ${l.warnings[0]}` : null;
  }
}

/** Plain account state for alerts and the sidebar. */
export function accountIssue(a: Account, now: number): string | null {
  const name = `${BROKER_NAME[a.broker]} ${a.label || a.account_id}`;
  if (a.status === 'FAILED') return `${name} is not signed in. Open Accounts and press Sign in`;
  if (a.status === 'CONNECTING') return null;
  if (a.last_ok && now - Date.parse(a.last_ok) > 20_000) return `${name} has stopped updating`;
  if (a.order_stream === false) return `${name}: live order updates are down; orders are still read every few seconds`;
  const total = a.prices_total ?? 0;
  if (total > 0 && (a.prices_live ?? 0) < total) return `${name}: live price missing for ${total - (a.prices_live ?? 0)} position${total - (a.prices_live ?? 0) === 1 ? '' : 's'}`;
  return null;
}

/** Where the stop sits against the rule, in the rule's own unit. */
export function slAt(l: Leg): { text: string; rule: string } {
  const drift = l.limit_drift ?? 0;
  if (l.risk_mode === 'POINTS') {
    return { text: l.dist_points == null ? '–' : `${l.dist_points.toFixed(2)} pts`, rule: `${l.limit_value}\u00a0pts, up to ${+(l.limit_value + drift).toFixed(2)}` };
  }
  if (l.risk_mode === 'RUPEE') {
    return { text: l.risk_rupee == null ? '–' : `₹${fmtInt(Math.round(l.risk_rupee))}`, rule: `up to ₹${fmtInt(Math.round(l.limit_value + drift))}` };
  }
  return { text: l.dist_pct == null ? '–' : `${l.dist_pct.toFixed(1)}%`, rule: `${l.limit_value}%, up to ${+(l.limit_value + drift).toFixed(2)}%` };
}
