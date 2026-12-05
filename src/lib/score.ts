/**
 * Focus score (PLAN.md §5, documented in the README).
 *
 * Computed over the FOCUS phases of a session only (breaks are ignored):
 *
 *   L  Learning share  = 100 · learning time / focus time            (idle counts as not learning)
 *   D  Distractions    = 100 − 100 · distraction visits per hour / 12  (clamped to 0..100)
 *   W  Deep focus      = 100 · Σ longest on-task stretch of each focus block / focus time
 *                        (on-task = Learning or Neutral; a distraction, idle or pause ends it)
 *   B  Blocks          = 100 − 10 · returned − 25 · overrode           (clamped to 0..100)
 *
 *   score = (wL·L + wD·D + wW·W + wB·B) / (wL + wD + wW + wB)      default weights 50 / 20 / 15 / 15
 *
 * Switching between apps/sites is NOT penalised (a video in the browser + notes
 * in Notion is normal). Only trips to something classified as Distraction count:
 * a visit is a stay of at least 5 s, and distractions in a row are one visit.
 * All constants live in ScoreConfig and can be changed in Settings.
 */
import { activeMs, type BlockRow, type EventRow, type PhaseRow, type SessionRow } from "./session";

export type ScoreConfig = {
  weights: { learning: number; distractions: number; deepFocus: number; blocks: number };
  /** This many distraction visits per focus hour (or more) gives D = 0. */
  distractionsPerHourForZero: number;
  penaltyReturned: number;
  penaltyOverrode: number;
  /** Visits shorter than this don't count (as a distraction, or as breaking a Learning stretch). */
  debounceSec: number;
};

export const DEFAULT_SCORE_CONFIG: ScoreConfig = {
  weights: { learning: 50, distractions: 20, deepFocus: 15, blocks: 15 },
  distractionsPerHourForZero: 12,
  penaltyReturned: 10,
  penaltyOverrode: 25,
  debounceSec: 5,
};

/** A saved config on top of the defaults. Configs saved before 1.1.5 had a switch weight; their weights are reset. */
export function withDefaults(saved: Partial<ScoreConfig> | null): ScoreConfig {
  const cfg = { ...DEFAULT_SCORE_CONFIG, ...saved };
  const w = saved?.weights;
  const complete = w && (["learning", "distractions", "deepFocus", "blocks"] as const).every((k) => typeof w[k] === "number");
  return { ...cfg, weights: complete ? w : DEFAULT_SCORE_CONFIG.weights };
}

/** Sessions with less focus time than this get no score (too little data). */
export const MIN_FOCUS_MS_FOR_SCORE = 60_000;

/** `session` is only needed for sessions synced from another PC (their score comes along). */
export type ScoreInput = { phases: PhaseRow[]; events: EventRow[]; blocks: BlockRow[]; session?: Pick<SessionRow, "remote_score"> };

/**
 * The score of a session recorded on another PC (sync when signed in). Its event
 * log stays on that PC, so the score can't be computed here; the PC that
 * recorded it sends it along. `blocks` = each focus block's, in time order.
 */
export type RemoteScore = { session: ScoreBreakdown; blocks: ScoreBreakdown[] };

export type ScoreBreakdown = {
  /** 0–100, or null if there wasn't enough focus time. */
  score: number | null;
  /** The four components, 0–100. */
  learning: number;
  distractions: number;
  deepFocus: number;
  blocks: number;
  // Raw inputs, so the UI can explain each component.
  focusMs: number;
  learningMs: number;
  distractionVisits: number;
  distractionsPerHour: number;
  /** Sum over focus blocks of each block's longest on-task stretch. */
  deepMs: number;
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
 * Trips to a Distraction inside one focus phase. Switching between other apps
 * is free. A stay shorter than the debounce doesn't count, idle is ignored, and
 * distractions right after each other (YouTube → Reddit) are one trip.
 */
export function countDistractions(events: EventRow[], debounceMs: number): number {
  // Runs of "distraction" / "not distraction", idle left out.
  type Run = { distraction: boolean; ms: number };
  const merge = (runs: Run[]) =>
    runs.reduce<Run[]>((out, r) => {
      const last = out[out.length - 1];
      if (last && last.distraction === r.distraction) last.ms += r.ms;
      else out.push({ ...r });
      return out;
    }, []);

  const runs = merge(events.filter((e) => e.category !== "idle").map((e) => ({ distraction: e.category === "distraction", ms: duration(e) })));
  return merge(runs.filter((r) => r.ms >= debounceMs)).filter((r) => r.distraction).length;
}

/**
 * Longest uninterrupted Learning time inside one focus phase. A non-learning
 * blip shorter than the debounce doesn't interrupt (and isn't added); idle or
 * a gap in the recording (pause) does.
 */
export function longestLearning(events: EventRow[], debounceMs: number): number {
  return longestStretch(events, debounceMs, (e) => e.category === "learning");
}

/**
 * Longest on-task time inside one focus phase: Learning and Neutral (notes,
 * files, …) both count, so switching between them never breaks it. A
 * distraction, idle, or a pause does.
 */
export function longestOnTask(events: EventRow[], debounceMs: number): number {
  return longestStretch(events, debounceMs, (e) => e.category === "learning" || e.category === "neutral");
}

/** Longest run of events that `counts`; other events break it once they last the debounce. */
function longestStretch(events: EventRow[], debounceMs: number, counts: (e: EventRow) => boolean): number {
  let best = 0;
  let current = 0;
  let lastEnd: number | null = null;
  for (const e of events) {
    const gap = lastEnd === null ? 0 : e.started_at - lastEnd;
    if (gap > debounceMs) current = 0; // nothing recorded in between, e.g. paused
    if (counts(e)) {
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
  const remote = input.session?.remote_score;
  if (remote) return remote.session;
  const debounceMs = cfg.debounceSec * 1000;
  const focusPhases = input.phases.filter((p) => p.kind === "focus");
  const focusIds = new Set(focusPhases.map((p) => p.id));
  const focusMs = focusPhases.reduce((sum, p) => sum + activeMs(p), 0);
  const phases = eventsByFocusPhase(input);

  const learningMs = Math.min(
    focusMs,
    phases.flat().filter((e) => e.category === "learning").reduce((sum, e) => sum + duration(e), 0),
  );
  const distractionVisits = phases.reduce((sum, list) => sum + countDistractions(list, debounceMs), 0);
  const distractionsPerHour = focusMs > 0 ? distractionVisits / (focusMs / 3_600_000) : 0;
  const deepMs = Math.min(focusMs, phases.reduce((sum, list) => sum + longestOnTask(list, debounceMs), 0));
  const focusBlocks = input.blocks.filter((b) => b.phase_id === null || focusIds.has(b.phase_id));
  const returned = focusBlocks.filter((b) => b.outcome === "returned").length;
  const overrode = focusBlocks.filter((b) => b.outcome === "overrode").length;

  const learning = focusMs > 0 ? clamp((100 * learningMs) / focusMs) : 0;
  const distractions = clamp(100 - (100 * distractionsPerHour) / cfg.distractionsPerHourForZero);
  const deepFocus = focusMs > 0 ? clamp((100 * deepMs) / focusMs) : 0;
  const blocks = clamp(100 - cfg.penaltyReturned * returned - cfg.penaltyOverrode * overrode);

  const w = cfg.weights;
  const wSum = w.learning + w.distractions + w.deepFocus + w.blocks;
  const score =
    focusMs < MIN_FOCUS_MS_FOR_SCORE || wSum <= 0
      ? null
      : Math.round((w.learning * learning + w.distractions * distractions + w.deepFocus * deepFocus + w.blocks * blocks) / wSum);

  return {
    score,
    learning: Math.round(learning),
    distractions: Math.round(distractions),
    deepFocus: Math.round(deepFocus),
    blocks: Math.round(blocks),
    focusMs,
    learningMs,
    distractionVisits,
    distractionsPerHour,
    deepMs,
    returned,
    overrode,
    longestLearningMs: Math.max(0, ...phases.map((list) => longestLearning(list, debounceMs))),
  };
}

/** Measured score of each focus block on its own, in time order. */
export function blockScores(input: ScoreInput, cfg: ScoreConfig = DEFAULT_SCORE_CONFIG): { phase: PhaseRow; score: ScoreBreakdown }[] {
  const remote = input.session?.remote_score;
  return input.phases
    .filter((p) => p.kind === "focus")
    .sort((a, b) => a.started_at - b.started_at)
    .map((phase, i) => ({
      phase,
      score: remote?.blocks[i] ?? sessionScore(
        {
          phases: [phase],
          events: input.events.filter((e) => e.phase_id === phase.id),
          blocks: input.blocks.filter((b) => b.phase_id === phase.id),
        },
        cfg,
      ),
    }));
}

/** What a session synced to your other PCs carries as its score. */
export function remoteScore(input: ScoreInput, cfg: ScoreConfig = DEFAULT_SCORE_CONFIG): RemoteScore {
  return { session: sessionScore(input, cfg), blocks: blockScores(input, cfg).map((b) => b.score) };
}

/** Average of several sessions' scores, weighted by their focus time. */
export function weightedScore(parts: ScoreBreakdown[]): number | null {
  const scored = parts.filter((p) => p.score !== null);
  const total = scored.reduce((sum, p) => sum + p.focusMs, 0);
  if (total === 0) return null;
  return Math.round(scored.reduce((sum, p) => sum + p.score! * p.focusMs, 0) / total);
}
