# Focus

Pomodoro study app for Windows 11 with activity tracking, soft blocking and session insights. Everything stays local. See [PLAN.md](PLAN.md).

## Development

Prerequisites: Node 22+, Rust (MSVC toolchain), Visual Studio Build Tools with "Desktop development with C++".

```powershell
npm install
npm run tauri dev     # run the app
npm test              # TypeScript tests (Vitest)
cd src-tauri; cargo test   # Rust tests
```

The database lives at `%APPDATA%\ch.focus.app\focus.db`.

If PowerShell says "running scripts is disabled", use `npm.cmd` instead of `npm` (e.g. `npm.cmd run tauri dev`).

## Chrome extension (website tracking)

The extension tells the app which site the active tab is on. It only sends the domain (e.g. `moodle-app2.let.ethz.ch`) and the tab title, never full URLs, and only to the app on this PC (`127.0.0.1:47821`).

1. Open `chrome://extensions` and switch on **Developer mode** (top right).
2. Click **Load unpacked** and pick the `extension` folder of this project.
3. In the Focus app, open **Settings → Chrome extension** and click **Copy**.
4. On the extension's card in `chrome://extensions`, click **Details → Extension options**, paste the token and click **Save & test**. It should say "✓ Connected to the Focus app".
5. Optional: pin the extension (puzzle icon → pin). A grey **off** badge means it can't reach the app (app not running, or wrong token). Tracking and blocking then simply don't happen.

After changing files in `extension/`, click the reload icon on the extension's card.
