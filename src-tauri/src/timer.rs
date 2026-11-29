//! Study-session timer: the state machine behind the mini window.
//!
//! ```text
//! focus ──(time up)──▶ break ──(time up)──▶ waiting ──(click "Start focus")──▶ focus …
//!                        └──────────(click "Skip break")────────────────────▶ focus
//! ```
//! A session never ends on its own; it ends when the user clicks "End session".
//!
//! Study rooms (Focus Social, milestone 12): the host's timer runs as usual. A
//! member's timer follows it (`join`, `follow`): it copies the host's phase and
//! end time, so both PCs switch phases at the same moment on their own, and only
//! the host's clicks (pause, skip, start focus) have to travel over the network.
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

/// The study room this session is part of.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoomRole {
    /// The room's join code, shown in the mini window.
    pub code: String,
    /// The host runs the timer; members follow it.
    pub host: bool,
}

/// The host's current phase, as members receive it. Times are Unix ms.
#[derive(Debug, Clone, Deserialize)]
pub struct Follow {
    pub kind: PhaseKind,
    pub started_at: i64,
    /// While running: when the phase ends. `None` while paused or waiting.
    pub ends_at: Option<i64>,
    pub paused: bool,
    /// While paused: the time left.
    pub remaining_ms: Option<i64>,
}

/// Two host start times closer than this are the same phase.
const SAME_PHASE_MS: i64 = 1_000;

impl Follow {
    /// The host's row comes from someone else's app, so check it before using it:
    /// started within the last day (and not in the future, beyond a minute of clock
    /// difference), ending or with time left within a 3-hour phase from now. (Also
    /// keeps the arithmetic in `align` far away from i64 overflow.)
    fn is_sane(&self, now: i64) -> bool {
        const DAY_MS: i64 = 24 * 60 * MINUTE_MS;
        const MAX_PHASE_MS: i64 = 180 * MINUTE_MS;
        (now - DAY_MS..=now + MINUTE_MS).contains(&self.started_at)
            && self.ends_at.is_none_or(|e| (now - DAY_MS..=now + MAX_PHASE_MS).contains(&e))
            && self.remaining_ms.is_none_or(|r| (0..=MAX_PHASE_MS).contains(&r))
    }
}

#[derive(Debug)]
struct Session {
    id: i64,
    focus_min: i64,
    break_min: i64,
    task_label: Option<String>,
    phase: Phase,
    room: Option<RoomRole>,
    /// Members only: when the host's copy of the current phase started. Can be
    /// earlier than `phase.started_at` (if you joined midway), and tells a new
    /// host update from an old one that arrives late.
    host_started_at: i64,
    focus_blocks_done: i64,
    /// The most recently finished focus block. The mini timer shows its
    /// measured score (computed from the tracked data, not self-rated).
    last_focus_phase: Option<i64>,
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
    pub last_focus_phase: Option<i64>,
    pub room: Option<RoomRole>,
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

    /// In someone else's room: the host runs the timer, so pause/skip are refused.
    pub fn is_member(&self) -> bool {
        self.session.as_ref().and_then(|s| s.room.as_ref()).is_some_and(|r| !r.host)
    }

    pub fn in_room(&self) -> bool {
        self.session.as_ref().is_some_and(|s| s.room.is_some())
    }

    /// Make the running session the host of a room.
    pub fn host_room(&mut self, code: String) {
        if let Some(s) = self.session.as_mut() {
            s.room = Some(RoomRole { code, host: true });
        }
    }

    /// Start a session inside someone else's room, already in the host's phase.
    /// Ignored if a session is already running.
    pub fn join(
        &mut self,
        conn: &Connection,
        now: i64,
        focus_min: i64,
        break_min: i64,
        task_label: Option<String>,
        code: String,
        f: &Follow,
    ) -> rusqlite::Result<()> {
        if self.session.is_some() || !f.is_sane(now) {
            return Ok(());
        }
        let id = db::insert_session(conn, now, focus_min, break_min, task_label.as_deref())?;
        let phase_id = db::insert_phase(conn, id, f.kind.as_str(), now)?;
        let mut s = Session {
            id,
            focus_min,
            break_min,
            task_label,
            // You joined now, so your phase starts now (only your own time counts).
            phase: Phase { id: phase_id, kind: f.kind, started_at: now, duration_ms: None, paused_ms: 0, paused_since: None },
            room: Some(RoomRole { code, host: false }),
            host_started_at: f.started_at,
            focus_blocks_done: 0,
            last_focus_phase: None,
        };
        align(&mut s, f, now);
        self.session = Some(s);
        Ok(())
    }

    /// Members: catch up with the host's phase. Updates older than the phase you
    /// are in are ignored (your timer already moved on by itself).
    pub fn follow(&mut self, conn: &Connection, now: i64, f: &Follow) -> rusqlite::Result<()> {
        let Some(s) = self.session.as_mut().filter(|s| s.room.as_ref().is_some_and(|r| !r.host)) else { return Ok(()) };
        if !f.is_sane(now) {
            return Ok(());
        }
        if f.started_at < s.host_started_at - SAME_PHASE_MS {
            return Ok(()); // late, out-of-date update
        }
        let new_phase = f.kind != s.phase.kind || f.started_at > s.host_started_at + SAME_PHASE_MS;
        if new_phase {
            // Switch when the host did, but never before your own phase began or in the future.
            let at = f.started_at.clamp(s.phase.started_at, now);
            // A phase counts as completed if it ran out (not skipped by the host).
            let completed = match s.phase.kind {
                PhaseKind::Waiting => true,
                _ => s.phase.ends_at(at).is_some_and(|end| at >= end - SAME_PHASE_MS),
            };
            let was_focus = s.phase.kind == PhaseKind::Focus;
            let finished = s.phase.id;
            switch_to(conn, s, f.kind, at, completed)?;
            if was_focus && completed {
                s.focus_blocks_done += 1;
                s.last_focus_phase = Some(finished);
            }
            s.host_started_at = f.started_at;
        }
        align(s, f, now);
        Ok(())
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
            room: None,
            host_started_at: now,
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
                switch_to(conn, s, PhaseKind::Break, end, true)?;
                s.focus_blocks_done += 1;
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

    /// A session started without a label takes the name of its first task.
    pub fn name_if_unnamed(&mut self, conn: &Connection, label: &str) -> rusqlite::Result<()> {
        if let Some(s) = self.session.as_mut().filter(|s| s.task_label.is_none()) {
            db::set_session_label(conn, s.id, label)?;
            s.task_label = Some(label.to_string());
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
            last_focus_phase: s.last_focus_phase,
            room: s.room.clone(),
        })
    }
}

/// Copy the host's pause state and end time onto the current phase.
fn align(s: &mut Session, f: &Follow, now: i64) {
    let p = &mut s.phase;
    if f.paused && p.paused_since.is_none() && p.kind != PhaseKind::Waiting {
        p.paused_since = Some(now);
    } else if !f.paused {
        if let Some(since) = p.paused_since.take() {
            p.paused_ms += now - since;
        }
    }
    let host_end = if f.paused { f.remaining_ms.map(|r| now + r) } else { f.ends_at };
    p.duration_ms = match p.kind {
        PhaseKind::Waiting => None,
        // ends_at = started_at + duration + paused  →  solve for duration.
        _ => host_end.map(|end| (end - p.started_at - p.total_paused(now)).max(0)).or(p.duration_ms),
    };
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
    s.host_started_at = at;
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
        t.start(&conn, T0, 25, 5, None).unwrap();
        t.name_if_unnamed(&conn, "DiMa Aufgabe W09").unwrap();
        t.name_if_unnamed(&conn, "AuD Bonus W10").unwrap(); // already named: unchanged
        let snap = t.snapshot(T0).unwrap();
        assert_eq!(snap.task_label.as_deref(), Some("DiMa Aufgabe W09"));
        let saved = db::get_session(&conn, snap.session_id).unwrap().session.task_label;
        assert_eq!(saved.as_deref(), Some("DiMa Aufgabe W09"));

        // A label you typed is never replaced.
        let (conn, mut t) = setup();
        t.start(&conn, T0, 25, 5, Some("Exam prep".into())).unwrap();
        t.name_if_unnamed(&conn, "DiMa Aufgabe W09").unwrap();
        assert_eq!(t.snapshot(T0).unwrap().task_label.as_deref(), Some("Exam prep"));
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
    fn the_last_finished_focus_block_is_remembered() {
        let (conn, mut t) = setup();
        t.start(&conn, T0, 25, 5, None).unwrap();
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
        t.start(&conn, T0, 25, 5, None).unwrap();
        // PC wakes up two hours later: two ticks catch up focus→break→waiting.
        let late = T0 + 120 * MIN;
        assert_eq!(t.tick(&conn, late).unwrap(), Some(Transition::FocusDone));
        assert_eq!(t.tick(&conn, late).unwrap(), Some(Transition::BreakDone));
        assert_eq!(phases(&conn, 1)[1].2, Some(T0 + 30 * MIN));
    }

    // ---------- rooms ----------

    fn host(kind: PhaseKind, started_at: i64, ends_at: Option<i64>) -> Follow {
        Follow { kind, started_at, ends_at, paused: false, remaining_ms: None }
    }

    #[test]
    fn joining_midway_ends_with_the_host_and_switches_on_its_own() {
        let (conn, mut t) = setup();
        // Host started focus at T0 (25 min); you join 10 minutes in.
        t.join(&conn, T0 + 10 * MIN, 25, 5, Some("Linalg".into()), "K7Q2PX".into(), &host(PhaseKind::Focus, T0, Some(T0 + 25 * MIN)))
            .unwrap();
        let snap = t.snapshot(T0 + 10 * MIN).unwrap();
        assert_eq!(snap.ends_at, Some(T0 + 25 * MIN), "same end as the host");
        assert!(t.is_member() && t.in_room());

        // No network needed for the switch: your own tick does it at T0 + 25 min.
        assert_eq!(t.tick(&conn, T0 + 25 * MIN).unwrap(), Some(Transition::FocusDone));
        // The host's old "focus" row arriving late changes nothing.
        t.follow(&conn, T0 + 25 * MIN + 500, &host(PhaseKind::Focus, T0, Some(T0 + 25 * MIN))).unwrap();
        let snap = t.snapshot(T0 + 26 * MIN).unwrap();
        assert_eq!(snap.kind, PhaseKind::Break);
        assert_eq!(snap.ends_at, Some(T0 + 30 * MIN));
        // Your focus counts from when you joined.
        assert_eq!(phases(&conn, snap.session_id)[0], ("focus".into(), T0 + 10 * MIN, Some(T0 + 25 * MIN), true));
    }

    #[test]
    fn members_copy_the_hosts_pause_and_skip() {
        let (conn, mut t) = setup();
        t.join(&conn, T0, 25, 5, None, "K7Q2PX".into(), &host(PhaseKind::Focus, T0, Some(T0 + 25 * MIN))).unwrap();

        // Host pauses 5 min in with 20 min left; resumes at 8 min.
        let paused = Follow { kind: PhaseKind::Focus, started_at: T0, ends_at: None, paused: true, remaining_ms: Some(20 * MIN) };
        t.follow(&conn, T0 + 5 * MIN + 400, &paused).unwrap();
        let snap = t.snapshot(T0 + 6 * MIN).unwrap();
        assert!(snap.paused);
        assert_eq!(snap.remaining_ms, Some(20 * MIN));
        t.follow(&conn, T0 + 8 * MIN, &host(PhaseKind::Focus, T0, Some(T0 + 28 * MIN))).unwrap();
        assert_eq!(t.snapshot(T0 + 9 * MIN).unwrap().ends_at, Some(T0 + 28 * MIN));

        // Break, then the host skips it after 2 minutes.
        t.tick(&conn, T0 + 28 * MIN).unwrap();
        t.follow(&conn, T0 + 30 * MIN + 300, &host(PhaseKind::Focus, T0 + 30 * MIN, Some(T0 + 55 * MIN))).unwrap();
        let snap = t.snapshot(T0 + 31 * MIN).unwrap();
        assert_eq!(snap.kind, PhaseKind::Focus);
        assert_eq!(snap.ends_at, Some(T0 + 55 * MIN));
        assert_eq!(snap.focus_blocks_done, 1);
        let p = phases(&conn, snap.session_id);
        assert_eq!(p[1], ("break".into(), T0 + 28 * MIN, Some(T0 + 30 * MIN), false), "skipped = not completed");
    }

    #[test]
    fn members_start_focus_when_the_host_does() {
        let (conn, mut t) = setup();
        t.join(&conn, T0, 25, 5, None, "K7Q2PX".into(), &host(PhaseKind::Break, T0 - MIN, Some(T0 + 4 * MIN))).unwrap();
        assert_eq!(t.tick(&conn, T0 + 4 * MIN).unwrap(), Some(Transition::BreakDone));
        // You wait until the host clicks "Start focus".
        assert_eq!(t.snapshot(T0 + 9 * MIN).unwrap().kind, PhaseKind::Waiting);
        t.follow(&conn, T0 + 10 * MIN, &host(PhaseKind::Focus, T0 + 10 * MIN, Some(T0 + 35 * MIN))).unwrap();
        let snap = t.snapshot(T0 + 10 * MIN).unwrap();
        assert_eq!(snap.kind, PhaseKind::Focus);
        assert_eq!(snap.ends_at, Some(T0 + 35 * MIN));
        let p = phases(&conn, snap.session_id);
        assert_eq!(p[1], ("waiting".into(), T0 + 4 * MIN, Some(T0 + 10 * MIN), true));
    }

    #[test]
    fn only_members_follow_and_the_host_keeps_its_own_timer() {
        let (conn, mut t) = setup();
        t.start(&conn, T0, 25, 5, None).unwrap();
        t.host_room("K7Q2PX".into());
        assert!(t.in_room() && !t.is_member());
        t.follow(&conn, T0 + MIN, &host(PhaseKind::Break, T0 + MIN, Some(T0 + 6 * MIN))).unwrap();
        assert_eq!(t.snapshot(T0 + MIN).unwrap().kind, PhaseKind::Focus, "a host ignores follow");
        assert_eq!(t.snapshot(T0).unwrap().room.unwrap().code, "K7Q2PX");
    }

    #[test]
    fn nonsense_from_the_host_is_ignored() {
        let (conn, mut t) = setup();
        assert!(t.join(&conn, T0, 25, 5, None, "K7Q2PX".into(), &host(PhaseKind::Focus, 0, Some(i64::MAX))).is_ok());
        assert!(!t.is_running(), "an insane room isn't joined");
        t.join(&conn, T0, 25, 5, None, "K7Q2PX".into(), &host(PhaseKind::Focus, T0, Some(T0 + 25 * MIN))).unwrap();
        let bad = Follow { kind: PhaseKind::Focus, started_at: T0, ends_at: None, paused: true, remaining_ms: Some(i64::MAX) };
        t.follow(&conn, T0 + MIN, &bad).unwrap();
        let snap = t.snapshot(T0 + MIN).unwrap();
        assert!(!snap.paused);
        assert_eq!(snap.ends_at, Some(T0 + 25 * MIN));
        // A phase "starting tomorrow" would make every real update look out of date.
        t.follow(&conn, T0 + MIN, &host(PhaseKind::Break, T0 + 24 * 60 * MIN, Some(T0 + 24 * 60 * MIN))).unwrap();
        assert_eq!(t.snapshot(T0 + MIN).unwrap().kind, PhaseKind::Focus);
        // A 20-hour focus block too.
        t.follow(&conn, T0 + MIN, &host(PhaseKind::Focus, T0, Some(T0 + 20 * 60 * MIN))).unwrap();
        assert_eq!(t.snapshot(T0 + MIN).unwrap().ends_at, Some(T0 + 25 * MIN));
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
