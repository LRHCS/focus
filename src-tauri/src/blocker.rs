//! Soft blocking: decides what gets blocked and keeps track of overrides.
//!
//! - Only during a focus phase that isn't paused. Breaks never block.
//! - A target (app or site) is blocked if its rule doesn't allow it in focus,
//!   unless there's an override for it.
//! - Override = 5 minutes for that one target, or until the focus phase ends,
//!   whichever comes first. It can only be taken 5 s after the block appeared
//!   (enforced here, not just by the button's countdown).
//! - Or tag the target as Learning / Neutral right on the block screen: that
//!   saves a rule allowing it (lib.rs), and the block goes away at once.
//!
//! Pure logic, no windows or HTTP, so it's unit-tested below.

use serde::Serialize;
use std::collections::HashMap;

pub const OVERRIDE_MS: i64 = 5 * 60_000;
pub const OVERRIDE_DELAY_MS: i64 = 5_000;
/// The same target blocked again this soon after a fall is the same slip…
const SAME_SLIP_MS: i64 = 60_000;
/// …and so is one that's still in front just after "Back to work" (closing takes a moment).
const LEAVING_MS: i64 = 5_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TargetKind {
    App,
    Site,
}

impl TargetKind {
    pub fn as_str(self) -> &'static str {
        match self {
            TargetKind::App => "app",
            TargetKind::Site => "site",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// "Back to work"
    Returned,
    /// "Override" (after the 5 s wait)
    Overrode,
}

impl Outcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Outcome::Returned => "returned",
            Outcome::Overrode => "overrode",
        }
    }
}

/// Session id of blocks shown because another of your PCs is in a focus block
/// (when signed in, "block on this PC while another one focuses"). This PC has no session then, so
/// such blocks aren't logged.
pub const FROM_OTHER_PC: i64 = 0;

/// While another PC focuses until `until`: the (session, phase) blocking runs
/// under. The phase id is made up from that end time (negative, so it never
/// matches a real phase), so an override here lasts for that focus block.
pub fn other_pc_phase(until: Option<i64>, now: i64) -> Option<(i64, i64)> {
    until.filter(|&u| u > now).map(|u| (FROM_OTHER_PC, -u))
}

/// A block that's currently shown and waiting for a decision.
#[derive(Clone, Debug, Serialize)]
pub struct Pending {
    pub kind: TargetKind,
    pub target: String,
    pub session_id: i64,
    pub phase_id: i64,
    pub shown_at: i64,
    /// Window to minimise on "Back to work" (apps only; a raw Win32 handle).
    #[serde(skip)]
    pub hwnd: isize,
}

/// The latest fall a target caused (see climb.rs).
struct Slip {
    fall: String,
    at: i64,
    /// When its block screen was last answered.
    left_at: i64,
}

#[derive(Default)]
pub struct Blocks {
    /// The app overlay currently on screen (at most one).
    pub app: Option<Pending>,
    /// Block pages currently open in Chrome, by domain.
    sites: HashMap<String, Pending>,
    /// "kind:target" → (focus phase it was granted in, valid until).
    overrides: HashMap<String, (i64, i64)>,
    /// "kind:target" → its latest fall.
    slips: HashMap<String, Slip>,
}

fn key(kind: TargetKind, target: &str) -> String {
    format!("{}:{}", kind.as_str(), target.to_lowercase())
}

impl Blocks {
    fn overridden(&self, kind: TargetKind, target: &str, phase_id: i64, now: i64) -> bool {
        self.overrides
            .get(&key(kind, target))
            .is_some_and(|&(phase, until)| phase == phase_id && now < until)
    }

    /// Should this target be blocked now? `focus_phase` is the id of the running,
    /// unpaused focus phase, or None (break, paused, no session) = never block.
    pub fn should_block(&self, focus_phase: Option<i64>, allowed: bool, kind: TargetKind, target: &str, now: i64) -> bool {
        match focus_phase {
            Some(phase) => !allowed && !self.overridden(kind, target, phase, now),
            None => false,
        }
    }

    /// Remember that a site's block page was shown (first time counts).
    pub fn site_shown(&mut self, p: Pending) {
        self.sites.entry(p.target.to_lowercase()).or_insert(p);
    }

    /// A block screen appeared: does the climber fall? If so, `fall` is the id
    /// it's saved under.
    pub fn slip(&mut self, kind: TargetKind, target: &str, fall: &str, now: i64) -> bool {
        let key = key(kind, target);
        if self.slips.get(&key).is_some_and(|s| now - s.at < SAME_SLIP_MS || now - s.left_at < LEAVING_MS) {
            return false;
        }
        self.slips.insert(key, Slip { fall: fall.into(), at: now, left_at: 0 });
        true
    }

    /// The target was tagged as no distraction: the fall to take back, if any.
    pub fn take_fall(&mut self, kind: TargetKind, target: &str) -> Option<String> {
        self.slips.remove(&key(kind, target)).map(|s| s.fall)
    }

    /// Resolve the app overlay. Returns the block so the caller can log it.
    pub fn resolve_app(&mut self, outcome: Outcome, now: i64) -> Result<Pending, String> {
        let p = self.app.take().ok_or("no app is blocked right now")?;
        self.finish(p, outcome, now).map_err(|(p, e)| {
            self.app = Some(p); // too early: keep the overlay up
            e
        })
    }

    /// Resolve a site's block page.
    pub fn resolve_site(&mut self, domain: &str, outcome: Outcome, now: i64) -> Result<Pending, String> {
        let p = self.sites.remove(&domain.to_lowercase()).ok_or("this site isn't blocked right now")?;
        self.finish(p, outcome, now).map_err(|(p, e)| {
            self.sites.insert(p.target.to_lowercase(), p);
            e
        })
    }

    fn finish(&mut self, p: Pending, outcome: Outcome, now: i64) -> Result<Pending, (Pending, String)> {
        if outcome == Outcome::Overrode {
            if now - p.shown_at < OVERRIDE_DELAY_MS {
                return Err((p, "Override is available 5 s after the block appears.".into()));
            }
            self.overrides.insert(key(p.kind, &p.target), (p.phase_id, now + OVERRIDE_MS));
        }
        if let Some(slip) = self.slips.get_mut(&key(p.kind, &p.target)) {
            slip.left_at = now;
        }
        Ok(p)
    }

    /// The app overlay was tagged Learning / Neutral: drop it without a wait.
    pub fn take_app(&mut self) -> Option<Pending> {
        self.app.take()
    }

    /// A site's block page was tagged Learning / Neutral.
    pub fn take_site(&mut self, domain: &str) -> Option<Pending> {
        self.sites.remove(&domain.to_lowercase())
    }

    /// Focus ended (break, pause or session end): drop shown blocks without
    /// logging them. Returns true if an app overlay was open (to close it).
    pub fn clear_shown(&mut self) -> bool {
        self.sites.clear();
        self.app.take().is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use TargetKind::*;

    const T0: i64 = 1_700_000_000_000;

    fn pending(kind: TargetKind, target: &str, phase_id: i64, shown_at: i64) -> Pending {
        Pending { kind, target: target.into(), session_id: 1, phase_id, shown_at, hwnd: 0 }
    }

    #[test]
    fn only_blocks_disallowed_targets_during_focus() {
        let b = Blocks::default();
        assert!(b.should_block(Some(1), false, App, "steam.exe", T0));
        assert!(!b.should_block(Some(1), true, App, "code.exe", T0), "allowed in focus");
        assert!(!b.should_block(None, false, App, "steam.exe", T0), "break / paused / no session");
    }

    #[test]
    fn a_blocked_target_is_one_fall_per_slip() {
        let mut b = Blocks::default();
        assert!(b.slip(App, "steam.exe", "f1", T0));
        assert!(!b.slip(App, "Steam.exe", "f2", T0 + 59_000), "same slip within a minute");
        assert!(b.slip(App, "discord.exe", "f3", T0 + 1), "another app is another fall");
        assert!(b.slip(Site, "steam.exe", "f4", T0 + 1), "a site too");
        assert!(b.slip(App, "steam.exe", "f5", T0 + 60_000), "a minute later it counts again");

        // Two minutes in front of the block screen, then "Back to work".
        b.app = Some(pending(App, "steam.exe", 1, T0 + 60_000));
        let left = T0 + 180_000;
        b.resolve_app(Outcome::Returned, left).unwrap();
        assert!(!b.slip(App, "steam.exe", "f6", left + 500), "still closing");
        assert_eq!(b.take_fall(App, "steam.exe").as_deref(), Some("f5"));
        assert_eq!(b.take_fall(App, "steam.exe"), None, "taken back once");
    }

    #[test]
    fn override_needs_the_5_second_wait() {
        let mut b = Blocks::default();
        b.app = Some(pending(App, "steam.exe", 1, T0));
        assert!(b.resolve_app(Outcome::Overrode, T0 + 4_999).is_err());
        assert!(b.app.is_some(), "overlay stays after a too-early override");
        assert!(b.resolve_app(Outcome::Overrode, T0 + 5_000).is_ok());
        assert!(b.app.is_none());
    }

    #[test]
    fn back_to_work_is_always_possible_and_grants_nothing() {
        let mut b = Blocks::default();
        b.app = Some(pending(App, "steam.exe", 1, T0));
        assert_eq!(b.resolve_app(Outcome::Returned, T0 + 1).unwrap().target, "steam.exe");
        assert!(b.should_block(Some(1), false, App, "steam.exe", T0 + 2));
    }

    #[test]
    fn override_lasts_5_minutes_for_that_target_only() {
        let mut b = Blocks::default();
        b.app = Some(pending(App, "steam.exe", 1, T0));
        b.resolve_app(Outcome::Overrode, T0 + 10_000).unwrap();
        let after = T0 + 10_000;
        assert!(!b.should_block(Some(1), false, App, "Steam.exe", after + 1), "case-insensitive");
        assert!(b.should_block(Some(1), false, App, "discord.exe", after + 1), "other apps still blocked");
        assert!(b.should_block(Some(1), false, Site, "steam.exe", after + 1), "same name as a site is separate");
        assert!(!b.should_block(Some(1), false, App, "steam.exe", after + OVERRIDE_MS - 1));
        assert!(b.should_block(Some(1), false, App, "steam.exe", after + OVERRIDE_MS), "expired");
    }

    #[test]
    fn override_ends_with_the_focus_phase() {
        let mut b = Blocks::default();
        b.app = Some(pending(App, "steam.exe", 1, T0));
        b.resolve_app(Outcome::Overrode, T0 + 10_000).unwrap();
        // Next focus block (phase 3) starts 1 minute later: blocked again.
        assert!(b.should_block(Some(3), false, App, "steam.exe", T0 + 70_000));
    }

    #[test]
    fn sites_resolve_by_domain_and_only_once() {
        let mut b = Blocks::default();
        b.site_shown(pending(Site, "youtube.com", 1, T0));
        b.site_shown(pending(Site, "youtube.com", 1, T0 + 5_000)); // reload doesn't reset the wait
        assert!(b.resolve_site("YouTube.com", Outcome::Overrode, T0 + 10_000).is_ok());
        assert!(b.resolve_site("youtube.com", Outcome::Returned, T0 + 11_000).is_err(), "already resolved");
        assert!(!b.should_block(Some(1), false, Site, "youtube.com", T0 + 11_000));
    }

    #[test]
    fn tagging_takes_the_block_at_once() {
        let mut b = Blocks::default();
        b.app = Some(pending(App, "obsidian.exe", 1, T0));
        assert_eq!(b.take_app().unwrap().target, "obsidian.exe");
        assert!(b.app.is_none());
        b.site_shown(pending(Site, "coursera.org", 1, T0));
        assert!(b.take_site("Coursera.org").is_some());
        assert!(b.take_site("coursera.org").is_none(), "only once");
    }

    #[test]
    fn clearing_drops_shown_blocks() {
        let mut b = Blocks::default();
        b.app = Some(pending(App, "steam.exe", 1, T0));
        b.site_shown(pending(Site, "reddit.com", 1, T0));
        assert!(b.clear_shown());
        assert!(b.resolve_site("reddit.com", Outcome::Returned, T0).is_err());
        assert!(!b.clear_shown());
    }

    #[test]
    fn another_pc_focusing_blocks_here_until_its_block_ends() {
        assert_eq!(other_pc_phase(None, 1_000), None);
        assert_eq!(other_pc_phase(Some(900), 1_000), None, "already over");
        let (session, phase) = other_pc_phase(Some(5_000), 1_000).unwrap();
        assert_eq!(session, FROM_OTHER_PC);
        let b = Blocks::default();
        assert!(b.should_block(Some(phase), false, TargetKind::App, "steam.exe", 1_000));
        assert!(!b.should_block(Some(phase), true, TargetKind::App, "code.exe", 1_000), "allowed stays allowed");
    }
}
