//! One supervised polling task per broker account, plus a ticker that keeps time-based statuses
//! current (grace expiring, data going stale) between polls.
//!
//! Every broker call has a timeout, and a panic in an account task is caught and restarted, so
//! one hung or crashing account can never leave the dashboard silently showing old data.

use crate::state::{AccountInfo, AppState, HealthStatus};
use chrono::{DateTime, Duration as ChronoDuration, Utc};
use sl_brokers::{BrokerAdapter, BrokerError, InstrumentKey};
use sl_core::{Order, Snapshot, STALE_AFTER_SECS};
use std::future::Future;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::sync::Notify;
use std::time::{Duration, Instant};

const CALL_TIMEOUT: Duration = Duration::from_secs(15);
/// Angel allows 1 call a second to each of the order book, trade book and positions (per client code).
/// Two full reads of one account never start closer together than this, however many order updates
/// arrive, so the desk stays inside that limit.
const MIN_READ_GAP: Duration = Duration::from_millis(1200);
/// With the order websocket connected, each order change arrives by itself, so the full read only has
/// to catch what the socket does not carry (trades, positions, prices). It stays under the 20 s after
/// which data counts as stale.
const STREAM_POLL: Duration = Duration::from_secs(12);
/// After the broker answers "rate limited", wait at least this long before the next read.
const RATE_LIMIT_PAUSE: Duration = Duration::from_secs(3);

async fn limited<T>(f: impl Future<Output = Result<T, BrokerError>>) -> Result<T, BrokerError> {
    match tokio::time::timeout(CALL_TIMEOUT, f).await {
        Ok(r) => r,
        Err(_) => Err(BrokerError::Http(format!("no reply within {}s", CALL_TIMEOUT.as_secs()))),
    }
}

/// Lets the admin API stop an account's poller (when the account is removed) or wake it early
/// (when a fresh token has just been added) instead of waiting out a back-off.
#[derive(Default)]
pub struct Control {
    pub stop: AtomicBool,
    pub wake: Notify,
    /// Fired only by a person (Sign in, a new token). A failed sign-in waits for this and
    /// nothing else, so order updates or timers never start another attempt by themselves.
    pub retry: Notify,
    /// True while the order websocket is connected and delivering, so full reads can be spaced out.
    pub stream_up: AtomicBool,
}

impl Control {
    fn stopped(&self) -> bool {
        self.stop.load(Ordering::Relaxed)
    }
    /// Ask a parked account to try signing in again now.
    pub fn retry_now(&self) {
        self.retry.notify_one();
        self.wake.notify_one();
    }
    /// Wait until someone asks for a retry, or the account is removed.
    async fn park(&self) {
        loop {
            tokio::select! {
                _ = self.retry.notified() => return,
                _ = self.wake.notified() => {
                    if self.stopped() {
                        return;
                    }
                }
            }
        }
    }
    /// Sleep for `d`, or less if woken or stopped.
    async fn nap(&self, d: Duration) {
        tokio::select! {
            _ = tokio::time::sleep(d) => {}
            _ = self.wake.notified() => {}
        }
    }
}

/// Keeps the broker's order websocket open. An order the frame carries goes straight into the account's
/// orders on screen, with no broker call; every update also wakes the poller so trades and positions
/// follow (no sooner than `MIN_READ_GAP` after the last read). Polling still runs as the safety net.
fn spawn_stream(state: Arc<AppState>, info: AccountInfo, adapter: Arc<dyn BrokerAdapter>, ctl: Arc<Control>) {
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Vec<Order>>();
    let apply_state = state.clone();
    let apply_id = info.account_id.clone();
    tokio::spawn(async move {
        while let Some(orders) = rx.recv().await {
            apply_orders(&apply_state, &apply_id, orders).await;
        }
    });
    tokio::spawn(async move {
        let mut backoff = Duration::from_secs(5);
        let last_wake = std::sync::Mutex::new(Instant::now() - Duration::from_secs(5));
        while !ctl.stopped() {
            let started = Instant::now();
            let on_event = |orders: Vec<Order>| {
                ctl.stream_up.store(true, Ordering::Relaxed);
                if !orders.is_empty() {
                    let _ = tx.send(orders);
                }
                let mut last = last_wake.lock().unwrap();
                // Updates often come in bursts; one early poll covers the burst.
                if last.elapsed() >= Duration::from_millis(700) {
                    *last = Instant::now();
                    ctl.wake.notify_one();
                }
            };
            let result = adapter.stream_orders(&on_event).await;
            ctl.stream_up.store(false, Ordering::Relaxed);
            match result {
                // Not signed in yet: nothing went over the network, so look again soon without backing off.
                Err(BrokerError::SessionExpired) => {
                    tokio::time::sleep(Duration::from_secs(3)).await;
                    continue;
                }
                Err(e) => tracing::debug!(account = %info.account_id, error = %e, "order websocket ended"),
                Ok(()) => tracing::debug!(account = %info.account_id, "order websocket closed"),
            }
            // A connection that held for a while resets the wait; one that failed fast backs off.
            backoff = if started.elapsed() > Duration::from_secs(60) { Duration::from_secs(5) } else { (backoff * 2).min(Duration::from_secs(120)) };
            tokio::time::sleep(backoff).await;
        }
    });
}

/// Puts orders from the websocket into the account's current orders at once: a changed order replaces
/// the old copy, a new one is added. Positions and trades update with the next full read.
async fn apply_orders(state: &AppState, account_id: &str, orders: Vec<Order>) {
    let now = Utc::now();
    let mut inner = state.inner.write().await;
    let Some(snap) = inner.snapshots.get_mut(account_id) else { return };
    for o in orders {
        match snap.orders.iter_mut().find(|x| x.broker_order_id == o.broker_order_id) {
            Some(old) => {
                let placed = old.order_ts;
                *old = o;
                old.order_ts = placed.min(old.order_ts);
            }
            None => snap.orders.push(o),
        }
    }
    inner.reevaluate(account_id, now);
    drop(inner);
    let _ = state.notify.send(());
}

/// Folds the orders already on screen into a freshly polled order book before it replaces them.
///
/// A poll reads the broker's book at `read_started` and lands a moment later; meanwhile the order
/// websocket may have moved an order on (Angel), and the poll would put the older copy back, so the
/// order flicked between states and jumped around the table. So: a copy that changed after the read
/// began and is newer than the polled one is kept; an order the websocket added during the read is
/// kept; and every order keeps the earliest time it was ever seen, so its place in the book never moves
/// (Angel's book has no placement time, only the time of the last update).
fn merge_polled_orders(polled: &mut Vec<Order>, current: &[Order], read_started: DateTime<Utc>) {
    for cur in current {
        match polled.iter_mut().find(|p| p.broker_order_id == cur.broker_order_id) {
            Some(p) => {
                let placed = p.order_ts.min(cur.order_ts);
                if cur.updated_ts > p.updated_ts && cur.updated_ts >= read_started {
                    *p = cur.clone();
                }
                p.order_ts = placed;
            }
            None if cur.updated_ts >= read_started => polled.push(cur.clone()),
            None => {}
        }
    }
}

/// Keeps today's one-minute candles for every contract the account has touched, for the MTM chart.
/// Each minute it asks only for the minutes it does not have, one contract at a time, well inside
/// the historical API's rate limit. A refusal (no historical access) is shown and retried slowly.
fn spawn_candles(state: Arc<AppState>, info: AccountInfo, adapter: Arc<dyn BrokerAdapter>, ctl: Arc<Control>) {
    tokio::spawn(async move {
        let id = info.account_id.clone();
        loop {
            if ctl.stopped() {
                return;
            }
            let now = Utc::now();
            let (open, close) = crate::state::session_bounds(now);
            let to_ms = now.timestamp_millis().min(close);
            let mut pause = Duration::from_secs(60);
            let wanted: Vec<(InstrumentKey, i64)> = {
                let mut inner = state.inner.write().await;
                let ok = inner.health.iter().any(|h| h.info.account_id == id && h.status == crate::state::HealthStatus::Ok);
                // A new trading day starts with no candles.
                let stale_day = inner.candles.get(&id).is_some_and(|c| c.values().flatten().any(|(t, _)| *t < open));
                if stale_day {
                    inner.candles.remove(&id);
                }
                match inner.snapshots.get(&id) {
                    Some(snap) if ok && to_ms > open => {
                        let have = inner.candles.get(&id);
                        let mut keys: Vec<(InstrumentKey, i64)> = snap
                            .positions
                            .iter()
                            .map(|p| {
                                let last = have.and_then(|c| c.get(&(p.exchange, p.symbol.clone()))).and_then(|v| v.last()).map(|(t, _)| *t + 60_000);
                                (InstrumentKey { exchange: p.exchange, symbol: p.symbol.clone() }, last.unwrap_or(open))
                            })
                            .filter(|(_, from)| *from < to_ms)
                            .collect();
                        keys.sort_by(|a, b| a.0.symbol.cmp(&b.0.symbol));
                        keys.dedup_by(|a, b| a.0 == b.0);
                        keys
                    }
                    _ => Vec::new(),
                }
            };
            for (key, from) in wanted {
                if ctl.stopped() {
                    return;
                }
                let from_t = chrono::DateTime::<Utc>::from_timestamp_millis(from).unwrap_or(now);
                let to_t = chrono::DateTime::<Utc>::from_timestamp_millis(to_ms).unwrap_or(now);
                match limited(adapter.fetch_candles(&key, from_t, to_t)).await {
                    Ok(rows) => {
                        let mut inner = state.inner.write().await;
                        inner.candles_error.remove(&id);
                        let series = inner.candles.entry(id.clone()).or_default().entry((key.exchange, key.symbol.clone())).or_default();
                        let last = series.last().map(|(t, _)| *t).unwrap_or(i64::MIN);
                        series.extend(rows.into_iter().filter(|(t, _)| *t > last && *t >= open));
                    }
                    Err(e) => {
                        tracing::warn!(account = %id, error = %e, "candle read failed");
                        state.inner.write().await.candles_error.insert(id.clone(), format!("Historical prices unavailable: {e}"));
                        pause = Duration::from_secs(600);
                        break;
                    }
                }
                // About two requests a second: inside SmartAPI's historical limit with room to spare.
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
            tokio::time::sleep(pause).await;
        }
    });
}

pub fn spawn_account(state: Arc<AppState>, info: AccountInfo, adapter: Arc<dyn BrokerAdapter>, poll: Duration, ctl: Arc<Control>) {
    spawn_stream(state.clone(), info.clone(), adapter.clone(), ctl.clone());
    spawn_candles(state.clone(), info.clone(), adapter.clone(), ctl.clone());
    tokio::spawn(async move {
        // Supervisor: if the worker ever panics, say so on the dashboard and start it again.
        loop {
            let worker = tokio::spawn(run_account(state.clone(), info.clone(), adapter.clone(), poll, ctl.clone()));
            match worker.await {
                Ok(()) => break, // the worker only returns when the account was removed
                Err(e) => {
                    tracing::error!(account = %info.account_id, error = %e, "account task crashed, restarting");
                    mark_failed(&state, &info.account_id, "Internal error, restarting".to_string()).await;
                    tokio::time::sleep(Duration::from_secs(5)).await;
                }
            }
            if ctl.stopped() {
                break;
            }
        }
    });
}

async fn run_account(state: Arc<AppState>, info: AccountInfo, adapter: Arc<dyn BrokerAdapter>, poll: Duration, ctl: Arc<Control>) {
    let mut logged_in = false;
    let mut last_read: Option<Instant> = None;
    // Today's saved token is tried once on start, so a restart does not ask for Sign in again.
    // Only the token is checked: no password or TOTP is sent, so this cannot lock the account.
    match limited(adapter.resume_session()).await {
        Ok(true) => {
            logged_in = true;
            tracing::info!(account = %info.account_id, "reused today's saved session");
        }
        Ok(false) => {}
        Err(e) => tracing::warn!(account = %info.account_id, error = %e, "saved session check failed"),
    }
    loop {
        if ctl.stopped() {
            return;
        }
        if !logged_in {
            // Never sign in by itself: not at startup, not after a session expires, not after a failure.
            // Brokers lock an account after a few wrong attempts, so every attempt waits for a person
            // to press Sign in (or paste a new token).
            mark_waiting(&state, &info.account_id).await;
            ctl.park().await;
            if ctl.stopped() {
                return;
            }
            match limited(adapter.login()).await {
                Ok(()) => {
                    logged_in = true;
                    tracing::info!(account = %info.account_id, "logged in");
                    if let Some(session) = adapter.saved_session() {
                        crate::accounts::remember_session(&state, &info.account_id, session).await;
                    }
                }
                Err(e) => {
                    tracing::warn!(account = %info.account_id, error = %e, "login failed, waiting for Sign in");
                    mark_failed(&state, &info.account_id, format!("Sign-in failed: {e}. Fix the details, then press Sign in")).await;
                    continue;
                }
            }
        }

        // Stay inside the broker's 1-call-a-second limit per book, even when updates wake us in a burst.
        if let Some(t) = last_read {
            let since = t.elapsed();
            if since < MIN_READ_GAP {
                tokio::time::sleep(MIN_READ_GAP - since).await;
            }
        }
        let started = Instant::now();
        let read_started = Utc::now();
        last_read = Some(started);
        let mut rate_limited = false;
        match limited(adapter.fetch_books()).await {
            Ok(mut books) => {
                let missing: Vec<InstrumentKey> = books
                    .positions
                    .iter()
                    .filter(|p| p.net_qty != 0 && p.ltp.is_none())
                    .map(|p| InstrumentKey { exchange: p.exchange, symbol: p.symbol.clone() })
                    .collect();
                if !missing.is_empty() {
                    match limited(adapter.fetch_ltp(&missing)).await {
                        Ok(map) => {
                            for p in books.positions.iter_mut().filter(|p| p.ltp.is_none()) {
                                let k = InstrumentKey { exchange: p.exchange, symbol: p.symbol.clone() };
                                p.ltp = map.get(&k).copied();
                            }
                        }
                        Err(e) => tracing::warn!(account = %info.account_id, error = %e, "ltp fetch failed"),
                    }
                }
                let latency = started.elapsed().as_millis() as u64;
                // Funds ride along with every poll, so margin moves as orders fill and stops trigger.
                // A failed read keeps the last figure on screen and never costs the session.
                let funds = match limited(adapter.fetch_funds()).await {
                    Ok(f) => f,
                    Err(e) => {
                        tracing::debug!(account = %info.account_id, error = %e, "funds read failed");
                        None
                    }
                };
                let now = Utc::now();
                let open: Vec<_> = books.positions.iter().filter(|p| p.net_qty != 0).collect();
                let prices_total = open.len() as u32;
                let prices_live = open.iter().filter(|p| p.ltp.is_some_and(|l| l.is_finite() && l > 0.0)).count() as u32;
                let mut snap = Snapshot {
                    account_id: info.account_id.clone(),
                    client_id: info.client_id.clone(),
                    broker: info.broker,
                    orders: books.orders,
                    trades: books.trades,
                    positions: books.positions,
                    fetched_at: now,
                    healthy: true,
                };
                let mut inner = state.inner.write().await;
                if ctl.stopped() || !inner.health.iter().any(|h| h.info.account_id == info.account_id) {
                    return;
                }
                if let Some(old) = inner.snapshots.get(&info.account_id) {
                    merge_polled_orders(&mut snap.orders, &old.orders, read_started);
                }
                inner.snapshots.insert(info.account_id.clone(), snap);
                if let Some(h) = inner.health.iter_mut().find(|h| h.info.account_id == info.account_id) {
                    h.status = HealthStatus::Ok;
                    h.last_ok = Some(now);
                    h.last_error = None;
                    h.latency_ms = Some(latency);
                    h.polls += 1;
                    h.order_stream = adapter.has_order_stream().then(|| ctl.stream_up.load(Ordering::Relaxed));
                    h.prices_live = prices_live;
                    h.prices_total = prices_total;
                    if let Some(f) = funds {
                        h.funds = Some(f);
                        h.funds_at = Some(now);
                    }
                }
                inner.reevaluate(&info.account_id, now);
                drop(inner);
                let _ = state.notify.send(());
            }
            Err(e) => {
                tracing::warn!(account = %info.account_id, error = %e, "fetch failed");
                if e.needs_relogin() {
                    logged_in = false;
                }
                rate_limited = matches!(e, BrokerError::RateLimited);
                mark_failed(&state, &info.account_id, e.to_string()).await;
            }
        }
        if rate_limited {
            // A plain sleep: order updates must not wake us straight back into the limit.
            tokio::time::sleep(RATE_LIMIT_PAUSE).await;
        }
        let every = if adapter.has_order_stream() && ctl.stream_up.load(Ordering::Relaxed) { STREAM_POLL.max(poll) } else { poll };
        ctl.nap(every).await;
    }
}

/// Shows that the account is not signed in and is waiting for a person. A sign-in error already
/// on screen is kept, so the reason stays visible until the next attempt.
async fn mark_waiting(state: &AppState, account_id: &str) {
    let now = Utc::now();
    let mut inner = state.inner.write().await;
    if let Some(h) = inner.health.iter_mut().find(|h| h.info.account_id == account_id) {
        if !h.last_error.as_deref().is_some_and(|m| m.starts_with("Sign-in failed")) {
            h.status = HealthStatus::Failed;
            h.last_error = Some("Not signed in. Press Sign in under Accounts to connect".to_string());
        }
    }
    if let Some(s) = inner.snapshots.get_mut(account_id) {
        s.healthy = false;
    }
    inner.reevaluate(account_id, now);
    drop(inner);
    let _ = state.notify.send(());
}

/// A failed poll leaves the last snapshot in place but marks it unhealthy, so every leg turns
/// grey instead of staying green on old data.
async fn mark_failed(state: &AppState, account_id: &str, error: String) {
    let now = Utc::now();
    let mut inner = state.inner.write().await;
    if let Some(h) = inner.health.iter_mut().find(|h| h.info.account_id == account_id) {
        h.status = HealthStatus::Failed;
        h.last_error = Some(error);
    }
    if let Some(s) = inner.snapshots.get_mut(account_id) {
        s.healthy = false;
    }
    inner.reevaluate(account_id, now);
    drop(inner);
    let _ = state.notify.send(());
}

/// Re-evaluates everything every two seconds so grace periods end and stale data is noticed
/// even when no poll arrives. It also flags an account as failed when its last good read is too
/// old, which catches a task that is stuck rather than erroring.
pub fn spawn_ticker(state: Arc<AppState>) {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(2));
        loop {
            tick.tick().await;
            let now = Utc::now();
            let mut inner = state.inner.write().await;
            let mut changed = false;
            let stale_after = ChronoDuration::seconds(STALE_AFTER_SECS);
            let overdue: Vec<String> = inner
                .health
                .iter()
                .filter(|h| h.status == HealthStatus::Ok && h.last_ok.is_some_and(|t| now - t > stale_after))
                .map(|h| h.info.account_id.clone())
                .collect();
            for id in overdue {
                if let Some(h) = inner.health.iter_mut().find(|h| h.info.account_id == id) {
                    h.status = HealthStatus::Failed;
                    h.last_error = Some(format!("No data for more than {STALE_AFTER_SECS}s"));
                    changed = true;
                }
            }
            changed |= inner.reevaluate_all(now);
            drop(inner);
            if changed {
                let _ = state.notify.send(());
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use sl_core::*;

    fn order(id: &str, state: OrderState, placed: DateTime<Utc>, updated: DateTime<Utc>) -> Order {
        Order {
            broker_order_id: id.into(),
            exchange: Exchange::Nfo,
            symbol: "NIFTY28NOV24000CE".into(),
            side: Side::Sell,
            kind: OrderKind::Market,
            product: Product::Intraday,
            qty: 75,
            filled_qty: if state == OrderState::Complete { 75 } else { 0 },
            pending_qty: if state == OrderState::Complete { 0 } else { 75 },
            price: 0.0,
            trigger_price: None,
            state,
            status_raw: "x".into(),
            reject_reason: None,
            order_ts: placed,
            updated_ts: updated,
        }
    }

    #[test]
    fn poll_does_not_undo_a_newer_websocket_update() {
        let t0 = Utc::now() - ChronoDuration::seconds(30);
        let read_started = t0 + ChronoDuration::seconds(20);
        // The websocket marked the order complete after the poll began reading; the poll still saw it open.
        let current = vec![order("1", OrderState::Complete, t0, read_started + ChronoDuration::seconds(1))];
        let mut polled = vec![order("1", OrderState::Open, t0, t0 + ChronoDuration::seconds(5))];
        merge_polled_orders(&mut polled, &current, read_started);
        assert_eq!(polled[0].state, OrderState::Complete);
    }

    #[test]
    fn poll_wins_when_it_is_newer() {
        let t0 = Utc::now() - ChronoDuration::seconds(30);
        let read_started = t0 + ChronoDuration::seconds(20);
        let current = vec![order("1", OrderState::Open, t0, t0 + ChronoDuration::seconds(2))];
        let mut polled = vec![order("1", OrderState::Complete, t0, t0 + ChronoDuration::seconds(10))];
        merge_polled_orders(&mut polled, &current, read_started);
        assert_eq!(polled[0].state, OrderState::Complete);
    }

    #[test]
    fn placement_time_never_moves_later() {
        // Angel reports only the last update time, so a later poll gives a later "placed" time.
        let t0 = Utc::now() - ChronoDuration::seconds(300);
        let current = vec![order("1", OrderState::Open, t0, t0)];
        let later = t0 + ChronoDuration::seconds(120);
        let mut polled = vec![order("1", OrderState::Complete, later, later)];
        merge_polled_orders(&mut polled, &current, Utc::now());
        assert_eq!(polled[0].order_ts, t0);
    }

    #[test]
    fn keeps_order_added_by_websocket_during_the_read_and_drops_old_ones() {
        let t0 = Utc::now() - ChronoDuration::seconds(30);
        let read_started = t0 + ChronoDuration::seconds(20);
        let current = vec![
            order("2", OrderState::Open, read_started + ChronoDuration::seconds(1), read_started + ChronoDuration::seconds(1)),
            order("3", OrderState::Open, t0, t0),
        ];
        let mut polled = vec![order("1", OrderState::Open, t0, t0)];
        merge_polled_orders(&mut polled, &current, read_started);
        let ids: Vec<&str> = polled.iter().map(|o| o.broker_order_id.as_str()).collect();
        assert_eq!(ids, ["1", "2"]);
    }

    #[test]
    fn book_order_is_stable_when_an_order_updates() {
        let t0 = Utc::now() - ChronoDuration::seconds(600);
        let mut a = vec![
            order("100", OrderState::Open, t0, t0),
            order("101", OrderState::Open, t0 + ChronoDuration::seconds(60), t0 + ChronoDuration::seconds(60)),
            order("99", OrderState::Open, t0, t0),
        ];
        crate::state::sort_orders(&mut a);
        let before: Vec<String> = a.iter().map(|o| o.broker_order_id.clone()).collect();
        // The oldest order fills now: its update time jumps, its place must not.
        a.iter_mut().find(|o| o.broker_order_id == "99").unwrap().updated_ts = Utc::now();
        a.reverse();
        crate::state::sort_orders(&mut a);
        let after: Vec<String> = a.iter().map(|o| o.broker_order_id.clone()).collect();
        assert_eq!(before, ["101", "100", "99"]);
        assert_eq!(before, after);
    }
}
