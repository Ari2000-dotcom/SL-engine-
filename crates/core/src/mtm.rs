//! The day's MTM curve, rebuilt from the trade book and one-minute candles: what the account was worth
//! at every minute of the session. Pure, so it is tested; the server feeds it the broker's candles.
//!
//! At the open each position holds its carried quantity and the cash of its carry value. Each fill moves
//! quantity and cash at its own price and time. At every minute the open quantity is marked at that
//! minute's close. The last point therefore matches `Position::pnl` when the broker's totals include
//! the carried values, as Angel One's do.

use crate::model::*;
use std::collections::HashMap;

/// One-minute closes of one contract: (start of the minute in epoch ms, close), in time order.
pub type Candles = Vec<(i64, f64)>;

const MINUTE: i64 = 60_000;

/// MTM at each minute from `from_ms` to `to_ms` (both epoch ms, rounded down to the minute).
/// Contracts without candles are marked at their last price, so a missing series never reads as zero.
pub fn mtm_curve(positions: &[Position], trades: &[Trade], candles: &HashMap<(Exchange, String), Candles>, from_ms: i64, to_ms: i64) -> Vec<(i64, f64)> {
    struct Book<'a> {
        p: &'a Position,
        fills: Vec<&'a Trade>,
        closes: Option<&'a Candles>,
    }
    let books: Vec<Book> = positions
        .iter()
        .map(|p| {
            let mut fills: Vec<&Trade> = trades
                .iter()
                .filter(|t| t.exchange == p.exchange && t.symbol == p.symbol && t.product == p.product)
                .collect();
            fills.sort_by_key(|t| t.fill_ts);
            Book { p, fills, closes: candles.get(&(p.exchange, p.symbol.clone())).filter(|c| !c.is_empty()) }
        })
        .collect();

    let start = from_ms - from_ms.rem_euclid(MINUTE);
    let end = to_ms - to_ms.rem_euclid(MINUTE);
    if end < start {
        return Vec::new();
    }
    let mut state: Vec<(i64, f64, usize, usize)> = books
        .iter()
        .map(|b| (b.p.overnight_qty, b.p.cf_sell_value - b.p.cf_buy_value, 0, 0))
        .collect();
    let mut out = Vec::with_capacity(((end - start) / MINUTE + 1) as usize);
    let mut t = start;
    while t <= end {
        let edge = t + MINUTE; // fills inside this minute count at its close
        let mut total = 0.0;
        for (b, (qty, cash, fi, ci)) in books.iter().zip(state.iter_mut()) {
            let mult = if b.p.multiplier.is_finite() && b.p.multiplier != 0.0 { b.p.multiplier.abs() } else { 1.0 };
            while *fi < b.fills.len() && b.fills[*fi].fill_ts.timestamp_millis() < edge {
                let f = b.fills[*fi];
                let value = f.price * f.qty as f64 * mult;
                if f.side == Side::Buy {
                    *qty += f.qty;
                    *cash -= value;
                } else {
                    *qty -= f.qty;
                    *cash += value;
                }
                *fi += 1;
            }
            let price = match b.closes {
                Some(c) => {
                    while *ci + 1 < c.len() && c[*ci + 1].0 <= t {
                        *ci += 1;
                    }
                    c[*ci].1
                }
                None => b.p.ltp.unwrap_or(b.p.avg_price),
            };
            total += *cash + *qty as f64 * price * mult;
        }
        out.push((t, total));
        t += MINUTE;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{TimeZone, Utc};

    fn ms(h: u32, m: u32) -> i64 {
        // Minutes are UTC here; the curve does not care about the zone.
        Utc.with_ymd_and_hms(2026, 12, 7, h, m, 0).unwrap().timestamp_millis()
    }

    fn fill(side: Side, qty: i64, price: f64, h: u32, m: u32) -> Trade {
        Trade {
            trade_id: format!("{h}{m}{qty}"),
            broker_order_id: "o".into(),
            exchange: Exchange::Nfo,
            symbol: "X".into(),
            side,
            product: Product::Carryforward,
            qty,
            price,
            fill_ts: Utc.with_ymd_and_hms(2026, 12, 7, h, m, 30).unwrap(),
        }
    }

    fn position(net: i64, overnight: i64, cf_buy: f64, cf_sell: f64, ltp: f64) -> Position {
        Position {
            exchange: Exchange::Nfo,
            segment: Segment::Opt,
            symbol: "X".into(),
            product: Product::Carryforward,
            net_qty: net,
            avg_price: 0.0,
            overnight_qty: overnight,
            ltp: Some(ltp),
            multiplier: 1.0,
            buy_qty: 0,
            sell_qty: 0,
            buy_value: 0.0,
            sell_value: 0.0,
            cf_buy_value: cf_buy,
            cf_sell_value: cf_sell,
        }
    }

    #[test]
    fn intraday_round_trip_books_its_profit() {
        // Sold 75 at 100 at 10:00, bought back at 80 at 10:02: +1,500 from 10:02 on.
        let p = position(0, 0, 0.0, 0.0, 80.0);
        let trades = vec![fill(Side::Sell, 75, 100.0, 10, 0), fill(Side::Buy, 75, 80.0, 10, 2)];
        let candles = HashMap::from([((Exchange::Nfo, "X".to_string()), vec![(ms(10, 0), 100.0), (ms(10, 1), 90.0), (ms(10, 2), 80.0), (ms(10, 3), 85.0)])]);
        let c = mtm_curve(&[p], &trades, &candles, ms(9, 59), ms(10, 3));
        let at = |h, m| c.iter().find(|x| x.0 == ms(h, m)).unwrap().1;
        assert_eq!(at(9, 59), 0.0);
        assert_eq!(at(10, 0), 0.0); // sold at 100, marked at 100
        assert_eq!(at(10, 1), 750.0); // short 75 marked at 90
        assert_eq!(at(10, 2), 1500.0); // closed at 80
        assert_eq!(at(10, 3), 1500.0); // flat: later prices do not matter
    }

    #[test]
    fn carried_short_is_marked_from_its_carry_value() {
        // Carried short 150 valued at 120 each; market at 110 then 130.
        let p = position(-150, -150, 0.0, 150.0 * 120.0, 130.0);
        let candles = HashMap::from([((Exchange::Nfo, "X".to_string()), vec![(ms(9, 15), 110.0), (ms(9, 16), 130.0)])]);
        let c = mtm_curve(&[p], &[], &candles, ms(9, 15), ms(9, 16));
        assert_eq!(c[0].1, 1500.0);
        assert_eq!(c[1].1, -1500.0);
    }

    #[test]
    fn without_candles_uses_the_last_price() {
        let p = position(-75, 0, 0.0, 0.0, 90.0);
        let c = mtm_curve(&[p], &[fill(Side::Sell, 75, 100.0, 10, 0)], &HashMap::new(), ms(10, 0), ms(10, 0));
        assert_eq!(c[0].1, 750.0);
    }
}
