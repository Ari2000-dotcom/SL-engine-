//! The one interface every broker implements. It is read-only by construction: there is no
//! method that places, modifies or cancels an order.

use async_trait::async_trait;
use sl_core::*;
use std::collections::HashMap;

#[derive(Debug, thiserror::Error)]
pub enum BrokerError {
    #[error("login failed: {0}")]
    Auth(String),
    #[error("session expired")]
    SessionExpired,
    #[error("rate limited")]
    RateLimited,
    #[error("http error: {0}")]
    Http(String),
    #[error("unexpected response: {0}")]
    Parse(String),
}

impl BrokerError {
    /// Whether a fresh login could fix it.
    pub fn needs_relogin(&self) -> bool {
        matches!(self, BrokerError::SessionExpired | BrokerError::Auth(_))
    }
}

#[derive(Debug, Clone, Default)]
pub struct Books {
    pub orders: Vec<Order>,
    pub trades: Vec<Trade>,
    pub positions: Vec<Position>,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct InstrumentKey {
    pub exchange: Exchange,
    pub symbol: String,
}

#[async_trait]
pub trait BrokerAdapter: Send + Sync {
    fn broker(&self) -> Broker;
    /// Sign in. A session saved from an earlier sign-in (see `restore_session`) is tried first, and a
    /// fresh login happens only when it is missing or the broker no longer accepts it.
    async fn login(&self) -> Result<(), BrokerError>;
    /// The session from the last good sign-in, in a form the server can store and hand back later.
    fn saved_session(&self) -> Option<String> {
        None
    }
    /// Load a session stored from an earlier sign-in, so the next `login` reuses it.
    fn restore_session(&self, _saved: &str) {}

    /// One-minute closes of a contract between two times, as (epoch ms, close), for the day MTM chart.
    /// Brokers without a historical API return an empty list; the chart then uses recorded points.
    async fn fetch_candles(&self, _key: &InstrumentKey, _from: chrono::DateTime<chrono::Utc>, _to: chrono::DateTime<chrono::Utc>) -> Result<Vec<(i64, f64)>, BrokerError> {
        Ok(Vec::new())
    }

    /// Checks that a restored session still works, without signing in again (no password, no TOTP),
    /// so a server restart picks up today's token by itself. Ok(false) when there is no session or it
    /// has ended; the account then waits for a person to press Sign in.
    async fn resume_session(&self) -> Result<bool, BrokerError> {
        Ok(false)
    }
    /// Orders (including GTT stops), trades and positions, already normalized.
    async fn fetch_books(&self) -> Result<Books, BrokerError>;
    async fn fetch_ltp(&self, keys: &[InstrumentKey]) -> Result<HashMap<InstrumentKey, f64>, BrokerError>;

    /// Margin available to trade and margin in use. Read-only. `None` when the broker has no reader yet.
    async fn fetch_funds(&self) -> Result<Option<Funds>, BrokerError> {
        Ok(None)
    }

    /// Whether this broker has an order-update websocket. With one, the full books can be read less often.
    fn has_order_stream(&self) -> bool {
        false
    }

    /// Listens to the broker's order-update websocket and calls `on_event` for each order update with the
    /// orders the frame carried (empty when the broker only signals that something changed), so the desk
    /// can show the change at once and the poller can re-read the books. Read-only: the socket is only
    /// listened to. Returns when the connection ends; the caller reconnects. The default has no stream,
    /// and the regular polling covers it.
    async fn stream_orders(&self, _on_event: &(dyn Fn(Vec<Order>) + Send + Sync)) -> Result<(), BrokerError> {
        std::future::pending::<()>().await;
        Ok(())
    }
}
