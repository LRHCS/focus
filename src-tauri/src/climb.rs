//! The expedition's event list: which mountain was chosen when, and every fall.
//! Events are only ever added, never changed. How high the climber is isn't
//! stored: src/lib/climb.ts works it out from these events and the focus phases.
//! When signed in, the events sync (src/lib/social/deviceSync.ts), so every PC
//! works out the same climb.

use crate::sync;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Mirrors `ClimbEvent` in src/lib/climb.ts (the kinds are explained there).
#[derive(Serialize, Deserialize, Debug, PartialEq)]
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

/// Events, oldest first; only the ones not in the cloud yet if `unsent`.
fn events(conn: &Connection, unsent: bool) -> rusqlite::Result<Vec<Event>> {
    let mut stmt = conn.prepare("SELECT uid, at, kind, mountain, ms, ref FROM climb_events WHERE uploaded = 0 OR NOT ?1 ORDER BY at")?;
    let rows = stmt.query_map([unsent], |r| {
        Ok(Event { uid: r.get(0)?, at: r.get(1)?, kind: r.get(2)?, mountain: r.get(3)?, ms: r.get(4)?, r#ref: r.get(5)? })
    })?;
    rows.collect()
}

/// All events, and the focus phases since the first mountain was chosen.
pub fn load(conn: &Connection) -> rusqlite::Result<ClimbData> {
    let events = events(conn, false)?;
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

// ---------- sync ----------

#[derive(Serialize)]
pub struct SyncState {
    /// This PC's climb has synced before.
    pub joined: bool,
    pub unsent: Vec<Event>,
}

pub fn sync_state(conn: &Connection) -> rusqlite::Result<SyncState> {
    let joined = conn.query_row("SELECT EXISTS (SELECT 1 FROM climb_events WHERE uploaded = 1)", [], |r| r.get(0))?;
    Ok(SyncState { joined, unsent: events(conn, true)? })
}

pub fn mark_sent(conn: &mut Connection, uids: &[String]) -> rusqlite::Result<()> {
    let tx = conn.transaction()?;
    for uid in uids {
        tx.execute("UPDATE climb_events SET uploaded = 1 WHERE uid = ?1", [uid])?;
    }
    tx.commit()
}

/// Is this event from the cloud one the app could have made?
fn valid(e: &Event, now: i64) -> bool {
    const DAY_MS: i64 = 86_400_000;
    let id_ok = |s: &str| (1..=100).contains(&s.len()) && s.chars().all(|c| c.is_ascii_alphanumeric() || "_-:".contains(c));
    let mountain_ok = e.mountain.as_deref().is_some_and(id_ok);
    id_ok(&e.uid)
        && (0..=now + DAY_MS).contains(&e.at) // a day ahead: the other PC's clock may be off
        && match e.kind.as_str() {
            "fall" => true,
            "undo" => e.r#ref.as_deref().is_some_and(id_ok),
            "start" | "old_summit" => mountain_ok,
            "old_progress" => mountain_ok && e.ms.is_some_and(|ms| (0.0..=1e9).contains(&ms)),
            _ => false,
        }
}

/// Save events from the cloud; ones that are here already change nothing.
/// Returns how many were new.
pub fn import(conn: &mut Connection, events: &[Event], now: i64) -> rusqlite::Result<usize> {
    let tx = conn.transaction()?;
    let new = insert(&tx, events, true, now)?;
    tx.commit()?;
    Ok(new)
}

/// First sync, but another PC's climb is in the cloud already: use that one,
/// plus `extra` (climb.ts `joinClimbs`: what this PC has more of, still to be
/// uploaded). The events kept here so far are covered by the two, so they go.
pub fn join(conn: &mut Connection, cloud: &[Event], extra: &[Event], now: i64) -> rusqlite::Result<()> {
    let tx = conn.transaction()?;
    tx.execute("DELETE FROM climb_events", [])?;
    insert(&tx, cloud, true, now)?;
    insert(&tx, extra, false, now)?;
    tx.commit()
}

fn insert(conn: &Connection, events: &[Event], uploaded: bool, now: i64) -> rusqlite::Result<usize> {
    let mut new = 0;
    for e in events {
        if !valid(e, now) {
            eprintln!("climb: skipped a bad event from the cloud");
            continue;
        }
        new += conn.execute(
            "INSERT OR IGNORE INTO climb_events (uid, at, kind, mountain, ms, ref, uploaded) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![e.uid, e.at, e.kind, e.mountain, e.ms, e.r#ref, uploaded],
        )?;
    }
    Ok(new)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    fn event(uid: &str, kind: &str, mountain: Option<&str>) -> Event {
        Event { uid: uid.into(), at: 5, kind: kind.into(), mountain: mountain.map(Into::into), ms: None, r#ref: None }
    }

    #[test]
    fn each_event_syncs_once_in_both_directions() {
        let mut conn = mem();
        start(&conn, "fuji", 10).unwrap();
        let state = sync_state(&conn).unwrap();
        assert!(!state.joined);
        mark_sent(&mut conn, &[state.unsent[0].uid.clone()]).unwrap();
        assert!(sync_state(&conn).unwrap().unsent.is_empty());

        let cloud = [state.unsent.into_iter().next().unwrap(), event("f1", "fall", None)];
        assert_eq!(import(&mut conn, &cloud, 100).unwrap(), 1, "only the fall is new");
        assert_eq!(import(&mut conn, &cloud, 100).unwrap(), 0);
        let state = sync_state(&conn).unwrap();
        assert!(state.joined && state.unsent.is_empty(), "what came from the cloud isn't sent back");
    }

    #[test]
    fn joining_replaces_the_list_and_sends_only_the_extra() {
        let mut conn = mem();
        start(&conn, "fuji", 10).unwrap();
        join(&mut conn, &[event("c", "start", Some("k2"))], &[event("x", "old_summit", Some("table"))], 100).unwrap();
        let uids = |list: Vec<Event>| list.into_iter().map(|e| e.uid).collect::<Vec<_>>();
        assert_eq!(uids(load(&conn).unwrap().events), ["c", "x"]);
        assert_eq!(uids(sync_state(&conn).unwrap().unsent), ["x"]);
    }

    #[test]
    fn bad_events_from_the_cloud_are_skipped() {
        let mut conn = mem();
        let bad = [
            event("a", "start", None),
            event("b", "boost", Some("k2")),
            event("c", "undo", None),
            event("d", "old_progress", Some("k2")),
            Event { ms: Some(f64::MAX), ..event("e", "old_progress", Some("k2")) },
            Event { at: -1, ..event("f", "fall", None) },
            Event { at: 100 + 2 * 86_400_000, ..event("g", "fall", None) },
            event("", "fall", None),
            event("h", "start", Some(&"x".repeat(101))),
        ];
        assert_eq!(import(&mut conn, &bad, 100).unwrap(), 0);
        assert_eq!(import(&mut conn, &[event("ok", "fall", None)], 100).unwrap(), 1);
    }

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
