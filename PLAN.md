# Focus — Plan

Status (2026-12-26): 1.6.0 contains milestones 1–11 as changed below, 14–17, and the longer rest. Shared focus syncs between two real PCs; its window fixes (1.5.1) and the longer rest still need your test. Milestone 18 (landing page, §12) is online at lrhcs.ch/en/project/focus; its pull request here is waiting for your review.

---

## 0. Prerequisites (you install these)

| Tool | Status on your PC |
|---|---|
| Node 22 / npm 10 | ✅ installed |
| Rust 1.89, `stable-x86_64-pc-windows-msvc` | ✅ installed |
| WebView2 runtime | ✅ installed |
| Git | ✅ installed |
| **Visual Studio Build Tools 2022, "Desktop development with C++" workload** (MSVC linker + Windows 11 SDK) | ❌ **missing**: Rust can't link on Windows without it |

Install it from https://visualstudio.microsoft.com/visual-cpp-build-tools/, tick **Desktop development with C++**, and keep the default components (MSVC v143 + Windows 11 SDK). Then reboot. Milestone 1 can't start until this is done.

---

## 1. Decisions (from your answers)

| # | Topic | Decision |
|---|---|---|
| Setup | Location / VCS | `C:\Coding\focus`, local git only, npm, English UI |
| Timer | Session model | A **study session** = focus → break → focus → break … until **you end it**. You pick focus and break lengths when you start (presets + custom; defaults 25/5). |
| Timer | Longer rest (2026-12-24; before: no long break) | After X minutes of focus since the last one (default 100, 0 = never), rounded up to whole blocks, the break is Y minutes (default 20). Both set per session, defaults in Settings. A shared session carries them; the default settings don't sync (that would need another run of `schema.sql`). |
| Timer | Auto-advance | Breaks start automatically; the next focus block waits for a click in the mini window. |
| Timer | Mini window | Visible for the whole session (focus = red, break = green, paused = grey). Closes when the session ends. |
| Timer | End of session | Main window comes back and opens the **Session Report** (§6). |
| Timer | Block score | ~~1–5 self-rating~~ (dropped Nov 28: you shouldn't rate yourself). When a focus block ends, the mini window shows that block's **measured** score for 10 s. |
| Tracking | When | **Only during a study session** (focus + breaks). Nothing is recorded otherwise. |
| Tracking | Idle | > 2 min without input = idle, **unless** the extension reports an audible tab or the foreground window is fullscreen (lectures). |
| Tracking | Browser | **Chrome only.** Domain + page title are stored, never the full URL. Titles follow the "store titles" setting (default on). |
| Day | Boundary | A day runs **04:00 → 04:00** (configurable). |
| Rules | Matching | Domain level, with wildcards (`*.ethz.ch`). Process names match case-insensitively (`code.exe`). |
| Blocking | Model | **Default-deny during focus.** Every app and site is blocked *unless* it's on the allowed list (your ETH/Learning stuff + a small system list). Breaks never block. |
| Blocking | Unblocking | Each rule has an **"allowed during focus"** toggle that you control. Learning rules start allowed; everything else starts blocked. |
| Blocking | Overlay | Shown on the monitor that has the blocked window. |
| Blocking | Site page | "Back to work" goes back in history, or closes the tab if there's no history. |
| Blocking | Override | 5 min for that app/site, or until the focus phase ends, whichever comes first. |
| Extension | Pairing | Fixed port `127.0.0.1:47821`. A random token is generated on first run; you copy it from Settings into the extension options once. |
| Score | Formula | See §5. Idle counts as not-Learning. Purely measured; there is no self-rating. |
| Split | Rust vs TS | Rust: OS access, tracker, classifier, timer state, HTTP server, DB writes. **TypeScript: all aggregation and the focus score** (Vitest tests). |

### Defaults I picked for questions you skipped (change any of them)
- **Q7 hotkey:** `Ctrl+Alt+F` toggles the mini window, rebindable in Settings.
- **Q15 rule conflicts:** the most specific match wins. Exact process/domain beats a wildcard, and a longer wildcard beats a shorter one (`*.moodle.ethz.ch` > `*.ethz.ch`).

---

## 2. Architecture

```
┌────────────────────────── Tauri app (focus.exe) ──────────────────────────┐
│                                                                            │
│  Rust core (src-tauri/src)                                                 │
│   ├─ timer.rs      session state machine (phase, ends_at, paused)          │
│   ├─ tracker.rs    every 2 s: foreground window → process, title,          │
│   │                idle (GetLastInputInfo), fullscreen check               │
│   ├─ classify.rs   rules → category + allowed?   (unit-tested)             │
│   ├─ blocker.rs    focus phase + not allowed + no override → overlay       │
│   ├─ server.rs     axum on 127.0.0.1:47821, bearer token                   │
│   ├─ db.rs         rusqlite, migrations, inserts + simple range queries    │
│   └─ commands.rs   #[tauri::command] glue for the UI                       │
│                                                                            │
│  Windows (React + TS + Tailwind, one Vite app, routed by window label)     │
│   ├─ main      dashboard, history, session report, settings, rules         │
│   ├─ mini      frameless, always-on-top, draggable, remembers position     │
│   └─ overlay   full-screen semi-transparent block screen                   │
│                                                                            │
│  src/lib/score.ts, aggregate.ts   pure functions, Vitest-tested            │
└────────────────────────────────────────────────────────────────────────────┘
          ▲  GET /state  (phase, allowed domains, overrides)
          │  POST /tab    (domain, title, audible)   every change + 5 s heartbeat
          │  POST /block  (domain, outcome)
┌─────────┴──────────── Chrome extension (MV3, /extension) ─────────────────┐
│ service worker: tab listeners → POST /tab; checks each navigation against  │
│ /state; redirects blocked tabs to block.html. Unreachable → fail open +    │
│ grey badge.                                                                │
└────────────────────────────────────────────────────────────────────────────┘
```

**Why the timer is in Rust:** the main window is hidden during a session, and the tracker and blocker both need to know the current phase. Keeping the timer state in one place (Rust) avoids syncing it between windows. It's about 100 lines of plain state-machine code.

**Chrome itself (`chrome.exe`) is never blocked as an app.** Site blocking happens in the extension. Chrome-internal pages (`chrome://…`, new tab) are allowed. Local PDFs opened in Chrome (`file://…pdf`) count as the pseudo-domain `local-pdf` → Learning.

**System allow-list (seeded, editable, hidden behind an "advanced" toggle):** `explorer.exe`, `focus.exe`, `ShellExperienceHost.exe`, `StartMenuExperienceHost.exe`, `SearchHost.exe`, `LockApp.exe`, `Taskmgr.exe`, `SystemSettings.exe`, `TextInputHost.exe`. These are Neutral but allowed during focus, so the Windows shell can't trigger blocks.

---

## 3. Data model (SQLite, `%APPDATA%\ch.focus.app\focus.db`)

```sql
study_sessions (id, started_at, ended_at, focus_min, break_min, long_rest_min, long_rest_after, task_label)
phases         (id, session_id, kind 'focus'|'break'|'waiting', started_at, ended_at,
                paused_ms, completed BOOL, self_rating — unused since Nov 28)
events         (id, session_id, phase_id, started_at, ended_at,
                app TEXT, title TEXT NULL, domain TEXT NULL,
                category 'learning'|'neutral'|'distraction'|'idle')
rules          (id, kind 'app'|'domain', pattern, category,
                allowed_in_focus BOOL, is_system BOOL, created_at)
block_events   (id, session_id, phase_id, at, kind 'app'|'site', target,
                outcome 'returned'|'overrode')
settings       (key PRIMARY KEY, value JSON)
```

- `waiting` = the gap between a break ending and you clicking "Start focus". It's recorded so the insights can measure break overruns and what you did during them.
- Timestamps are Unix ms (UTC). The day boundary is applied in TS when grouping.
- `events` are written when a sample differs from the open event (app, domain, title, category, idle), or when the phase changes. The open event's `ended_at` is updated every 2 s, so a crash loses at most 2 s.
- The category is stored on the event when it's recorded. If you reclassify later, the events table is updated too, so the dashboard reflects the new category.
- Migrations: a numbered SQL list in `db.rs`, version kept in `PRAGMA user_version`.

---

## 4. Seed rules (please review)

**Learning (allowed in focus)**
- Notes / study: `notion.exe`, `anki.exe`
- Programming apps: `code.exe`, `cursor.exe`, `devenv.exe` (Visual Studio), `pycharm64.exe`, `idea64.exe`, `clion64.exe`, `webstorm64.exe`, `datagrip64.exe`, `WindowsTerminal.exe`, `powershell.exe`, `pwsh.exe`, `cmd.exe`, `git-bash.exe`, `python.exe`, `node.exe`, `jupyter-lab.exe`
- Claude: `claude.exe` (desktop app)
- Domains: `*.ethz.ch`, `local-pdf`, `localhost` / `127.0.0.1` (dev servers, Jupyter), `notion.so`, `*.notion.so`, `notion.site`, `claude.ai`, `leetcode.com`, `ankiweb.net`, `stackoverflow.com`, `*.stackexchange.com`, `github.com`, `docs.python.org`, `developer.mozilla.org`, `*.readthedocs.io`, `docs.rs`, `react.dev`, `nextjs.org`, `tailwindcss.com`, `typescriptlang.org`, `wikipedia.org`, `*.wikipedia.org`

**Distraction (blocked)**
- Apps: `steam.exe`, `discord.exe`, `spotify.exe`
- Domains: `youtube.com`, `*.youtube.com`, `instagram.com`, `reddit.com`, `netflix.com`, `twitch.tv`, `x.com`, `tiktok.com`, `9gag.com`

**Neutral, blocked** (everything else, plus a few explicit ones so they show in the list): `whatsapp.exe`, `telegram.exe`, `chatgpt.com`, `mail.google.com`, `outlook.live.com`

You can switch any of these to allowed later in the Rules page.

---

## 5. Focus score (TypeScript, `src/lib/score.ts`)

Computed over the **focus phases** of a study session (breaks are ignored):

```
focus_s      = Σ focus phase duration − paused time
learning_s   = Σ event time in focus phases with category = learning
               (idle is not learning)

L  (Learning share)  = 100 · learning_s / focus_s
S  (Switch rate)     = max(0, 100 − 100 · switches_per_hour / 60)
       switch = foreground app/domain changes and the new one stays ≥ 5 s
       switches_per_hour = switches / (focus_s / 3600)
B  (Blocks)          = max(0, 100 − 10 · returned − 25 · overrode)

score = (wL·L + wS·S + wB·B) / (wL + wS + wB)       default w = 60 / 25 / 15
day score = duration-weighted mean of that day's session scores
```

All constants (60/h, 10, 25, 5 s, weights) live in Settings. The UI shows L, S and B with their raw inputs ("41 min of 50 Learning → 82"). The README documents the formula.

**Tests (Vitest):** empty session, all-Learning, all-idle, pauses excluded, switch debounce (4 s blip = not a switch), switch-rate clamp, block penalties and clamp, custom weights, day aggregation, day boundary at 04:00.
**Tests (cargo):** wildcard matching, most-specific-wins, case-insensitivity, unknown → Neutral, allowed flag, `local-pdf`/`chrome://` handling.

---

## 5b. Insights engine (TypeScript, `src/lib/insights/`)

Goal: after each session, and on the dashboard, tell you **why** a session went well or badly and **what to try next**, using every piece of data the app records: events (app, domain, title, category, idle), phases (lengths, pauses, waiting gaps, time of day), block events, task labels, and your own history.

Everything is computed locally with plain, deterministic rules. No AI and no cloud. Each insight is a pure function `(data, baseline) → Insight | null` with its own Vitest tests. It returns `null` when there isn't enough data, so you never see an insight built on 2 data points.

Every insight card shows: **headline** → **evidence** (the exact numbers) → a small chart → **sample size**. Some also get a one-line suggestion. Cards are ranked by how far the value deviates from your personal baseline (median of your last 14 days), so the most unusual or important ones come first.

### Per session (shown in the Session Report)
| Insight | Example output | Data used |
|---|---|---|
| **Focus curve** | "Learning share drops from 92 % to 61 % after minute 20 of a focus block" | events binned per 5 min of block |
| **Time to first drift** | "First non-Learning activity after 11 min (your median: 17)" | events, block events |
| **Distraction triggers** | "4 of 6 block attempts happened right after you left Anki" | the event before each distraction / block |
| **Recovery time** | "After a distraction you needed 3.5 min on average to get back to ≥ 2 min of Learning" | event sequence |
| **Deep-work stretches** | "3 stretches ≥ 15 min, longest 34 min in VS Code" | Learning runs |
| **Where Learning time went** | "VS Code 42 min · LeetCode 18 · Notion 9" (split by task label) | events × category |
| **Break discipline** | "Breaks ran 6 min over on average, mostly YouTube" | waiting phases + break events |
| **Block score trend** | "Blocks 1–2 scored 90+, block 4 dropped to 58 (mostly YouTube)" | measured score per block |
| **Idle / pauses** | "7 min idle in focus, mostly in block 4" | idle events, paused_ms |
| **Fatigue** | "Blocks 1–3 average 88, block 4+ average 64" | score per block index |
| **vs your baseline** | "Better than 78 % of your last 30 sessions" | history |

### Across sessions (Dashboard → Insights tab; needs ≥ 5 sessions)
| Insight | Example |
|---|---|
| **Best time of day** | "Sessions started 08–11 score 84, after 20:00 score 61" |
| **Best focus length** | "50/10 sessions score 9 points higher than 25/5" |
| **Best weekday** | |
| **Ideal session length** | "Your score drops after ~3 h / 4 blocks; consider ending earlier" |
| **Recurring triggers & time sinks** | top 5 over 30 days, with trend arrows |
| **Task comparison** | "LeetCode sessions score 85, Analysis II sessions 62" |
| **Override trend** | overrides per focus hour, this week vs last |
| **Weakest component** | which of Learning share / switches / blocks costs you the most points, with its trend |
| **Weekly summary** | focus time, score, best/worst day vs previous week |
| **Streaks & personal bests** | days in a row with ≥ 1 session, longest deep-work stretch ever |

All thresholds (bin size, minimum sample sizes, baseline window) are constants in one `config.ts` file.

---

## 6. Screens

- **Start session** (main window): focus/break minutes (presets 25/5, 50/10, 90/15, custom), longer rest and after how much focus, optional task label → Start. The main window then hides to the tray.
- **Mini window:** countdown, phase colour, task label, pause/resume, skip-break, **End session**. Measured block score shown for 10 s after each focus block.
- **Overlay:** "This is a distraction. Back to work?", showing the app name. [Back to work] minimises it. [Override] is greyed out with a 5 s countdown (10 s until Dec 5), then lasts 5 min. Dec 5: the overlay and the extension's block page can also tag the target **Learning** or **Neutral**, which saves a rule allowing it from then on.
- **Session Report** (opens after you end a session): score + L/S/B breakdown, focus time, number of focus blocks, category timeline, top apps/sites, block attempts (returned vs overrode, worst offenders), switches/h, longest Learning stretch, measured score per focus block, and the **per-session insight cards** (§5b) at the top. Any unclassified app/site has **[Learning] [Neutral] [Distraction]** buttons for one-click classification. Dec 5: for apps and sites no rule covers, the app first saves a **guess** from a built-in list (`guess.rs`, marked "auto"); the report and the Rules page list these under "Tagged by Focus" to change or accept ("Looks right"). Anything still unknown counts as Neutral and is **not** blocked (before: blocked); Neutral rules you set are allowed during focus too, only Distractions block. Dec 22: a guessed distraction is blocked on the first visit, before the guess is saved as a rule.
- **Today:** the same widgets, aggregated over all of today's sessions, with session bands on the timeline.
- **History:** 7 / 30 days, trend charts for focus time, score and focus blocks (Recharts). A list of past sessions, each opening its Session Report.
- **Insights:** the cross-session insight cards (§5b), with a 7 / 30 / all-time switch.
- **Rules:** table (pattern, kind, category, allowed-in-focus toggle), add/edit/delete, search.
- **Settings:** durations, idle threshold, day boundary, store titles, score weights and constants, hotkey, sound on/off, start with Windows, extension token (copy / regenerate), CSV export.

---

## 7. Milestones

Each one ends with: run it → verify → `git commit` → I tell you what to test manually.

| # | Milestone | Done when |
|---|---|---|
| 1 | **Scaffold:** Tauri v2 + React + TS + Tailwind + Vitest, rusqlite with migrations, tray icon with menu (Open / Quit), git init | `npm run tauri dev` opens a window, the DB file exists with the tables, the tray menu works |
| 2 | **Timer + mini window:** Rust state machine, start screen, mini window (drag, position remembered), notifications + sound, global hotkey, phases written to DB, stub Session Report | A full focus → break → focus → End cycle works with 1-min durations; rows are in `phases` |
| 3 | **Tracker:** foreground process/title every 2 s, idle + fullscreen detection, event merging, titles setting; runs only during sessions | Switching between VS Code / Explorer / idle during a session produces correct merged rows |
| 4 | **Server + extension (tracking only):** axum server + token, MV3 extension with options page (token), tab reporting incl. audible, grey badge when offline | Chrome browsing during a session shows domains in `events` instead of Chrome window titles |
| 5 | **Rules + settings UI:** classifier (+ cargo tests), seed rules, rules CRUD page, settings page, reclassify updates past events | Changing a rule changes the category of new and existing events |
| 6 | **Blocking:** app overlay (multi-monitor aware), extension block page, override timer, `block_events` logging | During focus, a blocked app → overlay, blocked site → block page; breaks never block; overrides expire after 5 min |
| 7 | **Dashboard + score:** `score.ts` / `aggregate.ts` with Vitest tests, full Session Report, Today, History, one-click classify | Tests pass; numbers in the report match a hand-checked session |
| 8 | **Insights engine:** per-session cards in the report + cross-session Insights tab, each with Vitest tests on hand-made fixtures, plus a dev-only "preview with sample data" switch (generated in memory, never written to the database) so the cross-session cards can be checked before you have weeks of real data | Tests pass; each card shows on fixture data and is hidden when there isn't enough data |
| 9 | **Polish:** start with Windows, tray "Start focus", CSV export (sessions / phases / events / blocks for a date range), `.msi` via WiX, README (setup, extension load-unpacked, score formula) | The `.msi` installs on your PC and the app works after a reboot |
| 10 | **Notion tasks** (§9): connect, pick database + properties, due-task picker, task queue in the session, ✓ Done writes back to Notion, time per task in the report | A task marked done in the mini timer is done in Notion; the report shows minutes per task |
| 11 | **Focus Social: accounts + friends** (§10): two installers (offline / Social), Supabase schema with row-level security, sign-in (email + password, Google, GitHub), usernames, friend requests, this week's ranking by focus time, live "studying now" | Two people sign in, become friends, and each sees the other's week and live status; the offline MSI has no social code |
| 12 | **Study together:** rooms with a shared timer the host runs; everyone in the room follows the same phases and sees who's in | Two PCs in one room switch to break at the same moment |
| 13 | **Streaks + challenges:** daily study streaks, weekly goals, small challenges between friends | A streak survives a day boundary at 04:00 and breaks after a day without focus |
| 14 | **Expeditions** (released in 1.4.0): focus time climbs real mountains in 3D, on the homepage, in the mini window and on History | Done |
| 15 | **Falls + turn the mountain** (§11): opening something blocked drops the climber; drag the homepage mountain to turn it | Opening a blocked site during focus drops the climber by the mountain's fall once, visible in the mini window and on the homepage; dragging turns the mountain and a double-click brings the climber back into view |
| 16 | **Climb sync** (§11): mountain, height, falls and summits are the same on all your PCs | A summit, a fall and a mountain switch made on PC A show on PC B within 5 s, and also after B was offline |
| 17 | **Shared focus** (§11): start on one PC, the others join | With the setting on, starting on A starts B within 3 s; pause, skip and end work from both; History counts the focus time once |
| 18 | **Landing page** (§12): students see what Focus does and download it | On a laptop and a phone: scrolling climbs the Matterhorn from night to sunrise, Download gets the newest installer, and the page is complete without WebGL and with reduced motion |

---

## 10. Focus Social (milestones 11–13)

Decisions (Nov 28): **Supabase** (hosted Postgres + auth + RLS, your own free project). Sign-in with **email + password, Google, GitHub**. Shared with accepted friends only: per day focus time, pomodoros, score; live phase, end time and label. Ranking by **weekly focus time** (Mon → today), score as an extra column. **Two installers**: the offline one is everything up to M10 and contains no social code (Vite drops it; the Rust callback route is behind the `social` cargo feature); "Focus Social" adds the Friends page. Rooms (M12) use a shared timer run by the host. M12 decisions (Nov 29): friends see and join your open room, anyone else joins with its 6-character code; only the host pauses / skips / starts focus; the host ending the session closes the room and ends everyone's. Members' timers copy the host's phase and end time (`Timer::join` / `Timer::follow`), so phase switches happen locally at the same moment; the main window polls the room every 3 s on a "room-poll" event from Rust (hidden pages get their own timers slowed to once a minute).

**Change (Dec 5):** friends, ranking, live status, usernames and study rooms were removed again (never released). Focus Social is now **sign-in + sync between your own PCs**: finished sessions (phases, blocks, tasks, label, score; no event log), rules (newer change wins, deletions travel) and the look / timer / score / Notion-database settings. A synced session carries its score, since its events stay on the PC that recorded it. Database side `src-tauri/src/sync.rs` (migration 5), cloud side `src/lib/social/deviceSync.ts`, tables `supabase/schema.sql`. Option "block on this PC while another one focuses" (off by default, per PC): each PC writes `device_status.focus_until`; one with the option on polls every 20 s and blocks Distractions under a made-up phase (`blocker::other_pc_phase`, session 0 = not logged).

**Change (Dec 6):** one app, one installer ("Focus"). Signing in is optional (Settings → Account); signed out it's the offline app, signed in it syncs and can block while another PC focuses. Connecting Notion while signed out asks whether to sign in with Notion instead ("Just tasks" = the pasted secret). No cargo feature, no `--mode social`; Supabase keys in `.env.local`.

## 11. Falls and shared expeditions (milestones 15–17)

Who uses this in the next 2 weeks? You, daily, on two PCs.

| Topic | Decision (2026-12-23) |
|---|---|
| Fall: when | As soon as the block screen appears, for apps and sites, also if you go straight back to work. |
| Fall: how far | Differs per mountain, about 17–34 min of focus (table below). |
| Shared focus | The other PC joins by itself if its setting "Join focus from my other PCs" is on. |
| Turning | You can turn the mountain on the homepage. |

| Mountain | Fall | Costs about |
|---|---|---|
| Table Mountain | 100 m | 17 min |
| Olympus | 100 m | 20 min |
| Fuji | 100 m | 24 min |
| Matterhorn | 120 m | 27 min |
| Mont Blanc | 110 m | 27 min |
| Kilimanjaro | 100 m | 29 min |
| Aconcagua | 80 m | 30 min |
| Denali | 70 m | 32 min |
| K2 | 55 m | 33 min |
| Everest | 50 m | 34 min |

### Defaults I picked (override any)
- **Same slip:** the same app or site again within 1 minute is one fall. A different one is a new fall.
- **Not a distraction after all:** tagging it Learning or Neutral on the block screen takes the fall back.
- **Limits:** never below the start of the climb, and a summit you reached is never lost. Focus statistics don't change, only the climb.
- **Feedback:** the climber slides down, and the block screen and mini window show "−100 m".
- **Turning:** drag sideways to turn, up / down to tilt a little; no zoom. The view stays where you leave it; double-click returns to the climber. Not in the mini window, where dragging moves the window.
- **Merging the climbs you have now:** all summits are kept (the same summit on both PCs counts once), each mountain keeps its higher progress, and the most recently chosen mountain is the current one.
- **A PC that syncs for the first time** (while another one's climb is in the cloud) adds only what it has more of, then uses the shared list (`joinClimbs`).
- **Focusing on two PCs at once** counts once towards the climb.
- **Shared session:** any PC can pause, skip, start the next focus or end it, for all of them. It appears once in History, scored by the PC you used most. If both start at the same moment, the earlier start wins. If a PC goes offline, its timer carries on.
- **Quit or crash:** takes only that PC out; it joins again after a restart if another PC is still in the session, otherwise the session ends. A session nobody touched for an hour isn't joined.
- **Joining:** the mini window replaces the main window on the joining PC, and when the session ends the main window comes back with the report on every PC (changed 2026-12-23; before, joining left the main window alone). The setting is per PC, needs sign-in, and starts on where "block on this PC while another one focuses" is on, otherwise off. That older option stays for PCs that shouldn't join.

### How it works
- **The climb becomes a list of events** (mountain chosen, summit, fall), only ever added to. The height is worked out from the events and the focus phases, so two PCs that were offline merge without overwriting each other. SQLite migrations 6 and 7 `climb_events`; Supabase table `climb_events`. M15 builds it locally, M16 syncs it.
- **One row per account, `live_session`,** holds the shared timer: all phases so far, paused, lengths, label, the PCs in it, and a version number so two clicks at once can't overwrite each other. Rules in `src/lib/live.ts`, cloud side `src/lib/social/liveSession.ts`, database side `src-tauri/src/live.rs` (migration 8: each PC's copy has the same `shared_id`, and `used_ms` picks the one History shows).
- **Efficient:** Supabase Realtime pushes changes over one open connection. A PC writes only when you click something; phase switches happen locally from the end time. A check every 60 s catches anything missed while offline. This replaces the check every 20 s and `device_status`.
- **What newly leaves the PC:** mountain, summits, the time and height of each fall (not the app or site), and the running session's timer and label. Only you can read it (row-level security).
- **You run `supabase/schema.sql` again** before testing M16 and M17. Both PCs need the new version.

### Order and releases
M15, then M16, then M17, one branch and PR each. /release-review runs on M16 and M17, since both add tables.

## 12. Landing page (milestone 18)

Status: design approved and page built 2026-12-26. Address (decided 2026-12-26): `lrhcs.ch/[language]/project/focus`, on Rui's personal site, in English for every language. The build is copied to `public/focus/` there; online since 2026-12-26.

| Topic | Decision |
|---|---|
| For | Students with a Windows PC. Main action: download the installer. |
| Idea | The scroll is the climb: one mountain (Matterhorn, 7 h of focus), one continuous camera move. Scrolling back walks back down. |
| Look | Night at the foot, sunrise at the summit. The light in the 3D scene changes, and the text colours with it. |
| Signature | Section headings and the download button are yellow Swiss hiking signs with real focus times ("Matterhorn 7 h"). Everything around them stays quiet. |
| Hosting | GitHub Pages. Goes online only when the user says so. |

**Sections**
1. **Foot, night:** what Focus is in one sentence, the Matterhorn in moonlight, Download.
2. **First stage, before dawn:** focus time is climbing time. The climber moves and the height counts up.
3. **The fall:** a distraction opens (the app's real block page) and the climber drops 120 m, the app's real number. The only moment that breaks the smooth climb.
4. **Rest at camp, first light:** rests, the longer rest, and the session report (real app screens with sample data).
5. **Two PCs, one rope:** sessions shared between your PCs.
6. **Summit, sunrise:** all ten mountains with their hours, Download, what to expect (Windows only, SmartScreen warning, free, data stays local unless you sign in), GitHub, terrain credits.

**Build**
- Own folder `website/`, own package.json: Vite, TypeScript, Three.js, GSAP ScrollTrigger, Lenis. No React. Terrain files and mountain data come from the app, so there is one copy.
- The app isn't changed, except that the scene code in `Mountain3D.tsx` may move to its own file so both can use it.
- Download asks GitHub for the newest release; if that fails, it links to the releases page.
- Phones: same climb, lighter 3D (no live shadows, lower resolution), and "Send the link to your PC" instead of Download.
- Reduced motion, no WebGL or no JavaScript: still images per section and all the text.
- Fonts are served from the page; no tracking and no cookies.

**Not included:** invented reviews or user numbers, a blog, sign-up, other languages (English only).

## 9. Notion task integration (milestone 10, after the core)

Decided 2026-11-28: build it after M6–M9. This is the **one exception to "everything stays local"**: the app talks to `api.notion.com`, but only to read tasks (title, due date, done state) and to set the done state. Tracking data (apps, sites, events, scores) never leaves the PC.

**Connection**
- You create an *internal integration* at notion.so/my-integrations and paste its secret into Settings. Then you share the task database with the integration (Notion: ••• → Connections). OAuth isn't used: it needs a web server holding a client secret, which a local app can't keep secret.
- The secret is stored in **Windows Credential Manager** (Rust `keyring` crate), not in `focus.db`. Only Rust calls Notion, so the secret never reaches the webview.
- API version `2025-09-03`: a database can contain several *data sources*. The flow is to list the databases shared with the integration, then `GET /v1/databases/{id}` to find its data source(s), then query with `POST /v1/data_sources/{id}/query`. If a database has more than one data source, you pick one.

**Setup (Settings → Notion)**
- Pick the database (and data source if there are several).
- Map the properties, auto-detected where possible and changeable:
  - **Title**: the title property.
  - **Due**: a Date property.
  - **Done**: a Checkbox, *or* a Status/Select property plus which option means done (e.g. "Done"). When marking done with Status, the app sets that option.
- A "Test" button shows how many tasks would currently be listed.

**Which tasks show:** not done and due **within the next 7 days, overdue included**, sorted by due date. A toggle shows all open tasks.

**Session flow**
- Start screen: the Task field becomes a picker. Choose one or more Notion tasks as a **queue** (reorderable), or still type a free-text label.
- Running (main window and mini timer): the **current task** is shown with **✓ Done**. Done writes to Notion, marks the task finished locally and asks for the next task from the queue or the due list. Skipping or switching tasks is also possible.
- If Notion is unreachable, Done is saved locally and retried later. The session never blocks on the network.

**Data:** new tables `tasks` (notion_page_id, title, due, last_synced_at) and `session_tasks` (session_id, task_id, started_at, ended_at, completed). Events and phases stay as they are. The report and insights get **time per task** and "tasks completed per session". Tasks are cached locally so past reports still show their titles.

**Tests:** property auto-detection, the done-value mapping (checkbox / status / select), due-filter date logic, the queue/next-task state machine, and offline retry. HTTP is mocked; no real Notion calls in tests.

---

## 8. Open questions

1. **Optional local AI summary?** On top of the rule-based cards, a short written summary could be produced by a model that runs entirely on your PC (Ollama), so nothing leaves the machine. It needs a ~5 GB download and a decent GPU/CPU. *My suggestion: leave it out for now, and add it as a 10th milestone later if you want it.*
2. **"Always allow" on the overlay?** Should the overlay and block page get a third button, **[Always allow]** (also behind the 10 s countdown), that flips the rule's toggle permanently? Or should unblocking happen only in the Rules page, which takes more effort and is harder to do impulsively? *My suggestion: Rules page only.*
3. **Breaks in the report:** should break time be shown in the report at all (what you did during breaks), or only focus phases? *My suggestion: show it in the timeline, exclude it from every number.*
4. **Pausing:** is there a maximum pause length, or can a pause last forever? *My suggestion: no limit, but paused time is excluded from focus time and shown in the report.*
5. **Skip break:** the plan includes a "skip break" button that jumps straight to the next focus block. Keep it?
6. **Unsigned `.msi`:** Windows SmartScreen will warn when you install it ("unknown publisher"). That's fine for a personal app, just so you know.
