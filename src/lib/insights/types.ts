/**
 * Insights: short, evidence-backed observations about how you study.
 *
 * Every insight is a pure function `(context) → Insight | null`. It returns
 * null when there isn't enough data, so you never see a card built on two
 * data points. All thresholds live in INSIGHT_CONFIG.
 */
import type { SessionBundle } from "../aggregate";
import type { ScoreConfig } from "../score";
import type { EventRow, PhaseRow } from "../session";

export type Tone = "good" | "warn" | "info";

/** Tiny bar chart shown on a card. */
export type MiniChart = { unit: string; bars: { label: string; value: number; highlight?: boolean }[] };

export type Insight = {
  id: string;
  tone: Tone;
  /** One line, the finding. */
  title: string;
  /** The exact numbers behind it. */
  evidence: string;
  /** Optional nudge: what to try next. */
  suggestion?: string;
  chart?: MiniChart;
  /** How much data it's based on, e.g. "4 focus blocks". */
  sample: string;
  /** For ranking: how unusual / how big the effect is (0–100). */
  weight: number;
};

export const INSIGHT_CONFIG = {
  /** Cross-session insights need at least this many scored sessions. */
  minSessionsForHistory: 5,
  /** Per-session comparisons with "your usual" need this many past sessions. */
  minBaselineSessions: 3,
  /** Width of the focus-curve bins. */
  curveBinMin: 5,
  /** A learning run this long counts as deep work. */
  deepWorkMin: 15,
  /** "Back on track" = this long of uninterrupted Learning. */
  recoveredAfterMin: 2,
  /** A difference smaller than this (score points) isn't worth a card. */
  minScoreGap: 5,
};

export type SessionContext = {
  current: SessionBundle;
  /** Earlier sessions (e.g. last 30 days), for "your usual". */
  history: SessionBundle[];
  cfg: ScoreConfig;
};

export type HistoryContext = {
  /** Sessions in the selected window (e.g. last 7 days). */
  sessions: SessionBundle[];
  /** The window before it, same length (for trends). */
  previous: SessionBundle[];
  cfg: ScoreConfig;
  now: number;
  dayStartHour: number;
};

// ---------- helpers shared by the insight functions ----------

export const MIN = 60_000;
export const dur = (e: { started_at: number; ended_at: number }) => Math.max(0, e.ended_at - e.started_at);
export const minutes = (ms: number) => Math.round(ms / MIN);
export const pct = (x: number) => Math.round(100 * x);

export function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export function focusPhases(b: SessionBundle): PhaseRow[] {
  return b.phases.filter((p) => p.kind === "focus").sort((a, b2) => a.started_at - b2.started_at);
}

export function eventsIn(b: SessionBundle, phase: PhaseRow): EventRow[] {
  return b.events.filter((e) => e.phase_id === phase.id).sort((a, b2) => a.started_at - b2.started_at);
}

/** Leaving Learning for something that isn't idle, for longer than the debounce. */
export const isDrift = (e: EventRow, debounceMs: number) =>
  e.category !== "learning" && e.category !== "idle" && dur(e) >= debounceMs;
