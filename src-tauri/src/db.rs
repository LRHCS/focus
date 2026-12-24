//! SQLite storage: opening the database file and running schema migrations.
//!
//! Rust notes for readers new to it:
//! - `rusqlite::Result<T>` is shorthand for `Result<T, rusqlite::Error>`.
//! - The `?` at the end of a call means "if this returned an error, return
//!   that error from the current function right away; otherwise unwrap the value".

use rusqlite::{params, Connection};
use serde::Serialize;
use std::path::Path;

/// Each entry is one migration. Migration N (1-based) runs only if the database's
/// `user_version` is below N, so the list only ever grows: never edit an old
/// entry, append a new one instead.
const MIGRATIONS: &[&str] = &[
    // 1: initial schema (see PLAN.md §3). All timestamps are Unix milliseconds, UTC.
    r#"
    CREATE TABLE study_sessions (
        id          INTEGER PRIMARY KEY,
        started_at  INTEGER NOT NULL,
        ended_at    INTEGER,
        focus_min   INTEGER NOT NULL,
        break_min   INTEGER NOT NULL,
        task_label  TEXT
    );

    CREATE TABLE phases (
        id          INTEGER PRIMARY KEY,
        session_id  INTEGER NOT NULL REFERENCES study_sessions(id),
        kind        TEXT NOT NULL CHECK (kind IN ('focus', 'break', 'waiting')),
        started_at  INTEGER NOT NULL,
        ended_at    INTEGER,
        paused_ms   INTEGER NOT NULL DEFAULT 0,
        completed   INTEGER NOT NULL DEFAULT 0,
        self_rating INTEGER CHECK (self_rating BETWEEN 1 AND 5)
    );

    CREATE TABLE events (
        id          INTEGER PRIMARY KEY,
        session_id  INTEGER NOT NULL REFERENCES study_sessions(id),
        phase_id    INTEGER REFERENCES phases(id),
        started_at  INTEGER NOT NULL,
        ended_at    INTEGER NOT NULL,
        app         TEXT NOT NULL,
        title       TEXT,
        domain      TEXT,
        category    TEXT NOT NULL CHECK (category IN ('learning', 'neutral', 'distraction', 'idle'))
    );
    CREATE INDEX events_started_at ON events(started_at);
    CREATE INDEX events_session ON events(session_id);

    CREATE TABLE rules (
        id               INTEGER PRIMARY KEY,
        kind             TEXT NOT NULL CHECK (kind IN ('app', 'domain')),
        pattern          TEXT NOT NULL,
        category         TEXT NOT NULL CHECK (category IN ('learning', 'neutral', 'distraction')),
        allowed_in_focus INTEGER NOT NULL DEFAULT 0,
        is_system        INTEGER NOT NULL DEFAULT 0,
        created_at       INTEGER NOT NULL,
        UNIQUE (kind, pattern)
    );

    CREATE TABLE block_events (
        id          INTEGER PRIMARY KEY,
        session_id  INTEGER NOT NULL REFERENCES study_sessions(id),
        phase_id    INTEGER REFERENCES phases(id),
        at          INTEGER NOT NULL,
        kind        TEXT NOT NULL CHECK (kind IN ('app', 'site')),
        target      TEXT NOT NULL,
        outcome     TEXT NOT NULL CHECK (outcome IN ('returned', 'overrode'))
    );
    CREATE INDEX block_events_at ON block_events(at);

    CREATE TABLE settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL  -- JSON
    );
    "#,
    // 2: default rules (PLAN.md §4). Runs once, so rules you delete stay deleted.
    //    Plain domains also cover subdomains (`ethz.ch` → `moodle-app2.let.ethz.ch`).
    //    System rules keep the Windows shell, Chrome itself (sites are handled by
    //    the extension) and this app from ever being blocked.
    r#"
    INSERT OR IGNORE INTO rules (kind, pattern, category, allowed_in_focus, is_system, created_at) VALUES
    ('app', 'notion.exe', 'learning', 1, 0, 0),
    ('app', 'anki.exe', 'learning', 1, 0, 0),
    ('app', 'code.exe', 'learning', 1, 0, 0),
    ('app', 'cursor.exe', 'learning', 1, 0, 0),
    ('app', 'devenv.exe', 'learning', 1, 0, 0),
    ('app', 'pycharm64.exe', 'learning', 1, 0, 0),
    ('app', 'idea64.exe', 'learning', 1, 0, 0),
    ('app', 'clion64.exe', 'learning', 1, 0, 0),
    ('app', 'webstorm64.exe', 'learning', 1, 0, 0),
    ('app', 'datagrip64.exe', 'learning', 1, 0, 0),
    ('app', 'windowsterminal.exe', 'learning', 1, 0, 0),
    ('app', 'powershell.exe', 'learning', 1, 0, 0),
    ('app', 'pwsh.exe', 'learning', 1, 0, 0),
    ('app', 'cmd.exe', 'learning', 1, 0, 0),
    ('app', 'git-bash.exe', 'learning', 1, 0, 0),
    ('app', 'python.exe', 'learning', 1, 0, 0),
    ('app', 'node.exe', 'learning', 1, 0, 0),
    ('app', 'jupyter-lab.exe', 'learning', 1, 0, 0),
    ('app', 'claude.exe', 'learning', 1, 0, 0),
    ('domain', 'ethz.ch', 'learning', 1, 0, 0),
    ('domain', 'local-pdf', 'learning', 1, 0, 0),
    ('domain', 'localhost', 'learning', 1, 0, 0),
    ('domain', '127.0.0.1', 'learning', 1, 0, 0),
    ('domain', 'notion.so', 'learning', 1, 0, 0),
    ('domain', 'notion.site', 'learning', 1, 0, 0),
    ('domain', 'claude.ai', 'learning', 1, 0, 0),
    ('domain', 'leetcode.com', 'learning', 1, 0, 0),
    ('domain', 'ankiweb.net', 'learning', 1, 0, 0),
    ('domain', 'stackoverflow.com', 'learning', 1, 0, 0),
    ('domain', 'stackexchange.com', 'learning', 1, 0, 0),
    ('domain', 'github.com', 'learning', 1, 0, 0),
    ('domain', 'docs.python.org', 'learning', 1, 0, 0),
    ('domain', 'developer.mozilla.org', 'learning', 1, 0, 0),
    ('domain', 'readthedocs.io', 'learning', 1, 0, 0),
    ('domain', 'docs.rs', 'learning', 1, 0, 0),
    ('domain', 'react.dev', 'learning', 1, 0, 0),
    ('domain', 'nextjs.org', 'learning', 1, 0, 0),
    ('domain', 'tailwindcss.com', 'learning', 1, 0, 0),
    ('domain', 'typescriptlang.org', 'learning', 1, 0, 0),
    ('domain', 'wikipedia.org', 'learning', 1, 0, 0),
    ('app', 'steam.exe', 'distraction', 0, 0, 0),
    ('app', 'discord.exe', 'distraction', 0, 0, 0),
    ('app', 'spotify.exe', 'distraction', 0, 0, 0),
    ('domain', 'youtube.com', 'distraction', 0, 0, 0),
    ('domain', 'instagram.com', 'distraction', 0, 0, 0),
    ('domain', 'reddit.com', 'distraction', 0, 0, 0),
    ('domain', 'netflix.com', 'distraction', 0, 0, 0),
    ('domain', 'twitch.tv', 'distraction', 0, 0, 0),
    ('domain', 'x.com', 'distraction', 0, 0, 0),
    ('domain', 'tiktok.com', 'distraction', 0, 0, 0),
    ('domain', '9gag.com', 'distraction', 0, 0, 0),
    ('app', 'whatsapp.exe', 'neutral', 0, 0, 0),
    ('app', 'telegram.exe', 'neutral', 0, 0, 0),
    ('domain', 'chatgpt.com', 'neutral', 0, 0, 0),
    ('domain', 'mail.google.com', 'neutral', 0, 0, 0),
    ('domain', 'outlook.live.com', 'neutral', 0, 0, 0),
    ('app', 'explorer.exe', 'neutral', 1, 1, 0),
    ('app', 'focus.exe', 'neutral', 1, 1, 0),
    ('app', 'chrome.exe', 'neutral', 1, 1, 0),
    ('app', 'shellexperiencehost.exe', 'neutral', 1, 1, 0),
    ('app', 'startmenuexperiencehost.exe', 'neutral', 1, 1, 0),
    ('app', 'searchhost.exe', 'neutral', 1, 1, 0),
    ('app', 'lockapp.exe', 'neutral', 1, 1, 0),
    ('app', 'taskmgr.exe', 'neutral', 1, 1, 0),
    ('app', 'systemsettings.exe', 'neutral', 1, 1, 0),
    ('app', 'textinputhost.exe', 'neutral', 1, 1, 0),
    ('app', 'applicationframehost.exe', 'neutral', 1, 1, 0),
    ('domain', 'chrome', 'neutral', 1, 1, 0);
    "#,
    // 3: Notion tasks (PLAN.md §9). Tasks are cached here so past reports keep
    //    their titles. `done_pending` = marked done here, not yet saved in Notion.
    //    A session's queue (upcoming task ids, JSON array) lives on the session.
    r#"
    CREATE TABLE tasks (
        id              INTEGER PRIMARY KEY,
        notion_page_id  TEXT NOT NULL UNIQUE,
        title           TEXT NOT NULL,
        due             TEXT,
        url             TEXT,
        done_pending    INTEGER NOT NULL DEFAULT 0,
        last_synced_at  INTEGER NOT NULL
    );

    CREATE TABLE session_tasks (
        id          INTEGER PRIMARY KEY,
        session_id  INTEGER NOT NULL REFERENCES study_sessions(id),
        task_id     INTEGER NOT NULL REFERENCES tasks(id),
        started_at  INTEGER NOT NULL,
        ended_at    INTEGER,
        completed   INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX session_tasks_session ON session_tasks(session_id);

    ALTER TABLE study_sessions ADD COLUMN task_queue TEXT NOT NULL DEFAULT '[]';
    "#,
    // 4: rules the app guessed (guess.rs) until you check them.
    r#"
    ALTER TABLE rules ADD COLUMN auto INTEGER NOT NULL DEFAULT 0;
    "#,
    // 5: device sync when signed in (sync.rs).
    //    - A session from another PC has `origin` = "<device id>:<its id there>" and
    //      brings its score along (`remote_score`, JSON), since its events stay there.
    //    - `uploaded` = this PC's session is saved in the cloud.
    //    - Rules and settings remember when they last changed, so the newer
    //      change wins; a deleted rule leaves a note in `deleted_rules`.
    r#"
    ALTER TABLE study_sessions ADD COLUMN origin TEXT;
    ALTER TABLE study_sessions ADD COLUMN remote_score TEXT;
    ALTER TABLE study_sessions ADD COLUMN uploaded INTEGER NOT NULL DEFAULT 0;
    CREATE UNIQUE INDEX study_sessions_origin ON study_sessions(origin);
    ALTER TABLE rules ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE settings ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE deleted_rules (
        kind        TEXT NOT NULL,
        pattern     TEXT NOT NULL,
        deleted_at  INTEGER NOT NULL,
        PRIMARY KEY (kind, pattern)
    );
    "#,
    // 6: the expedition as a list of events (climb.rs). Fills it from the old
    //    `climb` setting: summits, saved progress, then the current mountain.
    //    The old setting stays in the table, unused.
    r#"
    CREATE TABLE climb_events (
        uid       TEXT PRIMARY KEY,
        at        INTEGER NOT NULL,
        kind      TEXT NOT NULL CHECK (kind IN ('start', 'fall', 'undo', 'old_summit', 'old_progress')),
        mountain  TEXT,
        ms        REAL,
        ref       TEXT
    );
    CREATE TEMP TABLE old AS
        SELECT value AS climb FROM settings WHERE key = 'climb' AND json_valid(value) AND json_type(value) = 'object';
    INSERT INTO climb_events (uid, at, kind, mountain)
        SELECT DISTINCT 'old_summit:' || (s.value ->> 'mountain') || ':' || (s.value ->> 'at'), s.value ->> 'at', 'old_summit', s.value ->> 'mountain'
        FROM old, json_each(old.climb, '$.summits') s;
    INSERT INTO climb_events (uid, at, kind, mountain, ms)
        SELECT lower(hex(randomblob(16))), old.climb ->> 'since', 'old_progress', p.key, p.value
        FROM old, json_each(old.climb, '$.progress') p;
    INSERT INTO climb_events (uid, at, kind, mountain)
        SELECT lower(hex(randomblob(16))), climb ->> 'since', 'start', climb ->> 'mountain' FROM old;
    DROP TABLE old;
    "#,
    // 7: climb events sync (when signed in); `uploaded` = this one is in the cloud.
    r#"
    ALTER TABLE climb_events ADD COLUMN uploaded INTEGER NOT NULL DEFAULT 0;
    "#,
    // 8: sessions shared between your PCs (live.rs). Each PC has its own copy,
    //    with the same `shared_id`. `used_ms` = how long that PC was used during
    //    it; History shows the copy with the most.
    r#"
    ALTER TABLE study_sessions ADD COLUMN shared_id TEXT;
    ALTER TABLE study_sessions ADD COLUMN used_ms INTEGER NOT NULL DEFAULT 0;
    CREATE INDEX study_sessions_shared ON study_sessions(shared_id);
    "#,
    // 9: the longer rest (timer.rs `LongRest`). 0 = never, so not in older sessions.
    r#"
    ALTER TABLE study_sessions ADD COLUMN long_rest_min INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE study_sessions ADD COLUMN long_rest_after INTEGER NOT NULL DEFAULT 0;
    "#,
];

/// "Now" in Unix ms, inside SQL (for change times of rules and settings).
pub const SQL_NOW_MS: &str = "CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)";

/// Open (or create) the database at `path` and bring its schema up to date.
pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    let mut conn = Connection::open(path)?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    // Classic rollback journal, not WAL. With WAL, new data lives in a side file
    // (focus.db-wal) until a checkpoint, which normally happens on a clean close.
    // This app is usually ended abruptly (tray Quit, dev restarts), so hours of
    // data stayed in that side file, and losing it once wiped them (Nov 28).
    // Now every commit lands in focus.db itself; the journal only exists during a write.
    conn.pragma_update(None, "journal_mode", "DELETE")?;
    conn.pragma_update(None, "synchronous", "FULL")?;
    migrate(&mut conn)?;
    Ok(conn)
}

/// Copy the whole database to `dir/focus-YYYY-MM-DD.db` (one file per day,
/// refreshed during the day) and delete all but the newest `keep` copies.
/// Uses SQLite's backup API, so the copy is consistent even while the app runs.
pub fn backup(conn: &Connection, dir: &Path, now_ms: i64, keep: usize) -> Result<std::path::PathBuf, Box<dyn std::error::Error>> {
    std::fs::create_dir_all(dir)?;
    let target = dir.join(format!("focus-{}.db", utc_date(now_ms)));
    let mut copy = Connection::open(&target)?;
    rusqlite::backup::Backup::new(conn, &mut copy)?.run_to_completion(256, std::time::Duration::ZERO, None)?;
    drop(copy);

    // Names sort by date, so the newest are last.
    let mut copies: Vec<_> = std::fs::read_dir(dir)?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with("focus-") && n.ends_with(".db")))
        .collect();
    copies.sort();
    for old in copies.iter().take(copies.len().saturating_sub(keep)) {
        std::fs::remove_file(old)?;
    }
    Ok(target)
}

/// "YYYY-MM-DD" (UTC) for a Unix-ms timestamp, without a date library.
/// Algorithm: days since 1970 → civil date (Howard Hinnant's `civil_from_days`).
pub fn utc_date(ms: i64) -> String {
    let z = ms.div_euclid(86_400_000) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}")
}

/// Run every migration newer than the database's current `user_version`.
/// Each migration runs in its own transaction, so a failure leaves the DB unchanged.
pub fn migrate(conn: &mut Connection) -> rusqlite::Result<()> {
    let current: usize = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(current) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", i + 1)?;
        tx.commit()?;
    }
    Ok(())
}

// ---------- study sessions & phases ----------

pub fn insert_session(
    conn: &Connection,
    started_at: i64,
    focus_min: i64,
    break_min: i64,
    task_label: Option<&str>,
) -> rusqlite::Result<i64> {
    conn.execute(
        "INSERT INTO study_sessions (started_at, focus_min, break_min, task_label, shared_id)
         VALUES (?1, ?2, ?3, ?4, lower(hex(randomblob(16))))",
        params![started_at, focus_min, break_min, task_label],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn set_long_rest(conn: &Connection, id: i64, long: crate::timer::LongRest) -> rusqlite::Result<()> {
    conn.execute("UPDATE study_sessions SET long_rest_min = ?2, long_rest_after = ?3 WHERE id = ?1", params![id, long.min, long.after])?;
    Ok(())
}

pub fn set_session_label(conn: &Connection, id: i64, label: &str) -> rusqlite::Result<()> {
    conn.execute("UPDATE study_sessions SET task_label = ?2 WHERE id = ?1", params![id, label])?;
    Ok(())
}

pub fn end_session(conn: &Connection, id: i64, ended_at: i64) -> rusqlite::Result<()> {
    conn.execute(
        &format!("UPDATE study_sessions SET ended_at = ?2, used_ms = {USED_MS} WHERE id = ?1"),
        params![id, ended_at],
    )?;
    Ok(())
}

/// How long this PC was used during a session (everything but idle), inside SQL.
const USED_MS: &str = "(SELECT COALESCE(SUM(e.ended_at - e.started_at), 0) FROM events e
                        WHERE e.session_id = study_sessions.id AND e.category != 'idle')";

pub fn insert_phase(conn: &Connection, session_id: i64, kind: &str, started_at: i64) -> rusqlite::Result<i64> {
    conn.execute(
        "INSERT INTO phases (session_id, kind, started_at) VALUES (?1, ?2, ?3)",
        params![session_id, kind, started_at],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn close_phase(conn: &Connection, id: i64, ended_at: i64, paused_ms: i64, completed: bool) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE phases SET ended_at = ?2, paused_ms = ?3, completed = ?4 WHERE id = ?1",
        params![id, ended_at, paused_ms, completed],
    )?;
    Ok(())
}

/// After a crash, sessions and phases can be left without `ended_at`. Close them at
/// the last moment we have evidence for: the latest tracked event in that phase
/// (from milestone 3 on), otherwise the phase's own start, so no time is invented.
pub fn close_dangling(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(&format!(
        "UPDATE phases SET ended_at = COALESCE(
             (SELECT MAX(e.ended_at) FROM events e WHERE e.phase_id = phases.id), started_at)
         WHERE ended_at IS NULL;
         UPDATE study_sessions SET ended_at = COALESCE(
             (SELECT MAX(p.ended_at) FROM phases p WHERE p.session_id = study_sessions.id), started_at),
             used_ms = {USED_MS}
         WHERE ended_at IS NULL;
         UPDATE session_tasks SET ended_at = MAX(started_at,
             (SELECT s.ended_at FROM study_sessions s WHERE s.id = session_tasks.session_id))
         WHERE ended_at IS NULL;"
    ))
}

// ---------- events (activity tracking) ----------

pub fn insert_event(
    conn: &Connection,
    session_id: i64,
    phase_id: i64,
    started_at: i64,
    ended_at: i64,
    s: &crate::tracker::Sample,
) -> rusqlite::Result<i64> {
    conn.execute(
        "INSERT INTO events (session_id, phase_id, started_at, ended_at, app, title, domain, category)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![session_id, phase_id, started_at, ended_at, s.app, s.title, s.domain, s.category],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn set_event_end(conn: &Connection, id: i64, ended_at: i64) -> rusqlite::Result<()> {
    conn.execute("UPDATE events SET ended_at = ?2 WHERE id = ?1", params![id, ended_at])?;
    Ok(())
}

#[derive(Serialize)]
pub struct EventRow {
    pub id: i64,
    pub session_id: i64,
    pub phase_id: Option<i64>,
    pub started_at: i64,
    pub ended_at: i64,
    pub app: String,
    pub title: Option<String>,
    pub domain: Option<String>,
    pub category: String,
}

#[cfg(test)]
pub fn events_for_session(conn: &Connection, session_id: i64) -> rusqlite::Result<Vec<EventRow>> {
    load_events(conn, &[session_id])
}

fn load_events(conn: &Connection, session_ids: &[i64]) -> rusqlite::Result<Vec<EventRow>> {
    let sql = format!(
        "SELECT id, session_id, phase_id, started_at, ended_at, app, title, domain, category
         FROM events WHERE session_id IN ({}) ORDER BY started_at, id",
        id_list(session_ids)
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], |r| {
        Ok(EventRow {
            id: r.get(0)?,
            session_id: r.get(1)?,
            phase_id: r.get(2)?,
            started_at: r.get(3)?,
            ended_at: r.get(4)?,
            app: r.get(5)?,
            title: r.get(6)?,
            domain: r.get(7)?,
            category: r.get(8)?,
        })
    })?;
    rows.collect()
}

/// "1,2,3" for an SQL `IN (…)`. Only integers, so nothing can be injected.
fn id_list(ids: &[i64]) -> String {
    if ids.is_empty() {
        return "NULL".into(); // `IN (NULL)` matches nothing
    }
    ids.iter().map(i64::to_string).collect::<Vec<_>>().join(",")
}

// ---------- block events ----------

pub fn insert_block_event(conn: &Connection, p: &crate::blocker::Pending, outcome: &str, at: i64) -> rusqlite::Result<()> {
    if p.session_id == crate::blocker::FROM_OTHER_PC {
        return Ok(()); // blocked for another PC's focus block: no session here to log it in
    }
    conn.execute(
        "INSERT INTO block_events (session_id, phase_id, at, kind, target, outcome) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![p.session_id, p.phase_id, at, p.kind.as_str(), p.target, outcome],
    )?;
    Ok(())
}

#[derive(Serialize)]
pub struct BlockRow {
    pub session_id: i64,
    pub phase_id: Option<i64>,
    pub at: i64,
    pub kind: String,
    pub target: String,
    pub outcome: String,
}

fn load_blocks(conn: &Connection, session_ids: &[i64]) -> rusqlite::Result<Vec<BlockRow>> {
    let sql = format!(
        "SELECT session_id, phase_id, at, kind, target, outcome FROM block_events
         WHERE session_id IN ({}) ORDER BY at",
        id_list(session_ids)
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], |r| {
        Ok(BlockRow {
            session_id: r.get(0)?,
            phase_id: r.get(1)?,
            at: r.get(2)?,
            kind: r.get(3)?,
            target: r.get(4)?,
            outcome: r.get(5)?,
        })
    })?;
    rows.collect()
}

// ---------- rules ----------

use crate::classify::{self, Category, Rule, RuleKind};

pub fn list_rules(conn: &Connection) -> rusqlite::Result<Vec<Rule>> {
    let mut stmt = conn.prepare(
        "SELECT id, kind, pattern, category, allowed_in_focus, is_system, auto FROM rules ORDER BY kind, pattern",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(Rule {
            id: r.get(0)?,
            kind: if r.get::<_, String>(1)? == "app" { RuleKind::App } else { RuleKind::Domain },
            pattern: r.get(2)?,
            category: match r.get::<_, String>(3)?.as_str() {
                "learning" => Category::Learning,
                "distraction" => Category::Distraction,
                _ => Category::Neutral,
            },
            allowed_in_focus: r.get(4)?,
            is_system: r.get(5)?,
            auto: r.get(6)?,
        })
    })?;
    rows.collect()
}

/// Add a rule, or update the existing one with the same kind + pattern.
/// Either way it's now yours (no longer a guess).
pub fn upsert_rule(
    conn: &Connection,
    kind: RuleKind,
    pattern: &str,
    category: Category,
    allowed_in_focus: bool,
    now: i64,
) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO rules (kind, pattern, category, allowed_in_focus, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
         ON CONFLICT(kind, pattern) DO UPDATE SET category = excluded.category,
                                                  allowed_in_focus = excluded.allowed_in_focus,
                                                  auto = 0, updated_at = excluded.updated_at",
        params![kind.as_str(), pattern, category.as_str(), allowed_in_focus, now],
    )?;
    conn.execute("DELETE FROM deleted_rules WHERE kind = ?1 AND pattern = ?2", params![kind.as_str(), pattern])?;
    Ok(())
}

/// At most this many guesses wait to be checked; beyond that, unknown targets
/// just stay unclassified (wildcard guesses like `*google*` add one rule per name).
pub const MAX_AUTO_RULES: i64 = 200;

/// Save a guess (guess.rs) as a rule marked `auto`. Never replaces a rule.
/// Learning and Neutral are allowed during focus; Distractions are blocked.
pub fn insert_auto_rule(conn: &Connection, kind: RuleKind, pattern: &str, category: Category, now: i64) -> rusqlite::Result<bool> {
    let waiting: i64 = conn.query_row("SELECT COUNT(*) FROM rules WHERE auto = 1", [], |r| r.get(0))?;
    if waiting >= MAX_AUTO_RULES {
        return Ok(false);
    }
    let n = conn.execute(
        "INSERT OR IGNORE INTO rules (kind, pattern, category, allowed_in_focus, auto, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 1, ?5, ?5)",
        params![kind.as_str(), pattern, category.as_str(), category != Category::Distraction, now],
    )?;
    Ok(n > 0)
}

/// "Looks right": the guesses become ordinary rules.
pub fn confirm_auto_rules(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute(&format!("UPDATE rules SET auto = 0, updated_at = {SQL_NOW_MS} WHERE auto = 1"), [])?;
    Ok(())
}

pub fn update_rule(
    conn: &Connection,
    id: i64,
    pattern: &str,
    category: Category,
    allowed_in_focus: bool,
) -> rusqlite::Result<()> {
    // Renaming a rule = the old pattern is gone (so other PCs drop it too).
    note_deleted_rule(conn, id, Some(pattern))?;
    conn.execute(
        &format!("UPDATE rules SET pattern = ?2, category = ?3, allowed_in_focus = ?4, auto = 0, updated_at = {SQL_NOW_MS} WHERE id = ?1"),
        params![id, pattern, category.as_str(), allowed_in_focus],
    )?;
    Ok(())
}

pub fn delete_rule(conn: &Connection, id: i64) -> rusqlite::Result<()> {
    note_deleted_rule(conn, id, None)?;
    conn.execute("DELETE FROM rules WHERE id = ?1", [id])?;
    Ok(())
}

/// Remember that rule `id`'s pattern is gone (unless it is being kept as `new_pattern`).
fn note_deleted_rule(conn: &Connection, id: i64, new_pattern: Option<&str>) -> rusqlite::Result<()> {
    conn.execute(
        &format!(
            "INSERT OR REPLACE INTO deleted_rules (kind, pattern, deleted_at)
             SELECT kind, pattern, {SQL_NOW_MS} FROM rules WHERE id = ?1 AND pattern IS NOT ?2"
        ),
        params![id, new_pattern],
    )?;
    Ok(())
}

/// Re-run the rules over every recorded event, so a rule change also fixes the
/// past. Works per distinct (app, domain) pair, which is a small number.
pub fn reclassify_events(conn: &mut Connection, rules: &[Rule]) -> rusqlite::Result<()> {
    let tx = conn.transaction()?;
    let pairs: Vec<(String, Option<String>)> = {
        let mut stmt = tx.prepare("SELECT DISTINCT app, domain FROM events WHERE category != 'idle'")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        rows.collect::<rusqlite::Result<_>>()?
    };
    for (app, domain) in pairs {
        let v = classify::classify(rules, &app, domain.as_deref());
        tx.execute(
            "UPDATE events SET category = ?1 WHERE category != 'idle' AND app = ?2 AND domain IS ?3",
            params![v.category.as_str(), app, domain],
        )?;
    }
    tx.commit()
}

#[derive(Serialize)]
pub struct Unclassified {
    pub kind: RuleKind,
    pub pattern: String,
    pub ms: i64,
}

/// Apps / sites seen in events that no rule matches, most time first.
/// `session_id` limits it to one session (for the report).
pub fn unclassified(
    conn: &Connection,
    rules: &[Rule],
    session_id: Option<i64>,
) -> rusqlite::Result<Vec<Unclassified>> {
    let mut stmt = conn.prepare(
        "SELECT app, domain, SUM(ended_at - started_at) FROM events
         WHERE category != 'idle' AND (?1 IS NULL OR session_id = ?1)
         GROUP BY app, domain",
    )?;
    let rows = stmt.query_map([session_id], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, i64>(2)?))
    })?;
    let mut out: Vec<Unclassified> = Vec::new();
    for row in rows {
        let (app, domain, ms) = row?;
        if classify::classify(rules, &app, domain.as_deref()).rule_id.is_some() {
            continue;
        }
        let (kind, pattern) = match domain {
            Some(d) => (RuleKind::Domain, d),
            None => (RuleKind::App, app.to_lowercase()),
        };
        // The same target can appear in several rows (e.g. different case); add them up.
        match out.iter_mut().find(|u| u.kind == kind && u.pattern == pattern) {
            Some(u) => u.ms += ms,
            None => out.push(Unclassified { kind, pattern, ms }),
        }
    }
    out.sort_by(|a, b| b.ms.cmp(&a.ms));
    Ok(out)
}

// ---------- settings (key → JSON value) ----------

pub fn get_setting(conn: &Connection, key: &str) -> rusqlite::Result<Option<serde_json::Value>> {
    let mut stmt = conn.prepare("SELECT value FROM settings WHERE key = ?1")?;
    let mut rows = stmt.query([key])?;
    match rows.next()? {
        // A value that isn't valid JSON is treated as "not set".
        Some(row) => Ok(serde_json::from_str(&row.get::<_, String>(0)?).ok()),
        None => Ok(None),
    }
}

pub fn set_setting(conn: &Connection, key: &str, value: &serde_json::Value) -> rusqlite::Result<()> {
    conn.execute(
        &format!(
            "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, {SQL_NOW_MS})
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
        ),
        params![key, value.to_string()],
    )?;
    Ok(())
}

#[derive(Serialize)]
pub struct SessionRow {
    pub id: i64,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub focus_min: i64,
    pub break_min: i64,
    pub task_label: Option<String>,
    /// Set when the session was recorded on another PC (see migration 5).
    pub origin: Option<String>,
    /// That session's score, computed there (src/lib/score.ts RemoteScore).
    pub remote_score: Option<serde_json::Value>,
    /// The same on every PC that was in the session, and how long this one was used (migration 8).
    pub shared_id: Option<String>,
    pub used_ms: i64,
}

#[derive(Serialize)]
pub struct PhaseRow {
    pub id: i64,
    pub session_id: i64,
    pub kind: String,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub paused_ms: i64,
    pub completed: bool,
}

#[derive(Serialize)]
pub struct SessionDetail {
    pub session: SessionRow,
    pub phases: Vec<PhaseRow>,
    pub events: Vec<EventRow>,
    pub blocks: Vec<BlockRow>,
    pub tasks: Vec<SessionTaskRow>,
}

/// Everything about several sessions; the dashboard computes from this.
#[derive(Serialize)]
pub struct RangeData {
    pub sessions: Vec<SessionRow>,
    pub phases: Vec<PhaseRow>,
    pub events: Vec<EventRow>,
    pub blocks: Vec<BlockRow>,
    pub tasks: Vec<SessionTaskRow>,
}

fn load_sessions(conn: &Connection, where_sql: &str, params: impl rusqlite::Params) -> rusqlite::Result<Vec<SessionRow>> {
    let sql = format!(
        "SELECT id, started_at, ended_at, focus_min, break_min, task_label, origin, remote_score, shared_id, used_ms
         FROM study_sessions
         WHERE {where_sql} ORDER BY started_at"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params, |r| {
        Ok(SessionRow {
            id: r.get(0)?,
            started_at: r.get(1)?,
            ended_at: r.get(2)?,
            focus_min: r.get(3)?,
            break_min: r.get(4)?,
            task_label: r.get(5)?,
            origin: r.get(6)?,
            remote_score: r.get::<_, Option<String>>(7)?.and_then(|s| serde_json::from_str(&s).ok()),
            shared_id: r.get(8)?,
            used_ms: r.get(9)?,
        })
    })?;
    rows.collect()
}

fn load_phases(conn: &Connection, session_ids: &[i64]) -> rusqlite::Result<Vec<PhaseRow>> {
    let sql = format!(
        "SELECT id, session_id, kind, started_at, ended_at, paused_ms, completed
         FROM phases WHERE session_id IN ({}) ORDER BY started_at, id",
        id_list(session_ids)
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], |r| {
        Ok(PhaseRow {
            id: r.get(0)?,
            session_id: r.get(1)?,
            kind: r.get(2)?,
            started_at: r.get(3)?,
            ended_at: r.get(4)?,
            paused_ms: r.get(5)?,
            completed: r.get(6)?,
        })
    })?;
    rows.collect()
}

/// One session with all its phases, events and blocks, for the Session Report.
/// The numbers are computed in TypeScript (src/lib/score.ts, aggregate.ts).
pub fn get_session(conn: &Connection, id: i64) -> rusqlite::Result<SessionDetail> {
    let session = load_sessions(conn, "id = ?1", [id])?
        .into_iter()
        .next()
        .ok_or(rusqlite::Error::QueryReturnedNoRows)?;
    Ok(SessionDetail {
        session,
        phases: load_phases(conn, &[id])?,
        events: load_events(conn, &[id])?,
        blocks: load_blocks(conn, &[id])?,
        tasks: load_session_tasks(conn, &[id])?,
    })
}

/// All finished sessions that *started* in [from, to) (Unix ms), with their
/// phases, events and blocks. A session belongs to the day it started on.
/// One that ran on several PCs is there once: the copy of the PC you used most.
pub fn get_range(conn: &Connection, from: i64, to: i64) -> rusqlite::Result<RangeData> {
    let sessions = load_sessions(
        conn,
        "started_at >= ?1 AND started_at < ?2 AND ended_at IS NOT NULL
         AND (shared_id IS NULL OR id = (
             SELECT s.id FROM study_sessions s WHERE s.shared_id = study_sessions.shared_id AND s.ended_at IS NOT NULL
             ORDER BY s.used_ms DESC, s.origin IS NULL DESC, s.id LIMIT 1))",
        [from, to],
    )?;
    let ids: Vec<i64> = sessions.iter().map(|s| s.id).collect();
    Ok(RangeData {
        phases: load_phases(conn, &ids)?,
        events: load_events(conn, &ids)?,
        blocks: load_blocks(conn, &ids)?,
        tasks: load_session_tasks(conn, &ids)?,
        sessions,
    })
}

// ---------- Notion tasks ----------

/// A task as the UI sends it (read from Notion).
#[derive(serde::Deserialize, Serialize, Clone)]
pub struct TaskInput {
    pub page_id: String,
    pub title: String,
    pub due: Option<String>,
    pub url: Option<String>,
}

#[derive(Serialize)]
pub struct TaskRow {
    pub id: i64,
    pub page_id: String,
    pub title: String,
    pub due: Option<String>,
    pub url: Option<String>,
    pub done_pending: bool,
}

/// One stretch of a session spent on one task.
#[derive(Serialize)]
pub struct SessionTaskRow {
    pub id: i64,
    pub session_id: i64,
    pub task_id: i64,
    pub page_id: String,
    pub title: String,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub completed: bool,
}

/// Insert or refresh a cached task; returns its local id.
pub fn upsert_task(conn: &Connection, t: &TaskInput, now: i64) -> rusqlite::Result<i64> {
    conn.query_row(
        "INSERT INTO tasks (notion_page_id, title, due, url, last_synced_at) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(notion_page_id) DO UPDATE SET title = excluded.title, due = excluded.due,
             url = excluded.url, last_synced_at = excluded.last_synced_at
         RETURNING id",
        params![t.page_id, t.title, t.due, t.url, now],
        |r| r.get(0),
    )
}

const TASK_COLS: &str = "id, notion_page_id, title, due, url, done_pending";
fn task_row(r: &rusqlite::Row) -> rusqlite::Result<TaskRow> {
    Ok(TaskRow { id: r.get(0)?, page_id: r.get(1)?, title: r.get(2)?, due: r.get(3)?, url: r.get(4)?, done_pending: r.get(5)? })
}

pub fn get_task(conn: &Connection, id: i64) -> rusqlite::Result<TaskRow> {
    conn.query_row(&format!("SELECT {TASK_COLS} FROM tasks WHERE id = ?1"), [id], task_row)
}

/// Tasks marked done here that Notion doesn't know about yet. Tasks you typed
/// into Focus (`local:…` ids) exist only here, so they're never pending.
pub fn pending_tasks(conn: &Connection) -> rusqlite::Result<Vec<TaskRow>> {
    let mut stmt = conn.prepare(&format!("SELECT {TASK_COLS} FROM tasks WHERE done_pending = 1 AND notion_page_id NOT LIKE 'local:%'"))?;
    let rows = stmt.query_map([], task_row)?;
    rows.collect()
}

pub fn set_done_pending(conn: &Connection, task_id: i64, pending: bool) -> rusqlite::Result<()> {
    conn.execute("UPDATE tasks SET done_pending = ?2 WHERE id = ?1", params![task_id, pending])?;
    Ok(())
}

/// End the task currently being worked on in `session_id` (if any).
/// Returns its task id.
pub fn end_session_task(conn: &Connection, session_id: i64, now: i64, completed: bool) -> rusqlite::Result<Option<i64>> {
    let active: Option<(i64, i64)> = conn
        .query_row(
            "SELECT id, task_id FROM session_tasks WHERE session_id = ?1 AND ended_at IS NULL",
            [session_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok();
    let Some((row, task_id)) = active else { return Ok(None) };
    conn.execute("UPDATE session_tasks SET ended_at = ?2, completed = ?3 WHERE id = ?1", params![row, now, completed])?;
    Ok(Some(task_id))
}

/// Switch `session_id` to `task_id` (ending the previous task, not completed).
pub fn start_session_task(conn: &Connection, session_id: i64, task_id: i64, now: i64) -> rusqlite::Result<()> {
    end_session_task(conn, session_id, now, false)?;
    conn.execute(
        "INSERT INTO session_tasks (session_id, task_id, started_at) VALUES (?1, ?2, ?3)",
        params![session_id, task_id, now],
    )?;
    Ok(())
}

pub fn set_queue(conn: &Connection, session_id: i64, task_ids: &[i64]) -> rusqlite::Result<()> {
    let json = serde_json::to_string(task_ids).expect("ids serialize");
    conn.execute("UPDATE study_sessions SET task_queue = ?2 WHERE id = ?1", params![session_id, json])?;
    Ok(())
}

/// The queue of upcoming tasks, in order (ids that no longer exist are skipped).
pub fn get_queue(conn: &Connection, session_id: i64) -> rusqlite::Result<Vec<TaskRow>> {
    let json: String = conn.query_row("SELECT task_queue FROM study_sessions WHERE id = ?1", [session_id], |r| r.get(0))?;
    let ids: Vec<i64> = serde_json::from_str(&json).unwrap_or_default();
    Ok(ids.into_iter().filter_map(|id| get_task(conn, id).ok()).collect())
}

/// The tasks worked on in these sessions. For one that ran on several PCs, those
/// from every PC (GROUP BY: a copy from another PC can include this PC's tasks).
fn load_session_tasks(conn: &Connection, session_ids: &[i64]) -> rusqlite::Result<Vec<SessionTaskRow>> {
    let sql = format!(
        "SELECT MIN(st.id), s.id, st.task_id, t.notion_page_id, t.title, st.started_at, st.ended_at, st.completed
         FROM study_sessions s
         JOIN study_sessions same ON same.id = s.id OR same.shared_id = s.shared_id
         JOIN session_tasks st ON st.session_id = same.id
         JOIN tasks t ON t.id = st.task_id
         WHERE s.id IN ({}) GROUP BY s.id, st.task_id, st.started_at ORDER BY st.started_at, st.id",
        id_list(session_ids)
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], |r| {
        Ok(SessionTaskRow {
            id: r.get(0)?,
            session_id: r.get(1)?,
            task_id: r.get(2)?,
            page_id: r.get(3)?,
            title: r.get(4)?,
            started_at: r.get(5)?,
            ended_at: r.get(6)?,
            completed: r.get(7)?,
        })
    })?;
    rows.collect()
}

/// The task currently being worked on in a session, if any.
pub fn current_session_task(conn: &Connection, session_id: i64) -> rusqlite::Result<Option<SessionTaskRow>> {
    Ok(load_session_tasks(conn, &[session_id])?.into_iter().find(|t| t.ended_at.is_none()))
}

/// Current schema version (= number of migrations applied).
#[cfg(test)]
pub fn schema_version(conn: &Connection) -> rusqlite::Result<i64> {
    conn.pragma_query_value(None, "user_version", |row| row.get(0))
}

/// Names of all user tables, alphabetically.
#[cfg(test)]
pub fn table_names(conn: &Connection) -> rusqlite::Result<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )?;
    // `query_map` gives an iterator of Results; `collect` turns it into Result<Vec<_>>.
    let names = stmt.query_map([], |row| row.get(0))?.collect();
    names
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrations_create_all_tables_and_are_idempotent() {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn).unwrap();
        migrate(&mut conn).unwrap(); // second run must be a no-op, not an error

        assert_eq!(schema_version(&conn).unwrap(), MIGRATIONS.len() as i64);
        assert_eq!(
            table_names(&conn).unwrap(),
            ["block_events", "climb_events", "deleted_rules", "events", "phases", "rules", "session_tasks", "settings", "study_sessions", "tasks"]
        );
    }

    #[test]
    fn migration_6_carries_the_climb_over() {
        let mut conn = Connection::open_in_memory().unwrap();
        for sql in &MIGRATIONS[..5] {
            conn.execute_batch(sql).unwrap();
        }
        conn.pragma_update(None, "user_version", 5).unwrap();
        let climb = serde_json::json!({ "mountain": "k2", "since": 50, "summits": [{ "mountain": "table", "at": 7 }], "progress": { "k2": 1.5, "fuji": 0 } });
        set_setting(&conn, "climb", &climb).unwrap();
        migrate(&mut conn).unwrap();
        let mut got: Vec<_> = crate::climb::load(&conn).unwrap().events.into_iter().map(|e| (e.at, e.kind, e.mountain.unwrap(), e.ms)).collect();
        got.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let row = |at, kind: &str, mountain: &str, ms| (at, kind.to_string(), mountain.to_string(), ms);
        assert_eq!(got, [
            row(7, "old_summit", "table", None),
            row(50, "old_progress", "fuji", Some(0.0)),
            row(50, "old_progress", "k2", Some(1.5)),
            row(50, "start", "k2", None),
        ]);
    }

    fn task(page: &str, title: &str) -> TaskInput {
        TaskInput { page_id: page.into(), title: title.into(), due: Some("2026-12-01".into()), url: None }
    }

    #[test]
    fn tasks_switch_complete_and_queue() {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn).unwrap();
        let s = insert_session(&conn, 1_000, 25, 5, None).unwrap();
        let a = upsert_task(&conn, &task("page-a", "Sheet 7"), 1_000).unwrap();
        let b = upsert_task(&conn, &task("page-b", "Read ch. 3"), 1_000).unwrap();
        // Same Notion page again → same row, new title.
        assert_eq!(upsert_task(&conn, &task("page-a", "Sheet 7 (ex. 1-4)"), 1_500).unwrap(), a);

        set_queue(&conn, s, &[b]).unwrap();
        assert_eq!(get_queue(&conn, s).unwrap().iter().map(|t| t.id).collect::<Vec<_>>(), [b]);

        start_session_task(&conn, s, a, 2_000).unwrap();
        assert_eq!(current_session_task(&conn, s).unwrap().unwrap().title, "Sheet 7 (ex. 1-4)");
        // Done: row closed as completed, task waits to be saved in Notion.
        assert_eq!(end_session_task(&conn, s, 3_000, true).unwrap(), Some(a));
        set_done_pending(&conn, a, true).unwrap();
        assert_eq!(pending_tasks(&conn).unwrap().len(), 1);
        // Switching closes the open one as not completed.
        start_session_task(&conn, s, b, 3_000).unwrap();
        start_session_task(&conn, s, a, 4_000).unwrap();

        let rows = get_session(&conn, s).unwrap().tasks;
        let summary: Vec<_> = rows.iter().map(|r| (r.task_id, r.ended_at, r.completed)).collect();
        assert_eq!(summary, [(a, Some(3_000), true), (b, Some(4_000), false), (a, None, false)]);

        // An app crash leaves the last one open; startup closes it with the session.
        end_session(&conn, s, 5_000).unwrap();
        close_dangling(&conn).unwrap();
        assert_eq!(get_session(&conn, s).unwrap().tasks[2].ended_at, Some(5_000));
    }

    #[test]
    fn close_dangling_uses_phase_start_without_events() {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn).unwrap();
        let s = insert_session(&conn, 1_000, 25, 5, None).unwrap();
        insert_phase(&conn, s, "focus", 2_000).unwrap();

        close_dangling(&conn).unwrap();

        let d = get_session(&conn, s).unwrap();
        assert_eq!(d.phases[0].ended_at, Some(2_000));
        assert_eq!(d.session.ended_at, Some(2_000));
    }

    fn sample(app: &str, domain: Option<&str>, category: &str) -> crate::tracker::Sample {
        crate::tracker::Sample {
            app: app.into(),
            title: None,
            domain: domain.map(String::from),
            category: category.into(),
        }
    }

    #[test]
    fn seed_rules_classify_the_defaults() {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn).unwrap();
        let rules = list_rules(&conn).unwrap();
        let c = |app: &str, domain: Option<&str>| classify::classify(&rules, app, domain);
        assert_eq!(c("Code.exe", None).category, Category::Learning);
        assert_eq!(c("chrome.exe", Some("moodle-app2.let.ethz.ch")).category, Category::Learning);
        assert_eq!(c("chrome.exe", Some("youtube.com")).category, Category::Distraction);
        assert!(!c("chrome.exe", Some("youtube.com")).allowed_in_focus);
        assert!(c("explorer.exe", None).allowed_in_focus, "Windows shell is never blocked");
        assert!(c("chrome.exe", None).allowed_in_focus, "Chrome itself: sites are blocked by the extension");
    }

    #[test]
    fn guesses_never_replace_rules_and_become_yours_when_changed() {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn).unwrap();
        // steam.exe is a default rule: a guess can't overwrite it.
        assert!(!insert_auto_rule(&conn, RuleKind::App, "steam.exe", Category::Learning, 0).unwrap());
        assert!(insert_auto_rule(&conn, RuleKind::App, "obsidian.exe", Category::Learning, 0).unwrap());
        assert!(insert_auto_rule(&conn, RuleKind::App, "somegame.exe", Category::Distraction, 0).unwrap());
        let auto = |conn: &Connection| list_rules(conn).unwrap().into_iter().filter(|r| r.auto).map(|r| (r.pattern, r.allowed_in_focus)).collect::<Vec<_>>();
        assert_eq!(auto(&conn), [("obsidian.exe".to_string(), true), ("somegame.exe".to_string(), false)]);
        // Tagging it yourself (Unclassified list, block screen) makes it yours.
        upsert_rule(&conn, RuleKind::App, "obsidian.exe", Category::Neutral, true, 0).unwrap();
        assert_eq!(auto(&conn), [("somegame.exe".to_string(), false)]);
        confirm_auto_rules(&conn).unwrap();
        assert!(auto(&conn).is_empty());
    }

    #[test]
    fn guesses_stop_at_the_cap() {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn).unwrap();
        for i in 0..MAX_AUTO_RULES {
            assert!(insert_auto_rule(&conn, RuleKind::Domain, &format!("s{i}.google.com"), Category::Neutral, 0).unwrap());
        }
        assert!(!insert_auto_rule(&conn, RuleKind::Domain, "one-more.google.com", Category::Neutral, 0).unwrap());
    }

    #[test]
    fn reclassify_updates_past_events_but_not_idle() {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn).unwrap();
        let s = insert_session(&conn, 0, 25, 5, None).unwrap();
        let p = insert_phase(&conn, s, "focus", 0).unwrap();
        insert_event(&conn, s, p, 0, 10, &sample("steam.exe", None, "neutral")).unwrap();
        insert_event(&conn, s, p, 10, 20, &sample("(idle)", None, "idle")).unwrap();

        let rules = list_rules(&conn).unwrap();
        reclassify_events(&mut conn, &rules).unwrap();

        let cats: Vec<String> = events_for_session(&conn, s).unwrap().into_iter().map(|e| e.category).collect();
        assert_eq!(cats, ["distraction", "idle"]);
    }

    #[test]
    fn unclassified_lists_unknown_targets_by_time() {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn).unwrap();
        let s = insert_session(&conn, 0, 25, 5, None).unwrap();
        let p = insert_phase(&conn, s, "focus", 0).unwrap();
        insert_event(&conn, s, p, 0, 100, &sample("Code.exe", None, "learning")).unwrap(); // known
        insert_event(&conn, s, p, 100, 150, &sample("Zotero.exe", None, "neutral")).unwrap();
        insert_event(&conn, s, p, 150, 230, &sample("chrome.exe", Some("overleaf.com"), "neutral")).unwrap();

        let rules = list_rules(&conn).unwrap();
        let u = unclassified(&conn, &rules, Some(s)).unwrap();
        let got: Vec<(&str, i64)> = u.iter().map(|x| (x.pattern.as_str(), x.ms)).collect();
        assert_eq!(got, [("overleaf.com", 80), ("zotero.exe", 50)]);
    }

    #[test]
    fn utc_dates() {
        assert_eq!(utc_date(0), "1970-01-01");
        assert_eq!(utc_date(951_782_400_000), "2000-02-29"); // leap day
        assert_eq!(utc_date(1_795_864_000_000), "2026-11-28");
    }

    #[test]
    fn file_database_survives_reopen_without_side_files() {
        let dir = std::env::temp_dir().join(format!("focus-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("focus.db");
        {
            let conn = open(&path).unwrap();
            insert_session(&conn, 1, 25, 5, Some("kept")).unwrap();
            // Simulate an abrupt end: the connection is simply leaked, never closed.
            std::mem::forget(conn);
        }
        assert!(!dir.join("focus.db-wal").exists(), "no WAL side file");
        let conn = open(&path).unwrap();
        assert_eq!(get_session(&conn, 1).unwrap().session.task_label.as_deref(), Some("kept"));
        drop(conn);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_existing_wal_database_is_switched_to_rollback_journal() {
        let dir = std::env::temp_dir().join(format!("focus-wal-switch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("focus.db");
        {
            // How databases were created before this fix.
            let conn = Connection::open(&path).unwrap();
            conn.pragma_update(None, "journal_mode", "WAL").unwrap();
            conn.execute_batch("CREATE TABLE t (x); INSERT INTO t VALUES (1);").unwrap();
        }
        let conn = open(&path).unwrap();
        let mode: String = conn.pragma_query_value(None, "journal_mode", |r| r.get(0)).unwrap();
        assert_eq!(mode, "delete");
        drop(conn);
        let header = std::fs::read(&path).unwrap();
        assert_eq!((header[18], header[19]), (1, 1), "file header says rollback journal");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn backups_are_consistent_and_pruned() {
        let dir = std::env::temp_dir().join(format!("focus-backup-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn).unwrap();
        insert_session(&conn, 1, 25, 5, Some("backed up")).unwrap();

        let day = 86_400_000;
        for d in 0..5 {
            backup(&conn, &dir, 1_795_864_000_000 + d * day, 3).unwrap();
        }
        let mut names: Vec<String> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        assert_eq!(names, ["focus-2026-11-30.db", "focus-2026-12-01.db", "focus-2026-12-02.db"]);

        let copy = Connection::open(dir.join("focus-2026-12-02.db")).unwrap();
        assert_eq!(get_session(&copy, 1).unwrap().session.task_label.as_deref(), Some("backed up"));
        drop(copy);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn range_returns_finished_sessions_that_started_inside_it() {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn).unwrap();
        let a = insert_session(&conn, 1_000, 25, 5, Some("a")).unwrap();
        let b = insert_session(&conn, 5_000, 25, 5, Some("b")).unwrap();
        let _running = insert_session(&conn, 6_000, 25, 5, Some("running")).unwrap();
        let _outside = insert_session(&conn, 9_000, 25, 5, Some("later")).unwrap();
        end_session(&conn, a, 2_000).unwrap();
        end_session(&conn, b, 8_000).unwrap();
        let pa = insert_phase(&conn, a, "focus", 1_000).unwrap();
        insert_phase(&conn, b, "focus", 5_000).unwrap();
        insert_event(&conn, a, pa, 1_000, 2_000, &sample("Code.exe", None, "learning")).unwrap();

        let r = get_range(&conn, 0, 9_000).unwrap();
        let labels: Vec<_> = r.sessions.iter().map(|s| s.task_label.clone().unwrap()).collect();
        assert_eq!(labels, ["a", "b"], "running session and later ones excluded");
        assert_eq!(r.phases.len(), 2);
        assert_eq!(r.events.len(), 1);
        assert_eq!(r.events[0].session_id, a);

        let empty = get_range(&conn, 100_000, 200_000).unwrap();
        assert!(empty.sessions.is_empty() && empty.events.is_empty());
    }

    #[test]
    fn settings_round_trip_and_overwrite() {
        let mut conn = Connection::open_in_memory().unwrap();
        migrate(&mut conn).unwrap();
        assert_eq!(get_setting(&conn, "store_titles").unwrap(), None);
        set_setting(&conn, "store_titles", &serde_json::json!(true)).unwrap();
        set_setting(&conn, "store_titles", &serde_json::json!(false)).unwrap();
        assert_eq!(get_setting(&conn, "store_titles").unwrap(), Some(serde_json::json!(false)));
    }
}
