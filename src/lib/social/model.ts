/**
 * Focus Social (milestones 11–12): the pure part — rows as they come from Supabase
 * (supabase/schema.sql), and what the Friends page computes from them.
 * Tested in model.test.ts; the network calls are in api.ts.
 */
import { addDays, type DayPoint } from "../aggregate";
import type { Follow, PhaseKind, TimerState } from "../timer";

export type Profile = { id: string; username: string; display_name: string | null };
export type Friendship = { requester: string; addressee: string; status: "pending" | "accepted" };
export type DayStat = { user_id: string; day: string; focus_ms: number; pomodoros: number; score: number | null };
export type LivePhase = "focus" | "break" | "waiting" | "paused";
export type LiveRow = { user_id: string; phase: LivePhase | null; label: string | null; ends_at: string | null; updated_at: string };

/** 3–20 lowercase letters, digits or _ (same check as the database). */
export const USERNAME = /^[a-z0-9_]{3,20}$/;

/** A live status not refreshed for this long counts as offline (app closed, PC asleep). */
export const LIVE_STALE_MS = 3 * 60_000;

/** Window event fired after you pick a username, so publishing can start. */
export const PROFILE_CREATED = "focus-profile-created";

export const nameOf = (p: Profile) => p.display_name || p.username;

/** Who is a friend, who asked me, whom I asked. */
export function friendLists(rows: Friendship[], me: string) {
  const other = (f: Friendship) => (f.requester === me ? f.addressee : f.requester);
  return {
    friends: rows.filter((f) => f.status === "accepted").map(other),
    incoming: rows.filter((f) => f.status === "pending" && f.addressee === me).map((f) => f.requester),
    outgoing: rows.filter((f) => f.status === "pending" && f.requester === me).map((f) => f.addressee),
  };
}

/** Monday of the week a study day ("YYYY-MM-DD") is in. */
export function weekStart(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  const weekday = (new Date(y, m - 1, d).getDay() + 6) % 7; // Mon = 0 … Sun = 6
  return addDays(day, -weekday);
}

export type RankRow = { profile: Profile; focusMs: number; pomodoros: number; score: number | null; rank: number; me: boolean };

/**
 * This week's ranking (Monday → `today`) by focus time. Score is the week's
 * average weighted by focus time. Equal focus time = equal rank (1, 1, 3).
 */
export function weeklyRanking(people: Profile[], stats: DayStat[], me: string, today: string): RankRow[] {
  const from = weekStart(today);
  const rows = people.map((profile) => {
    const days = stats.filter((s) => s.user_id === profile.id && s.day >= from && s.day <= today);
    const focusMs = days.reduce((sum, s) => sum + s.focus_ms, 0);
    const scored = days.filter((s) => s.score !== null && s.focus_ms > 0);
    const scoredMs = scored.reduce((sum, s) => sum + s.focus_ms, 0);
    return {
      profile,
      focusMs,
      pomodoros: days.reduce((sum, s) => sum + s.pomodoros, 0),
      score: scoredMs ? Math.round(scored.reduce((sum, s) => sum + s.score! * s.focus_ms, 0) / scoredMs) : null,
      rank: 0,
      me: profile.id === me,
    };
  });
  rows.sort((a, b) => b.focusMs - a.focusMs || a.profile.username.localeCompare(b.profile.username));
  rows.forEach((r, i) => (r.rank = i > 0 && r.focusMs === rows[i - 1].focusMs ? rows[i - 1].rank : i + 1));
  return rows;
}

/** "Focusing · 12 min left", or null when not studying / offline. */
export function liveText(row: LiveRow | undefined, now: number): string | null {
  if (!row?.phase || now - Date.parse(row.updated_at) > LIVE_STALE_MS) return null;
  const left = row.ends_at ? Math.ceil((Date.parse(row.ends_at) - now) / 60_000) : null;
  const time = left !== null && left > 0 ? ` · ${left} min left` : "";
  switch (row.phase) {
    case "focus":
      return `Focusing${time}`;
    case "break":
      return `On a break${time}`;
    case "paused":
      return "Paused";
    case "waiting":
      return "Between blocks";
  }
}

/** What to publish about the running session (all null = not studying). */
export function liveFromTimer(state: TimerState): { phase: LivePhase | null; label: string | null; ends_at: string | null } {
  if (!state) return { phase: null, label: null, ends_at: null };
  return {
    phase: state.paused ? "paused" : state.kind,
    label: state.task_label ? state.task_label.slice(0, 200) : null,
    ends_at: state.ends_at && !state.paused ? new Date(state.ends_at).toISOString() : null,
  };
}

/** Days to upload: ones with focus time (empty days stay unsent). */
export function statsFromSeries(series: DayPoint[]): Omit<DayStat, "user_id">[] {
  return series
    .filter((p) => p.focusMs > 0)
    .map((p) => ({ day: p.day, focus_ms: Math.min(86_400_000, Math.round(p.focusMs)), pomodoros: p.focusBlocks, score: p.score }));
}

/** Turn typed text into a valid-looking username: lowercase, other characters → "_", max 20. */
export function cleanUsername(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 20);
}

/**
 * Free alternatives when a username is taken: "ana" → "ana2", "ana3", … and
 * "ana_1"… (shortened so they stay within 20 characters). `taken` = names
 * known to be in use.
 */
export function suggestUsernames(base: string, taken: Set<string>, count = 3): string[] {
  const b = cleanUsername(base).replace(/_+$/, "") || "user";
  const out: string[] = [];
  for (let n = 2; out.length < count && n < 100; n++) {
    for (const candidate of [`${b.slice(0, 20 - String(n).length)}${n}`, `${b.slice(0, 19 - String(n).length)}_${n}`]) {
      if (out.length < count && USERNAME.test(candidate) && !taken.has(candidate) && !out.includes(candidate)) out.push(candidate);
    }
  }
  return out;
}

/** Candidates to check before suggesting (one query for all of them). */
export const suggestionCandidates = (base: string) => suggestUsernames(base, new Set(), 12);

// ---------- study rooms (milestone 12) ----------

/** Mirrors `public.rooms`. Times are Unix ms from the host's clock; phase null = closed. */
export type RoomRow = {
  host: string;
  code: string;
  focus_min: number;
  break_min: number;
  label: string | null;
  phase: PhaseKind | null;
  phase_started_at: number | null;
  ends_at: number | null;
  paused: boolean;
  remaining_ms: number | null;
  updated_at: string;
};

/** The host's app refreshes its room at least this often… */
export const ROOM_HEARTBEAT_MS = 60_000;
/** …so a room not refreshed for this long is gone (host's app closed or offline). */
export const ROOM_STALE_MS = 3 * 60_000;

/** No 0/O or 1/I, so a code read out loud can't be mistyped. */
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const ROOM_CODE = /^[A-Z0-9]{6}$/;

/** A random 6-character join code. `random` returns 0 ≤ x < 1 (injectable for tests). */
export function newRoomCode(random: () => number = secureRandom): string {
  return Array.from({ length: 6 }, () => CODE_CHARS[Math.floor(random() * CODE_CHARS.length)]).join("");
}
function secureRandom(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
}

/** Typed code → as stored: upper case, letters and digits only, 6 long. */
export const cleanRoomCode = (raw: string) => raw.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);

/** Open, and its host was heard from recently. */
export const roomOpen = (r: RoomRow | null | undefined, now: number): r is RoomRow =>
  Boolean(r?.phase && r.phase_started_at !== null && now - Date.parse(r.updated_at) <= ROOM_STALE_MS);

/** The host's timer → the room row's timer columns. */
export function roomFromTimer(s: NonNullable<TimerState>) {
  return {
    phase: s.kind,
    phase_started_at: s.phase_started_at,
    ends_at: s.ends_at,
    paused: s.paused,
    remaining_ms: s.paused ? s.remaining_ms : null,
    label: s.task_label ? s.task_label.slice(0, 200) : null,
  };
}

/** The room row → what a member's timer copies (see `Timer::follow` in Rust). */
export function followFromRoom(r: RoomRow): Follow {
  return { kind: r.phase ?? "waiting", started_at: r.phase_started_at ?? 0, ends_at: r.ends_at, paused: r.paused, remaining_ms: r.remaining_ms };
}

/** "Focus · 12 min left" for a room in the list. */
export function roomText(r: RoomRow, now: number): string {
  if (r.paused) return "Paused";
  if (r.phase === "waiting") return "Between blocks";
  const left = r.ends_at ? Math.max(0, Math.ceil((r.ends_at - now) / 60_000)) : null;
  return `${r.phase === "focus" ? "Focus" : "Break"}${left !== null ? ` · ${left} min left` : ""}`;
}
