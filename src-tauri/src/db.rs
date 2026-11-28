//! SQLite storage: opening the database file and running schema migrations.
//!
//! Rust notes for readers new to it:
//! - `rusqlite::Result<T>` is shorthand for `Result<T, rusqlite::Error>`.
//! - The `?` at the end of a call means "if this returned an error, return
//!   that error from the current function right away; otherwise unwrap the value".

use rusqlite::Connection;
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
];

/// Open (or create) the database at `path` and bring its schema up to date.
pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    let mut conn = Connection::open(path)?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    conn.pragma_update(None, "journal_mode", "WAL")?; // safer against crashes, allows concurrent reads
    migrate(&mut conn)?;
    Ok(conn)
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

/// Current schema version (= number of migrations applied).
pub fn schema_version(conn: &Connection) -> rusqlite::Result<i64> {
    conn.pragma_query_value(None, "user_version", |row| row.get(0))
}

/// Names of all user tables, alphabetically.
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
            ["block_events", "events", "phases", "rules", "settings", "study_sessions"]
        );
    }
}
