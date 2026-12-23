//! Local HTTP server for the Chrome extension.
//!
//! - Listens on 127.0.0.1 only, so other computers can't reach it.
//! - Every request needs `Authorization: Bearer <token>`; the token is random,
//!   created on first run, and you paste it into the extension's options once.
//!   It's kept in Windows Credential Manager, like the Notion secret.
//! - Requests coming from web pages are refused (their `Origin` is http(s)://…),
//!   and no CORS headers are sent, so a website can't talk to the app.
//!
//! Endpoints:
//!   GET  /state → current phase
//!   POST /tab   ← the active tab's domain + title, and whether any tab plays audio
//!               → { block: true } if the extension should show its block page
//!   POST /block ← the choice made on the block page ("returned" / "overrode")
//!   GET  /auth/callback?code=… ← the browser comes
//!               back here after "Sign in with Google/GitHub"; the code goes to
//!               the main window, which trades it for a session (PKCE, so the
//!               code is useless to anyone else). No token needed: it's a redirect.
//!
//! Rust note: `async fn` handlers run on Tauri's built-in async runtime (tokio);
//! `.await` pauses a handler without blocking a thread.

use crate::blocker::{Outcome, Pending, TargetKind};
use crate::timer::PhaseKind;
use crate::{classify, db, focus_phase, guess, now_ms, AppState};
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Json, Router,
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use std::path::Path;
use tauri::{AppHandle, Manager};

pub const PORT: u16 = 47821;
const TOKEN_KEY: &str = "extension_token"; // oldest location (settings table)
const TOKEN_FILE: &str = "extension-token.txt"; // old location; now only a fallback
/// While the port is taken (e.g. the previous app instance is still shutting
/// down after a restart), try again this often instead of giving up.
const BIND_RETRY: std::time::Duration = std::time::Duration::from_secs(2);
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

/// Where the token is kept. A trait so the tests can use memory instead of
/// the real Credential Manager.
pub trait TokenStore {
    fn get(&self) -> Option<String>;
    fn set(&self, token: &str) -> Result<(), String>;
}

/// Windows Credential Manager (same service name as the Notion secret).
pub struct CredentialManager;

impl TokenStore for CredentialManager {
    fn get(&self) -> Option<String> {
        keyring::Entry::new("ch.focus.app", "extension-token").ok()?.get_password().ok()
    }
    fn set(&self, token: &str) -> Result<(), String> {
        let entry = keyring::Entry::new("ch.focus.app", "extension-token").map_err(|e| e.to_string())?;
        entry.set_password(token).map_err(|e| e.to_string())
    }
}

/// The token, kept outside focus.db so it survives anything that happens to the
/// database and the extension stays paired across restarts. Tokens from older
/// versions (the file `extension-token.txt`, or before that the settings table)
/// move over, so an already paired extension keeps working.
pub fn load_token(dir: &Path, conn: &Connection, store: &impl TokenStore) -> Result<String, String> {
    if let Some(t) = store.get().filter(|t| is_token(t)) {
        let _ = std::fs::remove_file(dir.join(TOKEN_FILE)); // leftover from before the move
        return Ok(t);
    }
    let from_file = std::fs::read_to_string(dir.join(TOKEN_FILE)).ok().map(|t| t.trim().to_string());
    let t = match (from_file, db::get_setting(conn, TOKEN_KEY)) {
        (Some(t), _) if is_token(&t) => t,
        (_, Ok(Some(serde_json::Value::String(t)))) if is_token(&t) => t,
        _ => new_token(),
    };
    save_token(dir, store, &t)?;
    Ok(t)
}

/// A new token. Fails (keeping the old one) if Credential Manager refuses it:
/// falling back to the file here would let the old token, still in Credential
/// Manager, come back at the next start.
pub fn regenerate_token(dir: &Path, store: &impl TokenStore) -> Result<String, String> {
    let t = new_token();
    store.set(&t).map_err(|e| format!("Couldn't save the new token in Credential Manager: {e}"))?;
    let _ = std::fs::remove_file(dir.join(TOKEN_FILE));
    Ok(t)
}

/// Into Credential Manager (and the old file removed). If Credential Manager
/// refuses, into the file instead, so the extension still stays paired. Only
/// used when Credential Manager holds no token, so it can't hide a newer one.
fn save_token(dir: &Path, store: &impl TokenStore, t: &str) -> Result<(), String> {
    match store.set(t) {
        Ok(()) => {
            let _ = std::fs::remove_file(dir.join(TOKEN_FILE));
            Ok(())
        }
        Err(e) => {
            eprintln!("extension token: Credential Manager refused ({e}); using {TOKEN_FILE}");
            std::fs::write(dir.join(TOKEN_FILE), t).map_err(|e| e.to_string())
        }
    }
}

/// 16 random bytes as 32 hex characters.
fn new_token() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("the OS random number generator failed");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn is_token(t: &str) -> bool {
    t.len() == 32 && t.chars().all(|c| c.is_ascii_hexdigit())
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
    let token = app.state::<AppState>().token.lock().unwrap().clone();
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
    /// Metres the climber falls for it (None: the same slip again).
    fall: Option<i64>,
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
    let blocked = match (focus, domain) {
        (Some((session_id, phase_id)), Some(domain)) => {
            let allowed = guess::allowed_in_focus(&state.rules.lock().unwrap(), "chrome.exe", Some(&domain));
            let mut blocks = state.blocks.lock().unwrap();
            let block = blocks.should_block(Some(phase_id), allowed, TargetKind::Site, &domain, now);
            if block {
                blocks.site_shown(Pending { kind: TargetKind::Site, target: domain.clone(), session_id, phase_id, shown_at: now, hwnd: 0 });
            }
            block.then_some((domain, session_id))
        }
        _ => None,
    }; // `blocks` is unlocked here; note_fall locks it again
    let fall = blocked.as_ref().and_then(|(domain, session)| crate::note_fall(&app, TargetKind::Site, domain, *session, now));
    Ok(Json(TabReply { block: blocked.is_some(), fall }))
}

#[derive(Deserialize)]
struct BlockChoice {
    domain: String,
    outcome: String,
}

/// The block page reports "Back to work", "Override" (refused with 409 until
/// 5 s after the block appeared), or "learning" / "neutral": tag the site so
/// it's allowed from now on (nothing is logged; it wasn't a distraction).
async fn post_block(State(app): State<AppHandle>, headers: HeaderMap, Json(choice): Json<BlockChoice>) -> Result<StatusCode, (StatusCode, String)> {
    check(&app, &headers).map_err(|s| (s, String::new()))?;
    if matches!(choice.outcome.as_str(), "learning" | "neutral") {
        let state = app.state::<AppState>();
        state.blocks.lock().unwrap().take_site(&choice.domain);
        crate::tag_allowed(&state, classify::RuleKind::Domain, &choice.domain, &choice.outcome).map_err(|e| (StatusCode::BAD_REQUEST, e))?;
        crate::undo_fall(&app, TargetKind::Site, &choice.domain);
        return Ok(StatusCode::NO_CONTENT);
    }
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

/// A Supabase PKCE auth code: a UUID-like string. Anything else is ignored.
fn is_auth_code(code: &str) -> bool {
    (8..=200).contains(&code.len()) && code.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// Page the browser shows after signing in.
fn callback_page(ok: bool) -> String {
    let (title, text) = if ok {
        ("Signed in", "You're signed in to Focus. You can close this tab.")
    } else {
        ("Sign-in failed", "Focus didn't get a sign-in code. Close this tab and try again in the app.")
    };
    format!(
        "<!doctype html><meta charset=utf-8><title>{title}</title>\
         <body style=\"font:16px system-ui;background:#0b0f17;color:#e6e9ef;display:grid;place-items:center;height:100vh;margin:0\">\
         <div><h1 style=\"font-size:20px\">{title}</h1><p>{text}</p></div>"
    )
}

/// Where the browser comes back after "Sign in with Google / GitHub / Notion".
async fn auth_callback(
    State(app): State<AppHandle>,
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> axum::response::Html<String> {
    use tauri::Emitter;
    let code = q.get("code").filter(|c| is_auth_code(c));
    if let Some(code) = code {
        let _ = app.emit("oauth-code", code.clone());
        crate::show_main(&app);
    }
    axum::response::Html(callback_page(code.is_some()))
}

/// Start the server. Runs until the app quits.
pub async fn run(app: AppHandle) {
    let router = Router::new()
        .route("/state", get(get_state))
        .route("/tab", post(post_tab))
        .route("/block", post(post_block))
        .route("/auth/callback", get(auth_callback))
        .with_state(app.clone());
    loop {
        match tokio::net::TcpListener::bind(("127.0.0.1", PORT)).await {
            Ok(listener) => {
                *app.state::<AppState>().server_error.lock().unwrap() = None;
                if let Err(e) = axum::serve(listener, router.clone()).await {
                    eprintln!("extension server stopped: {e}");
                }
            }
            // E.g. the previous instance is still closing, or another program uses
            // the port. Settings shows the error; we keep retrying in the background.
            Err(e) => {
                let msg = format!("Can't listen on 127.0.0.1:{PORT} ({e}). Retrying every 2 s…");
                *app.state::<AppState>().server_error.lock().unwrap() = Some(msg);
            }
        }
        tokio::time::sleep(BIND_RETRY).await;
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
    fn only_code_like_strings_count_as_auth_codes() {
        assert!(is_auth_code("4f1c2a9e-77b0-4c8e-9d43-1b2f0c6e8a11"));
        assert!(!is_auth_code("short"));
        assert!(!is_auth_code("<script>alert(1)</script>"));
        assert!(!is_auth_code(&"a".repeat(201)));
        assert!(callback_page(true).contains("Signed in"));
    }

    /// Credential Manager stand-in; `works: false` refuses every write.
    struct Memory {
        token: std::cell::RefCell<Option<String>>,
        works: bool,
    }
    impl Memory {
        fn new(works: bool) -> Self {
            Memory { token: Default::default(), works }
        }
    }
    impl TokenStore for Memory {
        fn get(&self) -> Option<String> {
            self.token.borrow().clone()
        }
        fn set(&self, t: &str) -> Result<(), String> {
            if !self.works {
                return Err("refused".into());
            }
            *self.token.borrow_mut() = Some(t.into());
            Ok(())
        }
    }

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("focus-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn mem_db() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        db::migrate(&mut conn).unwrap();
        conn
    }

    #[test]
    fn token_is_created_once_survives_restarts_and_can_be_regenerated() {
        let dir = temp_dir("token-test");
        let store = Memory::new(true);
        let first = load_token(&dir, &mem_db(), &store).unwrap();
        assert!(is_token(&first));
        assert!(!dir.join(TOKEN_FILE).exists(), "not written to a plain file");
        // A brand-new database (e.g. reset) must not change the token.
        assert_eq!(load_token(&dir, &mem_db(), &store).unwrap(), first);
        assert_ne!(regenerate_token(&dir, &store).unwrap(), first);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn old_tokens_move_into_the_credential_manager() {
        let old = "0123456789abcdef0123456789abcdef";
        // From the file (1.2 – 1.3.0): moved, and the file is deleted.
        let dir = temp_dir("token-file");
        std::fs::write(dir.join(TOKEN_FILE), old).unwrap();
        let store = Memory::new(true);
        assert_eq!(load_token(&dir, &mem_db(), &store).unwrap(), old, "already paired extension keeps working");
        assert_eq!(store.get().as_deref(), Some(old));
        assert!(!dir.join(TOKEN_FILE).exists());
        // From the settings table (older still).
        let conn = mem_db();
        db::set_setting(&conn, TOKEN_KEY, &serde_json::json!(old)).unwrap();
        assert_eq!(load_token(&temp_dir("token-setting"), &conn, &Memory::new(true)).unwrap(), old);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn token_falls_back_to_the_file_if_credential_manager_refuses() {
        let dir = temp_dir("token-fallback");
        let store = Memory::new(false);
        let t = load_token(&dir, &mem_db(), &store).unwrap();
        assert_eq!(std::fs::read_to_string(dir.join(TOKEN_FILE)).unwrap(), t);
        assert_eq!(load_token(&dir, &mem_db(), &store).unwrap(), t, "stays paired");
        assert!(regenerate_token(&dir, &store).is_err(), "no new token it couldn't keep");
        assert_eq!(load_token(&dir, &mem_db(), &store).unwrap(), t);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
