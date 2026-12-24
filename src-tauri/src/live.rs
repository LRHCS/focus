//! The focus session your PCs share (when signed in), as it travels between
//! them. Which PC follows which is decided in src/lib/live.ts; here a session is
//! read from the database (`latest`) and changed to match another PC's (`save`).
//!
//! Every PC keeps its own copy of the session, with the same `shared_id` and the
//! same phases but its own events. History shows one of them (db::get_range).

use crate::db;
use crate::timer::{LongRest, PhaseKind};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

/// Mirrors `Live` in src/lib/live.ts.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Live {
    /// `study_sessions.shared_id`: the same on every PC.
    pub session: String,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub focus_min: i64,
    pub break_min: i64,
    /// Missing (= never) in sessions from PCs with Focus 1.5.
    #[serde(default)]
    pub long_rest: LongRest,
    pub label: Option<String>,
    /// All phases so far; the last one is open while the session runs.
    pub phases: Vec<LivePhase>,
    /// While paused: since when.
    pub paused_since: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LivePhase {
    pub kind: PhaseKind,
    pub started_at: i64,
    pub ended_at: Option<i64>,
    pub paused_ms: i64,
    pub completed: bool,
}

const DAY_MS: i64 = 86_400_000;

impl Live {
    /// It comes from the cloud, so check it before using it: sane lengths and
    /// times, phases one after another, and only the last one open.
    pub fn check(&self, now: i64) -> Result<(), String> {
        // A day of slack at the end: the clocks of two PCs can differ.
        let time_ok = |t: i64| (self.started_at..=now + DAY_MS).contains(&t);
        let Some((last, before)) = self.phases.split_last() else { return Err("shared session without phases".into()) };
        let ok = self.session.len() == 32
            && self.session.bytes().all(|b| b.is_ascii_hexdigit())
            && self.started_at >= now - 30 * DAY_MS
            && (1..=180).contains(&self.focus_min)
            && (1..=60).contains(&self.break_min)
            && self.long_rest.is_valid()
            && self.label.as_ref().is_none_or(|l| l.len() <= 2_000)
            && self.phases.len() <= 1_000
            && self.phases.iter().all(|p| time_ok(p.started_at) && p.ended_at.is_none_or(|e| time_ok(e) && e >= p.started_at))
            && self.phases.iter().all(|p| (0..=30 * DAY_MS).contains(&p.paused_ms))
            && self.phases.windows(2).all(|w| w[0].started_at <= w[1].started_at)
            && before.iter().all(|p| p.ended_at.is_some())
            && last.ended_at.is_some() == self.ended_at.is_some()
            && self.ended_at.is_none_or(time_ok)
            && self.paused_since.is_none_or(|t| time_ok(t) && t >= last.started_at && self.ended_at.is_none() && last.kind != PhaseKind::Waiting);
        if ok { Ok(()) } else { Err("the shared session is malformed".into()) }
    }
}

/// This PC's running session, or else the last one that ended here.
/// (The database doesn't know about a pause that's still going on; the timer adds it.)
pub fn latest(conn: &Connection) -> rusqlite::Result<Option<Live>> {
    let session = conn
        .query_row(
            "SELECT id, shared_id, started_at, ended_at, focus_min, break_min, task_label, long_rest_min, long_rest_after FROM study_sessions
             WHERE origin IS NULL AND shared_id IS NOT NULL
             ORDER BY ended_at IS NULL DESC, started_at DESC, id DESC LIMIT 1",
            [],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    Live {
                        session: r.get(1)?,
                        started_at: r.get(2)?,
                        ended_at: r.get(3)?,
                        focus_min: r.get(4)?,
                        break_min: r.get(5)?,
                        label: r.get(6)?,
                        long_rest: LongRest { min: r.get(7)?, after: r.get(8)? },
                        phases: Vec::new(),
                        paused_since: None,
                    },
                ))
            },
        )
        .optional()?;
    let Some((id, mut live)) = session else { return Ok(None) };
    let mut stmt = conn.prepare("SELECT kind, started_at, ended_at, paused_ms, completed FROM phases WHERE session_id = ?1 ORDER BY started_at, id")?;
    let phases = stmt.query_map([id], |r| {
        Ok(LivePhase {
            kind: PhaseKind::parse(&r.get::<_, String>(0)?),
            started_at: r.get(1)?,
            ended_at: r.get(2)?,
            paused_ms: r.get(3)?,
            completed: r.get(4)?,
        })
    })?;
    live.phases = phases.collect::<rusqlite::Result<_>>()?;
    Ok(Some(live))
}

/// Make this PC's copy of the session match `live`. The copy is `current` (the
/// session running here), or the one from before a restart, or a new one.
/// Returns its id and the ids of its phases, in the order of `live.phases`.
pub fn save(conn: &Connection, current: Option<i64>, live: &Live) -> rusqlite::Result<(i64, Vec<i64>)> {
    let tx = conn.unchecked_transaction()?; // all or nothing
    let before_restart = || {
        let sql = "SELECT id FROM study_sessions WHERE shared_id = ?1 AND origin IS NULL ORDER BY id DESC LIMIT 1";
        tx.query_row(sql, [&live.session], |r| r.get(0)).optional()
    };
    let id = match current.map_or_else(before_restart, |id| Ok(Some(id)))? {
        Some(id) => id,
        None => db::insert_session(&tx, live.started_at, live.focus_min, live.break_min, None)?,
    };
    tx.execute(
        "UPDATE study_sessions SET shared_id = ?2, started_at = ?3, focus_min = ?4, break_min = ?5, task_label = ?6,
                ended_at = NULL, uploaded = 0 WHERE id = ?1",
        params![id, live.session, live.started_at, live.focus_min, live.break_min, live.label],
    )?;

    db::set_long_rest(&tx, id, live.long_rest)?;

    // Keep the phases both know (events point to them), add the new ones.
    let old: Vec<(i64, String, i64)> = tx
        .prepare("SELECT id, kind, started_at FROM phases WHERE session_id = ?1")?
        .query_map([id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
        .collect::<rusqlite::Result<_>>()?;
    let mut ids: Vec<i64> = Vec::new();
    for p in &live.phases {
        let same = old.iter().find(|(id, kind, at)| kind == p.kind.as_str() && *at == p.started_at && !ids.contains(id));
        let phase = match same {
            Some((id, ..)) => *id,
            None => db::insert_phase(&tx, id, p.kind.as_str(), p.started_at)?,
        };
        tx.execute(
            "UPDATE phases SET ended_at = ?2, paused_ms = ?3, completed = ?4 WHERE id = ?1",
            params![phase, p.ended_at, p.paused_ms, p.completed],
        )?;
        ids.push(phase);
    }
    // Phases that didn't happen after all (say, this PC went on to the break
    // while you paused on the other one): what was recorded in them belongs to
    // the phase that ran at that time.
    for (gone, ..) in old.iter().filter(|(id, ..)| !ids.contains(id)) {
        for (table, time) in [("events", "started_at"), ("block_events", "at")] {
            let sql = format!(
                "UPDATE {table} SET phase_id = (SELECT p.id FROM phases p WHERE p.session_id = ?1 AND p.id != ?2 AND p.started_at <= {table}.{time}
                                                ORDER BY p.started_at DESC, p.id DESC LIMIT 1)
                 WHERE phase_id = ?2"
            );
            tx.execute(&sql, [id, *gone])?;
        }
        tx.execute("DELETE FROM phases WHERE id = ?1", [gone])?;
    }
    if let Some(at) = live.ended_at {
        db::end_session(&tx, id, at)?;
    }
    tx.commit()?;
    Ok((id, ids))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::timer::Timer;
    use crate::tracker::Sample;

    const T0: i64 = 1_700_000_000_000;
    const MIN: i64 = 60_000;

    /// A PC: its database and timer.
    fn pc() -> (Connection, Timer) {
        let mut conn = Connection::open_in_memory().unwrap();
        db::migrate(&mut conn).unwrap();
        (conn, Timer::default())
    }

    fn event(conn: &Connection, session: i64, phase: i64, from: i64, to: i64, category: &str) {
        let s = Sample { app: "code.exe".into(), title: None, domain: None, category: category.into() };
        db::insert_event(conn, session, phase, from, to, &s).unwrap();
    }

    /// (kind, started_at, ended_at) of every phase of the session in `conn`.
    fn phases(conn: &Connection, id: i64) -> Vec<(String, i64, Option<i64>)> {
        db::get_session(conn, id).unwrap().phases.into_iter().map(|p| (p.kind, p.started_at, p.ended_at)).collect()
    }

    #[test]
    fn another_pc_joins_and_every_click_carries_over() {
        let (a_db, mut a) = pc();
        let (b_db, mut b) = pc();
        a.start(&a_db, T0, 25, 5, LongRest::default(), Some("Analysis".into())).unwrap();

        // B joins 10 min in: the same clock and label.
        b.follow(&b_db, T0 + 10 * MIN, &a.live(&a_db).unwrap().unwrap()).unwrap();
        let s = b.snapshot(T0 + 10 * MIN).unwrap();
        assert_eq!((s.kind, s.ends_at, s.task_label.as_deref()), (PhaseKind::Focus, Some(T0 + 25 * MIN), Some("Analysis")));

        // Paused on B, resumed on A two minutes later.
        b.pause(T0 + 12 * MIN);
        a.follow(&a_db, T0 + 12 * MIN, &b.live(&b_db).unwrap().unwrap()).unwrap();
        assert!(a.snapshot(T0 + 13 * MIN).unwrap().paused);
        a.resume(T0 + 14 * MIN);
        b.follow(&b_db, T0 + 14 * MIN, &a.live(&a_db).unwrap().unwrap()).unwrap();
        assert_eq!(b.snapshot(T0 + 14 * MIN).unwrap().ends_at, Some(T0 + 27 * MIN));

        // Ended on B: both have the same phases.
        let id = b.end(&b_db, T0 + 20 * MIN).unwrap().unwrap();
        a.follow(&a_db, T0 + 20 * MIN, &b.live(&b_db).unwrap().unwrap()).unwrap();
        assert!(!a.is_running());
        assert_eq!(a.live(&a_db).unwrap(), b.live(&b_db).unwrap());
        assert_eq!(phases(&b_db, id), [("focus".into(), T0, Some(T0 + 20 * MIN))]);
    }

    #[test]
    fn joining_late_works_out_the_phases_since_the_last_click() {
        let (a_db, mut a) = pc();
        let (b_db, mut b) = pc();
        a.start(&a_db, T0, 25, 5, LongRest::default(), None).unwrap();
        b.follow(&b_db, T0 + 40 * MIN, &a.live(&a_db).unwrap().unwrap()).unwrap();
        let s = b.snapshot(T0 + 40 * MIN).unwrap();
        assert_eq!((s.kind, s.phase_started_at, s.focus_blocks_done), (PhaseKind::Waiting, T0 + 30 * MIN, 1));
        assert!(s.last_focus_phase.is_some());
    }

    #[test]
    fn the_longer_rest_is_the_same_on_every_pc() {
        let (a_db, mut a) = pc();
        let (b_db, mut b) = pc();
        let long_rest = LongRest { min: 20, after: 50 };
        a.start(&a_db, T0, 25, 5, long_rest, None).unwrap();
        a.tick(&a_db, T0 + 25 * MIN).unwrap();
        a.start_focus(&a_db, T0 + 25 * MIN).unwrap();
        let clicked = a.live(&a_db).unwrap().unwrap();

        // B joins during the longer rest, which A's last click knew nothing about.
        b.follow(&b_db, T0 + 60 * MIN, &clicked).unwrap();
        let s = b.snapshot(T0 + 60 * MIN).unwrap();
        assert_eq!((s.kind, s.ends_at, s.long_rest), (PhaseKind::Break, Some(T0 + 70 * MIN), long_rest));

        // Paused in it on B: A shows the same rest.
        b.pause(T0 + 60 * MIN);
        a.follow(&a_db, T0 + 60 * MIN, &b.live(&b_db).unwrap().unwrap()).unwrap();
        assert_eq!(a.snapshot(T0 + 61 * MIN).unwrap().remaining_ms, Some(10 * MIN));

        // A PC with Focus 1.5 doesn't send it.
        let mut old = serde_json::to_value(&clicked).unwrap();
        old.as_object_mut().unwrap().remove("long_rest");
        assert_eq!(serde_json::from_value::<Live>(old).unwrap().long_rest, LongRest::default());
    }

    #[test]
    fn a_phase_that_did_not_happen_gives_its_events_back() {
        let (a_db, mut a) = pc();
        let (b_db, mut b) = pc();
        a.start(&a_db, T0, 25, 5, LongRest::default(), None).unwrap();
        b.follow(&b_db, T0, &a.live(&a_db).unwrap().unwrap()).unwrap();
        let focus = b.snapshot(T0).unwrap();

        // Paused on A just before the end; B has already gone on to the break.
        a.pause(T0 + 25 * MIN - 1_000);
        b.tick(&b_db, T0 + 25 * MIN).unwrap();
        let rest = b.snapshot(T0 + 25 * MIN).unwrap();
        event(&b_db, rest.session_id, rest.phase_id, T0 + 25 * MIN, T0 + 25 * MIN + 2_000, "learning");
        let block = crate::blocker::Pending {
            kind: crate::blocker::TargetKind::App,
            target: "steam.exe".into(),
            session_id: rest.session_id,
            phase_id: rest.phase_id,
            shown_at: T0 + 25 * MIN,
            hwnd: 0,
        };
        db::insert_block_event(&b_db, &block, "returned", T0 + 25 * MIN).unwrap();
        b.follow(&b_db, T0 + 25 * MIN + 2_000, &a.live(&a_db).unwrap().unwrap()).unwrap();

        let d = db::get_session(&b_db, focus.session_id).unwrap();
        assert_eq!(d.phases.iter().map(|p| p.id).collect::<Vec<_>>(), [focus.phase_id], "the focus phase kept its id");
        assert_eq!(d.phases[0].ended_at, None);
        assert_eq!(d.events[0].phase_id, Some(focus.phase_id));
        assert_eq!(d.blocks[0].phase_id, Some(focus.phase_id));
    }

    #[test]
    fn a_session_started_here_becomes_the_shared_one() {
        let (a_db, mut a) = pc();
        let (b_db, mut b) = pc();
        a.start(&a_db, T0, 25, 5, LongRest::default(), None).unwrap();
        b.start(&b_db, T0 + 1_000, 50, 10, LongRest::default(), None).unwrap();
        let own = b.snapshot(T0 + 3_000).unwrap();
        event(&b_db, own.session_id, own.phase_id, T0 + 1_000, T0 + 3_000, "learning");
        b.follow(&b_db, T0 + 3_000, &a.live(&a_db).unwrap().unwrap()).unwrap();

        let s = b.snapshot(T0 + 3_000).unwrap();
        assert_eq!((s.session_id, s.focus_min, s.ends_at), (own.session_id, 25, Some(T0 + 25 * MIN)));
        let d = db::get_session(&b_db, s.session_id).unwrap();
        assert_eq!((d.phases.len(), d.events[0].phase_id), (1, Some(s.phase_id)));
    }

    #[test]
    fn after_a_restart_the_same_session_goes_on() {
        let (a_db, mut a) = pc();
        let (b_db, mut b) = pc();
        a.start(&a_db, T0, 25, 5, LongRest::default(), None).unwrap();
        b.follow(&b_db, T0, &a.live(&a_db).unwrap().unwrap()).unwrap();
        let id = b.snapshot(T0).unwrap().session_id;
        db::close_dangling(&b_db).unwrap(); // crashed
        let mut b = Timer::default();
        assert_eq!(b.live(&b_db).unwrap().unwrap().ended_at, Some(T0));
        assert_eq!(b.clicks(), 0, "not ended by a click");

        b.follow(&b_db, T0 + 5 * MIN, &a.live(&a_db).unwrap().unwrap()).unwrap();
        assert_eq!(b.snapshot(T0 + 5 * MIN).unwrap().session_id, id);
        assert_eq!(db::get_session(&b_db, id).unwrap().session.ended_at, None);
    }

    #[test]
    fn history_shows_a_shared_session_once_from_the_pc_used_most() {
        let (a_db, mut a) = pc();
        a.start(&a_db, T0, 25, 5, LongRest::default(), None).unwrap();
        let s = a.snapshot(T0).unwrap();
        event(&a_db, s.session_id, s.phase_id, T0, T0 + 5 * MIN, "learning");
        event(&a_db, s.session_id, s.phase_id, T0 + 5 * MIN, T0 + 20 * MIN, "idle");
        let task = db::TaskInput { page_id: "page".into(), title: "Sheet 3".into(), due: None, url: None };
        let task_id = db::upsert_task(&a_db, &task, T0).unwrap();
        db::start_session_task(&a_db, s.session_id, task_id, T0).unwrap();
        db::end_session_task(&a_db, s.session_id, T0 + 20 * MIN, true).unwrap();
        a.end(&a_db, T0 + 20 * MIN).unwrap();
        let own = db::get_range(&a_db, T0, T0 + 1).unwrap().sessions.remove(0);
        assert_eq!(own.used_ms, 5 * MIN, "idle time isn't use");

        // The other PC's copy arrives: used less, then (after an update) more.
        let mut a_db = a_db;
        let mut import = |used_ms: i64| {
            let data = serde_json::json!({
                "started_at": T0, "ended_at": T0 + 20 * MIN, "focus_min": 25, "break_min": 5, "task_label": null,
                "phases": [], "blocks": [], "tasks": [], "score": {}, "shared_id": own.shared_id, "used_ms": used_ms,
            });
            crate::sync::import_session(&mut a_db, "other:1", &serde_json::from_value(data).unwrap()).unwrap();
            db::get_range(&a_db, T0, T0 + 1).unwrap()
        };
        let shown = import(MIN).sessions;
        assert_eq!((shown.len(), shown[0].id), (1, own.id));
        let shown = import(10 * MIN);
        assert_eq!((shown.sessions.len(), shown.sessions[0].origin.as_deref()), (1, Some("other:1")));
        assert_eq!((shown.tasks.len(), shown.tasks[0].session_id), (1, shown.sessions[0].id), "tasks from either PC count");
        assert_eq!(db::get_session(&a_db, own.id).unwrap().tasks.len(), 1);
    }

    #[test]
    fn a_malformed_session_is_refused() {
        let (db, mut t) = pc();
        t.start(&db, T0, 25, 5, LongRest::default(), None).unwrap();
        let good = t.live(&db).unwrap().unwrap();
        assert!(good.check(T0).is_ok());
        let bad = |change: fn(&mut Live)| {
            let mut l = good.clone();
            change(&mut l);
            l.check(T0).is_err()
        };
        assert!(bad(|l| l.session = "x".into()));
        assert!(bad(|l| l.phases.clear()));
        assert!(bad(|l| l.focus_min = 100_000));
        assert!(bad(|l| l.long_rest = LongRest { min: 100_000, after: 100 }));
        assert!(bad(|l| l.long_rest = LongRest { min: 0, after: 100 }), "a rest of no length");
        assert!(bad(|l| l.long_rest = LongRest { min: 20, after: -1 }));
        assert!(bad(|l| l.started_at = i64::MIN));
        assert!(bad(|l| l.phases[0].ended_at = Some(T0)), "running, but its last phase is closed");
        assert!(bad(|l| l.phases[0].paused_ms = i64::MAX));
        assert!(bad(|l| l.paused_since = Some(T0 - 1)));
        assert!(bad(|l| l.ended_at = Some(T0)), "ended, but a phase is open");
        assert!(bad(|l| l.label = Some("x".repeat(3_000))));
    }
}
