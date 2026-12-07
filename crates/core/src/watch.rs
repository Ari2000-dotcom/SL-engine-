//! Early warnings: the execution problems an RMS desk sees in live trading before they turn into a
//! loss. Pure functions of the snapshot and the clock, like the rule engine, so each one is tested.
//!
//! Leg warnings are added to `LegEval::warnings`; account warnings come back as `DeskAlert`s.

use crate::model::*;
use crate::rules::{LegEval, Severity};
use chrono::{DateTime, Datelike, Duration, FixedOffset, NaiveDate, Timelike, Utc};
use serde::{Deserialize, Serialize};

/// Largest quantity the exchange accepts in one order, by underlying. A bigger stop must be split.
/// Exchanges revise these by circular; keep them in step with the latest one.
pub const FREEZE_QTY: &[(&str, i64)] = &[
    ("BANKNIFTY", 900),
    ("FINNIFTY", 1800),
    ("MIDCPNIFTY", 2800),
    ("NIFTYNXT50", 600),
    ("NIFTY", 1800),
    ("SENSEX", 1000),
    ("BANKEX", 900),
];

/// An SL-limit order whose limit sits closer than this to its trigger may not fill in a fast move.
pub const SL_LIMIT_MIN_GAP_PCT: f64 = 1.0;
/// Price this close to the trigger means the stop is about to fire.
pub const NEAR_TRIGGER_PCT: f64 = 5.0;
/// Rejections inside this window that make a burst.
pub const REJECT_WINDOW_MIN: i64 = 10;
pub const REJECT_BURST: usize = 3;
/// An entry order still working after this long is probably priced away from the market.
pub const STUCK_ORDER_SECS: i64 = 120;
/// A stop the exchange has not confirmed after this long was not really placed.
pub const STOP_UNCONFIRMED_SECS: i64 = 30;
/// Two orders alike within this many seconds look like a double click.
pub const DUPLICATE_SECS: i64 = 3;
/// Brokers square off intraday positions from about 15:15–15:20 IST.
pub const MIS_CUTOFF_IST: (u32, u32) = (15, 10);

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DeskAlert {
    pub level: Severity,
    /// Short stable code, for sounds and filters: REJECTS, MARGIN, STUCK, UNCONFIRMED_SL, DUPLICATE.
    pub code: String,
    pub text: String,
    pub symbol: Option<String>,
}

fn ist(now: DateTime<Utc>) -> DateTime<FixedOffset> {
    now.with_timezone(&FixedOffset::east_opt(5 * 3600 + 1800).expect("IST offset"))
}

/// Freeze quantity for a trading symbol, by the longest matching underlying.
pub fn freeze_qty(symbol: &str) -> Option<i64> {
    FREEZE_QTY
        .iter()
        .filter(|(u, _)| symbol.starts_with(u) && symbol[u.len()..].starts_with(|c: char| c.is_ascii_digit()))
        .max_by_key(|(u, _)| u.len())
        .map(|(_, q)| *q)
}

const MONTHS: [&str; 12] = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/// Expiry date of an Angel One option or future symbol: UNDERLYING + DDMMMYY + strike + CE/PE
/// ("NIFTY15DEC2626100CE" is 15 Dec 2026). Other brokers write expiries differently; None for those.
pub fn angel_expiry(symbol: &str) -> Option<NaiveDate> {
    let b = symbol.as_bytes();
    (0..b.len().saturating_sub(6)).find_map(|i| {
        let w = &symbol[i..i + 7];
        let (d, m, y) = (&w[0..2], &w[2..5], &w[5..7]);
        if i == 0 || !b[i - 1].is_ascii_alphabetic() || !d.bytes().all(|c| c.is_ascii_digit()) || !y.bytes().all(|c| c.is_ascii_digit()) {
            return None;
        }
        let month = MONTHS.iter().position(|x| *x == m)? as u32 + 1;
        NaiveDate::from_ymd_opt(2000 + y.parse::<i32>().ok()?, month, d.parse().ok()?)
    })
}

fn same_contract(o: &Order, l: &LegEval) -> bool {
    o.exchange == l.exchange && o.symbol == l.symbol
}

/// Warnings on single positions, added after the rule engine has run.
pub fn add_leg_warnings(snap: &Snapshot, legs: &mut [LegEval], now: DateTime<Utc>) {
    let t = ist(now);
    let after_cutoff = (t.hour(), t.minute()) >= MIS_CUTOFF_IST && t.hour() < 16;
    for leg in legs.iter_mut() {
        let abs = leg.net_qty.saturating_abs();
        let long = leg.net_qty > 0;
        let exit = if long { Side::Sell } else { Side::Buy };
        let stops: Vec<&Order> = snap
            .orders
            .iter()
            .filter(|o| same_contract(o, leg) && o.side == exit && o.kind.is_stop() && o.state.is_live_protection())
            .collect();

        // A stop-limit whose limit hugs the trigger can jump past it unfilled.
        for o in stops.iter().filter(|o| o.kind == OrderKind::SlLimit) {
            let Some(trigger) = o.trigger_price.filter(|t| *t > 0.0) else { continue };
            // Covering a short buys: the limit must sit above the trigger; covering a long sells: below.
            let gap = if exit == Side::Buy { o.price - trigger } else { trigger - o.price };
            if gap < 0.0 {
                leg.warnings.push(format!(
                    "Stop {} has its limit ₹{:.2} on the wrong side of the trigger ₹{trigger:.2}: it will not fill when triggered",
                    o.broker_order_id, o.price
                ));
            } else if gap / trigger * 100.0 < SL_LIMIT_MIN_GAP_PCT {
                leg.warnings.push(format!(
                    "Stop {} limit is only ₹{gap:.2} from its trigger: in a fast move it may not fill. Use SL-M or a wider limit",
                    o.broker_order_id
                ));
            }
        }

        // A position bigger than the per-order freeze needs its stop split across orders.
        if let Some(freeze) = freeze_qty(&leg.symbol) {
            if abs > freeze && stops.is_empty() {
                let parts = (abs + freeze - 1) / freeze;
                leg.warnings.push(format!(
                    "Position of {abs} is above the exchange limit of {freeze} per order: the stop-loss needs {parts} orders"
                ));
            }
        }

        // The market is close to the stop.
        if let (Some(ltp), Some(trigger)) = (leg.ltp.filter(|l| *l > 0.0), leg.sl_trigger.filter(|t| *t > 0.0)) {
            let away = ((trigger - ltp) / ltp * 100.0).abs();
            if away <= NEAR_TRIGGER_PCT {
                leg.warnings.push(format!("Price ₹{ltp:.2} is {away:.1}% from the stop-loss trigger ₹{trigger:.2}"));
            }
        }

        if leg.broker == Broker::Angel {
            if let Some(expiry) = angel_expiry(&leg.symbol) {
                if expiry == t.date_naive() {
                    leg.warnings.push("Expires today".to_string());
                }
            }
        }

        if leg.product == Product::Intraday && after_cutoff && t.weekday().num_days_from_monday() < 5 {
            leg.warnings.push("Intraday position still open near the broker's auto square-off time".to_string());
        }
    }
}

/// Warnings on the whole account: margin, rejections, stuck and duplicate orders.
pub fn account_alerts(snap: &Snapshot, funds: Option<Funds>, now: DateTime<Utc>) -> Vec<DeskAlert> {
    let mut out = Vec::new();
    let alert = |level, code: &str, text: String, symbol: Option<&str>| DeskAlert {
        level,
        code: code.to_string(),
        text,
        symbol: symbol.map(str::to_string),
    };

    if let Some(f) = funds {
        let total = f.available + f.used;
        if f.available < 0.0 {
            out.push(alert(Severity::Red, "MARGIN", format!("Margin is short by ₹{:.0}: the broker may square off positions", -f.available), None));
        } else if total > 0.0 {
            let used = f.used / total * 100.0;
            if used >= 90.0 {
                out.push(alert(Severity::Red, "MARGIN", format!("{used:.0}% of margin is in use: a new order or a price move can trigger a margin call"), None));
            } else if used >= 80.0 {
                out.push(alert(Severity::Amber, "MARGIN", format!("{used:.0}% of margin is in use"), None));
            }
        }
    }

    let window = now - Duration::minutes(REJECT_WINDOW_MIN);
    let rejected: Vec<&Order> = snap.orders.iter().filter(|o| o.state == OrderState::Rejected && o.updated_ts >= window).collect();
    if rejected.len() >= REJECT_BURST {
        let margin = rejected.iter().any(|o| {
            o.reject_reason.as_deref().unwrap_or(&o.status_raw).to_ascii_lowercase().contains("margin")
        });
        let last = rejected.iter().max_by_key(|o| o.updated_ts).and_then(|o| o.reject_reason.clone());
        out.push(alert(
            if margin { Severity::Red } else { Severity::Amber },
            "REJECTS",
            format!(
                "{} orders rejected in the last {REJECT_WINDOW_MIN} minutes{}",
                rejected.len(),
                last.map(|r| format!(". Last reason: {r}")).unwrap_or_default()
            ),
            None,
        ));
    }
    for o in snap.orders.iter().filter(|o| o.state == OrderState::Rejected && o.kind.is_stop() && o.updated_ts >= window) {
        if let Some(freeze) = freeze_qty(&o.symbol).filter(|f| o.qty > *f) {
            out.push(alert(
                Severity::Red,
                "FREEZE",
                format!("Stop-loss {} for {} was rejected: the exchange accepts at most {freeze} per order. Split it", o.broker_order_id, o.qty),
                Some(&o.symbol),
            ));
        }
    }

    for o in &snap.orders {
        let age = (now - o.order_ts).num_seconds();
        if o.kind.is_stop() {
            if o.state == OrderState::PendingNew && age >= STOP_UNCONFIRMED_SECS {
                out.push(alert(
                    Severity::Red,
                    "UNCONFIRMED_SL",
                    format!("Stop-loss {} on {} was sent {age}s ago and the exchange has not confirmed it", o.broker_order_id, o.symbol),
                    Some(&o.symbol),
                ));
            }
        } else if matches!(o.state, OrderState::Open | OrderState::PendingNew | OrderState::Partial) && age >= STUCK_ORDER_SECS {
            out.push(alert(
                Severity::Amber,
                "STUCK",
                format!(
                    "{} order {} on {} has waited {} min unfilled{}",
                    if o.side == Side::Buy { "Buy" } else { "Sell" },
                    o.broker_order_id,
                    o.symbol,
                    age / 60,
                    if o.price > 0.0 { format!(" at ₹{:.2}", o.price) } else { String::new() }
                ),
                Some(&o.symbol),
            ));
        }
    }

    // Same contract, side, quantity and type a moment apart: most often a double click.
    let mut entries: Vec<&Order> = snap.orders.iter().filter(|o| !o.kind.is_stop() && o.state != OrderState::Rejected).collect();
    entries.sort_by_key(|o| o.order_ts);
    for w in entries.windows(2) {
        let (a, b) = (w[0], w[1]);
        if a.symbol == b.symbol
            && a.side == b.side
            && a.qty == b.qty
            && a.kind == b.kind
            && (b.order_ts - a.order_ts).num_seconds().abs() <= DUPLICATE_SECS
        {
            out.push(alert(
                Severity::Amber,
                "DUPLICATE",
                format!("Two {} orders for {} on {} within {DUPLICATE_SECS}s: check for a duplicate", if a.side == Side::Buy { "buy" } else { "sell" }, a.qty, a.symbol),
                Some(&a.symbol),
            ));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::risk::RiskBook;
    use crate::rules::evaluate;
    use chrono::TimeZone;

    fn t0() -> DateTime<Utc> {
        // 11:00 IST on a Monday.
        Utc.with_ymd_and_hms(2026, 12, 7, 5, 30, 0).unwrap()
    }

    fn pos(symbol: &str, net: i64, avg: f64, ltp: f64) -> Position {
        Position {
            exchange: Exchange::Nfo,
            segment: Segment::Opt,
            symbol: symbol.into(),
            product: Product::Carryforward,
            net_qty: net,
            avg_price: avg,
            overnight_qty: 0,
            ltp: Some(ltp),
            multiplier: 1.0,
            buy_qty: 0,
            sell_qty: 0,
            buy_value: 0.0,
            sell_value: 0.0,
            cf_buy_value: 0.0,
            cf_sell_value: 0.0,
        }
    }

    fn order(id: &str, symbol: &str, side: Side, kind: OrderKind, qty: i64, price: f64, trigger: Option<f64>, state: OrderState, secs_ago: i64) -> Order {
        let ts = t0() - Duration::seconds(secs_ago);
        Order {
            broker_order_id: id.into(),
            exchange: Exchange::Nfo,
            symbol: symbol.into(),
            side,
            kind,
            product: Product::Carryforward,
            qty,
            filled_qty: 0,
            pending_qty: qty,
            price,
            trigger_price: trigger,
            state,
            status_raw: format!("{state:?}"),
            reject_reason: None,
            order_ts: ts,
            updated_ts: ts,
        }
    }

    fn snap(positions: Vec<Position>, orders: Vec<Order>) -> Snapshot {
        Snapshot {
            account_id: "a".into(),
            client_id: "c".into(),
            broker: Broker::Angel,
            orders,
            trades: vec![],
            positions,
            fetched_at: t0(),
            healthy: true,
        }
    }

    fn warnings(s: &Snapshot) -> Vec<String> {
        evaluate(s, &RiskBook::default(), t0()).into_iter().flat_map(|l| l.warnings).collect()
    }

    #[test]
    fn reads_angel_expiry() {
        assert_eq!(angel_expiry("NIFTY15DEC2626100CE"), NaiveDate::from_ymd_opt(2026, 12, 15));
        assert_eq!(angel_expiry("BANKNIFTY30DEC2558500PE"), NaiveDate::from_ymd_opt(2025, 12, 30));
        assert_eq!(angel_expiry("RELIANCE-EQ"), None);
    }

    #[test]
    fn freeze_by_longest_underlying() {
        assert_eq!(freeze_qty("NIFTY15DEC2626100CE"), Some(1800));
        assert_eq!(freeze_qty("BANKNIFTY30DEC2558500CE"), Some(900));
        assert_eq!(freeze_qty("NIFTYNXT5030DEC2570000CE"), Some(600));
        assert_eq!(freeze_qty("RELIANCE-EQ"), None);
    }

    #[test]
    fn sl_limit_too_tight_and_wrong_side() {
        let s = snap(
            vec![pos("NIFTY15DEC2626100CE", -75, 100.0, 90.0), pos("NIFTY15DEC2626200CE", -75, 100.0, 90.0)],
            vec![
                order("S1", "NIFTY15DEC2626100CE", Side::Buy, OrderKind::SlLimit, 75, 160.5, Some(160.0), OrderState::TriggerPending, 60),
                order("S2", "NIFTY15DEC2626200CE", Side::Buy, OrderKind::SlLimit, 75, 158.0, Some(160.0), OrderState::TriggerPending, 60),
            ],
        );
        let w = warnings(&s);
        assert!(w.iter().any(|x| x.contains("S1") && x.contains("may not fill")));
        assert!(w.iter().any(|x| x.contains("S2") && x.contains("wrong side")));
    }

    #[test]
    fn big_position_without_stop_needs_split() {
        let s = snap(vec![pos("NIFTY15DEC2626150CE", -3900, 94.0, 125.0)], vec![]);
        assert!(warnings(&s).iter().any(|x| x.contains("needs 3 orders")));
    }

    #[test]
    fn price_near_trigger() {
        let s = snap(
            vec![pos("NIFTY15DEC2626100CE", -75, 100.0, 152.0)],
            vec![order("S1", "NIFTY15DEC2626100CE", Side::Buy, OrderKind::SlMarket, 75, 0.0, Some(158.0), OrderState::TriggerPending, 60)],
        );
        assert!(warnings(&s).iter().any(|x| x.contains("from the stop-loss trigger")));
    }

    #[test]
    fn expiry_today_is_flagged() {
        let s = snap(vec![pos("NIFTY07DEC2626100CE", -75, 100.0, 90.0)], vec![]);
        assert!(warnings(&s).iter().any(|x| x == "Expires today"));
    }

    #[test]
    fn margin_levels() {
        let s = snap(vec![], vec![]);
        let at = |available: f64, used: f64| account_alerts(&s, Some(Funds { available, used }), t0());
        assert_eq!(at(50.0, 950.0)[0].level, Severity::Red);
        assert_eq!(at(150.0, 850.0)[0].level, Severity::Amber);
        assert!(at(500.0, 500.0).is_empty());
        assert_eq!(at(-10.0, 1000.0)[0].level, Severity::Red);
    }

    #[test]
    fn rejection_burst_and_freeze_reason() {
        let mut r: Vec<Order> = (0..3)
            .map(|i| order(&format!("R{i}"), "NIFTY15DEC2626100CE", Side::Sell, OrderKind::Limit, 75, 90.0, None, OrderState::Rejected, 60))
            .collect();
        r[2].reject_reason = Some("Insufficient margin".into());
        r.push(order("S9", "NIFTY15DEC2626100CE", Side::Buy, OrderKind::SlMarket, 3900, 0.0, Some(150.0), OrderState::Rejected, 30));
        let a = account_alerts(&snap(vec![], r), None, t0());
        assert!(a.iter().any(|x| x.code == "REJECTS" && x.level == Severity::Red));
        assert!(a.iter().any(|x| x.code == "FREEZE"));
    }

    #[test]
    fn stuck_unconfirmed_and_duplicate_orders() {
        let mut o = vec![
            order("E1", "X", Side::Buy, OrderKind::Limit, 75, 50.0, None, OrderState::Open, 300),
            order("S1", "X", Side::Buy, OrderKind::SlMarket, 75, 0.0, Some(80.0), OrderState::PendingNew, 45),
            order("D1", "Y", Side::Sell, OrderKind::Limit, 75, 50.0, None, OrderState::Complete, 10),
        ];
        let mut d2 = order("D2", "Y", Side::Sell, OrderKind::Limit, 75, 50.0, None, OrderState::Complete, 9);
        d2.order_ts = o[2].order_ts + Duration::seconds(1);
        o.push(d2);
        let codes: Vec<String> = account_alerts(&snap(vec![], o), None, t0()).into_iter().map(|a| a.code).collect();
        assert!(codes.contains(&"STUCK".to_string()));
        assert!(codes.contains(&"UNCONFIRMED_SL".to_string()));
        assert!(codes.contains(&"DUPLICATE".to_string()));
    }

    #[test]
    fn pnl_books_closed_and_marks_open() {
        let mut p = pos("X", -75, 100.0, 90.0);
        p.sell_qty = 150;
        p.buy_qty = 75;
        p.sell_value = 150.0 * 100.0;
        p.buy_value = 75.0 * 80.0;
        // Booked: 75 × (100 − 80) = 1,500. Open: short 75 marked at 90 = sold 75 at 100, now 90 → +750.
        assert!((p.pnl().unwrap() - (15_000.0 - 6_000.0 - 75.0 * 90.0)).abs() < 1e-9);
        assert!((p.realised() - 1_500.0).abs() < 1e-9);
        let closed = Position { net_qty: 0, ltp: None, ..p };
        assert!((closed.pnl().unwrap() - 9_000.0).abs() < 1e-9);
    }
}
