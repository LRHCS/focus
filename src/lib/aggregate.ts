/**
 * Turns raw sessions into what the dashboard shows: per-session and per-day
 * summaries, the daily series for History, top apps / sites, worst offenders.
 *
 * A "day" runs from `startHour` (default 04:00) to `startHour` the next day,
 * so a session at 01:30 still belongs to the evening before.
 */
import { DEFAULT_SCORE_CONFIG, sessionScore, targetOf, weightedScore, type ScoreBreakdown, type ScoreConfig } from "./score";
import { summarize as summarizePhases, type BlockRow, type Category, type EventRow, type PhaseRow, type RangeData, type SessionRow } from "./session";

export const DEFAULT_DAY_START_HOUR = 4;

// ---------- days ----------

const pad = (n: number) => String(n).padStart(2, "0");
const keyOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Local "YYYY-MM-DD" of the study day a timestamp belongs to. */
export function dayKey(ts: number, startHour = DEFAULT_DAY_START_HOUR): string {
  const d = new Date(ts);
  d.setHours(d.getHours() - startHour);
  return keyOf(d);
}

/** [from, to) in Unix ms for a study day. */
export function dayRange(key: string, startHour = DEFAULT_DAY_START_HOUR): [number, number] {
  const [y, m, d] = key.split("-").map(Number);
  const from = new Date(y, m - 1, d, startHour);
  const to = new Date(y, m - 1, d + 1, startHour);
  return [from.getTime(), to.getTime()];
}

export function addDays(key: string, n: number): string {
  const [y, m, d] = key.split("-").map(Number);
  return keyOf(new Date(y, m - 1, d + n));
}

// ---------- sessions ----------

export type SessionBundle = { session: SessionRow; phases: PhaseRow[]; events: EventRow[]; blocks: BlockRow[] };

/** Split range data into one bundle per session (sessions in start order). */
export function bundles(range: RangeData): SessionBundle[] {
  const pick = <T extends { session_id: number }>(rows: T[], id: number) => rows.filter((r) => r.session_id === id);
  return range.sessions.map((session) => ({
    session,
    phases: pick(range.phases, session.id),
    events: pick(range.events, session.id),
    blocks: pick(range.blocks, session.id),
  }));
}

export type TargetTime = { target: string; kind: "app" | "site"; category: Category; ms: number };
export type Offender = { target: string; kind: "app" | "site"; count: number; overrode: number };

export type Summary = {
  sessions: number;
  focusMs: number;
  breakMs: number;
  focusBlocksCompleted: number;
  /** Focus-time-weighted score of the sessions (null = nothing scored). */
  score: number | null;
  learning: number | null;
  distractions: number | null;
  deepFocus: number | null;
  blocks: number | null;
  learningMs: number;
  distractionVisits: number;
  distractionsPerHour: number;
  deepMs: number;
  returned: number;
  overrode: number;
  longestLearningMs: number;
  /** Time per category during focus phases (idle included). */
  categoryMs: Record<Category, number>;
  topApps: TargetTime[];
  topSites: TargetTime[];
  worstOffenders: Offender[];
  perSession: { bundle: SessionBundle; score: ScoreBreakdown }[];
};

/** Time per app / site during focus phases (idle left out), longest first. */
function targetTimes(list: SessionBundle[]): TargetTime[] {
  const totals = new Map<string, TargetTime>();
  for (const b of list) {
    const focusIds = new Set(b.phases.filter((p) => p.kind === "focus").map((p) => p.id));
    for (const e of b.events) {
      if (e.category === "idle" || e.phase_id === null || !focusIds.has(e.phase_id)) continue;
      const kind = e.domain ? "site" : "app";
      const target = targetOf(e);
      const key = `${kind}:${target}`;
      const prev = totals.get(key);
      totals.set(key, { target, kind, category: e.category, ms: (prev?.ms ?? 0) + Math.max(0, e.ended_at - e.started_at) });
    }
  }
  return [...totals.values()].sort((a, b) => b.ms - a.ms);
}

/** Weighted mean of one score component over scored sessions. */
function weightedComponent(parts: ScoreBreakdown[], pick: (p: ScoreBreakdown) => number): number | null {
  const scored = parts.filter((p) => p.score !== null);
  const total = scored.reduce((s, p) => s + p.focusMs, 0);
  return total ? Math.round(scored.reduce((s, p) => s + pick(p) * p.focusMs, 0) / total) : null;
}

export function summarize(list: SessionBundle[], cfg: ScoreConfig = DEFAULT_SCORE_CONFIG): Summary {
  const perSession = list.map((bundle) => ({ bundle, score: sessionScore(bundle, cfg) }));
  const scores = perSession.map((p) => p.score);
  const phaseSummaries = list.map((b) => summarizePhases(b.phases));
  const focusMs = scores.reduce((s, p) => s + p.focusMs, 0);
  const distractionVisits = scores.reduce((s, p) => s + p.distractionVisits, 0);

  const categoryMs: Record<Category, number> = { learning: 0, neutral: 0, distraction: 0, idle: 0 };
  for (const b of list) {
    const focusIds = new Set(b.phases.filter((p) => p.kind === "focus").map((p) => p.id));
    for (const e of b.events) {
      if (e.phase_id !== null && focusIds.has(e.phase_id)) categoryMs[e.category] += Math.max(0, e.ended_at - e.started_at);
    }
  }

  const offenders = new Map<string, Offender>();
  for (const block of list.flatMap((b) => b.blocks)) {
    const key = `${block.kind}:${block.target}`;
    const o = offenders.get(key) ?? { target: block.target, kind: block.kind, count: 0, overrode: 0 };
    o.count += 1;
    if (block.outcome === "overrode") o.overrode += 1;
    offenders.set(key, o);
  }

  const targets = targetTimes(list);
  return {
    sessions: list.length,
    focusMs,
    breakMs: phaseSummaries.reduce((s, p) => s + p.breakMs, 0),
    focusBlocksCompleted: phaseSummaries.reduce((s, p) => s + p.focusBlocksCompleted, 0),
    score: weightedScore(scores),
    learning: weightedComponent(scores, (p) => p.learning),
    distractions: weightedComponent(scores, (p) => p.distractions),
    deepFocus: weightedComponent(scores, (p) => p.deepFocus),
    blocks: weightedComponent(scores, (p) => p.blocks),
    learningMs: scores.reduce((s, p) => s + p.learningMs, 0),
    distractionVisits,
    distractionsPerHour: focusMs > 0 ? distractionVisits / (focusMs / 3_600_000) : 0,
    deepMs: scores.reduce((s, p) => s + p.deepMs, 0),
    returned: scores.reduce((s, p) => s + p.returned, 0),
    overrode: scores.reduce((s, p) => s + p.overrode, 0),
    longestLearningMs: Math.max(0, ...scores.map((p) => p.longestLearningMs)),
    categoryMs,
    topApps: targets.filter((t) => t.kind === "app").slice(0, 10),
    topSites: targets.filter((t) => t.kind === "site").slice(0, 10),
    worstOffenders: [...offenders.values()].sort((a, b) => b.count - a.count || b.overrode - a.overrode).slice(0, 5),
    perSession,
  };
}

// ---------- history ----------

export type DayPoint = { day: string; focusMs: number; focusMin: number; score: number | null; focusBlocks: number; sessions: number };

/** One point per day from `firstDay` for `days` days; empty days are zeros. */
export function dailySeries(
  list: SessionBundle[],
  firstDay: string,
  days: number,
  startHour = DEFAULT_DAY_START_HOUR,
  cfg: ScoreConfig = DEFAULT_SCORE_CONFIG,
): DayPoint[] {
  const byDay = new Map<string, SessionBundle[]>();
  for (const b of list) {
    const key = dayKey(b.session.started_at, startHour);
    byDay.set(key, [...(byDay.get(key) ?? []), b]);
  }
  return Array.from({ length: days }, (_, i) => {
    const day = addDays(firstDay, i);
    const s = summarize(byDay.get(day) ?? [], cfg);
    return { day, focusMs: s.focusMs, focusMin: Math.round(s.focusMs / 60_000), score: s.score, focusBlocks: s.focusBlocksCompleted, sessions: s.sessions };
  });
}
