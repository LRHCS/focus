import { invoke } from "@tauri-apps/api/core";
import type { PhaseKind } from "./timer";
import type { RemoteScore } from "./score";

/** Mirrors `db::SessionDetail` in src-tauri/src/db.rs. */
export type SessionRow = {
  id: number;
  started_at: number;
  ended_at: number | null;
  focus_min: number;
  break_min: number;
  task_label: string | null;
  /** "<device>:<id>" when the session was recorded on another PC (sync when signed in). */
  origin: string | null;
  /** That session's score, computed there (its event log stays there). */
  remote_score: RemoteScore | null;
  /** The same on every PC that was in the session (live.ts), and how long this one was used. */
  shared_id: string | null;
  used_ms: number;
};
export type PhaseRow = {
  id: number;
  session_id: number;
  kind: PhaseKind;
  started_at: number;
  ended_at: number | null;
  paused_ms: number;
  completed: boolean;
};
export type Category = "learning" | "neutral" | "distraction" | "idle";
export type EventRow = {
  id: number;
  session_id: number;
  phase_id: number | null;
  started_at: number;
  ended_at: number;
  app: string;
  title: string | null;
  domain: string | null;
  category: Category;
};
export type BlockRow = {
  session_id: number;
  phase_id: number | null;
  at: number;
  kind: "app" | "site";
  target: string;
  outcome: "returned" | "overrode";
};
/** One stretch of a session spent on one Notion task (mirrors `db::SessionTaskRow`). */
export type SessionTaskRow = {
  id: number;
  session_id: number;
  task_id: number;
  page_id: string;
  title: string;
  started_at: number;
  ended_at: number | null;
  completed: boolean;
};
export type SessionDetail = { session: SessionRow; phases: PhaseRow[]; events: EventRow[]; blocks: BlockRow[]; tasks: SessionTaskRow[] };

export const getSession = (id: number) => invoke<SessionDetail>("get_session", { id });

/** Mirrors `db::RangeData`: finished sessions that started in [from, to). */
export type RangeData = { sessions: SessionRow[]; phases: PhaseRow[]; events: EventRow[]; blocks: BlockRow[]; tasks: SessionTaskRow[] };
export const getRange = (from: number, to: number) => invoke<RangeData>("get_range", { from, to });

/** Active time of a phase: wall time minus pauses. Open phases count as 0. */
export function activeMs(p: PhaseRow): number {
  if (p.ended_at === null) return 0;
  return Math.max(0, p.ended_at - p.started_at - p.paused_ms);
}

export type SessionSummary = {
  focusMs: number;
  breakMs: number;
  /** Time between a break ending and clicking "Start focus". */
  waitingMs: number;
  pausedMs: number;
  focusBlocksCompleted: number;
  focusBlocksStarted: number;
};

export function summarize(phases: PhaseRow[]): SessionSummary {
  const sum = (kind: PhaseKind) =>
    phases.filter((p) => p.kind === kind).reduce((acc, p) => acc + activeMs(p), 0);
  const focus = phases.filter((p) => p.kind === "focus");
  return {
    focusMs: sum("focus"),
    breakMs: sum("break"),
    waitingMs: sum("waiting"),
    pausedMs: phases.reduce((acc, p) => acc + p.paused_ms, 0),
    focusBlocksCompleted: focus.filter((p) => p.completed).length,
    focusBlocksStarted: focus.length,
  };
}

/** 5_400_000 → "1 h 30 min", 90_000 → "1 min", 0 → "0 min" */
export function formatDuration(ms: number): string {
  const totalMin = Math.round(ms / 60_000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? `${h} h ${m} min` : `${m} min`;
}

export type AppTime = { app: string; ms: number; category: Category };

/**
 * Total time per app (or domain, once the extension reports one), longest first.
 * `category` is the one of the most recent event for that app.
 */
export function timeByApp(events: EventRow[]): AppTime[] {
  const totals = new Map<string, AppTime>();
  for (const e of events) {
    const key = e.domain ?? e.app;
    const ms = Math.max(0, e.ended_at - e.started_at);
    const prev = totals.get(key);
    totals.set(key, { app: key, ms: (prev?.ms ?? 0) + ms, category: e.category });
  }
  return [...totals.values()].sort((a, b) => b.ms - a.ms);
}
