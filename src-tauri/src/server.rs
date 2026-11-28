//! Local HTTP server for the Chrome extension.
//!
//! - Listens on 127.0.0.1 only, so other computers can't reach it.
//! - Every request needs `Authorization: Bearer <token>`; the token is random,
//!   created on first run, and you paste it into the extension's options once.
//! - Requests coming from web pages are refused (their `Origin` is http(s)://…),
//!   and no CORS headers are sent, so a website can't talk to the app.
//!
//! Endpoints:
//!   GET  /state → current phase
//!   POST /tab   ← the active tab's domain + title, and whether any tab plays audio
//!               → { block: true } if the extension should show its block page
//!   POST /block ← the choice made on the block page ("returned" / "overrode")
//!
//! Rust note: `async fn` handlers run on Tauri's built-in async runtime (tokio);
//! `.await` pauses a handler without blocking a thread.

use crate::blocker::{Outcome, Pending, TargetKind};
use crate::timer::PhaseKind;
use crate::{classify, db, focus_phase, now_ms, AppState};
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

pub const PORT: u16 = 47821;
const TOKEN_KEY: &str = "extension_token";
const MAX_TITLE_CHARS: usize = 500;
const MAX_DOMAIN_CHARS: usize = 253; // longest valid DNS name

/// What the extension reports about the browser.
#[derive(Debug, Clone, Deserialize)]
pub struct TabReport {
    /// e.g. "moodle-app2.let.ethz.ch", "local-pdf", or None for pages without one.
    pub domain: Option<String>,
    pub title: String,
    /// Any tab is playing sound (a lecture video counts as activity, not idle).
    pub audible: bool,
}

/// The latest report, kept in AppState for the tracker.
pub struct BrowserTab {
    pub report: TabReport,
    pub received_at: i64,
}

#[derive(Serialize)]
struct StateReply {
    phase: Option<PhaseKind>,
    paused: bool,
}

/// The token from the settings table; created (16 random bytes, hex) if missing.
pub fn token(conn: &Connection) -> rusqlite::Result<String> {
    if let Some(serde_json::Value::String(t)) = db::get_setting(conn, TOKEN_KEY)? {
        return Ok(t);
    }
    regenerate_token(conn)
}

pub fn regenerate_token(conn: &Connection) -> rusqlite::Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("the OS random number generator failed");
    let t: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    db::set_setting(conn, TOKEN_KEY, &serde_json::Value::String(t.clone()))?;
    Ok(t)
}

/// Is this request allowed? Pure function so it can be tested.
fn authorized(origin: Option<&str>, authorization: Option<&str>, token: &str) -> bool {
    // Browsers attach Origin to requests from web pages; only the extension may call us.
    if let Some(o) = origin {
        if !o.starts_with("chrome-extension://") {
            return false;
        }
    }
    // Not constant-time, which is fine: the server is only reachable from this PC.
    authorization == Some(format!("Bearer {token}").as_str())
}

/// Check a request's headers against the stored token, or answer 401.
fn check(app: &AppHandle, headers: &HeaderMap) -> Result<(), StatusCode> {
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    let state = app.state::<AppState>();
    let token = token(&state.db.lock().unwrap()).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    if authorized(header("origin"), header("authorization"), &token) {
        Ok(())
    } else {
        Err(StatusCode::UNAUTHORIZED)
    }
}

async fn get_state(State(app): State<AppHandle>, headers: HeaderMap) -> Result<Json<StateReply>, StatusCode> {
    check(&app, &headers)?;
    let snap = app.state::<AppState>().timer.lock().unwrap().snapshot(now_ms());
    Ok(Json(StateReply {
        phase: snap.as_ref().map(|s| s.kind),
        paused: snap.is_some_and(|s| s.paused),
    }))
}

#[derive(Serialize)]
struct TabReply {
    block: bool,
}

async fn post_tab(
    State(app): State<AppHandle>,
    headers: HeaderMap,
    Json(mut report): Json<TabReport>,
) -> Result<Json<TabReply>, StatusCode> {
    check(&app, &headers)?;
    // Keep stored values bounded, whatever the extension sends.
    report.title = report.title.chars().take(MAX_TITLE_CHARS).collect();
    report.domain = report.domain.filter(|d| !d.is_empty() && d.len() <= MAX_DOMAIN_CHARS);
    let domain = report.domain.clone();

    let state = app.state::<AppState>();
    let now = now_ms();
    let focus = focus_phase(&state, now); // locks timer, then releases it
    *state.browser.lock().unwrap() = Some(BrowserTab { report, received_at: now });

    // Should the extension block this tab? Same rules as for apps.
    let block = match (focus, domain) {
        (Some((session_id, phase_id)), Some(domain)) => {
            let allowed = classify::classify(&state.rules.lock().unwrap(), "chrome.exe", Some(&domain)).allowed_in_focus;
            let mut blocks = state.blocks.lock().unwrap();
            let block = blocks.should_block(Some(phase_id), allowed, TargetKind::Site, &domain, now);
            if block {
                blocks.site_shown(Pending { kind: TargetKind::Site, target: domain, session_id, phase_id, shown_at: now, hwnd: 0 });
            }
            block
        }
        _ => false,
    };
    Ok(Json(TabReply { block }))
}

#[derive(Deserialize)]
struct BlockChoice {
    domain: String,
    outcome: String,
}

/// The block page reports "Back to work" or "Override". Overriding is refused
/// (409) until 10 s after the block appeared.
async fn post_block(State(app): State<AppHandle>, headers: HeaderMap, Json(choice): Json<BlockChoice>) -> Result<StatusCode, (StatusCode, String)> {
    check(&app, &headers).map_err(|s| (s, String::new()))?;
    let outcome = match choice.outcome.as_str() {
        "returned" => Outcome::Returned,
        "overrode" => Outcome::Overrode,
        _ => return Err((StatusCode::BAD_REQUEST, "unknown outcome".into())),
    };
    let state = app.state::<AppState>();
    let now = now_ms();
    let pending = state
        .blocks
        .lock()
        .unwrap()
        .resolve_site(&choice.domain, outcome, now)
        .map_err(|e| (StatusCode::CONFLICT, e))?;
    db::insert_block_event(&state.db.lock().unwrap(), &pending, outcome.as_str(), now)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    Ok(StatusCode::NO_CONTENT)
}

/// Start the server. Runs until the app quits.
pub async fn run(app: AppHandle) {
    let router = Router::new()
        .route("/state", get(get_state))
        .route("/tab", post(post_tab))
        .route("/block", post(post_block))
        .with_state(app.clone());
    match tokio::net::TcpListener::bind(("127.0.0.1", PORT)).await {
        Ok(listener) => {
            if let Err(e) = axum::serve(listener, router).await {
                eprintln!("extension server stopped: {e}");
            }
        }
        // E.g. a second copy of the app, or another program, uses the port. The app
        // still works, but Chrome isn't tracked; Settings shows this error.
        Err(e) => {
            let msg = format!("Can't listen on 127.0.0.1:{PORT} ({e}). Another program may be using the port.");
            eprintln!("extension server: {msg}");
            *app.state::<AppState>().server_error.lock().unwrap() = Some(msg);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn needs_the_exact_bearer_token() {
        assert!(authorized(None, Some("Bearer abc"), "abc"));
        assert!(!authorized(None, Some("Bearer abd"), "abc"));
        assert!(!authorized(None, Some("abc"), "abc"));
        assert!(!authorized(None, None, "abc"));
    }

    #[test]
    fn web_pages_are_refused_even_with_the_token() {
        assert!(authorized(Some("chrome-extension://abcdef"), Some("Bearer abc"), "abc"));
        assert!(!authorized(Some("https://evil.example"), Some("Bearer abc"), "abc"));
        assert!(!authorized(Some("null"), Some("Bearer abc"), "abc"));
    }

    #[test]
    fn token_is_created_once_and_can_be_regenerated() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::migrate(&mut conn).unwrap();
        let first = token(&conn).unwrap();
        assert_eq!(first.len(), 32);
        assert_eq!(token(&conn).unwrap(), first, "stable across calls");
        assert_ne!(regenerate_token(&conn).unwrap(), first);
    }
}
