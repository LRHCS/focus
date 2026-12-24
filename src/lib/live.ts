// The focus session your PCs share (when signed in). One row in the cloud says
// what it looked like after the last click; what happens without a click (focus
// → break → waiting) every PC works out for itself. This file decides what a PC
// does with that row; src/lib/social/liveSession.ts does the talking.

import { restMin, type LongRest, type PhaseKind } from "./timer";

/** Mirrors `live::Live` in src-tauri/src/live.rs. */
export type Live = {
  /** The same id on every PC. */
  session: string;
  started_at: number;
  ended_at: number | null;
  focus_min: number;
  break_min: number;
  /** Missing (= never) from PCs with Focus 1.5. */
  long_rest?: LongRest;
  label: string | null;
  /** All phases so far; the last one is open while the session runs. */
  phases: { kind: PhaseKind; started_at: number; ended_at: number | null; paused_ms: number; completed: boolean }[];
  paused_since: number | null;
};

const MINUTE = 60_000;
/** A session nobody touched for this long was left behind (that PC crashed or was shut down). */
const LEFT_BEHIND_MS = 60 * MINUTE;
/** An End this recent also ends a session the other PC just clicked in. */
const END_WINS_MS = 2 * MINUTE;

/** Where the session is now, some time after the last click. Null = ended. */
export function phaseNow(s: Live, now: number): { kind: PhaseKind; startedAt: number; endsAt: number | null; paused: boolean } | null {
  if (s.ended_at !== null) return null;
  const last = s.phases[s.phases.length - 1];
  let kind = last.kind, startedAt = last.started_at, pausedMs = last.paused_ms;
  if (s.paused_since !== null) return { kind, startedAt, endsAt: null, paused: true };
  let done = s.phases.filter((p) => p.kind === "focus" && p.completed).length;
  while (kind !== "waiting") {
    const endsAt = startedAt + (kind === "focus" ? s.focus_min : restMin(s, done)) * MINUTE + pausedMs;
    if (now < endsAt) return { kind, startedAt, endsAt, paused: false };
    if (kind === "focus") done++;
    kind = kind === "focus" ? "break" : "waiting";
    startedAt = endsAt;
    pausedMs = 0;
  }
  return { kind, startedAt, endsAt: null, paused: false };
}

/** Nothing to join any more: it ended, or was left behind. */
export function isOver(s: Live, now: number): boolean {
  const p = phaseNow(s, now);
  if (!p) return true;
  const idleSince = p.paused ? s.paused_since! : p.kind === "waiting" ? p.startedAt : now;
  return now - idleSince > LEFT_BEHIND_MS;
}

/**
 * What to do, given the session here (`mine`: running, or the last one that
 * ended here) and the shared row.
 * - publish: write `mine` to the row
 * - follow: do here what the row says (join, pause, end, …)
 */
export function decide(o: {
  mine: Live | null;
  row: { version: number; data: Live } | null;
  /** The row's version this PC last wrote or followed. */
  known: number | null;
  /** Something was clicked here since (a crash or Quit isn't a click). */
  clicked: boolean;
  /** Another PC is in the row's session too. */
  others: boolean;
  /** Setting "Join focus from my other PCs". */
  join: boolean;
  now: number;
}): "publish" | "follow" | "nothing" {
  const { mine, row, now } = o;
  const running = mine !== null && mine.ended_at === null;
  if (!row) return running ? "publish" : "nothing";
  const theirs = row.data;
  const seen = row.version === o.known; // nobody else wrote since

  if (mine && mine.session === theirs.session) {
    if (running) return !seen ? "follow" : o.clicked ? "publish" : "nothing";
    if (theirs.ended_at !== null) return "nothing";
    if (o.clicked) return seen || now - mine.ended_at! < END_WINS_MS ? "publish" : "nothing";
    return !o.others ? "publish" : o.join ? "follow" : "nothing";
  }
  // Over, or one of this PC's own that crashed: nobody is in it.
  if (isOver(theirs, now) || !o.others) return running ? "publish" : "nothing";
  if (!o.join) return "nothing";
  if (!running) return "follow";
  const mineFirst = mine.started_at !== theirs.started_at ? mine.started_at < theirs.started_at : mine.session < theirs.session;
  return mineFirst ? "publish" : "follow";
}
