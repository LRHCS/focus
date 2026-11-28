mod db;

use rusqlite::Connection;
use serde::Serialize;
use std::sync::Mutex;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Manager, State, WindowEvent,
};

/// Shared app state. Tauri keeps one instance and hands it to commands.
/// `Mutex` makes sure only one thread uses the SQLite connection at a time.
struct AppState {
    db: Mutex<Connection>,
    db_path: String,
}

#[derive(Serialize)]
struct DbStatus {
    path: String,
    schema_version: i64,
    tables: Vec<String>,
}

/// Called from the UI (`invoke("db_status")`) to show that the DB is set up.
/// Returning `Result<_, String>` turns a Rust error into a rejected JS promise.
#[tauri::command]
fn db_status(state: State<AppState>) -> Result<DbStatus, String> {
    let conn = state.db.lock().unwrap();
    Ok(DbStatus {
        path: state.db_path.clone(),
        schema_version: db::schema_version(&conn).map_err(|e| e.to_string())?,
        tables: db::table_names(&conn).map_err(|e| e.to_string())?,
    })
}

/// Bring the dashboard window back from the tray.
fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize(); // `let _ =` ignores the (unimportant) error result
        let _ = w.show();
        let _ = w.set_focus();
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            // Database in %APPDATA%\ch.focus.app\focus.db
            let dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&dir)?;
            let path = dir.join("focus.db");
            let conn = db::open(&path)?;
            app.manage(AppState {
                db: Mutex::new(conn),
                db_path: path.display().to_string(),
            });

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
                    "quit" => app.exit(0),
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
            Ok(())
        })
        // Closing the main window only hides it to the tray; "Quit" in the tray exits.
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![db_status])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
