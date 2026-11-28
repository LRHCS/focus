/**
 * Focus score (PLAN.md §5, documented in the README).
 *
 * Computed over the FOCUS phases of a session only (breaks are ignored):
 *
 *   L  Learning share  = 100 · learning time / focus time      (idle counts as not learning)
 *   S  Switch rate     = 100 − 100 · switches per hour / 60      (clamped to 0..100)
 *   B  Blocks          = 100 − 10 · returned − 25 · overrode     (clamped to 0..100)
 *
 *   score = (wL·L + wS·S + wB·B) / (wL + wS + wB)              default weights 60 / 25 / 15
 *
 * A "switch" is a change of app/site in the foreground where the new one stays
 * at least 5 s (shorter blips don't count). All constants live in ScoreConfig
 * and can be changed in Settings.
 */
import { activeMs, type BlockRow, type EventRow, type PhaseRow } from "./session";

export type ScoreConfig = {
  weights: { learning: number; switches: number; blocks: number };
  /** This many switches per focus hour (or more) gives S = 0. */
  switchesPerHourForZero: number;
  penaltyReturned: number;
  penaltyOverrode: number;
  /** Visits shorter than this aren't switches (and don't break a Learning stretch). */
  debounceSec: number;
};

export const DEFAULT_SCORE_CONFIG: ScoreConfig = {
  weights: { learning: 60, switches: 25, blocks: 15 },
  switchesPerHourForZero: 60,
  penaltyReturned: 10,
  penaltyOverrode: 25,
  debounceSec: 5,
};

/** Sessions with less focus time than this get no score (too little data). */
export const MIN_FOCUS_MS_FOR_SCORE = 60_000;

export type ScoreInput = { phases: PhaseRow[]; events: EventRow[]; blocks: BlockRow[] };

export type ScoreBreakdown = {
  /** 0–100, or null if there wasn't enough focus time. */
  score: number | null;
  /** The three components, 0–100. */
  learning: number;
  switches: number;
  blocks: number;
  // Raw inputs, so the UI can explain each component.
  focusMs: number;
  learningMs: number;
  switchCount: number;
  switchesPerHour: number;
  returned: number;
  overrode: number;
  longestLearningMs: number;
};

const clamp = (v: number) => Math.min(100, Math.max(0, v));
const duration = (e: EventRow) => Math.max(0, e.ended_at - e.started_at);
/** What the user was on: the site in Chrome, otherwise the app. */
export const targetOf = (e: EventRow) => e.domain ?? e.app;

/** Events of each focus phase, in time order. */
function eventsByFocusPhase(input: ScoreInput): EventRow[][] {
  const focusIds = new Set(input.phases.filter((p) => p.kind === "focus").map((p) => p.id));
  const byPhase = new Map<number, EventRow[]>();
  for (const e of input.events) {
    if (e.phase_id === null || !focusIds.has(e.phase_id)) continue;
    byPhase.set(e.phase_id, [...(byPhase.get(e.phase_id) ?? []), e]);
  }
  return [...byPhase.values()].map((list) => [...list].sort((a, b) => a.started_at - b.started_at));
}

/**
 * Switches inside one focus phase. Idle isn't a place you switch to, and
 * visits shorter than the debounce don't count: A → (3 s B) → A is no switch.
 */
export function countSwitches(events: EventRow[], debounceMs: number): number {
  type Visit = { target: string; ms: number };
  const merge = (visits: Visit[]) =>
    visits.reduce<Visit[]>((out, v) => {
      const last = out[out.length - 1];
      if (last && last.target === v.target) last.ms += v.ms;
      else out.push({ ...v });
      return out;
    }, []);

  const visits = merge(events.filter((e) => e.category !== "idle").map((e) => ({ target: targetOf(e), ms: duration(e) })));
  const real = merge(visits.filter((v) => v.ms >= debounceMs));
  return Math.max(0, real.length - 1);
}

/**
 * Longest uninterrupted Learning time inside one focus phase. A non-learning
 * blip shorter than the debounce doesn't interrupt (and isn't added); idle or
 * a gap in the recording (pause) does.
 */
export function longestLearning(events: EventRow[], debounceMs: number): number {
  let best = 0;
  let current = 0;
  let lastEnd: number | null = null;
  for (const e of events) {
    const gap = lastEnd === null ? 0 : e.started_at - lastEnd;
    if (gap > debounceMs) current = 0; // nothing recorded in between, e.g. paused
    if (e.category === "learning") {
      current += duration(e);
      best = Math.max(best, current);
    } else if (duration(e) >= debounceMs) {
      current = 0;
    }
    lastEnd = e.ended_at;
  }
  return best;
}

export function sessionScore(input: ScoreInput, cfg: ScoreConfig = DEFAULT_SCORE_CONFIG): ScoreBreakdown {
  const debounceMs = cfg.debounceSec * 1000;
  const focusPhases = input.phases.filter((p) => p.kind === "focus");
  const focusIds = new Set(focusPhases.map((p) => p.id));
  const focusMs = focusPhases.reduce((sum, p) => sum + activeMs(p), 0);
  const phases = eventsByFocusPhase(input);

  const learningMs = Math.min(
    focusMs,
    phases.flat().filter((e) => e.category === "learning").reduce((sum, e) => sum + duration(e), 0),
  );
  const switchCount = phases.reduce((sum, list) => sum + countSwitches(list, debounceMs), 0);
  const switchesPerHour = focusMs > 0 ? switchCount / (focusMs / 3_600_000) : 0;
  const focusBlocks = input.blocks.filter((b) => b.phase_id === null || focusIds.has(b.phase_id));
  const returned = focusBlocks.filter((b) => b.outcome === "returned").length;
  const overrode = focusBlocks.filter((b) => b.outcome === "overrode").length;

  const learning = focusMs > 0 ? clamp((100 * learningMs) / focusMs) : 0;
  const switches = clamp(100 - (100 * switchesPerHour) / cfg.switchesPerHourForZero);
  const blocks = clamp(100 - cfg.penaltyReturned * returned - cfg.penaltyOverrode * overrode);

  const w = cfg.weights;
  const wSum = w.learning + w.switches + w.blocks;
  const score =
    focusMs < MIN_FOCUS_MS_FOR_SCORE || wSum <= 0
      ? null
      : Math.round((w.learning * learning + w.switches * switches + w.blocks * blocks) / wSum);

  return {
    score,
    learning: Math.round(learning),
    switches: Math.round(switches),
    blocks: Math.round(blocks),
    focusMs,
    learningMs,
    switchCount,
    switchesPerHour,
    returned,
    overrode,
    longestLearningMs: Math.max(0, ...phases.map((list) => longestLearning(list, debounceMs))),
  };
}

/** Measured score of each focus block on its own, in time order. */
export function blockScores(input: ScoreInput, cfg: ScoreConfig = DEFAULT_SCORE_CONFIG): { phase: PhaseRow; score: ScoreBreakdown }[] {
  return input.phases
    .filter((p) => p.kind === "focus")
    .sort((a, b) => a.started_at - b.started_at)
    .map((phase) => ({
      phase,
      score: sessionScore(
        {
          phases: [phase],
          events: input.events.filter((e) => e.phase_id === phase.id),
          blocks: input.blocks.filter((b) => b.phase_id === phase.id),
        },
        cfg,
      ),
    }));
}

/** Average of several sessions' scores, weighted by their focus time. */
export function weightedScore(parts: ScoreBreakdown[]): number | null {
  const scored = parts.filter((p) => p.score !== null);
  const total = scored.reduce((sum, p) => sum + p.focusMs, 0);
  if (total === 0) return null;
  return Math.round(scored.reduce((sum, p) => sum + p.score! * p.focusMs, 0) / total);
}
