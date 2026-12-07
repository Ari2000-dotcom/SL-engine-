//! Shared listener for the brokers' order-update websockets. Receive-only: it never sends anything
//! except the sign-in greeting and keep-alive pings the brokers require.

use crate::adapter::BrokerError;
use sl_core::Order;
use futures_util::{SinkExt, StreamExt};
use std::time::Duration;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;

/// If nothing at all arrives for this long, the connection is treated as dead and re-made.
const IDLE_LIMIT: Duration = Duration::from_secs(120);

pub struct Feed {
    pub url: String,
    pub headers: Vec<(&'static str, String)>,
    /// Sent once after connecting (Kotak wants a connect message).
    pub hello: Option<String>,
    /// Sent every `ping_every` as text; otherwise a protocol ping frame is sent.
    pub ping_text: Option<&'static str>,
    pub ping_every: Duration,
}

/// Connects and calls `on_event` for each text frame that `is_order` accepts, with the orders `parse`
/// reads from it (empty when the frame is only a signal). Returns when the socket closes or goes
/// quiet; the caller reconnects.
pub async fn listen(
    feed: Feed,
    is_order: impl Fn(&str) -> bool,
    parse: impl Fn(&str) -> Vec<Order>,
    on_event: &(dyn Fn(Vec<Order>) + Send + Sync),
) -> Result<(), BrokerError> {
    let mut req = feed.url.as_str().into_client_request().map_err(|e| BrokerError::Http(e.to_string()))?;
    for (k, v) in &feed.headers {
        req.headers_mut().insert(*k, v.parse().map_err(|_| BrokerError::Parse(format!("bad header {k}")))?);
    }
    let (mut ws, _) = tokio_tungstenite::connect_async(req).await.map_err(|e| BrokerError::Http(format!("websocket: {e}")))?;
    if let Some(h) = feed.hello {
        ws.send(Message::Text(h)).await.map_err(|e| BrokerError::Http(e.to_string()))?;
    }
    let mut tick = tokio::time::interval(feed.ping_every);
    tick.tick().await;
    loop {
        tokio::select! {
            _ = tick.tick() => {
                let m = match feed.ping_text { Some(t) => Message::Text(t.to_string()), None => Message::Ping(Vec::new()) };
                ws.send(m).await.map_err(|e| BrokerError::Http(e.to_string()))?;
            }
            msg = tokio::time::timeout(IDLE_LIMIT, ws.next()) => match msg {
                Err(_) => return Err(BrokerError::Http("order websocket went quiet".into())),
                Ok(None) => return Ok(()),
                Ok(Some(Err(e))) => return Err(BrokerError::Http(format!("websocket: {e}"))),
                Ok(Some(Ok(Message::Text(t)))) => { if is_order(&t) { on_event(parse(&t)); } }
                Ok(Some(Ok(Message::Close(_)))) => return Ok(()),
                Ok(Some(Ok(_))) => {}
            },
        }
    }
}

/// For brokers whose frames are only a "something changed" signal.
pub fn no_orders(_frame: &str) -> Vec<Order> {
    Vec::new()
}

/// True for the JSON frames that report an order update.
pub fn looks_like_order(frame: &str) -> bool {
    let f = frame.to_ascii_lowercase();
    f.contains("\"type\":\"order\"") || f.contains("\"type\": \"order\"") || f.contains("\"order-status\"") || f.contains("\"orderstatus\"") || f.contains("\"ordstatus\"") || f.contains("\"nordno\"")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn order_frames_are_recognised() {
        assert!(looks_like_order(r#"{"type":"order","data":{"order_id":"1"}}"#));
        assert!(looks_like_order(r#"{"user-id":"A1","order-status":"complete"}"#));
        assert!(!looks_like_order(r#"{"type":"connected"}"#));
        assert!(!looks_like_order("pong"));
    }

    #[tokio::test]
    async fn only_order_frames_wake_the_poller() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (sock, _) = listener.accept().await.unwrap();
            let mut ws = tokio_tungstenite::accept_async(sock).await.unwrap();
            // The greeting must arrive first.
            let hello = ws.next().await.unwrap().unwrap();
            assert_eq!(hello.into_text().unwrap(), "hi");
            ws.send(Message::Text(r#"{"type":"connected"}"#.into())).await.unwrap();
            ws.send(Message::Text(r#"{"type":"order","data":{}}"#.into())).await.unwrap();
            ws.send(Message::Text(r#"{"type":"order","data":{}}"#.into())).await.unwrap();
            ws.close(None).await.unwrap();
        });
        let count = std::sync::atomic::AtomicUsize::new(0);
        let feed = Feed { url: format!("ws://{addr}"), headers: vec![("x-test", "1".into())], hello: Some("hi".into()), ping_text: None, ping_every: Duration::from_secs(30) };
        let r = listen(feed, looks_like_order, no_orders, &|_orders| {
            count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        })
        .await;
        assert!(r.is_ok());
        assert_eq!(count.load(std::sync::atomic::Ordering::SeqCst), 2);
    }
}
