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

**Run the dev app from a normal terminal (Windows Terminal / PowerShell), not from a terminal inside the Claude desktop app.** Claude is an MSIX-packaged app, and programs started from its built-in terminal inherit its sandbox: their writes to `%APPDATA%` are silently redirected to `%LOCALAPPDATA%\Packages\Claude_…\LocalCache\Roaming\ch.focus.app`. The app then works on a different copy of the database than when started any other way, so data seems to vanish when you switch. The installed app is not affected.

Backups: a copy of the database is written to `%APPDATA%\ch.focus.app\backups\` at every start and after every session (one file per day, last 14 days kept).

## Chrome extension (website tracking)

The extension tells the app which site the active tab is on. It only sends the domain (e.g. `moodle-app2.let.ethz.ch`) and the tab title, never full URLs, and only to the app on this PC (`127.0.0.1:47821`).

1. Open `chrome://extensions` and switch on **Developer mode** (top right).
2. Click **Load unpacked** and pick the `extension` folder of this project.
3. In the Focus app, open **Settings → Chrome extension** and click **Copy**.
4. On the extension's card in `chrome://extensions`, click **Details → Extension options**, paste the token and click **Save & test**. It should say "✓ Connected to the Focus app".
5. Optional: pin the extension (puzzle icon → pin). A grey **off** badge means it can't reach the app (app not running, or wrong token). Tracking and blocking then simply don't happen.

After changing files in `extension/`, click the reload icon on the extension's card.
