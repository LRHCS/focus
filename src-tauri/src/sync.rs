//! Device sync (when signed in), the database side. The app talks to Supabase in
//! TypeScript (src/lib/social/deviceSync.ts); these functions hand it what to upload
//! and save what it downloaded.
//!
//! - Sessions: each finished session of this PC is uploaded once, with its
//!   phases, blocks, tasks and score, but without the event log (which apps and
//!   sites you used stays on the PC that recorded it). A session from another PC
//!   is saved here with `origin` set, so it is never uploaded again and saving
//!   it twice replaces it.
//! - Rules and some settings: whichever change is newer wins. Every change
//!   carries its time (`updated_at`, Unix ms); a deleted rule is sent as
//!   `deleted: true` so other PCs drop it too.

use crate::classify::{Category, RuleKind};
use crate::db;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

/// Settings that follow you between PCs: look, timer and score, Notion task
/// setup. Not the hotkey, title storage or anything secret.
pub const SYNCED_SETTINGS: &[&str] = &[
    "theme", "accent_color", "icon_style", "default_focus_min", "default_break_min",
    "day_start_hour", "score_config", "idle_minutes", "sound", "notion_config",
];

// Limits for sessions coming from the cloud (far above any real session).
const MAX_PHASES: usize = 1_000;
const MAX_BLOCKS: usize = 5_000;
const MAX_TASKS: usize = 1_000;
const MAX_TEXT: usize = 500;
const MAX_SCORE_JSON: usize = 50_000;

// ---------- sessions ----------

/// A session as stored in the cloud (`sync_sessions.data`). Ids are the ones on
/// the PC that recorded it; they only link phases, blocks and tasks together.
#[derive(Serialize, Deserialize)]
pub struct SyncedSession {
    pub started_at: i64,
    pub ended_at: i64,
    pub focus_min: i64,
    pub break_min: i64,
    pub task_label: Option<String>,
    pub phases: Vec<SyncedPhase>,
    pub blocks: Vec<SyncedBlock>,
    pub tasks: Vec<SyncedTask>,
    /// Computed by the app (src/lib/score.ts RemoteScore); stored as is.
    pub score: serde_json::Value,
    /// See migration 8 in db.rs. Missing in sessions from before it.
    #[serde(default)]
    pub shared_id: Option<String>,
    #[serde(default)]
    pub used_ms: i64,
}

#[derive(Serialize, Deserialize)]
pub struct SyncedPhase {
    pub id: i64,
    pub kind: String,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub paused_ms: i64,
    pub completed: bool,
}

#[derive(Serialize, Deserialize)]
pub struct SyncedBlock {
    pub phase_id: Option<i64>,
    pub at: i64,
    pub kind: String,
    pub target: String,
    pub outcome: String,
}

#[derive(Serialize, Deserialize)]
pub struct SyncedTask {
    pub page_id: String,
    pub title: String,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub completed: bool,
}

/// This PC's finished sessions that aren't in the cloud yet (oldest first).
pub fn sessions_to_upload(conn: &Connection, limit: i64) -> rusqlite::Result<Vec<i64>> {
    let mut stmt = conn.prepare(
        "SELECT id FROM study_sessions WHERE origin IS NULL AND uploaded = 0 AND ended_at IS NOT NULL
         ORDER BY started_at LIMIT ?1",
    )?;
    let ids = stmt.query_map([limit], |r| r.get(0))?.collect();
    ids
}

pub fn mark_uploaded(conn: &Connection, ids: &[i64]) -> rusqlite::Result<()> {
    for id in ids {
        conn.execute("UPDATE study_sessions SET uploaded = 1 WHERE id = ?1 AND origin IS NULL", [id])?;
    }
    Ok(())
}

/// Save (or replace) a session recorded on another PC. `origin` = "<device>:<id>".
pub fn import_session(conn: &mut Connection, origin: &str, s: &SyncedSession) -> Result<(), String> {
    check(s)?;
    let score = s.score.to_string();
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let run = || -> rusqlite::Result<()> {
        // Replace: remove the old copy and everything hanging off it.
        if let Some(old) = tx.query_row("SELECT id FROM study_sessions WHERE origin = ?1", [origin], |r| r.get::<_, i64>(0)).optional()? {
            for table in ["block_events", "session_tasks", "events", "phases"] {
                tx.execute(&format!("DELETE FROM {table} WHERE session_id = ?1"), [old])?;
            }
            tx.execute("DELETE FROM study_sessions WHERE id = ?1", [old])?;
        }
        let session: i64 = tx.query_row(
            "INSERT INTO study_sessions (started_at, ended_at, focus_min, break_min, task_label, origin, remote_score, shared_id, used_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9) RETURNING id",
            params![s.started_at, s.ended_at, s.focus_min, s.break_min, s.task_label, origin, score, s.shared_id, s.used_ms],
            |r| r.get(0),
        )?;
        // Phase ids there → phase ids here.
        let mut phase_ids = std::collections::HashMap::new();
        for p in &s.phases {
            let id: i64 = tx.query_row(
                "INSERT INTO phases (session_id, kind, started_at, ended_at, paused_ms, completed)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6) RETURNING id",
                params![session, p.kind, p.started_at, p.ended_at, p.paused_ms, p.completed],
                |r| r.get(0),
            )?;
            phase_ids.insert(p.id, id);
        }
        for b in &s.blocks {
            let phase = b.phase_id.and_then(|id| phase_ids.get(&id));
            tx.execute(
                "INSERT INTO block_events (session_id, phase_id, at, kind, target, outcome) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![session, phase, b.at, b.kind, b.target, b.outcome],
            )?;
        }
        for t in &s.tasks {
            // The task itself: kept if this PC knows it already (its title may be newer here).
            tx.execute(
                "INSERT OR IGNORE INTO tasks (notion_page_id, title, last_synced_at) VALUES (?1, ?2, ?3)",
                params![t.page_id, t.title, s.ended_at],
            )?;
            tx.execute(
                "INSERT INTO session_tasks (session_id, task_id, started_at, ended_at, completed)
                 SELECT ?1, id, ?3, ?4, ?5 FROM tasks WHERE notion_page_id = ?2",
                params![session, t.page_id, t.started_at, t.ended_at, t.completed],
            )?;
        }
        Ok(())
    };
    run().map_err(|e| e.to_string())?; // the CHECK constraints reject bad kinds / outcomes
    tx.commit().map_err(|e| e.to_string())
}

/// Sizes and text lengths within sane limits.
fn check(s: &SyncedSession) -> Result<(), String> {
    let long = |t: &str| t.len() > MAX_TEXT;
    let ok = s.phases.len() <= MAX_PHASES
        && s.blocks.len() <= MAX_BLOCKS
        && s.tasks.len() <= MAX_TASKS
        && s.started_at <= s.ended_at
        && !s.task_label.as_deref().is_some_and(long)
        && !s.shared_id.as_deref().is_some_and(long)
        && !s.blocks.iter().any(|b| long(&b.target))
        && !s.tasks.iter().any(|t| long(&t.title) || long(&t.page_id))
        && s.score.is_object()
        && s.score.to_string().len() <= MAX_SCORE_JSON;
    if ok { Ok(()) } else { Err("session from the cloud is too large or malformed".into()) }
}

// ---------- rules ----------

/// A rule change as stored in the cloud (`sync_rules`).
#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct SyncedRule {
    pub kind: RuleKind,
    pub pattern: String,
    pub category: Category,
    pub allowed_in_focus: bool,
    pub auto: bool,
    pub deleted: bool,
    pub updated_at: i64,
}

/// Rule changes (and deletions) made after `since`. System rules never travel.
pub fn rules_changed_since(conn: &Connection, since: i64) -> rusqlite::Result<Vec<SyncedRule>> {
    let mut out: Vec<SyncedRule> = db::list_rules(conn)?
        .into_iter()
        .filter(|r| !r.is_system)
        .filter_map(|r| {
            let at = rule_updated_at(conn, r.kind, &r.pattern).ok()?;
            (at > since).then_some(SyncedRule {
                kind: r.kind,
                pattern: r.pattern,
                category: r.category,
                allowed_in_focus: r.allowed_in_focus,
                auto: r.auto,
                deleted: false,
                updated_at: at,
            })
        })
        .collect();
    let mut stmt = conn.prepare("SELECT kind, pattern, deleted_at FROM deleted_rules WHERE deleted_at > ?1")?;
    let gone = stmt.query_map([since], |r| {
        Ok(SyncedRule {
            kind: if r.get::<_, String>(0)? == "app" { RuleKind::App } else { RuleKind::Domain },
            pattern: r.get(1)?,
            category: Category::Neutral,
            allowed_in_focus: false,
            auto: false,
            deleted: true,
            updated_at: r.get(2)?,
        })
    })?;
    for g in gone {
        out.push(g?);
    }
    Ok(out)
}

fn rule_updated_at(conn: &Connection, kind: RuleKind, pattern: &str) -> rusqlite::Result<i64> {
    conn.query_row("SELECT updated_at FROM rules WHERE kind = ?1 AND pattern = ?2", params![kind.as_str(), pattern], |r| r.get(0))
}

/// Apply rule changes from the cloud where they're newer than what this PC has.
/// System rules are left alone. Returns whether anything changed.
pub fn apply_rules(conn: &Connection, rules: &[SyncedRule]) -> rusqlite::Result<bool> {
    let mut changed = false;
    for r in rules {
        let p = r.pattern.trim().to_lowercase();
        if p.is_empty() || p.len() > 253 || p.contains(char::is_whitespace) {
            continue;
        }
        let kind = r.kind.as_str();
        let here: Option<(i64, bool)> = conn
            .query_row("SELECT updated_at, is_system FROM rules WHERE kind = ?1 AND pattern = ?2", params![kind, p], |x| Ok((x.get(0)?, x.get(1)?)))
            .optional()?;
        let gone_at: Option<i64> = conn
            .query_row("SELECT deleted_at FROM deleted_rules WHERE kind = ?1 AND pattern = ?2", params![kind, p], |x| x.get(0))
            .optional()?;
        if here.is_some_and(|(_, system)| system) {
            continue;
        }
        let newest_here = here.map(|(at, _)| at).into_iter().chain(gone_at).max();
        if newest_here.is_some_and(|at| at >= r.updated_at) {
            continue; // this PC's version is as new or newer
        }
        if r.deleted {
            conn.execute("DELETE FROM rules WHERE kind = ?1 AND pattern = ?2", params![kind, p])?;
            conn.execute(
                "INSERT OR REPLACE INTO deleted_rules (kind, pattern, deleted_at) VALUES (?1, ?2, ?3)",
                params![kind, p, r.updated_at],
            )?;
        } else {
            conn.execute(
                "INSERT INTO rules (kind, pattern, category, allowed_in_focus, auto, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
                 ON CONFLICT(kind, pattern) DO UPDATE SET category = excluded.category,
                     allowed_in_focus = excluded.allowed_in_focus, auto = excluded.auto, updated_at = excluded.updated_at",
                params![kind, p, r.category.as_str(), r.allowed_in_focus, r.auto, r.updated_at],
            )?;
            conn.execute("DELETE FROM deleted_rules WHERE kind = ?1 AND pattern = ?2", params![kind, p])?;
        }
        changed = true;
    }
    Ok(changed)
}

// ---------- settings ----------

#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct SyncedSetting {
    pub key: String,
    pub value: serde_json::Value,
    pub updated_at: i64,
}

/// Synced settings changed after `since`.
pub fn settings_changed_since(conn: &Connection, since: i64) -> rusqlite::Result<Vec<SyncedSetting>> {
    let mut stmt = conn.prepare("SELECT key, value, updated_at FROM settings WHERE updated_at > ?1")?;
    let rows = stmt.query_map([since], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)))?;
    let mut out = Vec::new();
    for row in rows {
        let (key, value, updated_at) = row?;
        if let (true, Ok(value)) = (SYNCED_SETTINGS.contains(&key.as_str()), serde_json::from_str(&value)) {
            out.push(SyncedSetting { key, value, updated_at });
        }
    }
    Ok(out)
}

/// Save one setting from the cloud if it's newer than this PC's. The caller
/// checks the key and value first (lib.rs `check_setting`). Returns whether it was saved.
pub fn apply_setting(conn: &Connection, s: &SyncedSetting) -> rusqlite::Result<bool> {
    let n = conn.execute(
        "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
         WHERE settings.updated_at < excluded.updated_at",
        params![s.key, s.value.to_string(), s.updated_at],
    )?;
    Ok(n > 0)
}

/// 32 random hex digits.
pub fn random_id() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// This PC's id for sync, made once (random, 32 hex digits).
pub fn device_id(conn: &Connection) -> Result<String, String> {
    if let Some(id) = db::get_setting(conn, "device_id").map_err(|e| e.to_string())?.and_then(|v| v.as_str().map(String::from)) {
        return Ok(id);
    }
    let id = random_id()?;
    // Not through db::set_setting: the id must not look like a change to sync.
    conn.execute("INSERT INTO settings (key, value) VALUES ('device_id', ?1)", [serde_json::json!(id).to_string()])
        .map_err(|e| e.to_string())?;
    Ok(id)
}

/// This PC's data syncs with one account: the first one that syncs here. Another
/// account signed in later gets nothing (else two people sharing a PC would
/// copy each other's rules, settings and imported sessions into their accounts).
/// Returns whether `user` is that account.
pub fn claim_account(conn: &Connection, user: &str) -> Result<bool, String> {
    if user.is_empty() || user.len() > 64 {
        return Err("bad account id".into());
    }
    let owner = db::get_setting(conn, "sync_account").map_err(|e| e.to_string())?;
    match owner.as_ref().and_then(|v| v.as_str()) {
        Some(owner) => Ok(owner == user),
        None => {
            conn.execute("INSERT INTO settings (key, value) VALUES ('sync_account', ?1)", [serde_json::json!(user).to_string()])
                .map_err(|e| e.to_string())?;
            Ok(true)
        }
    }
}

/// "Now" as SQLite sees it (for tests: change times written by db.rs).
#[cfg(test)]
fn sql_now(conn: &Connection) -> i64 {
    conn.query_row(&format!("SELECT {}", db::SQL_NOW_MS), [], |r| r.get(0)).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::classify::{Category::*, RuleKind::*};

    fn mem() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        db::migrate(&mut conn).unwrap();
        conn
    }

    fn remote(started_at: i64) -> SyncedSession {
        SyncedSession {
            started_at,
            ended_at: started_at + 3_000_000,
            focus_min: 25,
            break_min: 5,
            task_label: Some("Linear algebra".into()),
            phases: vec![
                SyncedPhase { id: 70, kind: "focus".into(), started_at, ended_at: Some(started_at + 1_500_000), paused_ms: 0, completed: true },
                SyncedPhase { id: 71, kind: "break".into(), started_at: started_at + 1_500_000, ended_at: Some(started_at + 1_800_000), paused_ms: 0, completed: true },
            ],
            blocks: vec![SyncedBlock { phase_id: Some(70), at: started_at + 60_000, kind: "site".into(), target: "youtube.com".into(), outcome: "returned".into() }],
            tasks: vec![SyncedTask { page_id: "local:abc".into(), title: "Exercise 3".into(), started_at, ended_at: Some(started_at + 1_500_000), completed: true }],
            score: serde_json::json!({ "session": { "score": 81 }, "blocks": [] }),
            shared_id: None,
            used_ms: 0,
        }
    }

    #[test]
    fn own_sessions_upload_once_and_imported_ones_never() {
        let mut conn = mem();
        let mine = db::insert_session(&conn, 1_000, 25, 5, None).unwrap();
        db::insert_session(&conn, 2_000, 25, 5, None).unwrap(); // still running
        db::end_session(&conn, mine, 5_000).unwrap();
        import_session(&mut conn, "otherpc:7", &remote(10_000)).unwrap();

        assert_eq!(sessions_to_upload(&conn, 100).unwrap(), vec![mine]);
        mark_uploaded(&conn, &[mine]).unwrap();
        assert!(sessions_to_upload(&conn, 100).unwrap().is_empty());
    }

    #[test]
    fn imported_session_shows_up_with_its_score_and_replaces_itself() {
        let mut conn = mem();
        import_session(&mut conn, "otherpc:7", &remote(10_000)).unwrap();
        import_session(&mut conn, "otherpc:7", &remote(10_000)).unwrap(); // pulled twice

        let range = db::get_range(&conn, 0, i64::MAX).unwrap();
        assert_eq!(range.sessions.len(), 1, "saving it again replaces it");
        let s = &range.sessions[0];
        assert_eq!(s.origin.as_deref(), Some("otherpc:7"));
        assert_eq!(s.remote_score.as_ref().unwrap()["session"]["score"], 81);
        assert_eq!(range.phases.len(), 2);
        assert!(range.events.is_empty(), "the event log stays on the other PC");
        let focus = range.phases.iter().find(|p| p.kind == "focus").unwrap();
        assert_eq!(range.blocks[0].phase_id, Some(focus.id), "blocks point at the phase here");
        assert_eq!(range.tasks[0].title, "Exercise 3");
        assert!(range.tasks[0].completed);
    }

    #[test]
    fn malformed_sessions_are_refused() {
        let mut conn = mem();
        let mut bad = remote(10_000);
        bad.blocks[0].outcome = "exploded".into();
        assert!(import_session(&mut conn, "otherpc:1", &bad).is_err());
        let mut long = remote(10_000);
        long.task_label = Some("x".repeat(MAX_TEXT + 1));
        assert!(import_session(&mut conn, "otherpc:2", &long).is_err());
        assert!(db::get_range(&conn, 0, i64::MAX).unwrap().sessions.is_empty(), "nothing half-saved");
    }

    fn rule(pattern: &str, category: Category, deleted: bool, updated_at: i64) -> SyncedRule {
        SyncedRule { kind: Domain, pattern: pattern.into(), category, allowed_in_focus: category != Distraction, auto: false, deleted, updated_at }
    }

    fn category_of(conn: &Connection, pattern: &str) -> Option<Category> {
        db::list_rules(conn).unwrap().into_iter().find(|r| r.pattern == pattern).map(|r| r.category)
    }

    #[test]
    fn the_newer_rule_change_wins() {
        let conn = mem();
        db::upsert_rule(&conn, Domain, "chess.com", Distraction, false, 5_000).unwrap();

        assert!(!apply_rules(&conn, &[rule("chess.com", Learning, false, 4_000)]).unwrap(), "older: ignored");
        assert_eq!(category_of(&conn, "chess.com"), Some(Distraction));
        assert!(apply_rules(&conn, &[rule("chess.com", Learning, false, 6_000)]).unwrap());
        assert_eq!(category_of(&conn, "chess.com"), Some(Learning));
        assert!(rules_changed_since(&conn, 5_999).unwrap().iter().any(|r| r.pattern == "chess.com"));
    }

    #[test]
    fn deletions_travel_both_ways() {
        let conn = mem();
        // Deleted on the other PC → deleted here.
        db::upsert_rule(&conn, Domain, "chess.com", Distraction, false, 5_000).unwrap();
        apply_rules(&conn, &[rule("chess.com", Neutral, true, 6_000)]).unwrap();
        assert_eq!(category_of(&conn, "chess.com"), None);
        // An older copy from the cloud doesn't bring it back.
        apply_rules(&conn, &[rule("chess.com", Distraction, false, 5_500)]).unwrap();
        assert_eq!(category_of(&conn, "chess.com"), None);

        // Deleted here → sent as deleted.
        let before = sql_now(&conn) - 1;
        let id = db::list_rules(&conn).unwrap().into_iter().find(|r| r.pattern == "reddit.com").unwrap().id;
        db::delete_rule(&conn, id).unwrap();
        let sent = rules_changed_since(&conn, before).unwrap();
        assert!(sent.iter().any(|r| r.pattern == "reddit.com" && r.deleted));
    }

    #[test]
    fn system_rules_never_travel() {
        let conn = mem();
        apply_rules(&conn, &[SyncedRule { kind: App, ..rule("explorer.exe", Distraction, false, i64::MAX) }]).unwrap();
        let explorer = db::list_rules(&conn).unwrap().into_iter().find(|r| r.pattern == "explorer.exe").unwrap();
        assert_eq!(explorer.category, Neutral);
        assert!(rules_changed_since(&conn, -1).unwrap().iter().all(|r| r.pattern != "explorer.exe"));
    }

    /// One key the cloud doesn't know makes it refuse the whole upload (this
    /// happened with "climb" in 1.4: no setting synced any more).
    #[test]
    fn the_cloud_accepts_every_synced_setting() {
        let schema = include_str!("../../supabase/schema.sql");
        let list = schema.split("key text not null check (key in (").nth(1).unwrap().split("))").next().unwrap();
        for key in SYNCED_SETTINGS {
            assert!(list.contains(&format!("'{key}'")), "{key} is missing in supabase/schema.sql");
        }
    }

    #[test]
    fn settings_newer_wins_and_only_synced_keys_go_out() {
        let conn = mem();
        let before = sql_now(&conn) - 1;
        db::set_setting(&conn, "accent_color", &serde_json::json!("#22d3ee")).unwrap();
        db::set_setting(&conn, "hotkey", &serde_json::json!("Ctrl+Alt+F")).unwrap();
        let out = settings_changed_since(&conn, before).unwrap();
        assert_eq!(out.iter().map(|s| s.key.as_str()).collect::<Vec<_>>(), vec!["accent_color"]);

        let old = SyncedSetting { key: "accent_color".into(), value: serde_json::json!("#fbbf24"), updated_at: 1 };
        assert!(!apply_setting(&conn, &old).unwrap());
        let new = SyncedSetting { updated_at: i64::MAX, ..old };
        assert!(apply_setting(&conn, &new).unwrap());
        assert_eq!(db::get_setting(&conn, "accent_color").unwrap(), Some(serde_json::json!("#fbbf24")));
    }

    #[test]
    fn data_here_syncs_with_one_account_only() {
        let conn = mem();
        assert!(claim_account(&conn, "ana").unwrap());
        assert!(claim_account(&conn, "ana").unwrap());
        assert!(!claim_account(&conn, "ben").unwrap(), "a second account gets nothing");
        assert!(settings_changed_since(&conn, -1).unwrap().is_empty(), "the owner itself doesn't sync");
    }

    #[test]
    fn device_id_is_made_once() {
        let conn = mem();
        let id = device_id(&conn).unwrap();
        assert_eq!(id.len(), 32);
        assert_eq!(device_id(&conn).unwrap(), id);
        assert!(settings_changed_since(&conn, -1).unwrap().is_empty(), "the id itself doesn't sync");
    }
}
