mod accounts;
mod api;
mod auth;
mod creds;
mod history;
mod incidents;
mod monitor;
mod recorder;
mod state;
mod vault;

use anyhow::{bail, Result};
use auth::{hash_password, random_secret, AuthState, Role, User};
use state::{AppState, ClientInfo};
use std::sync::Arc;
use std::time::Duration;
use tower_http::services::{ServeDir, ServeFile};

fn env(key: &str) -> Option<String> {
    std::env::var(key).ok().filter(|v| !v.is_empty())
}

/// The signing key for sessions, kept in the data folder so a server restart does not sign the desk out.
/// Created on first start; delete the file to end every session at once.
fn session_secret(dir: &std::path::Path) -> Result<String> {
    let path = dir.join("session.key");
    if let Ok(s) = std::fs::read_to_string(&path) {
        let s = s.trim().to_string();
        if s.len() >= 32 {
            return Ok(s);
        }
    }
    std::fs::create_dir_all(dir)?;
    let s = random_secret();
    std::fs::write(&path, &s)?;
    tracing::info!("created {} so sessions survive restarts", path.display());
    Ok(s)
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(env("RUST_LOG").unwrap_or_else(|| "info,tower_http=warn".into()))
        .init();

    let bind = env("SLG_BIND").unwrap_or_else(|| "127.0.0.1:8080".into());
    let poll = Duration::from_secs(env("SLG_POLL_SECS").and_then(|v| v.parse().ok()).unwrap_or(5).max(1));
    let web_dir = env("SLG_WEB_DIR").unwrap_or_else(|| "web/dist".into());

    // The demo mode with fake clients has been removed. Everything on screen is a real account.
    if let Some(mode) = env("SLG_MODE") {
        if mode != "live" {
            bail!("SLG_MODE={mode}: the demo mode was removed. The server only runs with real accounts, so leave SLG_MODE unset");
        }
    }

    // The server speaks plain HTTP, and sign-in passwords and broker secrets cross it, so it stays on
    // this machine unless the operator explicitly opts in (and puts TLS in front of it).
    let loopback = bind.parse::<std::net::SocketAddr>().map(|a| a.ip().is_loopback()).unwrap_or(false);
    if !loopback && env("SLG_ALLOW_REMOTE").as_deref() != Some("1") {
        bail!("SLG_BIND={bind} is not a loopback address. The server has no TLS of its own; put it behind an HTTPS proxy and set SLG_ALLOW_REMOTE=1");
    }

    let Some(admin_pw) = env("SLG_ADMIN_PASSWORD") else {
        bail!("Set SLG_ADMIN_PASSWORD, so the administrator password is the same on every start");
    };

    // Only the administrator can sign in until client logins are built. Clients and their broker
    // accounts are added from the Connections page and come back from the encrypted vault.
    let users = vec![User { username: "admin".into(), hash: hash_password(&admin_pw), role: Role::Admin, client_id: None }];

    let data_dir = std::path::PathBuf::from(env("SLG_DATA_DIR").unwrap_or_else(|| "data".into()));
    let secret = match env("SLG_JWT_SECRET") {
        Some(s) => s,
        None => session_secret(&data_dir)?,
    };
    let (vault, saved) = vault::Vault::open(&data_dir)?;
    let clients: Vec<ClientInfo> = saved.clients.clone();
    let accounts = saved.accounts.iter().map(|a| a.info.clone()).collect();

    let state = Arc::new(AppState::new(AuthState::new(users, &secret), clients, accounts));
    monitor::spawn_ticker(state.clone());

    // The trade database: every day's order book and trade book, as ZSTD-compressed Parquet under
    // <data>/db. SLG_KEEP_DAYS keeps only that many trading days; unset keeps them all. If it cannot
    // be opened the desk still runs (monitoring matters more), and the log says why.
    let keep_days = env("SLG_KEEP_DAYS").and_then(|v| v.parse::<u32>().ok()).filter(|d| *d > 0);
    let db_dir = data_dir.join("db");
    match tokio::task::spawn_blocking(move || sl_store::DayStore::open_with(db_dir, chrono::Utc::now(), keep_days)).await? {
        Ok(db) => {
            let db = Arc::new(db);
            let _ = state.history.set(db.clone());
            recorder::spawn(state.clone(), db);
            tracing::info!(keep_days = ?keep_days, "trade database open at {}", data_dir.join("db").display());
        }
        Err(e) => tracing::error!(error = %e, "could not open the trade database; order and trade books will not be stored"),
    }
    {
        let mut store = state.store.lock().await;
        store.poll = poll;
        for a in &saved.accounts {
            let live = accounts::build_live(a, Arc::new(monitor::Control::default()));
            monitor::spawn_account(state.clone(), a.info.clone(), live.adapter.clone(), poll, live.ctl.clone());
            store.live.insert(a.info.account_id.clone(), live);
        }
        store.data = saved;
        store.vault = Some(vault);
    }

    let index = format!("{web_dir}/index.html");
    // The page must be checked on every load, or a browser keeps an old desk after an update. The
    // built assets carry a hash in their names, so revalidating them costs a 304 and nothing more.
    let web = tower_http::set_header::SetResponseHeader::if_not_present(
        ServeDir::new(&web_dir).not_found_service(ServeFile::new(index)),
        axum::http::header::CACHE_CONTROL,
        axum::http::HeaderValue::from_static("no-cache"),
    );
    let app = api::router(state).fallback_service(web);

    let listener = tokio::net::TcpListener::bind(&bind).await?;
    tracing::info!("SL Guardian listening on http://{bind}");
    axum::serve(listener, app).await?;
    Ok(())
}
