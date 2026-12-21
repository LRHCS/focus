//! CSV export of a date range, for analysis in pandas & co.
//!
//! Four files, one row per record, all joined by ids:
//!   <label>-sessions.csv  <label>-phases.csv  <label>-events.csv  <label>-blocks.csv
//! Times are given twice: Unix milliseconds (exact, easy to compute with) and
//! ISO 8601 in UTC (readable; `pd.to_datetime(df.started_iso)` just works).
//!
//!   import pandas as pd
//!   ev = pd.read_csv("2026-11-28-events.csv", parse_dates=["started_iso", "ended_iso"])
//!   ev.groupby("category").duration_s.sum() / 60

use crate::db::{self, RangeData};
use rusqlite::Connection;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

/// A text field for CSV. A value that starts like a formula (`=`, `+`, `-`,
/// `@`, tab or CR) gets a leading apostrophe, so Excel / LibreOffice show it as
/// text instead of running it: a web page can choose its own title, e.g.
/// `=HYPERLINK(...)`. Then quoted per RFC 4180 if needed (inner quotes doubled).
fn field(s: &str) -> String {
    let s = if s.starts_with(['=', '+', '-', '@', '\t', '\r']) { format!("'{s}") } else { s.to_string() };
    if s.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

fn opt<T: ToString>(v: &Option<T>) -> String {
    v.as_ref().map(|x| x.to_string()).unwrap_or_default()
}

/// Unix ms → "2026-11-28T09:15:00.000Z".
fn iso(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // Reuse the date algorithm from db.rs via a fake timestamp at that day's midnight.
    let date = db::utc_date(days * 86_400_000);
    format!("{date}T{:02}:{:02}:{:02}.{:03}Z", rem / 3600, rem % 3600 / 60, rem % 60, ms.rem_euclid(1000))
}

fn duration_s(start: i64, end: Option<i64>) -> String {
    end.map(|e| format!("{:.1}", (e - start) as f64 / 1000.0)).unwrap_or_default()
}

/// Build the four CSV texts (pure, so it's testable without files).
pub fn to_csv(r: &RangeData) -> [(&'static str, String); 4] {
    let mut sessions = String::from("session_id,started_ms,ended_ms,started_iso,ended_iso,duration_s,focus_min,break_min,task_label\n");
    for s in &r.sessions {
        let _ = writeln!(
            sessions,
            "{},{},{},{},{},{},{},{},{}",
            s.id,
            s.started_at,
            opt(&s.ended_at),
            iso(s.started_at),
            s.ended_at.map(iso).unwrap_or_default(),
            duration_s(s.started_at, s.ended_at),
            s.focus_min,
            s.break_min,
            field(s.task_label.as_deref().unwrap_or(""))
        );
    }

    let mut phases = String::from("phase_id,session_id,kind,started_ms,ended_ms,started_iso,ended_iso,duration_s,paused_s,completed\n");
    for p in &r.phases {
        let _ = writeln!(
            phases,
            "{},{},{},{},{},{},{},{},{:.1},{}",
            p.id,
            p.session_id,
            p.kind,
            p.started_at,
            opt(&p.ended_at),
            iso(p.started_at),
            p.ended_at.map(iso).unwrap_or_default(),
            duration_s(p.started_at, p.ended_at),
            p.paused_ms as f64 / 1000.0,
            p.completed as u8
        );
    }

    let mut events = String::from("event_id,session_id,phase_id,started_ms,ended_ms,started_iso,ended_iso,duration_s,app,domain,category,title\n");
    for e in &r.events {
        let _ = writeln!(
            events,
            "{},{},{},{},{},{},{},{},{},{},{},{}",
            e.id,
            e.session_id,
            opt(&e.phase_id),
            e.started_at,
            e.ended_at,
            iso(e.started_at),
            iso(e.ended_at),
            duration_s(e.started_at, Some(e.ended_at)),
            field(&e.app),
            field(e.domain.as_deref().unwrap_or("")),
            e.category,
            field(e.title.as_deref().unwrap_or(""))
        );
    }

    let mut blocks = String::from("session_id,phase_id,at_ms,at_iso,kind,target,outcome\n");
    for b in &r.blocks {
        let _ = writeln!(blocks, "{},{},{},{},{},{},{}", b.session_id, opt(&b.phase_id), b.at, iso(b.at), b.kind, field(&b.target), b.outcome);
    }

    [("sessions", sessions), ("phases", phases), ("events", events), ("blocks", blocks)]
}

/// Write the four files for sessions that started in [from, to) into `dir`.
/// `label` names the files (e.g. "2026-11-28"); only safe characters are kept.
pub fn export(conn: &Connection, from: i64, to: i64, label: &str, dir: &Path) -> Result<Vec<PathBuf>, String> {
    let label: String = label.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').take(60).collect();
    let label = if label.is_empty() { "focus".to_string() } else { label };
    let data = db::get_range(conn, from, to).map_err(|e| e.to_string())?;
    let mut written = Vec::new();
    for (name, text) in to_csv(&data) {
        let path = dir.join(format!("{label}-{name}.csv"));
        // UTF-8 with BOM so Excel also shows umlauts correctly; pandas ignores it with encoding="utf-8-sig".
        std::fs::write(&path, format!("\u{feff}{text}")).map_err(|e| format!("{}: {e}", path.display()))?;
        written.push(path);
    }
    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tracker::Sample;

    #[test]
    fn fields_are_quoted_when_needed() {
        assert_eq!(field("plain"), "plain");
        assert_eq!(field("a, b"), "\"a, b\"");
        assert_eq!(field("say \"hi\""), "\"say \"\"hi\"\"\"");
        assert_eq!(field("two\nlines"), "\"two\nlines\"");
    }

    #[test]
    fn formula_like_text_stays_text_in_spreadsheets() {
        assert_eq!(field("=1+1"), "'=1+1");
        assert_eq!(field("+cmd|' /C calc'!A0"), "'+cmd|' /C calc'!A0");
        assert_eq!(field("-2"), "'-2");
        assert_eq!(field("@SUM(A1)"), "'@SUM(A1)");
        assert_eq!(field("=HYPERLINK(\"x\",\"y\")"), "\"'=HYPERLINK(\"\"x\"\",\"\"y\"\")\"");
        assert_eq!(field("a = b"), "a = b", "only at the start");
    }

    #[test]
    fn iso_timestamps() {
        assert_eq!(iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso(1_795_864_000_123), "2026-11-28T11:06:40.123Z");
    }

    #[test]
    fn exports_four_files_with_matching_ids() {
        let mut conn = Connection::open_in_memory().unwrap();
        db::migrate(&mut conn).unwrap();
        let s = db::insert_session(&conn, 1_000, 25, 5, Some("Analysis II, sheet 7")).unwrap();
        let p = db::insert_phase(&conn, s, "focus", 1_000).unwrap();
        db::close_phase(&conn, p, 61_000, 0, true).unwrap();
        db::end_session(&conn, s, 61_000).unwrap();
        let sample = Sample { app: "Code.exe".into(), title: Some("main.rs - \"focus\"".into()), domain: None, category: "learning".into() };
        db::insert_event(&conn, s, p, 1_000, 61_000, &sample).unwrap();

        let dir = std::env::temp_dir().join(format!("focus-export-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let files = export(&conn, 0, 100_000, "2026-11-28/../x", &dir).unwrap();

        let names: Vec<String> = files.iter().map(|f| f.file_name().unwrap().to_string_lossy().into_owned()).collect();
        assert_eq!(names, ["2026-11-28x-sessions.csv", "2026-11-28x-phases.csv", "2026-11-28x-events.csv", "2026-11-28x-blocks.csv"], "unsafe characters removed");
        let sessions = std::fs::read_to_string(&files[0]).unwrap();
        assert!(sessions.contains("\"Analysis II, sheet 7\""));
        let events = std::fs::read_to_string(&files[2]).unwrap();
        let row = events.lines().nth(1).unwrap();
        assert!(row.starts_with(&format!("1,{s},{p},1000,61000,")));
        assert!(row.ends_with(",Code.exe,,learning,\"main.rs - \"\"focus\"\"\""));
        assert!(row.contains(",60.0,"), "duration in seconds");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
