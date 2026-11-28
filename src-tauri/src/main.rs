// Build as a Windows GUI app in every build (debug too), so no console window opens.
// Closing that console would also kill the app. `npm run tauri dev` still shows
// the app's output in the terminal you started it from.
#![windows_subsystem = "windows"]

fn main() {
    focus_lib::run()
}
