//! The expedition's event list: which mountain was chosen when, and every fall.
//! Events are only ever added, never changed. How high the climber is isn't
//! stored: src/lib/climb.ts works it out from these events and the focus phases.

use crate::sync;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::collections::HashMap;

/// Mirrors `ClimbEvent` in src/lib/climb.ts (the kinds are explained there).
#[derive(Serialize, Debug, PartialEq)]
pub struct Event {
    pub uid: String,
    pub at: i64,
    pub kind: String,
    pub mountain: Option<String>,
    pub ms: Option<f64>,
    /// `r#ref`: `ref` is a Rust keyword, `r#` lets us use it as a name anyway.
    pub r#ref: Option<String>,
}

/// A finished focus phase: when, and how much focus is in it (pauses left out).
#[derive(Serialize, Debug, PartialEq)]
pub struct Span {
    pub from: i64,
    pub to: i64,
    pub ms: i64,
}

#[derive(Serialize)]
pub struct ClimbData {
    pub events: Vec<Event>,
    pub spans: Vec<Span>,
}

/// Metres lost per fall, by mountain id. The same file the app's pages read.
fn falls() -> HashMap<String, i64> {
    serde_json::from_str(include_str!("../../src/lib/falls.json")).expect("falls.json is valid")
}

/// All events, and the focus phases since the first mountain was chosen.
pub fn load(conn: &Connection) -> rusqlite::Result<ClimbData> {
    let mut stmt = conn.prepare("SELECT uid, at, kind, mountain, ms, ref FROM climb_events ORDER BY at")?;
    let events = stmt
        .query_map([], |r| {
            Ok(Event { uid: r.get(0)?, at: r.get(1)?, kind: r.get(2)?, mountain: r.get(3)?, ms: r.get(4)?, r#ref: r.get(5)? })
        })?
        .collect::<rusqlite::Result<_>>()?;
    let mut stmt = conn.prepare(
        "SELECT started_at, ended_at, MAX(0, ended_at - started_at - paused_ms) FROM phases
         WHERE kind = 'focus' AND ended_at > started_at
           AND ended_at > (SELECT MIN(at) FROM climb_events WHERE kind = 'start')
         ORDER BY started_at",
    )?;
    let spans = stmt
        .query_map([], |r| Ok(Span { from: r.get(0)?, to: r.get(1)?, ms: r.get(2)? }))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(ClimbData { events, spans })
}

/// A mountain was chosen.
pub fn start(conn: &Connection, mountain: &str, now: i64) -> Result<(), String> {
    if !falls().contains_key(mountain) {
        return Err(format!("unknown mountain: {mountain}"));
    }
    add(conn, &sync::random_id()?, now, "start", Some(mountain), None)
}

/// Something blocked was opened. `uid` names this fall, so it can be undone.
pub fn fall(conn: &Connection, uid: &str, now: i64) -> Result<(), String> {
    add(conn, uid, now, "fall", None, None)
}

/// The fall `uid` didn't count: the target was tagged as no distraction.
pub fn undo(conn: &Connection, uid: &str, now: i64) -> Result<(), String> {
    add(conn, &sync::random_id()?, now, "undo", None, Some(uid))
}

fn add(conn: &Connection, uid: &str, at: i64, kind: &str, mountain: Option<&str>, reference: Option<&str>) -> Result<(), String> {
    conn.execute(
        "INSERT INTO climb_events (uid, at, kind, mountain, ref) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![uid, at, kind, mountain, reference],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// How far a fall goes on the mountain being climbed (None = none chosen yet).
pub fn fall_metres(conn: &Connection) -> rusqlite::Result<Option<i64>> {
    let mountain: Option<String> = conn
        .query_row("SELECT mountain FROM climb_events WHERE kind = 'start' ORDER BY at DESC LIMIT 1", [], |r| r.get(0))
        .optional()?;
    Ok(mountain.and_then(|m| falls().get(&m).copied()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    fn mem() -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        db::migrate(&mut conn).unwrap();
        conn
    }

    #[test]
    fn records_mountains_falls_and_undos() {
        let conn = mem();
        assert_eq!(fall_metres(&conn).unwrap(), None);
        assert!(start(&conn, "atlantis", 1).is_err());
        start(&conn, "fuji", 10).unwrap();
        start(&conn, "everest", 20).unwrap();
        assert_eq!(fall_metres(&conn).unwrap(), Some(50));
        fall(&conn, "f1", 30).unwrap();
        undo(&conn, "f1", 40).unwrap();
        let events = load(&conn).unwrap().events;
        assert_eq!(events.iter().map(|e| e.kind.as_str()).collect::<Vec<_>>(), ["start", "start", "fall", "undo"]);
        assert_eq!(events[3].r#ref.as_deref(), Some("f1"));
    }

    #[test]
    fn hands_out_finished_focus_since_the_first_mountain() {
        let conn = mem();
        let s = db::insert_session(&conn, 0, 25, 5, None).unwrap();
        for (kind, from, to) in [("focus", 0, Some(100)), ("focus", 150, Some(300)), ("break", 300, Some(400)), ("focus", 400, None)] {
            let p = db::insert_phase(&conn, s, kind, from).unwrap();
            if let Some(to) = to {
                db::close_phase(&conn, p, to, 20, true).unwrap();
            }
        }
        assert!(load(&conn).unwrap().spans.is_empty(), "no mountain yet");
        start(&conn, "fuji", 200).unwrap();
        assert_eq!(load(&conn).unwrap().spans, [Span { from: 150, to: 300, ms: 130 }]);
    }
}
