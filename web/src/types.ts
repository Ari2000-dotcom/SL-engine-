// Mirrors the JSON the Rust server sends. Keep in sync with crates/core and crates/server.

export type Role = 'ADMIN' | 'CLIENT';
export type Broker = 'KOTAK' | 'ZERODHA' | 'ANGEL';
export type Severity = 'RED' | 'AMBER' | 'GREEN' | 'GREY';
export type Segment = 'EQ' | 'FUT' | 'OPT' | 'CUR' | 'COM';
export type RiskMode = 'PCT' | 'RUPEE' | 'POINTS';

export type LegStatus =
  | 'GRACE'
  | 'PROTECTED'
  | 'NO_SL'
  | 'SL_REJECTED'
  | 'SL_CANCELLED'
  | 'PARTIAL_SL'
  | 'OVER_COVERED'
  | 'WRONG_SIDE'
  | 'TOO_FAR'
  | 'UNVERIFIED'
  | 'STALE_DATA';

export interface Leg {
  leg_key: string;
  account_id: string;
  client_id: string;
  broker: Broker;
  exchange: string;
  segment: Segment;
  symbol: string;
  product: string;
  net_qty: number;
  avg_price: number;
  ltp: number | null;
  sl_order_ids: string[];
  sl_qty: number;
  sl_trigger: number | null;
  risk_mode: RiskMode;
  limit_value: number;
  dist_pct: number | null;
  risk_rupee: number | null;
  dist_points?: number | null;
  limit_drift?: number;
  /** Every stop on the leg is accepted by the exchange, not only sent. */
  sl_confirmed?: boolean;
  /** Same contract under another product, a stop under the wrong product, and similar. */
  warnings?: string[];
  status: LegStatus;
  severity: Severity;
  detail: string | null;
  opened_ts: string | null;
  evaluated_at: string;
}

export interface Incident {
  id: number;
  leg_key: string;
  account_id: string;
  client_id: string;
  symbol: string;
  first_status: LegStatus;
  worst_status: LegStatus;
  current_status: LegStatus;
  detail: string | null;
  opened_at: string;
  acknowledged_at: string | null;
  acknowledged_by: string | null;
  resolved_at: string | null;
  resolution: 'SL_PLACED' | 'POSITION_CLOSED' | null;
  history: [string, LegStatus][];
  unprotected_secs: number;
}

export interface Account {
  account_id: string;
  client_id: string;
  broker: Broker;
  label: string;
  status: 'CONNECTING' | 'OK' | 'FAILED';
  last_ok: string | null;
  last_error: string | null;
  latency_ms: number | null;
  polls: number;
  /** Margin available to trade and in use, in rupees; null until the broker has reported it. */
  funds?: { available: number; used: number } | null;
  funds_at?: string | null;
  /** Order websocket: null when the broker has none, else whether it is connected. */
  order_stream?: boolean | null;
  prices_live?: number;
  prices_total?: number;
  /** Day P&L of every position: booked plus open marked at the last price. */
  mtm?: number | null;
  realised?: number | null;
  /** Some open positions have no live price and are left out of `mtm`. */
  mtm_partial?: boolean;
  /** Early warnings on the whole account. */
  alerts?: DeskAlert[];
}

export interface DeskAlert {
  level: Severity;
  code: string;
  text: string;
  symbol: string | null;
}

export interface PositionRow {
  exchange: string;
  segment: Segment;
  symbol: string;
  product: string;
  net_qty: number;
  avg_price: number;
  overnight_qty: number;
  ltp: number | null;
  multiplier: number;
  buy_qty?: number;
  sell_qty?: number;
  buy_value?: number;
  sell_value?: number;
  pnl: number | null;
  realised: number;
}

export interface ClientOverview {
  client_id: string;
  name: string;
  group: string;
  red: number;
  amber: number;
  green: number;
  grey: number;
  open_incidents: number;
  accounts_failed: number;
  accounts_total: number;
}

export interface RiskSetting {
  mode: RiskMode;
  max_pct: number;
  max_rupee: number;
  max_points?: number;
  /** How far past the limit a stop may sit before it is flagged, in the mode's unit. */
  drift?: number;
  grace_sec: number;
  /** The only product type orders may use; null or missing allows any. */
  product?: 'CARRYFORWARD' | 'INTRADAY' | 'DELIVERY' | 'MTF' | null;
}

export interface RiskRule {
  client_id: string | null;
  segment: Segment | null;
  setting: RiskSetting;
}

export interface RiskBook {
  rules: RiskRule[];
}

export interface Order {
  broker_order_id: string;
  exchange: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  kind: string;
  product: string;
  qty: number;
  filled_qty: number;
  pending_qty: number;
  price: number;
  trigger_price: number | null;
  state: string;
  status_raw: string;
  reject_reason: string | null;
  order_ts: string;
  updated_ts: string;
}

export interface Trade {
  trade_id: string;
  broker_order_id: string;
  exchange: string;
  symbol: string;
  side: 'BUY' | 'SELL';
  product: string;
  qty: number;
  price: number;
  fill_ts: string;
}

export interface BookView {
  account_id: string;
  legs: Leg[];
  orders: Order[];
  trades: Trade[];
  /** Order ids whose product type breaks the risk settings. */
  wrong_product?: string[];
  /** Every position of the day, open and closed. */
  positions?: PositionRow[];
}

export interface LegTotals {
  total: number;
  red: number;
  amber: number;
  green: number;
  grey: number;
}

export interface LegPage {
  total: number;
  offset: number;
  legs: Leg[];
}

export interface StateView {
  now: string;
  role: Role;
  client_id: string | null;
  overview: ClientOverview[];
  /** Only legs that need attention. Protected legs are in `totals` and fetched on demand. */
  legs: Leg[];
  totals: LegTotals;
  incidents: Incident[];
  accounts: Account[];
  risk: RiskBook | null;
}

export interface Session {
  token: string;
  user: { username: string; role: Role; client_id: string | null };
}
