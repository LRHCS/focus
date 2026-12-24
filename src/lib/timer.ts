import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type PhaseKind = "focus" | "break" | "waiting";

/** The longer rest: `min` minutes, once you've focused for `after` minutes since the last one (0 = never). */
export type LongRest = { min: number; after: number };

/** Mirrors `timer::Snapshot` in src-tauri/src/timer.rs. `null` = no session running. */
export type TimerState = {
  session_id: number;
  focus_min: number;
  break_min: number;
  long_rest: LongRest;
  task_label: string | null;
  kind: PhaseKind;
  phase_id: number;
  phase_started_at: number;
  ends_at: number | null;
  paused: boolean;
  remaining_ms: number | null;
  focus_blocks_done: number;
  /** Most recently finished focus block (its measured score is shown). */
  last_focus_phase: number | null;
} | null;

export const PHASE_COLOR: Record<PhaseKind, string> = {
  focus: "var(--ph-focus)",
  break: "var(--ph-break)",
  waiting: "var(--ph-waiting)",
};
export const PHASE_LABEL: Record<PhaseKind, string> = { focus: "Focus", break: "Rest at camp", waiting: "Rest over" };

/** Colour of the current state (paused overrides the phase). */
export const stateColor = (s: NonNullable<TimerState>) => (s.paused ? "var(--ph-paused)" : PHASE_COLOR[s.kind]);

/** Every how many stages the rest is a longer one: 100 min of focus = 4 × 25 or 2 × 90. Null = never. Mirrors `LongRest::is_due` in timer.rs. */
export const stagesPerLongRest = (long: LongRest, focusMin: number) => (long.after > 0 ? Math.ceil(long.after / focusMin) : null);

/** Length of the rest after `stagesDone` finished stages. */
export function restMin(s: { focus_min: number; break_min: number; long_rest?: LongRest }, stagesDone: number): number {
  const every = s.long_rest && stagesPerLongRest(s.long_rest, s.focus_min);
  return every && stagesDone > 0 && stagesDone % every === 0 ? s.long_rest!.min : s.break_min;
}

/** 0 → 1 through the current focus/break; waiting counts as full. */
export function phaseProgress(s: NonNullable<TimerState>, now: number): number {
  if (s.kind === "waiting") return 1;
  const total = (s.kind === "focus" ? s.focus_min : restMin(s, s.focus_blocks_done)) * 60;
  return 1 - displaySeconds(s, now) / total;
}

/**
 * Seconds to show on the clock: a countdown for focus/break,
 * and how long you've been waiting since the break ended.
 */
export function displaySeconds(s: NonNullable<TimerState>, now: number): number {
  if (s.kind === "waiting") return Math.floor(Math.max(0, now - s.phase_started_at) / 1000);
  const remaining = s.paused || s.ends_at === null ? (s.remaining_ms ?? 0) : s.ends_at - now;
  return Math.ceil(Math.max(0, remaining) / 1000); // ceil: shows 25:00 at the start, 0:00 only at the end
}

/** 75 → "1:15", 3725 → "1:02:05" */
export function formatClock(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** Live timer state from Rust: initial fetch + "timer-state" events. */
export function useTimerState(): TimerState {
  const [state, setState] = useState<TimerState>(null);
  useEffect(() => {
    invoke<TimerState>("get_timer_state").then(setState);
    const unlisten = listen<TimerState>("timer-state", (e) => setState(e.payload));
    return () => {
      unlisten.then((f) => f());
    };
  }, []);
  return state;
}

/** Re-render every `ms` so the clock moves. Returns the current time. */
export function useNow(ms = 250): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

export const timer = {
  start: (focusMin: number, breakMin: number, longRest: LongRest, taskLabel: string | null) =>
    invoke("start_session", { focusMin, breakMin, longRest, taskLabel }),
  pause: () => invoke("pause_timer"),
  resume: () => invoke("resume_timer"),
  startFocus: () => invoke("start_focus"),
  end: () => invoke("end_session"),
};
