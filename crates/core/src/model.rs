//! Canonical, broker-independent models. Every broker adapter normalizes into these.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Broker {
    Kotak,
    Zerodha,
    Angel,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Exchange {
    Nse,
    Bse,
    Nfo,
    Bfo,
    Mcx,
    Cds,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Segment {
    Eq,
    Fut,
    Opt,
    Cur,
    Com,
}

impl Segment {
    /// Best-effort segment from exchange and trading symbol (options end in CE/PE).
    pub fn infer(exchange: Exchange, symbol: &str) -> Segment {
        match exchange {
            Exchange::Nse | Exchange::Bse => Segment::Eq,
            Exchange::Nfo | Exchange::Bfo => {
                if symbol.ends_with("CE") || symbol.ends_with("PE") {
                    Segment::Opt
                } else {
                    Segment::Fut
                }
            }
            Exchange::Mcx => Segment::Com,
            Exchange::Cds => Segment::Cur,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Side {
    Buy,
    Sell,
}

impl Side {
    pub fn opposite(self) -> Side {
        match self {
            Side::Buy => Side::Sell,
            Side::Sell => Side::Buy,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Product {
    Intraday,
    Carryforward,
    Delivery,
    Mtf,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum OrderKind {
    Market,
    Limit,
    SlLimit,
    SlMarket,
    /// Synthetic: built from an active broker GTT rule.
    GttSl,
}

impl OrderKind {
    pub fn is_stop(self) -> bool {
        matches!(self, OrderKind::SlLimit | OrderKind::SlMarket | OrderKind::GttSl)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum OrderState {
    PendingNew,
    Open,
    TriggerPending,
    ModifyPending,
    CancelPending,
    Partial,
    Complete,
    Cancelled,
    Rejected,
    Amo,
    Unknown,
}

impl OrderState {
    /// States in which a stop order really protects the position.
    pub fn is_live_protection(self) -> bool {
        matches!(
            self,
            OrderState::PendingNew
                | OrderState::Open
                | OrderState::TriggerPending
                | OrderState::ModifyPending
                | OrderState::Partial
        )
    }

    /// Map raw broker status text (any broker) to a canonical state. Fuzzy and lowercase.
    pub fn from_raw(raw: &str) -> OrderState {
        let s = raw.trim().to_ascii_lowercase();
        if s.is_empty() {
            return OrderState::Unknown;
        }
        if s.contains("reject") {
            OrderState::Rejected
        } else if s.contains("cancel pending") {
            OrderState::CancelPending
        } else if s.contains("cancel") {
            OrderState::Cancelled
        } else if s.contains("after market") || s.contains("amo req") || s == "amo" {
            OrderState::Amo
        } else if s.contains("modify") && s.contains("pending") {
            OrderState::ModifyPending
        } else if s == "modified" {
            // The order was modified and is still live at the exchange.
            OrderState::Open
        } else if s.contains("trigger pending") {
            OrderState::TriggerPending
        } else if s.contains("validation pending")
            || s.contains("put order req")
            || s.contains("open pending")
        {
            OrderState::PendingNew
        } else if s.contains("partial") {
            OrderState::Partial
        } else if s == "open" {
            OrderState::Open
        } else if s.contains("complete") || s == "filled" || s == "traded" {
            OrderState::Complete
        } else {
            OrderState::Unknown
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Order {
    pub broker_order_id: String,
    pub exchange: Exchange,
    pub symbol: String,
    pub side: Side,
    pub kind: OrderKind,
    pub product: Product,
    pub qty: i64,
    pub filled_qty: i64,
    pub pending_qty: i64,
    pub price: f64,
    pub trigger_price: Option<f64>,
    pub state: OrderState,
    pub status_raw: String,
    pub reject_reason: Option<String>,
    pub order_ts: DateTime<Utc>,
    pub updated_ts: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Trade {
    pub trade_id: String,
    pub broker_order_id: String,
    pub exchange: Exchange,
    pub symbol: String,
    pub side: Side,
    pub product: Product,
    pub qty: i64,
    pub price: f64,
    pub fill_ts: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Position {
    pub exchange: Exchange,
    pub segment: Segment,
    pub symbol: String,
    pub product: Product,
    /// Signed: positive long, negative short.
    pub net_qty: i64,
    pub avg_price: f64,
    /// Quantity carried from earlier days (signed).
    pub overnight_qty: i64,
    pub ltp: Option<f64>,
    pub multiplier: f64,
    /// Day totals including carry forward, as the broker reports them. Zero when a broker does not send them.
    #[serde(default)]
    pub buy_qty: i64,
    #[serde(default)]
    pub sell_qty: i64,
    /// Rupee value of all buys and all sells (price × quantity × multiplier).
    #[serde(default)]
    pub buy_value: f64,
    #[serde(default)]
    pub sell_value: f64,
    /// Value of the quantity carried in from the last session, buy side and sell side, at the carry price.
    #[serde(default)]
    pub cf_buy_value: f64,
    #[serde(default)]
    pub cf_sell_value: f64,
}

impl Position {
    fn mult(&self) -> f64 {
        if self.multiplier.is_finite() && self.multiplier != 0.0 { self.multiplier.abs() } else { 1.0 }
    }

    /// Profit and loss of the position in rupees: what is booked plus the open quantity marked at the
    /// last price. None while an open position has no price, so a missing quote never reads as zero.
    pub fn pnl(&self) -> Option<f64> {
        let open = if self.net_qty == 0 {
            0.0
        } else {
            let ltp = self.ltp.filter(|l| l.is_finite() && *l > 0.0)?;
            if self.buy_value == 0.0 && self.sell_value == 0.0 {
                // The broker sent no day values: fall back to the average.
                return Some((ltp - self.avg_price) * self.net_qty as f64 * self.mult());
            }
            ltp * self.net_qty as f64 * self.mult()
        };
        Some(self.sell_value - self.buy_value + open)
    }

    /// Booked profit: the closed part of the day's trading, at the broker's averages.
    pub fn realised(&self) -> f64 {
        let closed = self.buy_qty.min(self.sell_qty) as f64;
        if closed == 0.0 || self.buy_qty == 0 || self.sell_qty == 0 {
            return 0.0;
        }
        let buy_avg = self.buy_value / self.buy_qty as f64;
        let sell_avg = self.sell_value / self.sell_qty as f64;
        (sell_avg - buy_avg) * closed
    }
}

/// Trading funds as the broker reports them, in rupees.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Funds {
    /// Margin available to trade now (the broker's net figure).
    pub available: f64,
    /// Margin blocked by open orders and positions.
    pub used: f64,
}

/// Everything known about one broker account at one moment.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Snapshot {
    pub account_id: String,
    pub client_id: String,
    pub broker: Broker,
    pub orders: Vec<Order>,
    pub trades: Vec<Trade>,
    pub positions: Vec<Position>,
    pub fetched_at: DateTime<Utc>,
    /// false when the login failed or the last poll errored.
    pub healthy: bool,
}
