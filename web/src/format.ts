import type { Broker, LegStatus } from './types';

const inr = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const price = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const fmtInt = (n: number): string => inr.format(n);
export const fmtPrice = (n: number | null | undefined): string => (n == null ? '–' : price.format(n));
export const fmtRupee = (n: number | null | undefined): string => (n == null ? '–' : `₹${inr.format(Math.round(n))}`);
/** Rupees to the paisa, Indian grouping: ₹24,12,350.40. */
export const fmtMoney = (n: number | null | undefined): string => (n == null ? '–' : `${n < 0 ? '−' : ''}₹${price.format(Math.abs(n))}`);
/** Signed rupees to the paisa: +₹64,876.50 / −₹1,20,549.00. */
export const fmtPnl = (n: number | null | undefined): string => (n == null ? '–' : `${n < 0 ? '−' : '+'}₹${price.format(Math.abs(n))}`);
export const fmtPct = (n: number | null | undefined): string => (n == null ? '-' : `${n.toFixed(1)}%`);

export function fmtDuration(totalSecs: number): string {
  const s = Math.max(0, Math.floor(totalSecs));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m > 0) return `${m}m ${String(sec).padStart(2, '0')}s`;
  return `${sec}s`;
}

// Built once: a formatter per call is slow with hundreds of order rows refreshed every few seconds.
const clockFmt = new Intl.DateTimeFormat('en-IN', { hour12: false, timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function fmtClock(iso: string | null | undefined): string {
  if (!iso) return '–';
  return clockFmt.format(new Date(iso));
}

export function fmtAgo(iso: string | null | undefined, now: number): string {
  if (!iso) return 'never';
  return `${fmtDuration((now - new Date(iso).getTime()) / 1000)} ago`;
}

/** Product type in desk words. Angel's CARRYFORWARD/MARGIN and NRML elsewhere are Carry forward; INTRADAY/BO and MIS are MIS. */
export const PRODUCT_LABEL: Record<string, string> = { CARRYFORWARD: 'Carry forward', INTRADAY: 'MIS (intraday)', DELIVERY: 'Delivery', MTF: 'MTF' };
/** Short form for tight columns. */
export const PRODUCT_SHORT: Record<string, string> = { CARRYFORWARD: 'CF', INTRADAY: 'MIS', DELIVERY: 'DEL', MTF: 'MTF' };

export const BROKER_NAME: Record<Broker, string> = { KOTAK: 'Kotak Neo', ZERODHA: 'Zerodha Kite', ANGEL: 'Angel One' };

export const STATUS_LABEL: Record<LegStatus, string> = {
  GRACE: 'Just opened',
  PROTECTED: 'Protected',
  NO_SL: 'No SL',
  SL_REJECTED: 'SL rejected',
  SL_CANCELLED: 'SL cancelled',
  PARTIAL_SL: 'Partial SL',
  OVER_COVERED: 'SL qty too big',
  WRONG_SIDE: 'Wrong side',
  TOO_FAR: 'SL too far',
  UNVERIFIED: 'Unverified',
  STALE_DATA: 'Stale data',
};
