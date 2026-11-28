//! Notion: the one part of the app that talks to the internet (PLAN.md §9).
//!
//! Rust only does the plumbing: it keeps the integration secret in Windows
//! Credential Manager and forwards a few allowed requests to api.notion.com.
//! What to ask Notion and how to read the answers is in src/lib/notion.ts,
//! where it can be unit-tested. The secret never reaches the webview.

use serde_json::Value;

const API: &str = "https://api.notion.com";
const VERSION: &str = "2025-09-03";
/// Credential Manager entry: "ch.focus.app" / "notion".
const SERVICE: &str = "ch.focus.app";
const ACCOUNT: &str = "notion";

fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(SERVICE, ACCOUNT).map_err(|e| e.to_string())
}

/// The saved secret, if any.
pub fn secret() -> Option<String> {
    entry().ok()?.get_password().ok()
}

pub fn save_secret(secret: &str) -> Result<(), String> {
    entry()?.set_password(secret).map_err(|e| e.to_string())
}

pub fn delete_secret() -> Result<(), String> {
    match entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Notion ids: 32 hex digits, with or without the dashes of a UUID.
fn is_id(s: &str) -> bool {
    let hex = s.chars().filter(|c| *c != '-').count();
    (32..=36).contains(&s.len()) && hex == 32 && s.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

/// The only requests the app may make: who am I, list data sources, read a
/// data source's properties, query its pages, and update a page (mark done).
pub fn allowed(method: &str, path: &str) -> bool {
    let parts: Vec<&str> = path.split('/').collect(); // "/v1/x/y" → ["", "v1", "x", "y"]
    match (method, parts.as_slice()) {
        ("GET", ["", "v1", "users", "me"]) => true,
        ("POST", ["", "v1", "search"]) => true,
        ("GET", ["", "v1", "data_sources", id]) => is_id(id),
        ("POST", ["", "v1", "data_sources", id, "query"]) => is_id(id),
        ("PATCH", ["", "v1", "pages", id]) => is_id(id),
        _ => false,
    }
}

/// Send one request with `secret`. Notion's error message is passed on as the error.
pub async fn request(secret: &str, method: &str, path: &str, body: Option<Value>) -> Result<Value, String> {
    if !allowed(method, path) {
        return Err(format!("request not allowed: {method} {path}"));
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    let method = reqwest::Method::from_bytes(method.as_bytes()).map_err(|e| e.to_string())?;
    let mut req = client
        .request(method, format!("{API}{path}"))
        .bearer_auth(secret)
        .header("Notion-Version", VERSION);
    if let Some(body) = body {
        req = req.json(&body);
    }
    let res = req.send().await.map_err(|e| format!("Notion unreachable: {e}"))?;
    let status = res.status();
    let json: Value = res.json().await.unwrap_or(Value::Null);
    if status.is_success() {
        Ok(json)
    } else {
        let msg = json.get("message").and_then(|m| m.as_str()).unwrap_or("unknown error");
        Err(format!("Notion error {}: {msg}", status.as_u16()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "1c2b3a4d5e6f40718293a4b5c6d7e8f9";
    const UUID: &str = "1c2b3a4d-5e6f-4071-8293-a4b5c6d7e8f9";

    #[test]
    fn allows_only_the_needed_requests() {
        assert!(allowed("GET", "/v1/users/me"));
        assert!(allowed("POST", "/v1/search"));
        assert!(allowed("GET", &format!("/v1/data_sources/{UUID}")));
        assert!(allowed("POST", &format!("/v1/data_sources/{ID}/query")));
        assert!(allowed("PATCH", &format!("/v1/pages/{UUID}")));

        assert!(!allowed("DELETE", &format!("/v1/blocks/{ID}")));
        assert!(!allowed("PATCH", &format!("/v1/blocks/{ID}")));
        assert!(!allowed("GET", "/v1/users"));
        assert!(!allowed("POST", "/v1/pages"));
        assert!(!allowed("PATCH", "/v1/pages/../users/me"));
        assert!(!allowed("PATCH", &format!("/v1/pages/{ID}/x")));
        assert!(!allowed("GET", "/v1/data_sources/not-an-id-at-all-not-an-id-at-al"));
        assert!(!allowed("PATCH", &format!("/v1/pages/{ID}?x=1")));
    }
}
