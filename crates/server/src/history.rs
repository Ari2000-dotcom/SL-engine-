//! Read the stored order and trade books back, for today or any earlier trading day.
//! A client user only ever gets rows for their own client id.
//!
//! GET /api/history/days                         stored trading days, newest first
//! GET /api/history/:day/orders?account=&all=1   the day's order book (latest version of each
//!                                               order), or with all=1 every recorded change
//! GET /api/history/:day/trades?account=         every fill of the day

use crate::auth::AuthUser;
use crate::state::AppState;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use chrono::NaiveDate;
use serde::Deserialize;
use serde_json::json;
use sl_store::DayStore;
use std::sync::Arc;

type Shared = Arc<AppState>;

/// Enough for any desk's day; a bigger answer is cut and says so.
const MAX_ROWS: usize = 50_000;

fn err(status: StatusCode, msg: &str) -> Response {
    (status, Json(json!({ "error": msg }))).into_response()
}

fn db(s: &AppState) -> Result<Arc<DayStore>, Response> {
    s.history.get().cloned().ok_or_else(|| err(StatusCode::SERVICE_UNAVAILABLE, "The trade database is not open. Check the server log."))
}

#[derive(Deserialize)]
pub struct Filter {
    account: Option<String>,
    all: Option<String>,
}

pub async fn days(State(s): State<Shared>, _user: AuthUser) -> Response {
    let store = match db(&s) {
        Ok(d) => d,
        Err(r) => return r,
    };
    let today = store.today();
    match tokio::task::spawn_blocking(move || store.days()).await {
        Ok(Ok(days)) => Json(json!({ "today": today, "days": days })).into_response(),
        _ => err(StatusCode::INTERNAL_SERVER_ERROR, "Could not list the stored days"),
    }
}

pub async fn orders(State(s): State<Shared>, user: AuthUser, Path(day): Path<String>, Query(f): Query<Filter>) -> Response {
    let latest_only = !matches!(f.all.as_deref(), Some("1" | "true"));
    read(s, user, day, "orders", f.account, latest_only).await
}

pub async fn trades(State(s): State<Shared>, user: AuthUser, Path(day): Path<String>, Query(f): Query<Filter>) -> Response {
    read(s, user, day, "trades", f.account, false).await
}

async fn read(s: Shared, user: AuthUser, day: String, table: &'static str, account: Option<String>, latest_only: bool) -> Response {
    let Ok(day) = NaiveDate::parse_from_str(&day, "%Y-%m-%d") else { return err(StatusCode::BAD_REQUEST, "Give the day as YYYY-MM-DD") };
    let store = match db(&s) {
        Ok(d) => d,
        Err(r) => return r,
    };
    // Filters are bound as parameters, never pasted into the SQL.
    let mut wheres = Vec::new();
    let mut params = Vec::new();
    if !user.is_admin() {
        let Some(c) = user.client_id.clone() else { return Json(json!({ "day": day, "rows": [], "truncated": false })).into_response() };
        wheres.push("client_id = ?");
        params.push(c);
    }
    if let Some(a) = account.filter(|a| !a.is_empty()) {
        wheres.push("account_id = ?");
        params.push(a);
    }
    let result = tokio::task::spawn_blocking(move || -> sl_store::Result<Vec<serde_json::Value>> {
        let Some(src) = store.source(day, table)? else { return Ok(Vec::new()) };
        let filter = if wheres.is_empty() { String::new() } else { format!("WHERE {}", wheres.join(" AND ")) };
        let sql = match (table, latest_only) {
            ("orders", true) => format!(
                "SELECT * EXCLUDE (fp) FROM {src} {filter} QUALIFY row_number() OVER (PARTITION BY account_id, broker_order_id ORDER BY recorded_at DESC) = 1 ORDER BY order_ts LIMIT {}",
                MAX_ROWS + 1
            ),
            ("orders", false) => format!("SELECT * EXCLUDE (fp) FROM {src} {filter} ORDER BY recorded_at, order_ts LIMIT {}", MAX_ROWS + 1),
            _ => format!("SELECT * FROM {src} {filter} ORDER BY fill_ts LIMIT {}", MAX_ROWS + 1),
        };
        store.query_params(&sql, &params)
    })
    .await;
    match result {
        Ok(Ok(mut rows)) => {
            let truncated = rows.len() > MAX_ROWS;
            rows.truncate(MAX_ROWS);
            Json(json!({ "day": day, "times": "UTC", "rows": rows, "truncated": truncated })).into_response()
        }
        Ok(Err(e)) => {
            tracing::error!(error = %e, table, "history read failed");
            err(StatusCode::INTERNAL_SERVER_ERROR, "Could not read the stored books")
        }
        Err(_) => err(StatusCode::INTERNAL_SERVER_ERROR, "Could not read the stored books"),
    }
}
