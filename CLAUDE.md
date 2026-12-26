# Focus

Windows focus timer (Tauri v2): sessions climb real mountains in 3D, it tracks and blocks distractions, optional Supabase sync. PLAN.md is the source of truth for scope.

## Commands
- Dev: `npm run tauri dev`, run by the user in their own terminal, never you. UI only: `npm run dev` + pages in `dev/*.html` (port 1420)
- Test: `npx vitest run`; Rust: `cargo test --quiet` in `src-tauri/`
- Typecheck: `npx tsc --noEmit -p .`
- Landing page (own package.json): `npm run dev` / `npm run build` in `website/` (port 1430). After changing the 3D stage or the report, redo its pictures with `website/scripts/shots.mjs`. Never put it online without the user's OK
- Lint: none. Don't run `cargo fmt`
- Build: `npm run tauri build -- --no-bundle` (exe only, for previews)
- Release, only when the user says "compile": bump the version in package.json, package-lock.json, src-tauri/tauri.conf.json, src-tauri/Cargo.toml on the branch; `npm run release` (MSI + SHA256SUMS.txt); after the merge, tag `vX.Y.Z` on main and `gh release create` with both files

## Architecture
- `src-tauri/src/` (Rust) owns state and I/O: timer, tracker, blocker, climb events (`climb.rs`), the session shared between PCs (`live.rs`), SQLite (`db.rs`), local server for the extension, Supabase sync, updater
- `src/` (React) is UI; pure logic lives in `src/lib/` (score, aggregate, insights, mountains, climb, live). The climber's height is never stored: `climb.ts` replays the events and focus phases
- `src/lib/mountain-scene.ts`: terrain, light and route in three.js, shared by the app (`Mountain3D.tsx`) and the landing page
- `website/`: the landing page (Vite, three.js, GSAP, Lenis, no React). It imports terrain and mountain data from `src/`
- `extension/`: Chrome MV3 extension; reports tabs to the local server, shows the block page
- `scripts/terrain.mjs` generates `src/assets/terrain/` and `src/lib/terrain-meta.json`; never hand-edit them

## Git
- Never commit to main. One branch per milestone: `milestone/<n>-<slug>`
- One logical change per commit; the message says why
- When the milestone's "done when" is met: push, open a PR with a summary, what to test manually, and risks. Never merge: the user reviews and merges

## Rules
- Pure-logic modules have tests; every bug fix starts with a failing test. No tests for UI glue or trivial wrappers
- Never edit `.env*`. SQLite: append a migration to `MIGRATIONS` in `db.rs`, never edit an old one. Supabase: edit `supabase/schema.sql` (safe to re-run); the user runs it, never you and never via the Supabase MCP
- Before a new feature run /plan-milestone. Before a release, and on changes to auth, tokens, secrets, network endpoints, SQL or third-party APIs, run /release-review
- Keep Rust small and commented; the user is a CS student learning from it
- Stop only processes you started (the preview `src-tauri/target/release/focus.exe`); ask the user to quit the installed Focus from the tray
- When commands, conventions or architecture change, update this file in the same commit

## Done means
Typecheck + tests pass, PLAN.md status line updated, committed on the milestone branch, PR opened.
