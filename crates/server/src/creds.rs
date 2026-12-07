//! Admin-only: read and replace one broker account's stored keys. The administrator asked to see and
//! change every value, so the stored fields are returned to an authenticated admin. They are never
//! logged and never sent to anyone but the signed-in administrator.

use crate::accounts::{build_live, check_extra, clean, present};
use crate::auth::AuthUser;
use crate::monitor::{self, Control};
use crate::state::{AppState, HealthStatus};
use axum::extract::rejection::JsonRejection;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::json;
use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::Arc;

type Shared = Arc<AppState>;

fn err(status: StatusCode, msg: &str) -> Response {
    (status, Json(json!({ "error": msg }))).into_response()
}

pub async fn get(State(s): State<Shared>, user: AuthUser, Path(id): Path<String>) -> Response {
    if !user.is_admin() {
        return err(StatusCode::FORBIDDEN, "Only the administrator can manage accounts");
    }
    let store = s.store.lock().await;
    match store.data.accounts.iter().find(|a| a.info.account_id == id) {
        Some(a) => Json(json!({
            "broker": a.info.broker,
            "api_key": a.api_key,
            "api_secret": a.api_secret,
            "access_token": a.access_token,
            "extra": a.extra,
        }))
        .into_response(),
        None => err(StatusCode::NOT_FOUND, "Account not found"),
    }
}

#[derive(Deserialize)]
pub struct CredEdit {
    api_key: Option<String>,
    api_secret: Option<String>,
    extra: Option<HashMap<String, String>>,
}

/// Replace some or all of an account's keys. Fields left blank keep their stored value, so changing one
/// value does not mean re-typing the rest. The account signs in again with the new values straight away.
pub async fn put(State(s): State<Shared>, user: AuthUser, Path(id): Path<String>, body: Result<Json<CredEdit>, JsonRejection>) -> Response {
    if !user.is_admin() {
        return err(StatusCode::FORBIDDEN, "Only the administrator can manage accounts");
    }
    let Ok(Json(req)) = body else { return err(StatusCode::BAD_REQUEST, "The form was incomplete") };
    let mut store = s.store.lock().await;
    let Some(pos) = store.data.accounts.iter().position(|a| a.info.account_id == id) else { return err(StatusCode::NOT_FOUND, "Account not found") };
    let mut next = store.data.clone();
    let acct = &mut next.accounts[pos];

    if present(&req.api_key) {
        match clean(&req.api_key, 64) {
            Some(k) => acct.api_key = k,
            None => return err(StatusCode::BAD_REQUEST, "The API key has spaces or is too long."),
        }
    }
    if present(&req.api_secret) {
        match clean(&req.api_secret, 128) {
            Some(k) => acct.api_secret = Some(k),
            None => return err(StatusCode::BAD_REQUEST, "The API secret has spaces or is too long."),
        }
    }
    let mut merged: HashMap<String, String> = acct.extra.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
    for (k, v) in req.extra.unwrap_or_default() {
        if !v.trim().is_empty() {
            merged.insert(k, v);
        }
    }
    match check_extra(acct.info.broker, &acct.api_secret, &merged) {
        Ok(e) => acct.extra = e,
        Err(m) => return err(StatusCode::BAD_REQUEST, &m),
    }
    // A session saved under the old details belongs to that login, so new details always sign in afresh.
    // (A Zerodha token is the admin's pasted one and is kept.)
    if acct.info.broker != sl_core::Broker::Zerodha {
        acct.access_token.clear();
        acct.token_at = None;
    }
    let (broker, info, stored) = (acct.info.broker, acct.info.clone(), acct.clone());
    let _ = broker;

    if let Some(v) = store.vault.as_ref() {
        if let Err(e) = v.save(&next) {
            tracing::error!(error = %e, "could not save the account vault");
            return err(StatusCode::INTERNAL_SERVER_ERROR, "Could not save the change. Check the server's data folder.");
        }
    }
    store.data = next;

    // Sign in again with the new values: stop the old poller and start a fresh one.
    if let Some(old) = store.live.remove(&id) {
        old.ctl.stop.store(true, Ordering::Relaxed);
        old.ctl.wake.notify_one();
    }
    let live = build_live(&stored, Arc::new(Control::default()));
    monitor::spawn_account(s.clone(), info, live.adapter.clone(), store.poll, live.ctl.clone());
    store.live.insert(id.clone(), live);
    drop(store);

    let mut inner = s.inner.write().await;
    if let Some(h) = inner.health.iter_mut().find(|h| h.info.account_id == id) {
        h.status = HealthStatus::Connecting;
        h.last_error = None;
    }
    drop(inner);
    let _ = s.notify.send(());
    StatusCode::NO_CONTENT.into_response()
}
