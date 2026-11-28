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
