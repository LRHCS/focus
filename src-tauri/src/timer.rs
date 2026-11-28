//! Study-session timer: the state machine behind the mini window.
//!
//! ```text
//! focus ──(time up)──▶ break ──(time up)──▶ waiting ──(click "Start focus")──▶ focus …
//!                        └──────────(click "Skip break")────────────────────▶ focus
//! ```
//! A session never ends on its own; it ends when the user clicks "End session".
//!
//! Every method takes `now` (Unix ms) as a parameter instead of reading the clock,
//! so the tests below can move time forward by hand.
//!
//! Rust notes:
//! - `Option<T>` is either `Some(value)` or `None` (Rust has no null).
//! - `let Some(x) = opt else { return ... };` unwraps an Option or leaves the function early.
//! - `&mut self` means the method may change the Timer; `&self` means read-only.

use crate::db;
use rusqlite::Connection;
use serde::Serialize;

const MINUTE_MS: i64 = 60_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")] // serialised to JS as "focus" / "break" / "waiting"
pub enum PhaseKind {
    Focus,
    Break,
    /// Break is over; waiting for the user to start the next focus block.
    Waiting,
}

impl PhaseKind {
    fn as_str(self) -> &'static str {
        match self {
            PhaseKind::Focus => "focus",
            PhaseKind::Break => "break",
            PhaseKind::Waiting => "waiting",
        }
    }
}

#[derive(Debug)]
struct Phase {
    id: i64, // row id in the `phases` table
    kind: PhaseKind,
    started_at: i64,
    /// Planned length. `None` for Waiting, which lasts until the user clicks.
    duration_ms: Option<i64>,
    /// Paused time from pauses that are already over.
    paused_ms: i64,
    /// While paused: when the current pause began.
    paused_since: Option<i64>,
}

impl Phase {
    fn total_paused(&self, now: i64) -> i64 {
        self.paused_ms + self.paused_since.map_or(0, |since| now - since)
    }

    /// When the phase ends. Pausing pushes this later.
    fn ends_at(&self, now: i64) -> Option<i64> {
        self.duration_ms.map(|d| self.started_at + d + self.total_paused(now))
    }
}

#[derive(Debug)]
struct Session {
    id: i64,
    focus_min: i64,
    break_min: i64,
    task_label: Option<String>,
    phase: Phase,
    focus_blocks_done: i64,
    /// Id of a finished focus phase that still waits for its 1–5 self-rating.
    pending_rating: Option<i64>,
}

/// What `tick` noticed, so the caller can notify the user.
#[derive(Debug, PartialEq, Eq)]
pub enum Transition {
    FocusDone,
    BreakDone,
}

/// Everything the UI needs to draw the timer. Sent to JS as JSON.
#[derive(Debug, Clone, Serialize)]
pub struct Snapshot {
    pub session_id: i64,
    pub focus_min: i64,
    pub break_min: i64,
    pub task_label: Option<String>,
    pub kind: PhaseKind,
    pub phase_id: i64,
    pub phase_started_at: i64,
    /// End time while running; `None` while paused or waiting.
    pub ends_at: Option<i64>,
    pub paused: bool,
    /// Remaining time at the moment of the snapshot (frozen while paused).
    pub remaining_ms: Option<i64>,
    pub focus_blocks_done: i64,
    pub pending_rating: Option<i64>,
}

/// The timer. `session` is `None` when no study session is running.
#[derive(Default)]
pub struct Timer {
    session: Option<Session>,
}

impl Timer {
    pub fn is_running(&self) -> bool {
        self.session.is_some()
    }

    pub fn break_min(&self) -> i64 {
        self.session.as_ref().map_or(0, |s| s.break_min)
    }

    /// Start a new study session with a focus block. Ignored if one is already running.
    pub fn start(
        &mut self,
        conn: &Connection,
        now: i64,
        focus_min: i64,
        break_min: i64,
        task_label: Option<String>,
    ) -> rusqlite::Result<()> {
        if self.session.is_some() {
            return Ok(());
        }
        let id = db::insert_session(conn, now, focus_min, break_min, task_label.as_deref())?;
        let phase_id = db::insert_phase(conn, id, PhaseKind::Focus.as_str(), now)?;
        self.session = Some(Session {
            id,
            focus_min,
            break_min,
            task_label,
            phase: Phase {
                id: phase_id,
                kind: PhaseKind::Focus,
                started_at: now,
                duration_ms: Some(focus_min * MINUTE_MS),
                paused_ms: 0,
                paused_since: None,
            },
            focus_blocks_done: 0,
            pending_rating: None,
        });
        Ok(())
    }

    /// Called a few times per second. Moves to the next phase when time is up.
    /// The new phase starts at the exact moment the old one ended (not at `now`),
    /// so timestamps stay correct even if the PC was asleep.
    pub fn tick(&mut self, conn: &Connection, now: i64) -> rusqlite::Result<Option<Transition>> {
        let Some(s) = self.session.as_mut() else { return Ok(None) };
        if s.phase.paused_since.is_some() {
            return Ok(None);
        }
        let Some(end) = s.phase.ends_at(now) else { return Ok(None) }; // waiting never times out
        if now < end {
            return Ok(None);
        }
        match s.phase.kind {
            PhaseKind::Focus => {
                let finished = s.phase.id;
                switch_to(conn, s, PhaseKind::Break, end, true)?;
                s.focus_blocks_done += 1;
                s.pending_rating = Some(finished);
                Ok(Some(Transition::FocusDone))
            }
            PhaseKind::Break => {
                switch_to(conn, s, PhaseKind::Waiting, end, true)?;
                Ok(Some(Transition::BreakDone))
            }
            PhaseKind::Waiting => Ok(None),
        }
    }

    /// "Start focus" after a break, or "Skip break" during one.
    pub fn start_focus(&mut self, conn: &Connection, now: i64) -> rusqlite::Result<()> {
        let Some(s) = self.session.as_mut() else { return Ok(()) };
        match s.phase.kind {
            PhaseKind::Break => switch_to(conn, s, PhaseKind::Focus, now, false), // skipped = not completed
            PhaseKind::Waiting => switch_to(conn, s, PhaseKind::Focus, now, true),
            PhaseKind::Focus => Ok(()),
        }
    }

    pub fn pause(&mut self, now: i64) {
        if let Some(s) = self.session.as_mut() {
            if s.phase.kind != PhaseKind::Waiting && s.phase.paused_since.is_none() {
                s.phase.paused_since = Some(now);
            }
        }
    }

    pub fn resume(&mut self, now: i64) {
        if let Some(s) = self.session.as_mut() {
            // `take()` moves the value out and leaves `None` behind.
            if let Some(since) = s.phase.paused_since.take() {
                s.phase.paused_ms += now - since;
            }
        }
    }

    /// Store (Some) or skip (None) the self-rating for a finished focus block.
    pub fn rate(&mut self, conn: &Connection, phase_id: i64, rating: Option<i64>) -> rusqlite::Result<()> {
        let Some(s) = self.session.as_mut() else { return Ok(()) };
        if s.pending_rating == Some(phase_id) {
            if let Some(r) = rating {
                db::set_rating(conn, phase_id, r.clamp(1, 5))?;
            }
            s.pending_rating = None;
        }
        Ok(())
    }

    /// End the session. Returns its id so the UI can open the report.
    pub fn end(&mut self, conn: &Connection, now: i64) -> rusqlite::Result<Option<i64>> {
        let Some(s) = self.session.take() else { return Ok(None) };
        let completed = false; // the current phase was cut short
        db::close_phase(conn, s.phase.id, now, s.phase.total_paused(now), completed)?;
        db::end_session(conn, s.id, now)?;
        Ok(Some(s.id))
    }

    pub fn snapshot(&self, now: i64) -> Option<Snapshot> {
        let s = self.session.as_ref()?; // `?` on an Option: return None if there's no session
        let paused = s.phase.paused_since.is_some();
        let ends_at = s.phase.ends_at(now);
        Some(Snapshot {
            session_id: s.id,
            focus_min: s.focus_min,
            break_min: s.break_min,
            task_label: s.task_label.clone(),
            kind: s.phase.kind,
            phase_id: s.phase.id,
            phase_started_at: s.phase.started_at,
            ends_at: if paused { None } else { ends_at },
            paused,
            remaining_ms: ends_at.map(|e| (e - now).max(0)),
            focus_blocks_done: s.focus_blocks_done,
            pending_rating: s.pending_rating,
        })
    }
}

/// Close the current phase at `at` and open a phase of kind `next` starting at `at`.
fn switch_to(conn: &Connection, s: &mut Session, next: PhaseKind, at: i64, completed: bool) -> rusqlite::Result<()> {
    db::close_phase(conn, s.phase.id, at, s.phase.total_paused(at), completed)?;
    let id = db::insert_phase(conn, s.id, next.as_str(), at)?;
    let duration_ms = match next {
        PhaseKind::Focus => Some(s.focus_min * MINUTE_MS),
        PhaseKind::Break => Some(s.break_min * MINUTE_MS),
        PhaseKind::Waiting => None,
    };
    s.phase = Phase { id, kind: next, started_at: at, duration_ms, paused_ms: 0, paused_since: None };
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const T0: i64 = 1_700_000_000_000;
    const MIN: i64 = MINUTE_MS;

    fn setup() -> (Connection, Timer) {
        let mut conn = Connection::open_in_memory().unwrap();
        db::migrate(&mut conn).unwrap();
        (conn, Timer::default())
    }

    /// (kind, started_at, ended_at, completed) of every phase, oldest first.
    fn phases(conn: &Connection, session_id: i64) -> Vec<(String, i64, Option<i64>, bool)> {
        db::get_session(conn, session_id)
            .unwrap()
            .phases
            .into_iter()
            .map(|p| (p.kind, p.started_at, p.ended_at, p.completed))
            .collect()
    }

    #[test]
    fn focus_then_break_then_waiting_with_exact_timestamps() {
        let (conn, mut t) = setup();
        t.start(&conn, T0, 25, 5, Some("Analysis".into())).unwrap();

        assert_eq!(t.tick(&conn, T0 + 25 * MIN - 1).unwrap(), None);
        // Tick arrives 300 ms late; the break must still start exactly at T0 + 25 min.
        assert_eq!(t.tick(&conn, T0 + 25 * MIN + 300).unwrap(), Some(Transition::FocusDone));
        assert_eq!(t.tick(&conn, T0 + 30 * MIN).unwrap(), Some(Transition::BreakDone));
        // Waiting never times out.
        assert_eq!(t.tick(&conn, T0 + 300 * MIN).unwrap(), None);

        let snap = t.snapshot(T0 + 31 * MIN).unwrap();
        assert_eq!(snap.kind, PhaseKind::Waiting);
        assert_eq!(snap.focus_blocks_done, 1);
        assert_eq!(
            phases(&conn, snap.session_id),
            vec![
                ("focus".into(), T0, Some(T0 + 25 * MIN), true),
                ("break".into(), T0 + 25 * MIN, Some(T0 + 30 * MIN), true),
                ("waiting".into(), T0 + 30 * MIN, None, false),
            ]
        );
    }

    #[test]
    fn pause_pushes_the_end_back() {
        let (conn, mut t) = setup();
        t.start(&conn, T0, 25, 5, None).unwrap();
        t.pause(T0 + 10 * MIN);
        assert_eq!(t.tick(&conn, T0 + 26 * MIN).unwrap(), None, "no transition while paused");
        assert_eq!(t.snapshot(T0 + 26 * MIN).unwrap().remaining_ms, Some(15 * MIN), "remaining is frozen");
        t.resume(T0 + 15 * MIN + 2 * MIN); // paused for 7 minutes in total

        assert_eq!(t.tick(&conn, T0 + 32 * MIN - 1).unwrap(), None);
        assert_eq!(t.tick(&conn, T0 + 32 * MIN).unwrap(), Some(Transition::FocusDone));
        let d = db::get_session(&conn, 1).unwrap();
        assert_eq!(d.phases[0].paused_ms, 7 * MIN);
    }

    #[test]
    fn skip_break_marks_it_not_completed_and_starts_focus() {
        let (conn, mut t) = setup();
        t.start(&conn, T0, 25, 5, None).unwrap();
        t.tick(&conn, T0 + 25 * MIN).unwrap();
        t.start_focus(&conn, T0 + 26 * MIN).unwrap();

        assert_eq!(t.snapshot(T0 + 26 * MIN).unwrap().kind, PhaseKind::Focus);
        let p = phases(&conn, 1);
        assert_eq!(p[1], ("break".into(), T0 + 25 * MIN, Some(T0 + 26 * MIN), false));
        assert_eq!(p[2].0, "focus");
    }

    #[test]
    fn rating_is_saved_once_for_the_finished_block() {
        let (conn, mut t) = setup();
        t.start(&conn, T0, 25, 5, None).unwrap();
        t.tick(&conn, T0 + 25 * MIN).unwrap();
        let pending = t.snapshot(T0 + 25 * MIN).unwrap().pending_rating.unwrap();

        t.rate(&conn, pending, Some(4)).unwrap();
        t.rate(&conn, pending, Some(1)).unwrap(); // second answer is ignored

        assert_eq!(t.snapshot(T0 + 26 * MIN).unwrap().pending_rating, None);
        assert_eq!(db::get_session(&conn, 1).unwrap().phases[0].self_rating, Some(4));
    }

    #[test]
    fn long_sleep_chains_phases_correctly() {
        let (conn, mut t) = setup();
        t.start(&conn, T0, 25, 5, None).unwrap();
        // PC wakes up two hours later: two ticks catch up focus→break→waiting.
        let late = T0 + 120 * MIN;
        assert_eq!(t.tick(&conn, late).unwrap(), Some(Transition::FocusDone));
        assert_eq!(t.tick(&conn, late).unwrap(), Some(Transition::BreakDone));
        assert_eq!(phases(&conn, 1)[1].2, Some(T0 + 30 * MIN));
    }

    #[test]
    fn end_closes_the_current_phase_and_the_session() {
        let (conn, mut t) = setup();
        t.start(&conn, T0, 25, 5, None).unwrap();
        assert_eq!(t.end(&conn, T0 + 10 * MIN).unwrap(), Some(1));

        assert!(!t.is_running());
        let d = db::get_session(&conn, 1).unwrap();
        assert_eq!(d.session.ended_at, Some(T0 + 10 * MIN));
        assert_eq!(d.phases[0].ended_at, Some(T0 + 10 * MIN));
        assert!(!d.phases[0].completed);
    }
}
