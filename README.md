# Focus

Pomodoro study app for Windows 11 with activity tracking, soft blocking and session insights. Everything stays local unless you sign in (optional), which syncs your study between your PCs (see the end). See [PLAN.md](PLAN.md).

## Install

1. Build the installer (once, see Development for prerequisites):
   ```powershell
   npm.cmd install
   npm.cmd run tauri build
   ```
   The installer is `src-tauri\target\release\bundle\msi\Focus_<version>_x64_en-US.msi`.
2. Double-click it. Windows SmartScreen may say "Windows protected your PC" because the installer isn't code-signed (that costs money and is pointless for a personal app): click **More info → Run anyway**.
3. Start **Focus** from the Start menu. In **Settings → System**, turn on **Start with Windows** so it's always running (quietly in the tray) and the extension stays connected.
4. Set up the Chrome extension (next section).

Your data lives in `%APPDATA%\ch.focus.app\` (database, daily backups). The extension token and the Notion secret are in Windows Credential Manager (`ch.focus.app`). Uninstalling the app keeps all of it; delete that folder (and those two credentials) to remove everything.

**Using the app:** the tray icon (Focus dial) has **Start focus** (your default durations), **Open dashboard** and **Quit**. Closing the window only hides it. Export any day or range as CSV in **Settings → Data** (four files: sessions, phases, events, blocks; load with `pd.read_csv(..., encoding="utf-8-sig")`). Text that starts with `=`, `+`, `-` or `@` (a page title, say) gets a leading `'` so Excel shows it as text instead of running it as a formula.

**Longer rest:** after enough focus (100 min by default) the next rest is a longer one (20 min), then the count starts over. It counts whole stages: after stage 4 with 25 min, after stage 2 with 50 min. Set both when you start an expedition, or the defaults in **Settings → General → Timer** (per PC; a session shared between PCs uses the numbers of the PC that started it). 0 or empty = never.

**Updates:** when a newer release is on [GitHub](https://github.com/LRHCS/focus/releases), the title bar shows **Update x.y.z**. Clicking it shows the release notes; **Install** downloads the installer, opens it and closes Focus. Your data stays. (Not during a session.) The installer only runs if its SHA-256 matches the release's `SHA256SUMS.txt`. To publish: `npm.cmd run release` builds the MSI and writes `SHA256SUMS.txt` next to it (`src-tauri\target\release\bundle\msi\`); attach both to a release tagged `v<version>` (the MSI under its default name `Focus_<v>_x64_en-US.msi`). The repository must be public.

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

## Focus score

Every session gets a score from 0 to 100, computed from its **focus phases only** (breaks never count). Code: [`src/lib/score.ts`](src/lib/score.ts), tested in `score.test.ts`.

| Component | Formula | Meaning |
|---|---|---|
| **L** Learning share | `100 · learning time / focus time` | Time on apps/sites classified as Learning. Idle time counts as *not* learning; paused time is excluded from focus time. |
| **D** Distractions | `100 − 100 · distraction visits per focus hour / 12` (clamped 0–100) | A visit is a stay of **≥ 5 s** on an app/site classified as Distraction; distractions right after each other are one visit. Switching between other apps (video in the browser, notes in Notion) never counts. |
| **W** Deep focus | `100 · Σ longest stretch of each focus block / focus time` | A stretch is unbroken time on Learning or Neutral apps; a distraction, going idle or pausing ends it. |
| **B** Blocks | `100 − 10 · back-to-work − 25 · overrides` (clamped 0–100) | Block attempts during focus. |

```
score = (50·L + 20·D + 15·W + 15·B) / 100
```

- **Day score** = average of that day's session scores, weighted by focus time. A day runs from **04:00 to 04:00**, so late-night sessions count for the evening they started in.
- Sessions with less than 1 minute of focus get no score.
- All constants (weights, 12 distractions/h, the 10/25 penalties, the 5 s threshold, the day start) can be changed in **Settings → Focus score**. Scores are always recomputed from the raw data, so a change also applies to past sessions.
- Example: 50 min focus with 40 min Learning, 5 min notes, one 5-min visit to Discord in the middle (longest stretch 23 min) and one "back to work":
  L = 80, D = 100 − 100·1.2/12 = 90, W = 100·23/50 = 46, B = 90 → score = (50·80 + 20·90 + 15·46 + 15·90)/100 = **78**.

## Expeditions

Focus time climbs a real mountain: one hour of focus is one hour of climbing. Opening something blocked during focus makes the climber fall 50–120 m, depending on the mountain (17–34 minutes of focus; `src/lib/falls.json`). The same app or site within a minute is one fall, tagging it Learning or Neutral on the block screen takes the fall back, and you never fall below the start or lose a summit. Only the climb changes, not your focus time or score.

On the homepage, drag the mountain to turn it; double-click to go back to the climber.

## Chrome extension (website tracking)

The extension tells the app which site the active tab is on. It only sends the domain (e.g. `moodle-app2.let.ethz.ch`) and the tab title, never full URLs, and only to the app on this PC (`127.0.0.1:47821`).

1. Open `chrome://extensions` and switch on **Developer mode** (top right).
2. Click **Load unpacked** and pick the `extension` folder of this project.
3. In the Focus app, open **Settings → Chrome extension** and click **Copy**.
4. On the extension's card in `chrome://extensions`, click **Details → Extension options**, paste the token and click **Save & test**. It should say "✓ Connected to the Focus app".
5. Optional: pin the extension (puzzle icon → pin). A grey **off** badge means it can't reach the app (app not running, or wrong token). Tracking and blocking then simply don't happen.

After changing files in `extension/`, click the reload icon on the extension's card.

## Notion tasks

The one part of the app that uses the internet: it reads task titles, due dates and done state from one Notion database, and sets done. Tracking data never leaves the PC.

1. Create an internal integration at notion.so/my-integrations and copy its secret.
2. In Notion, open your task database → ••• → Connections → add the integration.
3. Settings → Notion: paste the secret and click Connect. It's stored in Windows Credential Manager (entry `ch.focus.app`), not in the database.
4. Pick the database. Title, due date and the done property are detected: a checkbox, a status plus the group that means done (e.g. "Complete": every option in it counts, and Done sets the one named like done), or a select plus its done option. Check them, click Test, then Save.

Starting a session lists open tasks due in the next 7 days (overdue included), or all open tasks. The ones you pick become a queue. While the session runs, **✓ Done** (main window or mini timer) ticks the task off in Notion and starts the next one. **Skip** moves it to the end of the queue. If Notion can't be reached, Done is saved locally and retried every minute. The report shows focus time per task.

## Accounts and sync (optional)

There's one app and one installer. Without an account, Focus is fully offline (apart from Notion, if you connect it). In **Settings → Account** you can sign in (email, Google, GitHub or Notion); then your study follows you to every PC you sign in on, and your other PCs can join a running expedition. Settings → Account also shows when it last synced. Signing out stops syncing; everything on the PC stays.

**Connecting Notion while signed out:** clicking **Connect** in Settings → Notion asks whether to sign in with Notion. **Sign in with Notion** signs you in and uses that Notion access for tasks too (share your task database on Notion's screen, then pick it in Settings → Notion). **Just tasks** connects only the pasted secret, as before.

(Up to 1.2.x there was a separate "Focus Social" installer. Installing this version replaces either one and keeps your data: same data folder, same installer identity.)

**What syncs** (the running session, finished ones and the expedition within seconds, over a live connection; the rest every minute):

- **Finished sessions** with their focus blocks, breaks, label, tasks, blocked attempts and focus score. A session from another PC appears in History, Insights and the charts like any other; its report says "recorded on another PC".
- **The running session:** its timer, phases and label (see "Join focus from my other PCs").
- **Rules** (including deletions and the app's guesses) and these **settings**: theme, accent colour, icon style, default focus / break length, day start, score weights, idle minutes, sound, and which Notion database holds your tasks.
- **The expedition**: mountains chosen, summits, and when the climber fell (not over which app or site). The height follows from these and your sessions, so focus on one PC moves the climber on the others once the session ends. Focusing on two PCs at once counts once.
- If the same rule or setting is changed on two PCs, the later change wins.

**What stays on each PC:** the event log, that is which apps and sites you used and their window titles. That's why a session from another PC brings its score along instead of having it recomputed, and why it adds no time to "Top apps / sites" or "Focus time by category". Also local: the hotkey, "store window titles", and the Notion secret (Windows Credential Manager).

**Join focus from my other PCs** (Settings → Account, per PC; off until you turn it on, unless the block option below was on): start an expedition on one PC and this one joins within seconds; its mini timer replaces the main window, as if you had started there. When the session ends, the main window comes back with the report on every PC. Pause, resume, skip, start and end work from any of them, for all of them.
- Each PC tracks and blocks on its own. History counts the session once, with the score from the PC you used most, and the tasks from all of them.
- If two PCs start at the same moment, the one that started first wins. A PC that's offline carries on by itself and catches up later.
- Quitting Focus, or a crash, only takes that PC out of the session; it's back in when Focus starts again. If no other PC was in it, the session ends.
- A PC with this off still shares the sessions you start on it, unless another PC is already in one.
- It's one row per account (`live_session`), written only when you click something. A session nobody touched for an hour isn't joined any more.

**Block on this PC while another one focuses** (Settings → Account, off by default, per PC; for a PC that shouldn't join): while a focus block runs on another PC signed in to the same account, this PC blocks distraction apps and sites too. It tracks nothing and starts no session, so these blocks aren't logged, but they do make your climber fall; "Override" still works after 5 s and lasts for that focus block.

**One account per PC:** a PC's data syncs with the first account that syncs on it. If someone else signs in there, nothing syncs for them (Settings → Account says so), so two people sharing a PC never copy each other's data into their accounts.

Only you can read your data: every table has row-level security `user_id = auth.uid()` ([`supabase/schema.sql`](supabase/schema.sql)).

### Set up the backend (once)

1. Create a free project at [supabase.com](https://supabase.com).
2. **SQL Editor** → paste all of `supabase/schema.sql` → Run. (After an update that changes the file, run it again: it only adds what's missing.) Coming from the friends / study rooms version (1.3.0 development builds)? Also run `supabase/cleanup-friends.sql` to drop those tables.
3. **Authentication → URL Configuration → Redirect URLs**: add `http://127.0.0.1:47821/auth/callback`.
4. **Authentication → Sign In / Providers**:
   - **Email**: on. Keep "Confirm email" on (new accounts get a link) or turn it off for quicker testing.
   - **GitHub**: create an OAuth app at github.com/settings/developers with callback URL `https://<project>.supabase.co/auth/v1/callback`, paste its client ID and secret into Supabase.
   - **Google**: in Google Cloud Console create an OAuth client (type "Web application") with the same callback URL as an authorised redirect URI, paste ID and secret into Supabase.
   - **Notion**: at notion.so/profile/integrations create a new integration of type **Public**, set its redirect URI to the same callback URL, and paste its OAuth client ID and secret into Supabase. This is separate from the internal integration described under "Notion tasks".
5. Copy `.env.local.example` to `.env.local` and fill in the project URL and the **anon / publishable** key from **Project Settings → API**. (The anon key is meant to ship in apps; never use the service_role key.)

**Signing in with Notion (from Settings → Account) can also connect your tasks:** on Notion's screen, share your task database. Back in the app, Focus asks "Sync your Notion tasks too?"; yes saves that Notion access (Windows Credential Manager, like a pasted secret) and opens Settings → Notion to pick the database. If tasks are already connected, it doesn't ask.

Google, GitHub and Notion sign-in open your browser; it comes back to the app's local server (`127.0.0.1:47821/auth/callback`, the port the Chrome extension also uses) and the app finishes signing in by itself.

## Landing page

`website/` is a page of its own: scrolling climbs the Matterhorn from night to sunrise. `npm install`, then `npm run dev` or `npm run build` in that folder. It uses the app's terrain and mountain data. It's online at [lrhcs.ch/en/project/focus](https://www.lrhcs.ch/en/project/focus): `npm run build:lrhcs`, then copy `dist/` over `public/focus/` in the lrhcs.ch repository and push that. Without WebGL or JavaScript, or with reduced motion, it shows still pictures (`public/stills`). `scripts/shots.mjs` makes those and the report picture with the installed Chrome.

## Expedition terrain

The 3D mountains use real elevation data from [Mapterhorn](https://mapterhorn.com) (open data from Copernicus and national surveys). `node scripts/terrain.mjs` downloads it once and writes the height maps in `src/assets/terrain/`.
