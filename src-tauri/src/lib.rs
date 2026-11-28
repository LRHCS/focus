mod db;
mod server;
mod timer;
mod tracker;
mod win;

use rusqlite::Connection;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut, ShortcutState};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_window_state::{AppHandleExt, StateFlags};
use timer::{Timer, Transition};

/// WebView2 flags. Every window must use the exact same string (WebView2 shares one
/// browser process), so the main window gets it too, in tauri.conf.json.
/// The first part is Tauri's default; `--autoplay-policy` lets the mini window
/// play the phase-change sound without a click first.
const BROWSER_ARGS: &str =
    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --autoplay-policy=no-user-gesture-required";

/// No keyboard/mouse input for this long = idle (PLAN.md §1).
const IDLE_AFTER_MS: i64 = 2 * 60_000;
const TRACK_EVERY: Duration = Duration::from_secs(2);
/// The extension reports on every tab change plus every 30 s; older reports are
/// treated as "extension not connected".
const BROWSER_FRESH_MS: i64 = 75_000;

const MINI_W: f64 = 280.0;
const MINI_H: f64 = 160.0;

/// Shared app state. Tauri keeps one instance and hands it to commands.
/// `Mutex` makes sure only one thread uses each part at a time.
/// Lock order is always timer → db → browser, so two threads can never wait on each other.
struct AppState {
    db: Mutex<Connection>,
    timer: Mutex<Timer>,
    /// Latest report from the Chrome extension (None until it connects).
    browser: Mutex<Option<server::BrowserTab>>,
    /// Set if the extension server couldn't start (e.g. port already in use).
    server_error: Mutex<Option<String>>,
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as i64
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
    let mut builder = WebviewWindowBuilder::new(app, "mini", WebviewUrl::App("index.html".into()))
        .title("Focus timer")
        .inner_size(MINI_W, MINI_H)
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
        let y = (area.position.y as f64 + area.size.height as f64) / scale - MINI_H - 16.0;
        builder = builder.position(x, y);
    }
    builder.build()?;
    Ok(())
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

fn notify_transition(app: &AppHandle, t: &Transition, break_min: i64) {
    let (title, body) = match t {
        Transition::FocusDone => ("Focus block done".to_string(), format!("Take a {break_min}-minute break.")),
        Transition::BreakDone => ("Break over".to_string(), "Click Start focus when you're ready.".to_string()),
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
                notify_transition(&app, &t, timer.break_min());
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
            // Fullscreen or a tab playing sound (e.g. a lecture video) is never idle.
            let (sample, began_at) = if idle_ms >= IDLE_AFTER_MS && !fg.fullscreen && !audible {
                (tracker::Sample::idle(), now - idle_ms)
            } else {
                // Not set yet → store titles (your chosen default). But if the
                // setting can't be read, fail closed and don't store them.
                let store_titles = match db::get_setting(&conn, "store_titles") {
                    Ok(None) => true,
                    Ok(Some(v)) => v.as_bool().unwrap_or(false),
                    Err(_) => false,
                };
                // In Chrome, use the extension's domain + tab title instead of the
                // window title. Without a fresh report, fall back to the window title.
                let (domain, title) = match tab {
                    Some(t) if fg.app.eq_ignore_ascii_case("chrome.exe") => (t.domain, t.title),
                    _ => (None, fg.title),
                };
                let sample = tracker::Sample {
                    app: fg.app,
                    title: if store_titles { Some(title) } else { None },
                    domain,
                    category: "neutral".into(), // milestone 5: from the rules
                };
                (sample, now)
            };
            if let Err(e) = recorder.record(&conn, now, snap.session_id, snap.phase_id, sample, began_at) {
                eprintln!("tracker: {e}");
            }
        }
    });
}

// ---------- commands (called from JS with `invoke("name", { args })`) ----------

#[tauri::command]
fn get_timer_state(state: State<AppState>) -> Option<timer::Snapshot> {
    state.timer.lock().unwrap().snapshot(now_ms())
}

/// JS passes camelCase keys (`focusMin`); Tauri maps them to these snake_case names.
/// `async` because it creates a window: on Windows, creating a window from a
/// synchronous command blocks the main thread and the new window stays blank.
#[tauri::command]
async fn start_session(app: AppHandle, focus_min: i64, break_min: i64, task_label: Option<String>) -> Result<(), String> {
    if !(1..=180).contains(&focus_min) || !(1..=60).contains(&break_min) {
        return Err("Focus must be 1–180 min and break 1–60 min.".into());
    }
    let label = task_label.map(|l| l.trim().to_string()).filter(|l| !l.is_empty());
    with_timer(&app, |t, conn, now| t.start(conn, now, focus_min, break_min, label))?;
    open_mini(&app).map_err(|e| e.to_string())?;
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.hide();
    }
    Ok(())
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

/// `rating: None` = skipped.
#[tauri::command]
fn rate_focus(app: AppHandle, phase_id: i64, rating: Option<i64>) -> Result<(), String> {
    with_timer(&app, |t, conn, _| t.rate(conn, phase_id, rating))
}

#[tauri::command]
async fn end_session(app: AppHandle) -> Result<(), String> {
    end_session_now(&app)
}

/// Also used by the tray's Quit item (which can't await an async command).
fn end_session_now(app: &AppHandle) -> Result<(), String> {
    let mut ended = None;
    with_timer(app, |t, conn, now| {
        ended = t.end(conn, now)?;
        Ok(())
    })?;
    close_mini(app);
    if let Some(id) = ended {
        show_main(app);
        let _ = app.emit("session-ended", id); // main window opens the report
    }
    Ok(())
}

/// Settings the UI may read and write, with the JSON type each must have.
/// Anything else is rejected, so the UI can't store arbitrary data.
fn check_setting(key: &str, value: Option<&serde_json::Value>) -> Result<(), String> {
    let valid_type = match key {
        "store_titles" => value.is_none_or(|v| v.is_boolean()),
        _ => return Err(format!("unknown setting: {key}")),
    };
    if valid_type { Ok(()) } else { Err(format!("wrong value type for setting {key}")) }
}

#[tauri::command]
fn get_setting(state: State<AppState>, key: String) -> Result<Option<serde_json::Value>, String> {
    check_setting(&key, None)?;
    db::get_setting(&state.db.lock().unwrap(), &key).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_setting(state: State<AppState>, key: String, value: serde_json::Value) -> Result<(), String> {
    check_setting(&key, Some(&value))?;
    db::set_setting(&state.db.lock().unwrap(), &key, &value).map_err(|e| e.to_string())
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
    let token = server::token(&state.db.lock().unwrap()).map_err(|e| e.to_string())?;
    let last_report_at = state.browser.lock().unwrap().as_ref().map(|t| t.received_at);
    let server_error = state.server_error.lock().unwrap().clone();
    Ok(ExtensionInfo { token, port: server::PORT, last_report_at, server_error })
}

/// New token; the extension must be given the new one.
#[tauri::command]
fn regenerate_extension_token(state: State<AppState>) -> Result<(), String> {
    server::regenerate_token(&state.db.lock().unwrap()).map_err(|e| e.to_string())?;
    *state.browser.lock().unwrap() = None;
    Ok(())
}

#[tauri::command]
fn get_session(state: State<AppState>, id: i64) -> Result<db::SessionDetail, String> {
    db::get_session(&state.db.lock().unwrap(), id).map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let hotkey = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyF);

    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        // Only remember the mini window's position; the main window opens normally.
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(StateFlags::POSITION)
                .with_denylist(&["main"])
                .build(),
        )
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, shortcut, event| {
                    if event.state() == ShortcutState::Pressed && shortcut == &hotkey {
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
            let conn = db::open(&path)?;
            db::close_dangling(&conn)?; // sessions left open by a crash
            app.manage(AppState {
                db: Mutex::new(conn),
                timer: Mutex::new(Timer::default()),
                browser: Mutex::new(None),
                server_error: Mutex::new(None),
            });

            // A taken hotkey (another app uses it) shouldn't stop the app from starting.
            use tauri_plugin_global_shortcut::GlobalShortcutExt;
            if let Err(e) = app.global_shortcut().register(hotkey) {
                eprintln!("could not register Ctrl+Alt+F: {e}");
            }

            // Tray icon: left click opens the dashboard, right click shows the menu.
            let open = MenuItem::with_id(app, "open", "Open dashboard", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &quit])?;
            TrayIconBuilder::with_id("main")
                .icon(app.default_window_icon().unwrap().clone())
                .tooltip("Focus")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => show_main(app),
                    "quit" => {
                        // End a running session cleanly so its time is saved.
                        let _ = end_session_now(app);
                        app.exit(0);
                    }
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

            spawn_ticker(app.handle().clone());
            spawn_tracker(app.handle().clone());
            tauri::async_runtime::spawn(server::run(app.handle().clone()));
            Ok(())
        })
        // Closing the main window only hides it to the tray. The mini window has no
        // close button; it closes when the session ends.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_timer_state,
            start_session,
            pause_timer,
            resume_timer,
            start_focus,
            rate_focus,
            end_session,
            get_setting,
            set_setting,
            get_extension_info,
            regenerate_extension_token,
            get_session
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::check_setting;
    use serde_json::json;

    #[test]
    fn settings_allowlist_and_types() {
        assert!(check_setting("store_titles", Some(&json!(false))).is_ok());
        assert!(check_setting("store_titles", None).is_ok());
        assert!(check_setting("store_titles", Some(&json!("yes"))).is_err());
        assert!(check_setting("anything_else", Some(&json!(true))).is_err());
    }
}
