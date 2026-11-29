# Focus

Pomodoro study app for Windows 11 with activity tracking, soft blocking and session insights. Everything stays local (the optional Focus Social build adds friends and rankings, see the end). See [PLAN.md](PLAN.md).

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

Your data lives in `%APPDATA%\ch.focus.app\` (database, daily backups, extension token). Uninstalling the app keeps it; delete that folder to remove everything.

**Using the app:** the tray icon (Focus dial) has **Start focus** (your default durations), **Open dashboard** and **Quit**. Closing the window only hides it. Export any day or range as CSV in **Settings → Data** (four files: sessions, phases, events, blocks; load with `pd.read_csv(..., encoding="utf-8-sig")`).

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

## Focus Social (login, friends, ranking, study rooms)

There are two installers:

| Installer | What it is |
|---|---|
| `Focus_<version>_x64_en-US.msi` | Everything above. Offline apart from Notion; contains no login or social code at all. |
| `Focus Social_<version>_x64_en-US.msi` | The same, plus accounts: a sign-in screen covers the window until you're signed in, a **Friends** page (add friends, this week's ranking, who's studying now, study rooms) and **Settings → Account**. |

Both use the same data folder, so switching keeps your history. They share one installer identity (`upgradeCode` in both Tauri configs): installing one removes the other, so only one Focus is ever installed and running.

**Usernames are unique.** The database refuses a second account with the same username (`unique` in `supabase/schema.sql`); while you type, the app checks it live and offers free alternatives (`ana2`, `ana_2`, …). Usernames are lowercase, so "Ana" and "ana" are the same name. Display names don't have to be unique: friends are always added by username, and lists show the `@username` next to the name. You can change both in Settings → Account; friendships stay, because they're stored by account, not by name.

**What Focus Social shares, and with whom:** per study day your focus time, completed focus blocks and focus score; while a session runs, its phase, end time and label. Only you and friends you've accepted can read it (row-level security in [`supabase/schema.sql`](supabase/schema.sql)). A room you host also shares its timer and label with its members and your friends. Apps, sites, window titles, events and blocks never leave the PC.

**Study rooms.** Switch on **Open a room** on the Session page before you start: you become the host and get a 6-character code. Friends see the room on their Friends page and click **Join**; anyone else joins with the code. Everyone's timer follows the host's: the same phases and end times, so all PCs switch to a break at the same moment (each timer switches by itself; only the host's pause, skip and start focus travel over the network, picked up within about 3 s). Only the host can pause or skip; the others can leave at any time. When the host ends the session, the room closes and everyone's session ends with it. Each person's session, tracking and score stay their own; the mini timer shows the code and who's in. A room whose host hasn't been heard from for 3 minutes counts as closed. Timer times come from the host's clock, so PCs whose clocks differ by a few seconds switch a few seconds apart (Windows syncs the clock automatically).

### Set up the backend (once)

1. Create a free project at [supabase.com](https://supabase.com).
2. **SQL Editor** → paste all of `supabase/schema.sql` → Run. (After an update that changes the file, run it again: it only adds what's missing.)
3. **Authentication → URL Configuration → Redirect URLs**: add `http://127.0.0.1:47821/auth/callback`.
4. **Authentication → Sign In / Providers**:
   - **Email**: on. Keep "Confirm email" on (new accounts get a link) or turn it off for quicker testing.
   - **GitHub**: create an OAuth app at github.com/settings/developers with callback URL `https://<project>.supabase.co/auth/v1/callback`, paste its client ID and secret into Supabase.
   - **Google**: in Google Cloud Console create an OAuth client (type "Web application") with the same callback URL as an authorised redirect URI, paste ID and secret into Supabase.
   - **Notion**: at notion.so/profile/integrations create a new integration of type **Public**, set its redirect URI to the same callback URL, and paste its OAuth client ID and secret into Supabase. This is separate from the internal integration described under "Notion tasks".
5. Copy `.env.social.local.example` to `.env.social.local` and fill in the project URL and the **anon / publishable** key from **Project Settings → API**. (The anon key is meant to ship in apps; never use the service_role key.)

### Build

```powershell
npm.cmd run social:build   # Focus Social only
npm.cmd run release        # both installers
npm.cmd run social:dev     # run the Social build in development
```

**Signing in with Notion can also connect your tasks:** on Notion's screen, share your task database. Back in the app, Focus asks "Sync your Notion tasks too?"; yes saves that Notion access (Windows Credential Manager, like a pasted secret) and opens Settings → Notion to pick the database. If tasks are already connected, it doesn't ask.

Google, GitHub and Notion sign-in open your browser; it comes back to the app's local server (`127.0.0.1:47821/auth/callback`, the port the Chrome extension also uses) and the app finishes signing in by itself.
