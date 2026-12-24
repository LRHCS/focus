mod blocker;
mod classify;
mod climb;
mod db;
mod export;
mod guess;
mod icon_file;
mod live;
mod notion;
mod server;
mod sync;
mod timer;
mod tracker;
mod update;
mod win;

use rusqlite::Connection;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, WebviewUrl, WebviewWindowBuilder,
    WindowEvent,
};
use tauri_plugin_global_shortcut::{Shortcut, ShortcutState};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_window_state::{AppHandleExt, StateFlags};
use timer::{LongRest, Timer, Transition};

/// WebView2 flags. Every window must use the exact same string (WebView2 shares one
/// browser process), so the main window gets it too, in tauri.conf.json.
/// The first part is Tauri's default; `--autoplay-policy` lets the mini window
/// play the phase-change sound without a click first.
const BROWSER_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";

/// Defaults for settings that haven't been changed yet.
const DEFAULT_IDLE_MIN: i64 = 2; // no keyboard/mouse input for this long = idle
const DEFAULT_HOTKEY: &str = "Ctrl+Alt+F";
const TRACK_EVERY: Duration = Duration::from_secs(2);
/// The extension reports on every tab change plus every 30 s; older reports are
/// treated as "extension not connected".
const BROWSER_FRESH_MS: i64 = 75_000;

const MINI_W: f64 = 280.0;
const MINI_H: f64 = 160.0; // just the timer
const MINI_H_CLIMB: f64 = 300.0; // the climb (140) on top, the timer below

/// The mini window's height: with the climb unless it's turned off ("mini_climb").
fn mini_height(show_climb: bool) -> f64 {
    if show_climb { MINI_H_CLIMB } else { MINI_H }
}

/// Shared app state. Tauri keeps one instance and hands it to commands.
/// `Mutex` makes sure only one thread uses each part at a time.
/// Lock order is always timer → db → browser → rules → blocks, so two threads
/// can never wait on each other. Never hold a lock while creating a window: that
/// waits for the main thread, which may itself be waiting for the lock.
struct AppState {
    db: Mutex<Connection>,
    timer: Mutex<Timer>,
    /// Copy of the rules table, so the tracker doesn't re-read it every 2 s.
    rules: Mutex<Vec<classify::Rule>>,
    /// Latest report from the Chrome extension (None until it connects).
    browser: Mutex<Option<server::BrowserTab>>,
    /// Set if the extension server couldn't start (e.g. port already in use).
    server_error: Mutex<Option<String>>,
    /// Shown blocks and active overrides (milestone 6).
    blocks: Mutex<blocker::Blocks>,
    /// Extension token (also in extension-token.txt), kept here so requests
    /// don't touch the disk.
    token: Mutex<String>,
    /// %APPDATA%\ch.focus.app — database, token file, backups/.
    data_dir: std::path::PathBuf,
    /// The current app icon as an .ico file (accent or mono), for pinned taskbar buttons.
    icon_path: Mutex<Option<std::path::PathBuf>>,
    /// Signed in: until when another of your PCs is in a focus block, if
    /// "block on my other PCs" is on here (set by the app, `set_other_pc_focus`).
    other_pc_focus: Mutex<Option<i64>>,
    /// Quit was clicked: don't join your other PCs' session any more.
    quitting: AtomicBool,
    /// The newer version the last update check found; only that one can be installed.
    offered_update: Mutex<Option<String>>,
}

const KEEP_BACKUPS: usize = 14;

/// Daily backup copy of the database (see db::backup). Never fails the caller.
fn backup_db(state: &AppState) {
    let conn = state.db.lock().unwrap();
    if let Err(e) = db::backup(&conn, &state.data_dir.join("backups"), now_ms(), KEEP_BACKUPS) {
        eprintln!("backup failed: {e}");
    }
}

/// (session id, phase id) while an unpaused focus phase runs; blocking only
/// happens then. Without one here, another of your PCs being in a focus block
/// counts too (option when signed in; see blocker::other_pc_phase).
fn focus_phase(state: &AppState, now: i64) -> Option<(i64, i64)> {
    let here = state
        .timer
        .lock()
        .unwrap()
        .snapshot(now)
        .filter(|s| s.kind == timer::PhaseKind::Focus && !s.paused)
        .map(|s| (s.session_id, s.phase_id));
    here.or_else(|| blocker::other_pc_phase(*state.other_pc_focus.lock().unwrap(), now))
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as i64
}

/// Turn any error into the String that commands return to JS.
fn to_err(e: impl ToString) -> String {
    e.to_string()
}

/// A bool setting. Not set → `default`; unreadable → `fail_value`.
fn setting_bool(conn: &Connection, key: &str, default: bool, fail_value: bool) -> bool {
    match db::get_setting(conn, key) {
        Ok(None) => default,
        Ok(Some(v)) => v.as_bool().unwrap_or(fail_value),
        Err(_) => fail_value,
    }
}

fn setting_i64(conn: &Connection, key: &str, default: i64) -> i64 {
    db::get_setting(conn, key).ok().flatten().and_then(|v| v.as_i64()).unwrap_or(default)
}

/// Send the current timer state to every window ("timer-state" event).
fn emit_timer(app: &AppHandle, timer: &Timer) {
    let _ = app.emit("timer-state", timer.snapshot(now_ms())); // `let _ =` ignores the result
}

/// Lock timer + db, run `f`, then broadcast the new timer state.
/// `F: FnOnce(...)` means "any function/closure with this signature".
fn with_timer<F>(app: &AppHandle, f: F) -> Result<(), String>
where
    F: FnOnce(&mut Timer, &Connection, i64) -> rusqlite::Result<()>,
{
    let state = app.state::<AppState>();
    let mut timer = state.timer.lock().unwrap();
    let conn = state.db.lock().unwrap();
    f(&mut timer, &conn, now_ms()).map_err(|e| e.to_string())?;
    emit_timer(app, &timer);
    Ok(())
}

// ---------- windows ----------

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Create the mini timer window in the bottom-right corner of the primary screen.
/// If it was moved before, the window-state plugin restores that position instead.
fn open_mini(app: &AppHandle) -> tauri::Result<()> {
    if let Some(w) = app.get_webview_window("mini") {
        return w.show();
    }
    let show_climb = {
        let state = app.state::<AppState>();
        let conn = state.db.lock().unwrap();
        db::get_setting(&conn, "mini_climb").ok().flatten().and_then(|v| v.as_bool()).unwrap_or(true)
    };
    let mini_h = mini_height(show_climb);
    let mut builder = WebviewWindowBuilder::new(app, "mini", WebviewUrl::App("index.html".into()))
        .title("Focus timer")
        .inner_size(MINI_W, mini_h)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .additional_browser_args(BROWSER_ARGS);
    if let Some(m) = app.primary_monitor()? {
        // work_area = screen minus the taskbar, in physical pixels → convert to logical.
        let area = m.work_area();
        let scale = m.scale_factor();
        let x = (area.position.x as f64 + area.size.width as f64) / scale - MINI_W - 16.0;
        let y = (area.position.y as f64 + area.size.height as f64) / scale - mini_h - 16.0;
        builder = builder.position(x, y);
    }
    let mini = builder.build()?;
    if let Ok(hwnd) = mini.hwnd() {
        win::remove_border(hwnd.0 as isize);
    }
    keep_on_screen(&mini);
    Ok(())
}

/// A position saved when the window was shorter can put its bottom off the
/// screen: move it up just enough.
fn keep_on_screen(w: &tauri::WebviewWindow) {
    let (Ok(Some(m)), Ok(pos), Ok(size)) = (w.current_monitor(), w.outer_position(), w.outer_size()) else { return };
    let area = m.work_area();
    let bottom = area.position.y + area.size.height as i32;
    if pos.y + size.height as i32 > bottom {
        let y = (bottom - size.height as i32).max(area.position.y);
        let _ = w.set_position(tauri::PhysicalPosition::new(pos.x, y));
    }
}

fn close_mini(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("mini") {
        let _ = app.save_window_state(StateFlags::POSITION); // remember where it was dragged
        let _ = w.destroy();
    }
}

/// Global hotkey: show/hide the mini window while a session is running.
fn toggle_mini(app: &AppHandle) {
    if !app.state::<AppState>().timer.lock().unwrap().is_running() {
        return;
    }
    if let Some(w) = app.get_webview_window("mini") {
        let visible = w.is_visible().unwrap_or(false);
        let _ = if visible { w.hide() } else { w.show() };
    }
}

fn notify_transition(app: &AppHandle, t: &Transition, rest_min: i64) {
    let (title, body) = match t {
        Transition::FocusDone => ("Stage done".to_string(), format!("Rest at camp for {rest_min} minutes.")),
        Transition::BreakDone => ("Rest over".to_string(), "Click Start focus to climb on.".to_string()),
    };
    let _ = app.notification().builder().title(title).body(body).show();
    let _ = app.emit("phase-changed", ()); // the mini window plays the sound
}

/// Background thread: advance the timer 4× per second.
fn spawn_ticker(app: AppHandle) {
    // `move ||` = closure that takes ownership of `app`, so it can live on another thread.
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(250));
        let state = app.state::<AppState>();
        let mut timer = state.timer.lock().unwrap();
        let conn = state.db.lock().unwrap();
        match timer.tick(&conn, now_ms()) {
            Ok(Some(t)) => {
                emit_timer(&app, &timer);
                notify_transition(&app, &t, timer.rest_min());
            }
            Ok(None) => {}
            Err(e) => eprintln!("timer tick failed: {e}"),
        }
    });
}

/// Background thread: every 2 s, record what's in the foreground. Only runs
/// during a study session, and not while paused.
fn spawn_tracker(app: AppHandle) {
    std::thread::spawn(move || {
        let mut recorder = tracker::Recorder::default(); // owned by this thread only
        loop {
            std::thread::sleep(TRACK_EVERY);
            let state = app.state::<AppState>();
            let timer = state.timer.lock().unwrap();
            let conn = state.db.lock().unwrap();
            let now = now_ms();
            let Some(snap) = timer.snapshot(now).filter(|s| !s.paused) else {
                recorder.finish();
                continue;
            };
            let Some(fg) = win::foreground() else { continue };
            let idle_ms = win::idle_ms();
            // Latest extension report, if recent enough to trust.
            let tab = state
                .browser
                .lock()
                .unwrap()
                .as_ref()
                .filter(|t| now - t.received_at <= BROWSER_FRESH_MS)
                .map(|t| t.report.clone());
            let audible = tab.as_ref().is_some_and(|t| t.audible);
            let idle_after_ms = setting_i64(&conn, "idle_minutes", DEFAULT_IDLE_MIN) * 60_000;
            // Fullscreen or a tab playing sound (e.g. a lecture video) is never idle.
            let (sample, began_at) = if idle_ms >= idle_after_ms && !fg.fullscreen && !audible {
                (tracker::Sample::idle(), now - idle_ms)
            } else {
                // Not set yet → store titles (your chosen default). But if the
                // setting can't be read, fail closed and don't store them.
                let store_titles = setting_bool(&conn, "store_titles", true, false);
                // In Chrome, use the extension's domain + tab title instead of the
                // window title. Without a fresh report, fall back to the window title.
                let (domain, title) = match tab {
                    Some(t) if fg.app.eq_ignore_ascii_case("chrome.exe") => (t.domain, t.title),
                    _ => (None, fg.title),
                };
                let mut verdict = classify::classify(&state.rules.lock().unwrap(), &fg.app, domain.as_deref());
                // Nothing covers it yet: save the app's guess (if it has one) as a
                // rule to check later. (Blocking uses the guess at once: guess::allowed_in_focus.)
                // No re-categorising of past events here: a target seen for the first
                // time has none (and changing a guess later does re-categorise).
                if verdict.rule_id.is_none() {
                    if let Some((kind, pattern, category)) = guess::guess(&fg.app, domain.as_deref()) {
                        if db::insert_auto_rule(&conn, kind, &pattern, category, now).unwrap_or(false) {
                            if let Ok(rules) = db::list_rules(&conn) {
                                verdict = classify::classify(&rules, &fg.app, domain.as_deref());
                                *state.rules.lock().unwrap() = rules;
                            }
                        }
                    }
                }
                let category = verdict.category;
                let sample = tracker::Sample {
                    app: fg.app,
                    title: if store_titles { Some(title) } else { None },
                    domain,
                    category: category.as_str().into(),
                };
                (sample, now)
            };
            if let Err(e) = recorder.record(&conn, now, snap.session_id, snap.phase_id, sample, began_at) {
                eprintln!("tracker: {e}");
            }
        }
    });
}

// ---------- soft blocking (apps) ----------

enum OverlayAction {
    Open(isize),
    /// The blocked app got the focus back (e.g. Alt+Tab): take it back.
    Refocus,
    Close,
}

/// Background thread: twice a second, check whether a blocked app is in front.
fn spawn_blocker(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(500));
        // Decide with locks held, act on windows after they're released.
        match blocker_step(&app) {
            Some(OverlayAction::Open(hwnd)) => open_overlay(&app, hwnd),
            Some(OverlayAction::Refocus) => focus_overlay(&app),
            Some(OverlayAction::Close) => close_overlay(&app),
            None => {}
        }
    });
}

fn blocker_step(app: &AppHandle) -> Option<OverlayAction> {
    let state = app.state::<AppState>();
    let now = now_ms();
    let Some((session_id, phase_id)) = focus_phase(&state, now) else {
        // Break, pause or no session: never block; drop anything still shown.
        return state.blocks.lock().unwrap().clear_shown().then_some(OverlayAction::Close);
    };
    let fg = win::foreground()?;
    {
        let mut blocks = state.blocks.lock().unwrap();
        match &blocks.app {
            // Waiting for a decision. If the blocked window has the keyboard again,
            // pull the focus back to the overlay.
            Some(p) if p.phase_id == phase_id => return (fg.hwnd == p.hwnd).then_some(OverlayAction::Refocus),
            Some(_) => {
                blocks.clear_shown(); // left over from an earlier focus block
                return Some(OverlayAction::Close);
            }
            None => {}
        }
    }
    if fg.app.eq_ignore_ascii_case("focus.exe") {
        return None;
    }
    // Chrome itself is allowed by a system rule; sites are blocked by the extension.
    let allowed = guess::allowed_in_focus(&state.rules.lock().unwrap(), &fg.app, None);
    let mut blocks = state.blocks.lock().unwrap();
    if !blocks.should_block(Some(phase_id), allowed, blocker::TargetKind::App, &fg.app, now) {
        return None;
    }
    blocks.app = Some(blocker::Pending {
        kind: blocker::TargetKind::App,
        target: fg.app.to_lowercase(),
        session_id,
        phase_id,
        shown_at: now,
        hwnd: fg.hwnd,
    });
    drop(blocks); // note_fall locks it again
    note_fall(app, blocker::TargetKind::App, &fg.app, now);
    Some(OverlayAction::Open(fg.hwnd))
}

/// A block screen appeared: the climber falls, unless it's the same slip again.
/// Returns how many metres (at most: never below the start of the climb).
/// Blocks for another PC's focus block count too: it's the same climb there.
pub(crate) fn note_fall(app: &AppHandle, kind: blocker::TargetKind, target: &str, now: i64) -> Option<i64> {
    let state = app.state::<AppState>();
    let uid = sync::random_id().ok()?;
    if !state.blocks.lock().unwrap().slip(kind, target, &uid, now) {
        return None;
    }
    let metres = {
        let conn = state.db.lock().unwrap();
        let metres = climb::fall_metres(&conn).ok()??; // no mountain chosen: nothing to fall from
        if let Err(e) = climb::fall(&conn, &uid, now) {
            eprintln!("climb: couldn't save a fall: {e}");
            return None;
        }
        metres
    };
    let _ = app.emit("climb-changed", ());
    Some(metres)
}

/// The target was tagged Learning / Neutral: take its fall back.
pub(crate) fn undo_fall(app: &AppHandle, kind: blocker::TargetKind, target: &str) {
    let state = app.state::<AppState>();
    let Some(uid) = state.blocks.lock().unwrap().take_fall(kind, target) else { return };
    if let Err(e) = climb::undo(&state.db.lock().unwrap(), &uid, now_ms()) {
        eprintln!("climb: couldn't take a fall back: {e}");
    }
    let _ = app.emit("climb-changed", ());
}

/// Show the full-screen overlay on the monitor of the blocked window. The window
/// is created once and then only hidden / shown again.
fn open_overlay(app: &AppHandle, hwnd: isize) {
    let window = match app.get_webview_window("overlay") {
        Some(w) => w,
        None => match WebviewWindowBuilder::new(app, "overlay", WebviewUrl::App("index.html".into()))
            .title("Focus – blocked")
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .resizable(false)
            .visible(false)
            .additional_browser_args(BROWSER_ARGS)
            .build()
        {
            Ok(w) => w,
            Err(e) => {
                eprintln!("blocker: can't create overlay: {e}");
                return;
            }
        },
    };
    if let Some((x, y, w, h)) = win::monitor_rect(hwnd) {
        let _ = window.set_position(PhysicalPosition::new(x, y));
        let _ = window.set_size(PhysicalSize::new(w, h));
    }
    let _ = window.show();
    focus_overlay(app);
    let _ = app.emit("block-changed", ()); // overlay page reloads what's blocked
}

/// Make the overlay the window that receives keyboard input.
fn focus_overlay(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("overlay") {
        if let Ok(hwnd) = w.hwnd() {
            win::force_foreground(hwnd.0 as isize);
        }
        let _ = w.set_focus();
    }
}

fn close_overlay(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("overlay") {
        let _ = w.hide();
    }
}

fn parse_outcome(outcome: &str) -> Result<blocker::Outcome, String> {
    match outcome {
        "returned" => Ok(blocker::Outcome::Returned),
        "overrode" => Ok(blocker::Outcome::Overrode),
        _ => Err(format!("unknown outcome: {outcome}")),
    }
}

/// What the overlay is currently blocking (None = nothing).
#[tauri::command]
fn get_active_block(state: State<AppState>) -> Option<blocker::Pending> {
    state.blocks.lock().unwrap().app.clone()
}

/// "Back to work" (minimises the app) or "Override" (allowed 5 s after the block).
#[tauri::command]
fn resolve_block(app: AppHandle, outcome: String) -> Result<(), String> {
    let outcome = parse_outcome(&outcome)?;
    let state = app.state::<AppState>();
    let now = now_ms();
    let pending = state.blocks.lock().unwrap().resolve_app(outcome, now)?;
    db::insert_block_event(&state.db.lock().unwrap(), &pending, outcome.as_str(), now).map_err(to_err)?;
    if outcome == blocker::Outcome::Returned {
        win::minimize(pending.hwnd);
    }
    close_overlay(&app);
    Ok(())
}

// ---------- commands (called from JS with `invoke("name", { args })`) ----------

#[tauri::command]
fn get_timer_state(state: State<AppState>) -> Option<timer::Snapshot> {
    state.timer.lock().unwrap().snapshot(now_ms())
}

const AUTOSTART_ARG: &str = "--autostart";

/// Tray → "Start focus": a session with your default durations, no task label.
/// Runs on the async runtime because starting creates the mini window.
fn start_from_tray(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.timer.lock().unwrap().is_running() {
        return show_main(app);
    }
    let (focus_min, break_min, long_rest) = {
        let conn = state.db.lock().unwrap();
        (
            setting_i64(&conn, "default_focus_min", 25),
            setting_i64(&conn, "default_break_min", 5),
            LongRest { min: setting_i64(&conn, "default_long_rest_min", 20), after: setting_i64(&conn, "default_long_rest_after", 100) },
        )
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = start_session(app, focus_min, break_min, long_rest, None).await {
            eprintln!("tray start: {e}");
        }
    });
}

#[derive(serde::Deserialize)]
struct RgbaIcon {
    rgba: Vec<u8>,
    width: u32,
    height: u32,
}

impl RgbaIcon {
    fn into_image(self) -> Result<tauri::image::Image<'static>, String> {
        check_icon_size(self.width, self.height, self.rgba.len())?;
        Ok(tauri::image::Image::new_owned(self.rgba, self.width, self.height))
    }
}

/// Both sides 1–512 px and exactly width × height × 4 bytes. Computed in usize
/// with checked multiplication, so a huge size can't wrap around and pass.
fn check_icon_size(width: u32, height: u32, bytes: usize) -> Result<(), String> {
    let expected = (width as usize).checked_mul(height as usize).and_then(|p| p.checked_mul(4));
    let sides_ok = (1..=512).contains(&width) && (1..=512).contains(&height);
    if sides_ok && expected == Some(bytes) {
        Ok(())
    } else {
        Err("invalid icon size".into())
    }
}

/// The UI renders the icon (accent or mono); this puts it on the window /
/// taskbar, the tray and pinned taskbar buttons. `ico` = the icon at several
/// sizes for the .ico file pins point to. (The .exe's own icon can't change.)
#[tauri::command]
fn set_app_icon(app: AppHandle, window: RgbaIcon, tray: RgbaIcon, ico: Vec<RgbaIcon>) -> Result<(), String> {
    for i in &ico {
        check_icon_size(i.width, i.height, i.rgba.len())?;
        if i.width != i.height {
            return Err("icon must be square".into());
        }
    }
    match write_icon_file(&app, &ico) {
        Ok(path) => {
            *app.state::<AppState>().icon_path.lock().unwrap() = Some(path.clone());
            update_pins(&path);
        }
        Err(e) => eprintln!("icon file: {e}"), // not fatal: window and tray still update
    }
    let window = window.into_image()?;
    for label in ["main", "mini"] {
        if let Some(w) = app.get_webview_window(label) {
            w.set_icon(window.clone()).map_err(to_err)?;
        }
    }
    if let Some(t) = app.tray_by_id("main") {
        t.set_icon(Some(tray.into_image()?)).map_err(to_err)?;
    }
    Ok(())
}

/// The app's own taskbar identity, deliberately different from the Start-menu
/// shortcut's `ch.focus.app` (see win::set_process_app_id).
const TASKBAR_APP_ID: &str = "ch.focus.app.window";

/// Match the hidden title-bar strip to the page background (dark or light),
/// so no line shows at the top edge of the frameless windows.
fn match_caption_to_theme(hwnd: Option<isize>, theme: tauri::Result<tauri::Theme>) {
    if let Some(hwnd) = hwnd {
        let page = if theme.ok() == Some(tauri::Theme::Light) { 0xf3f5f8 } else { 0x0b0f17 };
        win::set_caption_color(hwnd, page);
    }
}

/// Write the icon to `<data>/icons/app-<hash>.ico`. A new name per look,
/// because Windows caches icons by path; older files are removed.
fn write_icon_file(app: &AppHandle, ico: &[RgbaIcon]) -> Result<std::path::PathBuf, String> {
    let images: Vec<icon_file::Rgba> = ico.iter().map(|i| icon_file::Rgba { size: i.width, rgba: &i.rgba }).collect();
    let bytes = icon_file::encode(&images);
    // FNV-1a hash of the content → short, stable file name.
    let hash = bytes.iter().fold(0xcbf29ce484222325u64, |h, b| (h ^ *b as u64).wrapping_mul(0x100000001b3));
    let dir = app.state::<AppState>().data_dir.join("icons");
    std::fs::create_dir_all(&dir).map_err(to_err)?;
    let path = dir.join(format!("app-{hash:016x}.ico"));
    // Write (or touch, so it counts as newest) this icon.
    std::fs::write(&path, &bytes).map_err(to_err)?;
    // Keep the 5 most recent files: a pin may still point at a previous one
    // for a moment, and deleting a file a pin uses can make Explorer drop the pin.
    let mut files: Vec<(std::time::SystemTime, std::path::PathBuf)> = std::fs::read_dir(&dir)
        .map_err(to_err)?
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().ends_with(".ico"))
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .collect();
    files.sort_by(|a, b| b.0.cmp(&a.0)); // newest first
    for (_, old) in files.into_iter().skip(5) {
        let _ = std::fs::remove_file(old);
    }
    Ok(path)
}

/// Point pinned Focus taskbar buttons at our icon file.
fn update_pins(icon: &std::path::Path) {
    let Some(exe) = std::env::current_exe().ok().and_then(|p| std::fs::canonicalize(p).ok()) else { return };
    if let Err(e) = win::repoint_pinned_icons(&exe, &icon.display().to_string()) {
        eprintln!("pinned icon: {e}");
    }
}

/// Background thread: a pin you create while Focus runs gets the exe's icon;
/// re-point it within a few seconds.
fn spawn_pin_watcher(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(4));
        let path = app.state::<AppState>().icon_path.lock().unwrap().clone();
        if let Some(path) = path {
            update_pins(&path);
        }
    });
}

#[tauri::command]
fn get_autostart(app: AppHandle) -> Result<bool, String> {
    use tauri_plugin_autostart::ManagerExt;
    app.autolaunch().is_enabled().map_err(to_err)
}

#[tauri::command]
fn set_autostart(app: AppHandle, enabled: bool) -> Result<(), String> {
    use tauri_plugin_autostart::ManagerExt;
    let launcher = app.autolaunch();
    if enabled { launcher.enable() } else { launcher.disable() }.map_err(to_err)
}

/// A session began, here or on another of your PCs: the mini timer takes over
/// from the main window.
fn show_mini_only(app: &AppHandle) -> Result<(), String> {
    open_mini(app).map_err(to_err)?;
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.hide();
    }
    Ok(())
}

/// Session `id` ended, here or on another of your PCs: the main window comes
/// back and opens its report.
fn show_report(app: &AppHandle, id: i64) {
    show_main(app);
    let _ = app.emit("session-ended", id);
}

/// JS passes camelCase keys (`focusMin`); Tauri maps them to these snake_case names.
/// `async` because it creates a window: on Windows, creating a window from a
/// synchronous command blocks the main thread and the new window stays blank.
#[tauri::command]
async fn start_session(app: AppHandle, focus_min: i64, break_min: i64, long_rest: LongRest, task_label: Option<String>) -> Result<(), String> {
    if !(1..=180).contains(&focus_min) || !(1..=60).contains(&break_min) {
        return Err("Focus must be 1–180 min and rest 1–60 min.".into());
    }
    if !long_rest.is_valid() {
        return Err("The longer rest must be 1–120 min, after at most 600 min of focus.".into());
    }
    let label = task_label.map(|l| l.trim().to_string()).filter(|l| !l.is_empty());
    with_timer(&app, |t, conn, now| t.start(conn, now, focus_min, break_min, long_rest, label))?;
    show_mini_only(&app)
}

#[tauri::command]
fn pause_timer(app: AppHandle) -> Result<(), String> {
    with_timer(&app, |t, _, now| {
        t.pause(now);
        Ok(())
    })
}

#[tauri::command]
fn resume_timer(app: AppHandle) -> Result<(), String> {
    with_timer(&app, |t, _, now| {
        t.resume(now);
        Ok(())
    })
}

/// "Start focus" after a break, or "Skip break" during one.
#[tauri::command]
fn start_focus(app: AppHandle) -> Result<(), String> {
    with_timer(&app, |t, conn, now| t.start_focus(conn, now))
}

#[tauri::command]
async fn end_session(app: AppHandle) -> Result<(), String> {
    end_session_now(&app)
}

/// End or leave the session (`end` = Timer::end or Timer::leave). Returns its id.
fn finish_session(app: &AppHandle, end: fn(&mut Timer, &Connection, i64) -> rusqlite::Result<Option<i64>>) -> Result<Option<i64>, String> {
    let mut ended = None;
    with_timer(app, |t, conn, now| {
        ended = end(t, conn, now)?;
        if let Some(id) = ended {
            db::end_session_task(conn, id, now, false)?;
        }
        Ok(())
    })?;
    close_mini(app);
    backup_db(&app.state::<AppState>()); // after each session, so a day's work is safe
    Ok(ended)
}

/// Quit from the tray: a running session ends cleanly, so its time is saved.
fn quit_app(app: &AppHandle) {
    app.state::<AppState>().quitting.store(true, Ordering::Relaxed);
    if !matches!(finish_session(app, Timer::leave), Ok(Some(_))) {
        return app.exit(0);
    }
    // Out of sight, the app gets 2 s to tell your other PCs (src/lib/social/liveSession.ts).
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.hide();
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(2));
        app.exit(0);
    });
}

#[derive(serde::Serialize)]
struct LiveState {
    live: Option<live::Live>,
    clicks: u64,
}

/// The session here, for your other PCs (src/lib/social/liveSession.ts).
#[tauri::command]
fn live_state(state: State<AppState>) -> Result<LiveState, String> {
    let timer = state.timer.lock().unwrap();
    let live = timer.live(&state.db.lock().unwrap()).map_err(to_err)?;
    Ok(LiveState { live, clicks: timer.clicks() })
}

/// Do what your other PCs' session says: join it, pause, go on, or end.
/// The windows change just like after a click here.
#[tauri::command]
async fn live_follow(app: AppHandle, live: live::Live) -> Result<(), String> {
    live.check(now_ms())?;
    if app.state::<AppState>().quitting.load(Ordering::Relaxed) {
        return Ok(());
    }
    let mut was_running = false;
    let mut id = 0;
    with_timer(&app, |t, conn, now| {
        was_running = t.is_running();
        id = t.follow(conn, now, &live)?;
        if let Some(at) = live.ended_at {
            db::end_session_task(conn, id, at, false)?;
        }
        Ok(())
    })?;
    if live.ended_at.is_some() {
        close_mini(&app);
        backup_db(&app.state::<AppState>());
        show_report(&app, id);
    } else if !was_running {
        show_mini_only(&app)?;
    }
    Ok(())
}

fn end_session_now(app: &AppHandle) -> Result<(), String> {
    if let Some(id) = finish_session(app, Timer::end)? {
        show_report(app, id);
    }
    Ok(())
}

/// Settings the UI may read and write, with the values each accepts.
/// Anything else is rejected, so the UI can't store arbitrary data.
/// `value: None` = just checking the key (for reading).
fn check_setting(key: &str, value: Option<&serde_json::Value>) -> Result<(), String> {
    let int_in = |lo: i64, hi: i64| value.is_none_or(|v| v.as_i64().is_some_and(|n| (lo..=hi).contains(&n)));
    let valid = match key {
        "store_titles" | "sound" | "block_with_other_pcs" | "join_other_pcs" | "mini_climb" => value.is_none_or(|v| v.is_boolean()),
        "idle_minutes" => int_in(1, 30),
        "default_focus_min" => int_in(1, 180),
        "default_break_min" => int_in(1, 60),
        "default_long_rest_min" => int_in(1, 120),
        "default_long_rest_after" => int_in(0, 600), // 0 = never
        "hotkey" => value.is_none_or(|v| v.as_str().is_some_and(|s| s.parse::<Shortcut>().is_ok())),
        "day_start_hour" => int_in(0, 12),
        "icon_style" => value.is_none_or(|v| matches!(v.as_str(), Some("accent" | "mono"))),
        "theme" => value.is_none_or(|v| matches!(v.as_str(), Some("system" | "light" | "dark"))),
        "accent_color" => value.is_none_or(|v| {
            v.as_str().is_some_and(|s| s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit()))
        }),
        "score_config" => value.is_none_or(valid_score_config),
        // Which Notion data source and properties hold the tasks (src/lib/notion.ts NotionConfig).
        "notion_config" => value.is_none_or(|v| {
            v.is_null() || (v.is_object() && v.get("dataSourceId").and_then(|x| x.as_str()).is_some_and(|s| s.len() <= 64) && v.to_string().len() <= 4_000)
        }),
        _ => return Err(format!("unknown setting: {key}")),
    };
    if valid { Ok(()) } else { Err(format!("invalid value for setting {key}")) }
}

/// The focus-score constants (src/lib/score.ts `ScoreConfig`), within sane ranges.
fn valid_score_config(v: &serde_json::Value) -> bool {
    let num = |v: &serde_json::Value, key: &str, lo: f64, hi: f64| v.get(key).and_then(|x| x.as_f64()).is_some_and(|x| (lo..=hi).contains(&x));
    let Some(w) = v.get("weights") else { return false };
    const WEIGHTS: [&str; 4] = ["learning", "distractions", "deepFocus", "blocks"];
    let weights_ok = WEIGHTS.iter().all(|k| num(w, k, 0.0, 100.0))
        && WEIGHTS.iter().filter_map(|k| w.get(*k)?.as_f64()).sum::<f64>() > 0.0;
    weights_ok
        && num(v, "distractionsPerHourForZero", 1.0, 600.0)
        && num(v, "penaltyReturned", 0.0, 100.0)
        && num(v, "penaltyOverrode", 0.0, 100.0)
        && num(v, "debounceSec", 0.0, 60.0)
}

/// Make `hotkey` (e.g. "Ctrl+Alt+F") the one global shortcut. If Windows refuses
/// it (another app has it), the previous one stays active.
fn apply_hotkey(app: &AppHandle, hotkey: &str, previous: Option<&str>) -> Result<(), String> {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    let gs = app.global_shortcut();
    let new: Shortcut = hotkey.parse().map_err(to_err)?;
    let _ = gs.unregister_all();
    if let Err(e) = gs.register(new) {
        if let Some(Ok(old)) = previous.map(|p| p.parse::<Shortcut>()) {
            let _ = gs.register(old);
        }
        return Err(format!("Couldn't register {hotkey}: {e}. Another app may already use it."));
    }
    Ok(())
}

#[tauri::command]
fn get_setting(state: State<AppState>, key: String) -> Result<Option<serde_json::Value>, String> {
    check_setting(&key, None)?;
    db::get_setting(&state.db.lock().unwrap(), &key).map_err(to_err)
}

#[tauri::command]
fn set_setting(app: AppHandle, key: String, value: serde_json::Value) -> Result<(), String> {
    check_setting(&key, Some(&value))?;
    let state = app.state::<AppState>();
    let conn = state.db.lock().unwrap();
    if key == "hotkey" {
        let previous = db::get_setting(&conn, "hotkey").ok().flatten();
        let previous = previous.as_ref().and_then(|v| v.as_str()).unwrap_or(DEFAULT_HOTKEY);
        apply_hotkey(&app, value.as_str().unwrap_or_default(), Some(previous))?;
    }
    if key == "theme" {
        apply_theme(&app, value.as_str());
    }
    if key == "mini_climb" {
        if let Some(mini) = app.get_webview_window("mini") {
            let _ = mini.set_size(tauri::LogicalSize::new(MINI_W, mini_height(value.as_bool().unwrap_or(true))));
            keep_on_screen(&mini);
        }
    }
    db::set_setting(&conn, &key, &value).map_err(to_err)
}

/// "light" / "dark" / anything else = follow Windows. Applies to every window,
/// including ones opened later; the pages switch colours with it (their CSS
/// follows prefers-color-scheme) and the caption strip follows (ThemeChanged).
fn apply_theme(app: &AppHandle, theme: Option<&str>) {
    app.set_theme(match theme {
        Some("light") => Some(tauri::Theme::Light),
        Some("dark") => Some(tauri::Theme::Dark),
        _ => None,
    });
}

// ---------- expedition (climb.rs) ----------

/// Everything src/lib/climb.ts needs to work out where the climber is.
#[tauri::command]
fn get_climb(state: State<AppState>) -> Result<climb::ClimbData, String> {
    climb::load(&state.db.lock().unwrap()).map_err(to_err)
}

#[tauri::command]
fn choose_mountain(app: AppHandle, mountain: String) -> Result<(), String> {
    climb::start(&app.state::<AppState>().db.lock().unwrap(), &mountain, now_ms())?;
    app.emit("climb-changed", ()).map_err(to_err)
}

// ---------- rules ----------

/// Reload the rule cache and re-categorise past events after any rule change.
fn rules_changed(state: &AppState) -> Result<(), String> {
    let mut conn = state.db.lock().unwrap();
    let rules = db::list_rules(&conn).map_err(to_err)?;
    db::reclassify_events(&mut conn, &rules).map_err(to_err)?;
    *state.rules.lock().unwrap() = rules;
    Ok(())
}

/// Trimmed, lowercase, no spaces, sensible length.
fn clean_pattern(pattern: &str) -> Result<String, String> {
    let p = pattern.trim().to_lowercase();
    if p.is_empty() || p.len() > 253 || p.contains(char::is_whitespace) {
        return Err("A pattern can't be empty or contain spaces.".into());
    }
    Ok(p)
}

#[tauri::command]
fn list_rules(state: State<AppState>) -> Vec<classify::Rule> {
    state.rules.lock().unwrap().clone()
}

/// Create (id = None) or edit a rule.
#[tauri::command]
fn save_rule(
    state: State<AppState>,
    id: Option<i64>,
    kind: classify::RuleKind,
    pattern: String,
    category: classify::Category,
    allowed_in_focus: bool,
) -> Result<(), String> {
    let pattern = clean_pattern(&pattern)?;
    {
        let conn = state.db.lock().unwrap();
        let result = match id {
            Some(id) => db::update_rule(&conn, id, &pattern, category, allowed_in_focus),
            None => db::upsert_rule(&conn, kind, &pattern, category, allowed_in_focus, now_ms()),
        };
        // UNIQUE(kind, pattern) fails when an edit renames a rule onto an existing one.
        result.map_err(|_| format!("A rule for \"{pattern}\" already exists."))?;
    } // `conn` is unlocked here, before rules_changed locks it again
    rules_changed(&state)
}

#[tauri::command]
fn delete_rule(state: State<AppState>, id: i64) -> Result<(), String> {
    db::delete_rule(&state.db.lock().unwrap(), id).map_err(to_err)?;
    rules_changed(&state)
}

/// One-click classify from the report / rules page. Learning is allowed during
/// focus, everything else isn't (you can change that on the Rules page).
/// Block screen → "Learning" / "Neutral": a rule that allows the target during
/// focus from now on. Only these two; tagging something a distraction there
/// makes no sense. Used by the app overlay and the extension's block page.
pub(crate) fn tag_allowed(state: &AppState, kind: classify::RuleKind, pattern: &str, category: &str) -> Result<(), String> {
    let category = match category {
        "learning" => classify::Category::Learning,
        "neutral" => classify::Category::Neutral,
        _ => return Err(format!("can't tag as {category}")),
    };
    let pattern = clean_pattern(pattern)?;
    db::upsert_rule(&state.db.lock().unwrap(), kind, &pattern, category, true, now_ms()).map_err(to_err)?;
    rules_changed(state)
}

/// The app overlay's "Learning" / "Neutral" buttons: allow the app and close the overlay.
#[tauri::command]
fn tag_block(app: AppHandle, category: String) -> Result<(), String> {
    let state = app.state::<AppState>();
    let pending = state.blocks.lock().unwrap().take_app().ok_or("no app is blocked right now")?;
    if let Err(e) = tag_allowed(&state, classify::RuleKind::App, &pending.target, &category) {
        state.blocks.lock().unwrap().app = Some(pending); // keep the overlay up
        return Err(e);
    }
    undo_fall(&app, blocker::TargetKind::App, &pending.target);
    close_overlay(&app);
    Ok(())
}

#[tauri::command]
fn classify_target(
    state: State<AppState>,
    kind: classify::RuleKind,
    pattern: String,
    category: classify::Category,
) -> Result<(), String> {
    let pattern = clean_pattern(&pattern)?;
    let allowed = category != classify::Category::Distraction; // only distractions get blocked
    db::upsert_rule(&state.db.lock().unwrap(), kind, &pattern, category, allowed, now_ms()).map_err(to_err)?;
    rules_changed(&state)
}

/// "Looks right" on the app's guesses: they become ordinary rules.
#[tauri::command]
fn confirm_auto_rules(state: State<AppState>) -> Result<(), String> {
    db::confirm_auto_rules(&state.db.lock().unwrap()).map_err(to_err)
}

// ---------- device sync when signed in (the cloud side is src/lib/social/deviceSync.ts) ----------

/// Whether `user` may sync this PC's data (see sync::claim_account).
#[tauri::command]
fn sync_claim_account(state: State<AppState>, user: String) -> Result<bool, String> {
    sync::claim_account(&state.db.lock().unwrap(), &user)
}

#[tauri::command]
fn sync_device_id(state: State<AppState>) -> Result<String, String> {
    sync::device_id(&state.db.lock().unwrap())
}

/// Up to 50 of this PC's finished sessions not yet in the cloud.
#[tauri::command]
fn sync_sessions_to_upload(state: State<AppState>) -> Result<Vec<i64>, String> {
    sync::sessions_to_upload(&state.db.lock().unwrap(), 50).map_err(to_err)
}

#[tauri::command]
fn sync_mark_uploaded(state: State<AppState>, ids: Vec<i64>) -> Result<(), String> {
    sync::mark_uploaded(&state.db.lock().unwrap(), &ids).map_err(to_err)
}

/// "Block on my other PCs": another PC is in a focus block until `until`
/// (None = none is). At most 4 hours ahead, so a bad value can't block for long;
/// it also ends by itself when that time passes.
#[tauri::command]
fn set_other_pc_focus(state: State<AppState>, until: Option<i64>) {
    let now = now_ms();
    *state.other_pc_focus.lock().unwrap() = until.filter(|&u| u > now && u <= now + 4 * 3_600_000);
}

#[derive(serde::Deserialize)]
struct Incoming {
    origin: String,
    data: sync::SyncedSession,
}

/// Save sessions from your other PCs. One that doesn't fit is skipped (and
/// reported in the log), so it can't stop the others. Returns how many were saved.
#[tauri::command]
fn sync_import_sessions(app: AppHandle, sessions: Vec<Incoming>) -> usize {
    let state = app.state::<AppState>();
    let mut conn = state.db.lock().unwrap();
    let mut saved = 0;
    for s in &sessions {
        let valid_origin = s.origin.len() <= 100 && s.origin.contains(':');
        match valid_origin.then(|| sync::import_session(&mut conn, &s.origin, &s.data)) {
            Some(Ok(())) => saved += 1,
            Some(Err(e)) => eprintln!("sync: skipped session {}: {e}", s.origin),
            None => eprintln!("sync: skipped session with a bad origin"),
        }
    }
    drop(conn);
    if saved > 0 {
        let _ = app.emit("sessions-imported", ()); // more focus: the climber moves
    }
    saved
}

/// What of the climb isn't in the cloud yet.
#[tauri::command]
fn sync_climb_state(state: State<AppState>) -> Result<climb::SyncState, String> {
    climb::sync_state(&state.db.lock().unwrap()).map_err(to_err)
}

#[tauri::command]
fn sync_climb_sent(state: State<AppState>, uids: Vec<String>) -> Result<(), String> {
    climb::mark_sent(&mut state.db.lock().unwrap(), &uids).map_err(to_err)
}

#[tauri::command]
fn sync_climb_import(app: AppHandle, events: Vec<climb::Event>) -> Result<(), String> {
    let new = climb::import(&mut app.state::<AppState>().db.lock().unwrap(), &events, now_ms()).map_err(to_err)?;
    if new > 0 {
        app.emit("climb-changed", ()).map_err(to_err)?;
    }
    Ok(())
}

#[tauri::command]
fn sync_climb_join(app: AppHandle, cloud: Vec<climb::Event>, extra: Vec<climb::Event>) -> Result<(), String> {
    climb::join(&mut app.state::<AppState>().db.lock().unwrap(), &cloud, &extra, now_ms()).map_err(to_err)?;
    app.emit("climb-changed", ()).map_err(to_err)
}

#[derive(serde::Serialize, serde::Deserialize)]
struct Changes {
    rules: Vec<sync::SyncedRule>,
    settings: Vec<sync::SyncedSetting>,
}

/// Rule and setting changes made here after the given times.
#[tauri::command]
fn sync_local_changes(state: State<AppState>, rules_since: i64, settings_since: i64) -> Result<Changes, String> {
    let conn = state.db.lock().unwrap();
    Ok(Changes {
        rules: sync::rules_changed_since(&conn, rules_since).map_err(to_err)?,
        settings: sync::settings_changed_since(&conn, settings_since).map_err(to_err)?,
    })
}

/// Apply rule and setting changes from the cloud where they're newer. Returns
/// the settings that changed, so the windows can update (accent, icon).
#[tauri::command]
fn sync_apply(app: AppHandle, changes: Changes) -> Result<Vec<String>, String> {
    let state = app.state::<AppState>();
    let mut applied = Vec::new();
    let rules_changed_here = {
        let conn = state.db.lock().unwrap();
        for s in &changes.settings {
            let allowed = sync::SYNCED_SETTINGS.contains(&s.key.as_str()) && check_setting(&s.key, Some(&s.value)).is_ok();
            if allowed && sync::apply_setting(&conn, s).map_err(to_err)? {
                if s.key == "theme" {
                    apply_theme(&app, s.value.as_str());
                }
                applied.push(s.key.clone());
            }
        }
        sync::apply_rules(&conn, &changes.rules).map_err(to_err)?
    }; // unlocked before rules_changed locks again
    if rules_changed_here {
        rules_changed(&state)?;
    }
    Ok(applied)
}

#[tauri::command]
fn list_unclassified(state: State<AppState>, session_id: Option<i64>) -> Result<Vec<db::Unclassified>, String> {
    let conn = state.db.lock().unwrap();
    db::unclassified(&conn, &state.rules.lock().unwrap(), session_id).map_err(to_err)
}

#[derive(serde::Serialize)]
struct ExtensionInfo {
    token: String,
    port: u16,
    /// When the extension last reported (Unix ms), None if never since app start.
    last_report_at: Option<i64>,
    server_error: Option<String>,
}

#[tauri::command]
fn get_extension_info(state: State<AppState>) -> Result<ExtensionInfo, String> {
    let token = state.token.lock().unwrap().clone();
    let last_report_at = state.browser.lock().unwrap().as_ref().map(|t| t.received_at);
    let server_error = state.server_error.lock().unwrap().clone();
    Ok(ExtensionInfo { token, port: server::PORT, last_report_at, server_error })
}

/// New token; the extension must be given the new one.
#[tauri::command]
fn regenerate_extension_token(state: State<AppState>) -> Result<(), String> {
    *state.token.lock().unwrap() = server::regenerate_token(&state.data_dir, &server::CredentialManager)?;
    *state.browser.lock().unwrap() = None;
    Ok(())
}

/// Write CSV files for sessions that started in [from, to) into `dir`
/// (chosen by you in a folder dialog). Returns the written file paths.
#[tauri::command]
fn export_csv(state: State<AppState>, from: i64, to: i64, label: String, dir: String) -> Result<Vec<String>, String> {
    let files = export::export(&state.db.lock().unwrap(), from, to, &label, std::path::Path::new(&dir))?;
    Ok(files.iter().map(|p| p.display().to_string()).collect())
}

/// Sessions that started in [from, to) (Unix ms), for the dashboard.
#[tauri::command]
fn get_range(state: State<AppState>, from: i64, to: i64) -> Result<db::RangeData, String> {
    db::get_range(&state.db.lock().unwrap(), from, to).map_err(to_err)
}

#[tauri::command]
fn get_session(state: State<AppState>, id: i64) -> Result<db::SessionDetail, String> {
    db::get_session(&state.db.lock().unwrap(), id).map_err(|e| e.to_string())
}

// ---------- Notion & tasks (PLAN.md §9) ----------

/// Check the integration secret with Notion, then keep it in Windows Credential
/// Manager. Returns the integration's name.
#[tauri::command]
async fn notion_connect(secret: String) -> Result<String, String> {
    let secret = secret.trim().to_string();
    let me = notion::request(&secret, "GET", "/v1/users/me", None).await?;
    notion::save_secret(&secret)?;
    Ok(me.get("name").and_then(|n| n.as_str()).unwrap_or("Notion").to_string())
}

// ---------- update notice (update.rs) ----------

/// The latest release on GitHub, if it's newer than this app.
#[tauri::command]
async fn check_update(app: AppHandle) -> Result<Option<update::Release>, String> {
    let release = update::check(&app.package_info().version.to_string()).await?;
    *app.state::<AppState>().offered_update.lock().unwrap() = release.as_ref().map(|r| r.version.clone());
    Ok(release)
}

/// Download the installer of `version`,
/// start it and quit, so Windows can replace the app. Not during a session.
#[tauri::command]
async fn install_update(app: AppHandle, version: String) -> Result<(), String> {
    if app.state::<AppState>().timer.lock().unwrap().snapshot(now_ms()).is_some() {
        return Err("End your expedition first; installing closes Focus.".into());
    }
    // Only the version GitHub just offered (check_update), never any other.
    if app.state::<AppState>().offered_update.lock().unwrap().as_deref() != Some(version.as_str()) {
        return Err("That's not the update GitHub offered.".into());
    }
    let (path, hash) = update::download(&version).await?;
    update::run_installer(&path, &hash)?;
    app.exit(0);
    Ok(())
}

/// The mini timer's "choose next task" opens the main window.
#[tauri::command]
fn show_main_window(app: AppHandle) {
    show_main(&app);
}

/// Open the Supabase sign-in page (Google / GitHub / Notion) in the default browser.
/// Only that one kind of URL is accepted.
#[tauri::command]
fn open_sign_in(url: String) -> Result<(), String> {
    if !is_sign_in_url(&url) {
        return Err("not a Supabase sign-in URL".into());
    }
    win::open_url(&url)
}

/// `https://<project>.supabase.co/auth/v1/authorize?…` and nothing else.
fn is_sign_in_url(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("https://") else { return false };
    let Some((host, path)) = rest.split_once('/') else { return false };
    let project = host.strip_suffix(".supabase.co").unwrap_or("");
    !project.is_empty()
        && project.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        && path.starts_with("auth/v1/authorize?")
        && url.len() <= 4_000
}

#[tauri::command]
fn notion_disconnect() -> Result<(), String> {
    notion::delete_secret()
}

#[tauri::command]
fn notion_connected() -> bool {
    notion::secret().is_some()
}

/// One Notion API call (only the few that `notion::allowed` lists).
#[tauri::command]
async fn notion_request(method: String, path: String, body: Option<serde_json::Value>) -> Result<serde_json::Value, String> {
    let secret = notion::secret().ok_or("Notion isn't connected (Settings → Notion).")?;
    notion::request(&secret, &method, &path, body).await
}

/// Id of the running session, or an error if there is none.
fn current_session_id(state: &AppState) -> Result<i64, String> {
    let snapshot = state.timer.lock().unwrap().snapshot(now_ms()); // lock released here
    snapshot.map(|s| s.session_id).ok_or_else(|| "No session is running.".to_string())
}

fn check_task(t: &db::TaskInput) -> Result<(), String> {
    if t.page_id.is_empty() || t.page_id.len() > 64 || t.title.len() > 2_000 {
        return Err("invalid task".into());
    }
    Ok(())
}

/// The running session's current task and the queue after it.
#[derive(serde::Serialize)]
struct SessionTasks {
    current: Option<db::SessionTaskRow>,
    queue: Vec<db::TaskRow>,
}

#[tauri::command]
fn get_session_tasks(state: State<AppState>) -> Result<Option<SessionTasks>, String> {
    let Ok(id) = current_session_id(&state) else { return Ok(None) };
    let conn = state.db.lock().unwrap();
    Ok(Some(SessionTasks {
        current: db::current_session_task(&conn, id).map_err(to_err)?,
        queue: db::get_queue(&conn, id).map_err(to_err)?,
    }))
}

/// Replace the queue of upcoming tasks.
#[tauri::command]
fn set_task_queue(app: AppHandle, tasks: Vec<db::TaskInput>) -> Result<(), String> {
    tasks.iter().try_for_each(check_task)?;
    let state = app.state::<AppState>();
    let id = current_session_id(&state)?;
    let conn = state.db.lock().unwrap();
    let now = now_ms();
    let ids = tasks.iter().map(|t| db::upsert_task(&conn, t, now)).collect::<rusqlite::Result<Vec<_>>>().map_err(to_err)?;
    db::set_queue(&conn, id, &ids).map_err(to_err)?;
    let _ = app.emit("tasks-changed", ());
    Ok(())
}

/// Work on `task` now (it leaves the queue if it was in it). A session without
/// a label is named after it.
#[tauri::command]
fn start_task(app: AppHandle, task: db::TaskInput) -> Result<(), String> {
    check_task(&task)?;
    let id = current_session_id(&app.state::<AppState>())?;
    // with_timer: the label is also in the timer, and the new state is broadcast.
    with_timer(&app, |t, conn, now| {
        let task_id = db::upsert_task(conn, &task, now)?;
        db::start_session_task(conn, id, task_id, now)?;
        let queue: Vec<i64> = db::get_queue(conn, id)?.iter().map(|t| t.id).filter(|t| *t != task_id).collect();
        db::set_queue(conn, id, &queue)?;
        t.name_if_unnamed(conn, &task.title)
    })?;
    let _ = app.emit("tasks-changed", ());
    Ok(())
}

/// Stop the current task; `completed` marks it done (saved to Notion by the UI,
/// retried later if offline). Returns the task.
#[tauri::command]
fn finish_task(app: AppHandle, completed: bool) -> Result<Option<db::TaskRow>, String> {
    let state = app.state::<AppState>();
    let id = current_session_id(&state)?;
    let conn = state.db.lock().unwrap();
    let Some(task_id) = db::end_session_task(&conn, id, now_ms(), completed).map_err(to_err)? else { return Ok(None) };
    if completed {
        db::set_done_pending(&conn, task_id, true).map_err(to_err)?;
    }
    let _ = app.emit("tasks-changed", ());
    db::get_task(&conn, task_id).map(Some).map_err(to_err)
}

/// Tasks marked done here that still need to be saved in Notion.
#[tauri::command]
fn pending_tasks(state: State<AppState>) -> Result<Vec<db::TaskRow>, String> {
    db::pending_tasks(&state.db.lock().unwrap()).map_err(to_err)
}

/// Notion now has the done state of task `id`.
#[tauri::command]
fn task_synced(state: State<AppState>, id: i64) -> Result<(), String> {
    db::set_done_pending(&state.db.lock().unwrap(), id, false).map_err(to_err)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Before any window exists, so the taskbar shows our accent icon (see win.rs).
    win::set_process_app_id(TASKBAR_APP_ID);

    tauri::Builder::default()
        // Must be the first plugin: if Focus is already running, a second start
        // just brings the existing window forward and exits (no second tracker,
        // no fight over the extension port).
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main(app)))
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        // "Start with Windows". Windows starts us with --autostart, so we know to
        // stay in the tray instead of opening the window.
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![AUTOSTART_ARG]),
        ))
        // Only remember the mini window's position; the main window opens normally.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::POSITION)
                .with_denylist(&["main"])
                .build(),
        )
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                // Only one shortcut is ever registered (the hotkey setting).
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        toggle_mini(app);
                    }
                })
                .build(),
        )
        .setup(move |app| {
            // Database in %APPDATA%\ch.focus.app\focus.db
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let path = dir.join("focus.db");
            let mut conn = db::open(&path)?;
            db::close_dangling(&conn)?; // sessions left open by a crash
            let rules = db::list_rules(&conn)?;
            // Keeps old events in line with the rules (e.g. events recorded before
            // rules existed). Cheap: one UPDATE per distinct app/site.
            db::reclassify_events(&mut conn, &rules)?;
            let token = server::load_token(&dir, &conn, &server::CredentialManager)?;
            let hotkey = db::get_setting(&conn, "hotkey")?
                .and_then(|v| v.as_str().map(String::from))
                .unwrap_or_else(|| DEFAULT_HOTKEY.into());
            app.manage(AppState {
                db: Mutex::new(conn),
                timer: Mutex::new(Timer::default()),
                rules: Mutex::new(rules),
                browser: Mutex::new(None),
                server_error: Mutex::new(None),
                blocks: Mutex::new(blocker::Blocks::default()),
                token: Mutex::new(token),
                data_dir: dir.clone(),
                icon_path: Mutex::new(None),
                other_pc_focus: Mutex::new(None),
                quitting: AtomicBool::new(false),
                offered_update: Mutex::new(None),
            });
            backup_db(&app.state::<AppState>());

            // A taken hotkey (another app uses it) shouldn't stop the app from starting.
            if let Err(e) = apply_hotkey(app.handle(), &hotkey, None) {
                eprintln!("{e}");
            }

            // Tray icon: left click opens the dashboard, right click shows the menu.
            let start = MenuItem::with_id(app, "start", "Start focus", true, None::<&str>)?;
            let open = MenuItem::with_id(app, "open", "Open dashboard", true, None::<&str>)?;
            let separator = PredefinedMenuItem::separator(app)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&start, &open, &separator, &quit])?;
            TrayIconBuilder::with_id("main")
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("Focus")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => show_main(app),
                    "start" => start_from_tray(app),
                    "quit" => quit_app(app),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main(tray.app_handle());
                    }
                })
                .build(app)?;

            // No Windows border around the frameless main window (shadow stays).
            if let Some(main) = app.get_webview_window("main") {
                if let Ok(hwnd) = main.hwnd() {
                    win::remove_border(hwnd.0 as isize);
                }
                match_caption_to_theme(main.hwnd().ok().map(|h| h.0 as isize), main.theme());
            }
            let theme = db::get_setting(&app.state::<AppState>().db.lock().unwrap(), "theme").ok().flatten();
            apply_theme(app.handle(), theme.as_ref().and_then(|v| v.as_str()));

            spawn_ticker(app.handle().clone());
            spawn_pin_watcher(app.handle().clone());
            spawn_tracker(app.handle().clone());
            spawn_blocker(app.handle().clone());

            // Started by Windows at login: stay quietly in the tray.
            if std::env::args().any(|a| a == AUTOSTART_ARG) {
                if let Some(main) = app.get_webview_window("main") {
                    let _ = main.hide();
                }
            }
            tauri::async_runtime::spawn(server::run(app.handle().clone()));
            Ok(())
        })
        // Closing the main window only hides it to the tray. The mini window has no
        // close button; it closes when the session ends.
        .on_window_event(|window, event| {
            if let WindowEvent::ThemeChanged(_) = event {
                match_caption_to_theme(window.hwnd().ok().map(|h| h.0 as isize), window.theme());
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
                // The block overlay can't be closed with Alt+F4; only by choosing.
                if window.label() == "overlay" {
                    api.prevent_close();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_timer_state,
            start_session,
            pause_timer,
            resume_timer,
            start_focus,
            end_session,
            get_setting,
            set_setting,
            get_extension_info,
            regenerate_extension_token,
            list_rules,
            save_rule,
            delete_rule,
            classify_target,
            list_unclassified,
            get_climb,
            choose_mountain,
            get_active_block,
            resolve_block,
            tag_block,
            confirm_auto_rules,
            sync_claim_account,
            sync_device_id,
            sync_sessions_to_upload,
            sync_mark_uploaded,
            sync_import_sessions,
            sync_climb_state,
            sync_climb_sent,
            sync_climb_import,
            sync_climb_join,
            sync_local_changes,
            sync_apply,
            set_other_pc_focus,
            live_state,
            live_follow,
            check_update,
            install_update,
            get_range,
            export_csv,
            open_sign_in,
            get_autostart,
            set_app_icon,
            set_autostart,
            get_session,
            notion_connect,
            notion_disconnect,
            notion_connected,
            notion_request,
            get_session_tasks,
            set_task_queue,
            start_task,
            finish_task,
            pending_tasks,
            task_synced,
            show_main_window
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::{check_setting, clean_pattern, is_sign_in_url};
    use serde_json::json;

    #[test]
    fn settings_allowlist_and_types() {
        assert!(check_setting("store_titles", Some(&json!(false))).is_ok());
        assert!(check_setting("store_titles", None).is_ok());
        assert!(check_setting("store_titles", Some(&json!("yes"))).is_err());
        assert!(check_setting("anything_else", Some(&json!(true))).is_err());
        assert!(check_setting("idle_minutes", Some(&json!(5))).is_ok());
        assert!(check_setting("idle_minutes", Some(&json!(0))).is_err());
        assert!(check_setting("idle_minutes", Some(&json!(2.5))).is_err());
        assert!(check_setting("default_focus_min", Some(&json!(181))).is_err());
    }

    #[test]
    fn only_supabase_sign_in_urls_are_opened() {
        assert!(is_sign_in_url("https://abcd1234.supabase.co/auth/v1/authorize?provider=github&code_challenge=x"));
        assert!(!is_sign_in_url("http://abcd1234.supabase.co/auth/v1/authorize?provider=github"));
        assert!(!is_sign_in_url("https://evil.com/auth/v1/authorize?x"));
        assert!(!is_sign_in_url("https://evil.com#.supabase.co/auth/v1/authorize?x"));
        assert!(!is_sign_in_url("https://a@b.supabase.co/auth/v1/authorize?x"));
        assert!(!is_sign_in_url("https://abcd.supabase.co/rest/v1/profiles"));
        assert!(!is_sign_in_url("file:///C:/Windows/System32/calc.exe"));
    }

    #[test]
    fn score_config_is_validated() {
        let ok = json!({ "weights": { "learning": 50, "distractions": 20, "deepFocus": 15, "blocks": 15 },
                         "distractionsPerHourForZero": 12, "penaltyReturned": 10, "penaltyOverrode": 25, "debounceSec": 5 });
        assert!(check_setting("score_config", Some(&ok)).is_ok());
        let mut zero = ok.clone();
        zero["weights"] = json!({ "learning": 0, "distractions": 0, "deepFocus": 0, "blocks": 0 });
        assert!(check_setting("score_config", Some(&zero)).is_err(), "weights can't all be 0");
        let mut neg = ok.clone();
        neg["penaltyReturned"] = json!(-5);
        assert!(check_setting("score_config", Some(&neg)).is_err());
        assert!(check_setting("score_config", Some(&json!("nope"))).is_err());
        assert!(check_setting("day_start_hour", Some(&json!(4))).is_ok());
        assert!(check_setting("day_start_hour", Some(&json!(13))).is_err());
        assert!(check_setting("accent_color", Some(&json!("#C6F432"))).is_ok());
        assert!(check_setting("accent_color", Some(&json!("red"))).is_err());
        assert!(check_setting("accent_color", Some(&json!("#12345g"))).is_err());
    }

    #[test]
    fn icon_sizes_are_checked() {
        use super::check_icon_size;
        assert!(check_icon_size(32, 32, 32 * 32 * 4).is_ok());
        assert!(check_icon_size(32, 32, 32 * 32 * 4 - 1).is_err(), "wrong byte count");
        assert!(check_icon_size(32, 0, 0).is_err(), "zero height");
        assert!(check_icon_size(32, 600, 32 * 600 * 4).is_err(), "too tall");
        // Would wrap to 0 in u32 arithmetic (65536 * 16384 * 4 = 2^32).
        assert!(check_icon_size(65_536, 16_384, 0).is_err());
    }

    #[test]
    fn hotkey_setting_must_parse() {
        assert!(check_setting("hotkey", Some(&json!("Ctrl+Alt+F"))).is_ok());
        assert!(check_setting("hotkey", Some(&json!("Ctrl+Shift+KeyP"))).is_ok());
        assert!(check_setting("hotkey", Some(&json!("Banana+Q"))).is_err());
        assert!(check_setting("hotkey", Some(&json!(""))).is_err());
    }

    #[test]
    fn patterns_are_cleaned() {
        assert_eq!(clean_pattern("  YouTube.com ").unwrap(), "youtube.com");
        assert!(clean_pattern("   ").is_err());
        assert!(clean_pattern("you tube.com").is_err());
    }
}
