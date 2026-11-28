//! Turns the 2-second samples of "what's in the foreground" into events.
//!
//! Consecutive identical samples are merged into one row in `events`, so a
//! 40-minute stretch in VS Code is one row, not 1200. A new row starts when the
//! app / title / domain / category or the phase changes.
//!
//! Like the timer, everything takes `now` as a parameter so the tests can fake time.

use crate::db;
use rusqlite::Connection;

/// If two samples are further apart than this (PC was asleep, app was frozen),
/// the gap is not filled in: the old event ends at its last sample.
const MAX_GAP_MS: i64 = 10_000;

/// One observation of what you're doing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sample {
    pub app: String,
    pub title: Option<String>,
    pub domain: Option<String>,
    pub category: String,
}

impl Sample {
    pub fn idle() -> Self {
        Sample { app: "(idle)".into(), title: None, domain: None, category: "idle".into() }
    }
}

/// The event currently being extended.
struct Open {
    id: i64,
    sample: Sample,
    session_id: i64,
    phase_id: i64,
    started_at: i64,
    last_at: i64,
}

#[derive(Default)]
pub struct Recorder {
    open: Option<Open>,
}

impl Recorder {
    /// Record `sample`, observed at `now`, during the given session phase.
    ///
    /// `began_at` is when the activity actually began. It's normally `now`, but for
    /// idle it's the time of your last input: idle is only *detected* after 2 min,
    /// and those 2 min belong to the idle event, not to whatever came before.
    pub fn record(
        &mut self,
        conn: &Connection,
        now: i64,
        session_id: i64,
        phase_id: i64,
        sample: Sample,
        began_at: i64,
    ) -> rusqlite::Result<()> {
        let mut start = now;
        if let Some(o) = self.open.as_mut() {
            let contiguous = now - o.last_at <= MAX_GAP_MS;
            let same = o.sample == sample && o.session_id == session_id && o.phase_id == phase_id;
            if contiguous && same {
                db::set_event_end(conn, o.id, now)?;
                o.last_at = now;
                return Ok(());
            }
            if contiguous {
                // No gap: the old event ends exactly where the new one begins
                // (never before the old event's own start).
                start = began_at.clamp(o.started_at, now);
                db::set_event_end(conn, o.id, start)?;
            } else {
                // After a gap the old event keeps its last end; don't backdate past it.
                start = began_at.clamp(o.last_at, now);
            }
        }
        let id = db::insert_event(conn, session_id, phase_id, start, now, &sample)?;
        self.open = Some(Open { id, sample, session_id, phase_id, started_at: start, last_at: now });
        Ok(())
    }

    /// Stop extending the current event (session ended or paused). The row keeps
    /// the end time of its last sample.
    pub fn finish(&mut self) {
        self.open = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: i64 = 1_700_000_000_000;
    const S: i64 = 1_000;

    fn setup() -> (Connection, i64, i64) {
        let mut conn = Connection::open_in_memory().unwrap();
        db::migrate(&mut conn).unwrap();
        let session = db::insert_session(&conn, T0, 25, 5, None).unwrap();
        let phase = db::insert_phase(&conn, session, "focus", T0).unwrap();
        (conn, session, phase)
    }

    fn app(name: &str, title: &str) -> Sample {
        Sample { app: name.into(), title: Some(title.into()), domain: None, category: "neutral".into() }
    }

    /// (app, started_at, ended_at) of every event, oldest first.
    fn events(conn: &Connection) -> Vec<(String, i64, i64)> {
        db::events_for_session(conn, 1)
            .unwrap()
            .into_iter()
            .map(|e| (e.app, e.started_at, e.ended_at))
            .collect()
    }

    #[test]
    fn identical_samples_merge_and_changes_split_without_gaps() {
        let (conn, s, p) = setup();
        let mut r = Recorder::default();
        for t in [0, 2, 4, 6] {
            r.record(&conn, T0 + t * S, s, p, app("Code.exe", "main.rs"), T0 + t * S).unwrap();
        }
        r.record(&conn, T0 + 8 * S, s, p, app("chrome.exe", "Moodle"), T0 + 8 * S).unwrap();
        r.record(&conn, T0 + 10 * S, s, p, app("chrome.exe", "Moodle"), T0 + 10 * S).unwrap();

        assert_eq!(
            events(&conn),
            vec![
                ("Code.exe".into(), T0, T0 + 8 * S),
                ("chrome.exe".into(), T0 + 8 * S, T0 + 10 * S),
            ]
        );
    }

    #[test]
    fn a_title_change_starts_a_new_event() {
        let (conn, s, p) = setup();
        let mut r = Recorder::default();
        r.record(&conn, T0, s, p, app("Code.exe", "a.rs"), T0).unwrap();
        r.record(&conn, T0 + 2 * S, s, p, app("Code.exe", "b.rs"), T0 + 2 * S).unwrap();
        assert_eq!(events(&conn).len(), 2);
    }

    #[test]
    fn idle_is_backdated_to_the_last_input() {
        let (conn, s, p) = setup();
        let mut r = Recorder::default();
        let mut t = 0;
        while t <= 130 {
            r.record(&conn, T0 + t * S, s, p, app("Code.exe", "main.rs"), T0 + t * S).unwrap();
            t += 2;
        }
        // At 132 s the tracker sees 2 min without input: last input was at 12 s.
        r.record(&conn, T0 + 132 * S, s, p, Sample::idle(), T0 + 12 * S).unwrap();

        assert_eq!(
            events(&conn),
            vec![("Code.exe".into(), T0, T0 + 12 * S), ("(idle)".into(), T0 + 12 * S, T0 + 132 * S)]
        );
    }

    #[test]
    fn a_gap_is_not_filled_in() {
        let (conn, s, p) = setup();
        let mut r = Recorder::default();
        r.record(&conn, T0, s, p, app("Code.exe", "main.rs"), T0).unwrap();
        r.record(&conn, T0 + 2 * S, s, p, app("Code.exe", "main.rs"), T0 + 2 * S).unwrap();
        // PC slept for 5 minutes; same app afterwards.
        r.record(&conn, T0 + 302 * S, s, p, app("Code.exe", "main.rs"), T0 + 302 * S).unwrap();

        assert_eq!(
            events(&conn),
            vec![("Code.exe".into(), T0, T0 + 2 * S), ("Code.exe".into(), T0 + 302 * S, T0 + 302 * S)]
        );
    }

    #[test]
    fn a_new_phase_starts_a_new_event() {
        let (conn, s, p) = setup();
        let p2 = db::insert_phase(&conn, s, "break", T0 + 4 * S).unwrap();
        let mut r = Recorder::default();
        r.record(&conn, T0, s, p, app("Code.exe", "main.rs"), T0).unwrap();
        r.record(&conn, T0 + 4 * S, s, p2, app("Code.exe", "main.rs"), T0 + 4 * S).unwrap();
        assert_eq!(events(&conn).len(), 2);
    }

    #[test]
    fn after_finish_the_next_sample_starts_fresh() {
        let (conn, s, p) = setup();
        let mut r = Recorder::default();
        r.record(&conn, T0, s, p, app("Code.exe", "main.rs"), T0).unwrap();
        r.record(&conn, T0 + 2 * S, s, p, app("Code.exe", "main.rs"), T0 + 2 * S).unwrap();
        r.finish(); // paused
        r.record(&conn, T0 + 60 * S, s, p, app("Code.exe", "main.rs"), T0 + 60 * S).unwrap();

        assert_eq!(
            events(&conn),
            vec![("Code.exe".into(), T0, T0 + 2 * S), ("Code.exe".into(), T0 + 60 * S, T0 + 60 * S)]
        );
    }
}
