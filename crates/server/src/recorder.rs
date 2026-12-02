//! Keeps the day's full order book and trade book in the desk database (DuckDB + ZSTD Parquet, see
//! `sl_store`). Every few seconds it looks at what the brokers last returned and writes only what is
//! new: an order row each time an order appears or changes (status, fills, price, trigger), and a
//! trade row once per fill. So `orders` is the full history of every order, and its latest row per
//! order is the day's order book.
//!
//! Files: `<data>/db/<YYYY-MM-DD>/orders/…` and `…/trades/…` during the day, merged into
//! `orders.parquet` and `trades.parquet` once the trading day rolls over at 08:30 IST.

use crate::state::AppState;
use chrono::{DateTime, Utc};
use serde::Serialize;
use sl_core::{Order, Trade};
use sl_store::DayStore;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

/// How often new rows are written. Brokers are polled about this often, so nothing is lost by waiting.
const FLUSH_EVERY: Duration = Duration::from_secs(3);
/// Once a table has this many small part files today, they are merged into one.
const COMPACT_AT: usize = 200;

/// Column types, fixed so every part file of a day has the same schema. Times are UTC.
pub const ORDER_SCHEMA: &str = "{'recorded_at': 'TIMESTAMP', 'account_id': 'VARCHAR', 'client_id': 'VARCHAR', 'broker': 'VARCHAR', \
'broker_order_id': 'VARCHAR', 'exchange': 'VARCHAR', 'symbol': 'VARCHAR', 'side': 'VARCHAR', 'kind': 'VARCHAR', 'product': 'VARCHAR', \
'qty': 'BIGINT', 'filled_qty': 'BIGINT', 'pending_qty': 'BIGINT', 'price': 'DOUBLE', 'trigger_price': 'DOUBLE', 'state': 'VARCHAR', \
'status_raw': 'VARCHAR', 'reject_reason': 'VARCHAR', 'order_ts': 'TIMESTAMP', 'updated_ts': 'TIMESTAMP', 'fp': 'VARCHAR'}";

pub const TRADE_SCHEMA: &str = "{'recorded_at': 'TIMESTAMP', 'account_id': 'VARCHAR', 'client_id': 'VARCHAR', 'broker': 'VARCHAR', \
'trade_id': 'VARCHAR', 'broker_order_id': 'VARCHAR', 'exchange': 'VARCHAR', 'symbol': 'VARCHAR', 'side': 'VARCHAR', 'product': 'VARCHAR', \
'qty': 'BIGINT', 'price': 'DOUBLE', 'fill_ts': 'TIMESTAMP'}";

#[derive(Serialize)]
struct OrderRow {
    recorded_at: String,
    account_id: String,
    client_id: String,
    broker: String,
    broker_order_id: String,
    exchange: String,
    symbol: String,
    side: String,
    kind: String,
    product: String,
    qty: i64,
    filled_qty: i64,
    pending_qty: i64,
    price: f64,
    trigger_price: Option<f64>,
    state: String,
    status_raw: String,
    reject_reason: Option<String>,
    order_ts: String,
    updated_ts: String,
    /// What makes this version of the order different from the last one written.
    fp: String,
}

#[derive(Serialize)]
struct TradeRow {
    recorded_at: String,
    account_id: String,
    client_id: String,
    broker: String,
    trade_id: String,
    broker_order_id: String,
    exchange: String,
    symbol: String,
    side: String,
    product: String,
    qty: i64,
    price: f64,
    fill_ts: String,
}

fn ts(t: DateTime<Utc>) -> String {
    t.format("%Y-%m-%d %H:%M:%S%.3f").to_string()
}

/// An enum's wire name ("NFO", "TRIGGER_PENDING", ...).
fn word<T: Serialize>(v: &T) -> String {
    serde_json::to_value(v).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default()
}

/// The parts of an order that matter for its history. Broker timestamps are left out on purpose:
/// some brokers stamp every read, which would record the same order again on every poll.
fn fingerprint(o: &Order) -> String {
    format!(
        "{}|{}|{}|{}|{}|{}|{:?}|{:?}",
        word(&o.state),
        o.status_raw,
        o.qty,
        o.filled_qty,
        o.pending_qty,
        o.price,
        o.trigger_price,
        o.reject_reason
    )
}

struct Book {
    account_id: String,
    client_id: String,
    broker: String,
    orders: Vec<Order>,
    trades: Vec<Trade>,
}

#[derive(Default)]
struct Seen {
    orders: HashMap<(String, String), String>,
    trades: HashSet<(String, String, String)>,
}

impl Seen {
    /// What today's files already hold, so a restart does not write the same rows again.
    fn load(store: &DayStore) -> Seen {
        let mut seen = Seen::default();
        let today = store.today();
        if let Ok(Some(src)) = store.source(today, "orders") {
            let sql = format!("SELECT account_id, broker_order_id, arg_max(fp, recorded_at) AS fp FROM {src} GROUP BY account_id, broker_order_id");
            for r in store.query_params(&sql, &[]).unwrap_or_default() {
                let (a, o, fp) = (r["account_id"].as_str(), r["broker_order_id"].as_str(), r["fp"].as_str());
                if let (Some(a), Some(o), Some(fp)) = (a, o, fp) {
                    seen.orders.insert((a.into(), o.into()), fp.into());
                }
            }
        }
        if let Ok(Some(src)) = store.source(today, "trades") {
            let sql = format!("SELECT DISTINCT account_id, trade_id, broker_order_id FROM {src}");
            for r in store.query_params(&sql, &[]).unwrap_or_default() {
                let get = |k: &str| r[k].as_str().unwrap_or_default().to_string();
                seen.trades.insert((get("account_id"), get("trade_id"), get("broker_order_id")));
            }
        }
        seen
    }

    /// The rows that are new since the last call, remembering them as written.
    fn diff(&mut self, books: &[Book], now: DateTime<Utc>) -> (Vec<OrderRow>, Vec<TradeRow>) {
        let at = ts(now);
        let mut orders = Vec::new();
        let mut trades = Vec::new();
        for b in books {
            for o in &b.orders {
                let fp = fingerprint(o);
                let key = (b.account_id.clone(), o.broker_order_id.clone());
                if self.orders.get(&key) == Some(&fp) {
                    continue;
                }
                self.orders.insert(key, fp.clone());
                orders.push(OrderRow {
                    recorded_at: at.clone(),
                    account_id: b.account_id.clone(),
                    client_id: b.client_id.clone(),
                    broker: b.broker.clone(),
                    broker_order_id: o.broker_order_id.clone(),
                    exchange: word(&o.exchange),
                    symbol: o.symbol.clone(),
                    side: word(&o.side),
                    kind: word(&o.kind),
                    product: word(&o.product),
                    qty: o.qty,
                    filled_qty: o.filled_qty,
                    pending_qty: o.pending_qty,
                    price: o.price,
                    trigger_price: o.trigger_price,
                    state: word(&o.state),
                    status_raw: o.status_raw.clone(),
                    reject_reason: o.reject_reason.clone(),
                    order_ts: ts(o.order_ts),
                    updated_ts: ts(o.updated_ts),
                    fp,
                });
            }
            for t in &b.trades {
                if !self.trades.insert((b.account_id.clone(), t.trade_id.clone(), t.broker_order_id.clone())) {
                    continue;
                }
                trades.push(TradeRow {
                    recorded_at: at.clone(),
                    account_id: b.account_id.clone(),
                    client_id: b.client_id.clone(),
                    broker: b.broker.clone(),
                    trade_id: t.trade_id.clone(),
                    broker_order_id: t.broker_order_id.clone(),
                    exchange: word(&t.exchange),
                    symbol: t.symbol.clone(),
                    side: word(&t.side),
                    product: word(&t.product),
                    qty: t.qty,
                    price: t.price,
                    fill_ts: ts(t.fill_ts),
                });
            }
        }
        (orders, trades)
    }
}

/// Write the rows, roll the day over at 08:30 IST, and keep the number of small files down.
fn flush(store: &DayStore, seen: &mut Seen, books: Vec<Book>, now: DateTime<Utc>) {
    match store.rollover_if_needed(now) {
        // A new trading day: its folder starts empty, so everything the brokers show is written again there.
        Ok(true) => *seen = Seen::default(),
        Ok(false) => {}
        Err(e) => tracing::error!(error = %e, "could not roll the database over to the new day"),
    }
    let (orders, trades) = seen.diff(&books, now);
    let wrote = (orders.len(), trades.len());
    if let Err(e) = store.append_typed("orders", &orders, ORDER_SCHEMA) {
        tracing::error!(error = %e, "could not record orders");
        // Forget them, so the next flush tries again.
        for o in &orders {
            seen.orders.remove(&(o.account_id.clone(), o.broker_order_id.clone()));
        }
    }
    if let Err(e) = store.append_typed("trades", &trades, TRADE_SCHEMA) {
        tracing::error!(error = %e, "could not record trades");
        for t in &trades {
            seen.trades.remove(&(t.account_id.clone(), t.trade_id.clone(), t.broker_order_id.clone()));
        }
    }
    if wrote != (0, 0) {
        tracing::debug!(orders = wrote.0, trades = wrote.1, "recorded");
    }
    for table in ["orders", "trades"] {
        if store.part_count(table).unwrap_or(0) >= COMPACT_AT {
            if let Err(e) = store.compact_today(table) {
                tracing::warn!(error = %e, table, "could not merge part files");
            }
        }
    }
}

pub fn spawn(state: Arc<AppState>, store: Arc<DayStore>) {
    tokio::spawn(async move {
        let st = store.clone();
        let mut seen = tokio::task::spawn_blocking(move || Seen::load(&st)).await.unwrap_or_default();
        let mut tick = tokio::time::interval(FLUSH_EVERY);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            let books: Vec<Book> = {
                let inner = state.inner.read().await;
                inner
                    .snapshots
                    .values()
                    .map(|s| Book { account_id: s.account_id.clone(), client_id: s.client_id.clone(), broker: word(&s.broker), orders: s.orders.clone(), trades: s.trades.clone() })
                    .collect()
            };
            let st = store.clone();
            let now = Utc::now();
            // DuckDB and the file writes block, so they run off the async workers.
            seen = match tokio::task::spawn_blocking(move || {
                flush(&st, &mut seen, books, now);
                seen
            })
            .await
            {
                Ok(s) => s,
                Err(e) => {
                    tracing::error!(error = %e, "recorder crashed; reloading what is already stored");
                    let st = store.clone();
                    tokio::task::spawn_blocking(move || Seen::load(&st)).await.unwrap_or_default()
                }
            };
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use sl_core::*;

    fn order(id: &str, state: OrderState, filled: i64) -> Order {
        Order {
            broker_order_id: id.into(),
            exchange: Exchange::Nfo,
            symbol: "NIFTY28NOV24000CE".into(),
            side: Side::Buy,
            kind: OrderKind::SlLimit,
            product: Product::Carryforward,
            qty: 75,
            filled_qty: filled,
            pending_qty: 75 - filled,
            price: 130.0,
            trigger_price: Some(130.0),
            state,
            status_raw: "x".into(),
            reject_reason: None,
            order_ts: Utc::now(),
            updated_ts: Utc::now(),
        }
    }

    fn trade(id: &str) -> Trade {
        Trade { trade_id: id.into(), broker_order_id: "1".into(), exchange: Exchange::Nfo, symbol: "NIFTY28NOV24000CE".into(), side: Side::Buy, product: Product::Carryforward, qty: 75, price: 131.0, fill_ts: Utc::now() }
    }

    fn book(orders: Vec<Order>, trades: Vec<Trade>) -> Vec<Book> {
        vec![Book { account_id: "A".into(), client_id: "C".into(), broker: "ZERODHA".into(), orders, trades }]
    }

    #[test]
    fn writes_only_new_orders_changes_and_fills_and_survives_a_restart() {
        let root = std::env::temp_dir().join(format!("slg-recorder-{}-{}", std::process::id(), Utc::now().timestamp_nanos_opt().unwrap_or(0)));
        let store = DayStore::open(&root, Utc::now()).unwrap();
        let mut seen = Seen::default();

        flush(&store, &mut seen, book(vec![order("1", OrderState::TriggerPending, 0)], vec![]), Utc::now());
        // Same book again (a poll with no change): nothing new.
        flush(&store, &mut seen, book(vec![order("1", OrderState::TriggerPending, 0)], vec![]), Utc::now());
        // The stop triggers and fills.
        flush(&store, &mut seen, book(vec![order("1", OrderState::Complete, 75)], vec![trade("T1")]), Utc::now());
        flush(&store, &mut seen, book(vec![order("1", OrderState::Complete, 75)], vec![trade("T1")]), Utc::now());

        let src = store.source(store.today(), "orders").unwrap().unwrap();
        let r = store.query_params(&format!("SELECT state, filled_qty FROM {src} ORDER BY recorded_at, filled_qty"), &[]).unwrap();
        assert_eq!(r.len(), 2, "one row per version of the order: {r:?}");
        assert_eq!(r[1]["state"], "COMPLETE");
        assert_eq!(r[1]["filled_qty"], 75);
        let src = store.source(store.today(), "trades").unwrap().unwrap();
        assert_eq!(store.query_params(&format!("SELECT * FROM {src}"), &[]).unwrap().len(), 1);

        // A restart remembers what is already stored.
        let mut again = Seen::load(&store);
        flush(&store, &mut again, book(vec![order("1", OrderState::Complete, 75)], vec![trade("T1")]), Utc::now());
        let src = store.source(store.today(), "orders").unwrap().unwrap();
        assert_eq!(store.query_params(&format!("SELECT * FROM {src}"), &[]).unwrap().len(), 2);
        let _ = std::fs::remove_dir_all(&root);
    }
}
