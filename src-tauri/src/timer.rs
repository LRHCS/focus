//! Study-session timer: the state machine behind the mini window.
//!
//! ```text
//! focus ──(time up)──▶ break ──(time up)──▶ waiting ──(click "Start focus")──▶ focus …
//!                        └──────────(click "Skip break")────────────────────▶ focus
//! ```
//! After enough focus the break is a longer one (`LongRest`).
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
use crate::live::{self, Live};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

const MINUTE_MS: i64 = 60_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")] // serialised to JS as "focus" / "break" / "waiting"
pub enum PhaseKind {
    Focus,
    Break,
    /// Break is over; waiting for the user to start the next focus block.
    Waiting,
}

impl PhaseKind {
    pub fn as_str(self) -> &'static str {
        match self {
            PhaseKind::Focus => "focus",
            PhaseKind::Break => "break",
            PhaseKind::Waiting => "waiting",
        }
    }

    /// From the `phases` table, which allows only these three.
    pub fn parse(s: &str) -> PhaseKind {
        match s {
            "focus" => PhaseKind::Focus,
            "break" => PhaseKind::Break,
            _ => PhaseKind::Waiting,
        }
    }
}

/// The longer rest: `min` minutes long, once you've focused for `after` minutes
/// since the last one. `after: 0` = never (the default).
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct LongRest {
    pub min: i64,
    pub after: i64,
}

impl LongRest {
    pub fn is_valid(self) -> bool {
        (0..=120).contains(&self.min) && (0..=600).contains(&self.after) && (self.after == 0 || self.min > 0)
    }

    /// Is the rest after `blocks_done` finished focus blocks a longer one? Counts
    /// whole blocks, so every PC in the session gets the same answer.
    /// Mirrored in src/lib/timer.ts `stagesPerLongRest`.
    fn is_due(self, blocks_done: i64, focus_min: i64) -> bool {
        // Blocks needed to reach `after`, rounded up: 100 min = 4 × 25 or 2 × 90.
        let blocks = (self.after + focus_min - 1) / focus_min;
        self.after > 0 && blocks_done > 0 && blocks_done % blocks == 0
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
    long_rest: LongRest,
    task_label: Option<String>,
    phase: Phase,
    focus_blocks_done: i64,
    /// The most recently finished focus block. The mini timer shows its
    /// measured score (computed from the tracked data, not self-rated).
    last_focus_phase: Option<i64>,
}

impl Session {
    /// Length of the rest after the focus blocks done so far.
    fn rest_min(&self) -> i64 {
        if self.long_rest.is_due(self.focus_blocks_done, self.focus_min) { self.long_rest.min } else { self.break_min }
    }

    fn duration_ms(&self, kind: PhaseKind) -> Option<i64> {
        match kind {
            PhaseKind::Focus => Some(self.focus_min * MINUTE_MS),
            PhaseKind::Break => Some(self.rest_min() * MINUTE_MS),
            PhaseKind::Waiting => None,
        }
    }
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
    pub long_rest: LongRest,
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
    pub last_focus_phase: Option<i64>,
}

/// The timer. `session` is `None` when no study session is running.
#[derive(Default)]
pub struct Timer {
    session: Option<Session>,
    /// How often you changed the session here (start, pause, …, end), so the app
    /// can tell whether your other PCs still have to hear about it.
    clicks: u64,
}

impl Timer {
    pub fn is_running(&self) -> bool {
        self.session.is_some()
    }

    /// Length of the current rest.
    pub fn rest_min(&self) -> i64 {
        self.session.as_ref().map_or(0, Session::rest_min)
    }

    /// Start a new study session with a focus block. Ignored if one is already running.
    pub fn start(
        &mut self,
        conn: &Connection,
        now: i64,
        focus_min: i64,
        break_min: i64,
        long_rest: LongRest,
        task_label: Option<String>,
    ) -> rusqlite::Result<()> {
        if self.session.is_some() {
            return Ok(());
        }
        let id = db::insert_session(conn, now, focus_min, break_min, task_label.as_deref())?;
        db::set_long_rest(conn, id, long_rest)?;
        let phase_id = db::insert_phase(conn, id, PhaseKind::Focus.as_str(), now)?;
        self.clicks += 1;
        self.session = Some(Session {
            id,
            focus_min,
            break_min,
            long_rest,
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
            last_focus_phase: None,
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
                s.focus_blocks_done += 1; // first: the length of the rest depends on it
                switch_to(conn, s, PhaseKind::Break, end, true)?;
                s.last_focus_phase = Some(finished);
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
        self.clicks += 1;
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
                self.clicks += 1;
            }
        }
    }

    pub fn resume(&mut self, now: i64) {
        if let Some(s) = self.session.as_mut() {
            // `take()` moves the value out and leaves `None` behind.
            if let Some(since) = s.phase.paused_since.take() {
                s.phase.paused_ms += now - since;
                self.clicks += 1;
            }
        }
    }

    /// A session started without a label takes the name of its first task.
    pub fn name_if_unnamed(&mut self, conn: &Connection, label: &str) -> rusqlite::Result<()> {
        if let Some(s) = self.session.as_mut().filter(|s| s.task_label.is_none()) {
            db::set_session_label(conn, s.id, label)?;
            s.task_label = Some(label.to_string());
            self.clicks += 1;
        }
        Ok(())
    }

    /// End the session. Returns its id so the UI can open the report.
    pub fn end(&mut self, conn: &Connection, now: i64) -> rusqlite::Result<Option<i64>> {
        let ended = self.leave(conn, now)?;
        self.clicks += u64::from(ended.is_some());
        Ok(ended)
    }

    /// The app is quitting: end the session here, but that's no "End" for your
    /// other PCs (src/lib/live.ts `decide`).
    pub fn leave(&mut self, conn: &Connection, now: i64) -> rusqlite::Result<Option<i64>> {
        let Some(s) = self.session.take() else { return Ok(None) };
        let completed = false; // the current phase was cut short
        db::close_phase(conn, s.phase.id, now, s.phase.total_paused(now), completed)?;
        db::end_session(conn, s.id, now)?;
        Ok(Some(s.id))
    }

    // ---------- shared with your other PCs (live.rs) ----------

    pub fn clicks(&self) -> u64 {
        self.clicks
    }

    /// The session as your other PCs need it: the running one, or the last one that ended here.
    pub fn live(&self, conn: &Connection) -> rusqlite::Result<Option<Live>> {
        let mut live = live::latest(conn)?;
        // Pauses of the current phase are only written down when it ends.
        if let (Some(s), Some(l)) = (&self.session, &mut live) {
            l.paused_since = s.phase.paused_since;
            if let Some(phase) = l.phases.last_mut() {
                phase.paused_ms = s.phase.paused_ms;
            }
        }
        Ok(live)
    }

    /// Do what the shared session says: join it, pause, go on, or end.
    /// Returns the id of this PC's copy.
    pub fn follow(&mut self, conn: &Connection, now: i64, live: &Live) -> rusqlite::Result<i64> {
        let (id, phase_ids) = live::save(conn, self.session.as_ref().map(|s| s.id), live)?;
        let done = |p: &live::LivePhase| p.kind == PhaseKind::Focus && p.completed;
        let current = live.phases.last().zip(phase_ids.last()).filter(|_| live.ended_at.is_none());
        self.session = current.map(|(p, &phase_id)| {
            let mut s = Session {
                id,
                focus_min: live.focus_min,
                break_min: live.break_min,
                long_rest: live.long_rest,
                task_label: live.label.clone(),
                phase: Phase {
                    id: phase_id,
                    kind: p.kind,
                    started_at: p.started_at,
                    duration_ms: None, // set below: it depends on the blocks done
                    paused_ms: p.paused_ms,
                    paused_since: live.paused_since,
                },
                focus_blocks_done: live.phases.iter().filter(|p| done(p)).count() as i64,
                last_focus_phase: live.phases.iter().zip(&phase_ids).rfind(|(p, _)| done(p)).map(|(_, &id)| id),
            };
            s.phase.duration_ms = s.duration_ms(p.kind);
            s
        });
        // Phases that ran out since the last click.
        while self.tick(conn, now)?.is_some() {}
        Ok(id)
    }

    pub fn snapshot(&self, now: i64) -> Option<Snapshot> {
        let s = self.session.as_ref()?; // `?` on an Option: return None if there's no session
        let paused = s.phase.paused_since.is_some();
        let ends_at = s.phase.ends_at(now);
        Some(Snapshot {
            session_id: s.id,
            focus_min: s.focus_min,
            break_min: s.break_min,
            long_rest: s.long_rest,
            task_label: s.task_label.clone(),
            kind: s.phase.kind,
            phase_id: s.phase.id,
            phase_started_at: s.phase.started_at,
            ends_at: if paused { None } else { ends_at },
            paused,
            remaining_ms: ends_at.map(|e| (e - now).max(0)),
            focus_blocks_done: s.focus_blocks_done,
            last_focus_phase: s.last_focus_phase,
        })
    }
}

/// Close the current phase at `at` and open a phase of kind `next` starting at `at`.
fn switch_to(conn: &Connection, s: &mut Session, next: PhaseKind, at: i64, completed: bool) -> rusqlite::Result<()> {
    db::close_phase(conn, s.phase.id, at, s.phase.total_paused(at), completed)?;
    let id = db::insert_phase(conn, s.id, next.as_str(), at)?;
    let duration_ms = s.duration_ms(next);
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
    fn unnamed_session_takes_the_first_task_name_only() {
        let (conn, mut t) = setup();
        t.start(&conn, T0, 25, 5, LongRest::default(), None).unwrap();
        t.name_if_unnamed(&conn, "DiMa Aufgabe W09").unwrap();
        t.name_if_unnamed(&conn, "AuD Bonus W10").unwrap(); // already named: unchanged
        let snap = t.snapshot(T0).unwrap();
        assert_eq!(snap.task_label.as_deref(), Some("DiMa Aufgabe W09"));
        let saved = db::get_session(&conn, snap.session_id).unwrap().session.task_label;
        assert_eq!(saved.as_deref(), Some("DiMa Aufgabe W09"));

        // A label you typed is never replaced.
        let (conn, mut t) = setup();
        t.start(&conn, T0, 25, 5, LongRest::default(), Some("Exam prep".into())).unwrap();
        t.name_if_unnamed(&conn, "DiMa Aufgabe W09").unwrap();
        assert_eq!(t.snapshot(T0).unwrap().task_label.as_deref(), Some("Exam prep"));
    }

    #[test]
    fn focus_then_break_then_waiting_with_exact_timestamps() {
        let (conn, mut t) = setup();
        t.start(&conn, T0, 25, 5, LongRest::default(), Some("Analysis".into())).unwrap();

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
        t.start(&conn, T0, 25, 5, LongRest::default(), None).unwrap();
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
        t.start(&conn, T0, 25, 5, LongRest::default(), None).unwrap();
        t.tick(&conn, T0 + 25 * MIN).unwrap();
        t.start_focus(&conn, T0 + 26 * MIN).unwrap();

        assert_eq!(t.snapshot(T0 + 26 * MIN).unwrap().kind, PhaseKind::Focus);
        let p = phases(&conn, 1);
        assert_eq!(p[1], ("break".into(), T0 + 25 * MIN, Some(T0 + 26 * MIN), false));
        assert_eq!(p[2].0, "focus");
    }

    #[test]
    fn the_last_finished_focus_block_is_remembered() {
        let (conn, mut t) = setup();
        t.start(&conn, T0, 25, 5, LongRest::default(), None).unwrap();
        assert_eq!(t.snapshot(T0).unwrap().last_focus_phase, None);
        t.tick(&conn, T0 + 25 * MIN).unwrap();
        let first = t.snapshot(T0 + 25 * MIN).unwrap().last_focus_phase;
        assert_eq!(first, Some(1), "phase 1 was the focus block that just ended");
        // Still known during the break; replaced when the next block ends.
        t.tick(&conn, T0 + 30 * MIN).unwrap();
        t.start_focus(&conn, T0 + 31 * MIN).unwrap();
        t.tick(&conn, T0 + 56 * MIN).unwrap();
        assert_ne!(t.snapshot(T0 + 56 * MIN).unwrap().last_focus_phase, first);
    }

    #[test]
    fn long_sleep_chains_phases_correctly() {
        let (conn, mut t) = setup();
        t.start(&conn, T0, 25, 5, LongRest::default(), None).unwrap();
        // PC wakes up two hours later: two ticks catch up focus→break→waiting.
        let late = T0 + 120 * MIN;
        assert_eq!(t.tick(&conn, late).unwrap(), Some(Transition::FocusDone));
        assert_eq!(t.tick(&conn, late).unwrap(), Some(Transition::BreakDone));
        assert_eq!(phases(&conn, 1)[1].2, Some(T0 + 30 * MIN));
    }

    #[test]
    fn enough_focus_makes_the_next_rest_a_longer_one() {
        // How long the first rests are, clicking Start focus as soon as each is over.
        let rests = |focus_min: i64, long_rest: LongRest| -> Vec<i64> {
            let (conn, mut t) = setup();
            t.start(&conn, T0, focus_min, 5, long_rest, None).unwrap();
            let mut now = T0;
            (0..9)
                .map(|_| {
                    now += focus_min * MIN;
                    assert_eq!(t.tick(&conn, now).unwrap(), Some(Transition::FocusDone));
                    let rest = t.rest_min();
                    assert_eq!(t.tick(&conn, now + rest * MIN - 1).unwrap(), None);
                    now += rest * MIN;
                    assert_eq!(t.tick(&conn, now).unwrap(), Some(Transition::BreakDone));
                    t.start_focus(&conn, now).unwrap();
                    rest
                })
                .collect()
        };
        assert_eq!(rests(25, LongRest { min: 20, after: 100 }), [5, 5, 5, 20, 5, 5, 5, 20, 5]);
        assert_eq!(rests(90, LongRest { min: 30, after: 100 }), [5, 30, 5, 30, 5, 30, 5, 30, 5], "rounded up to whole blocks");
        assert_eq!(rests(120, LongRest { min: 30, after: 100 }), [30; 9], "one block is already enough");
        assert_eq!(rests(25, LongRest { min: 20, after: 0 }), [5; 9], "0 = never");
    }

    #[test]
    fn a_skipped_rest_still_counts_its_focus() {
        let (conn, mut t) = setup();
        t.start(&conn, T0, 25, 5, LongRest { min: 20, after: 50 }, None).unwrap();
        t.tick(&conn, T0 + 25 * MIN).unwrap();
        t.start_focus(&conn, T0 + 25 * MIN).unwrap();
        t.tick(&conn, T0 + 50 * MIN).unwrap();
        assert_eq!(t.snapshot(T0 + 50 * MIN).unwrap().ends_at, Some(T0 + 70 * MIN));
    }

    #[test]
    fn end_closes_the_current_phase_and_the_session() {
        let (conn, mut t) = setup();
        t.start(&conn, T0, 25, 5, LongRest::default(), None).unwrap();
        assert_eq!(t.end(&conn, T0 + 10 * MIN).unwrap(), Some(1));

        assert!(!t.is_running());
        let d = db::get_session(&conn, 1).unwrap();
        assert_eq!(d.session.ended_at, Some(T0 + 10 * MIN));
        assert_eq!(d.phases[0].ended_at, Some(T0 + 10 * MIN));
        assert!(!d.phases[0].completed);
    }
}
