/**
 * Insights ACROSS sessions (Insights page). Each function:
 * (HistoryContext) → Insight | null. All need at least
 * INSIGHT_CONFIG.minSessionsForHistory scored sessions in the window.
 */
import type { SessionBundle } from "../aggregate";
import { dayKey, addDays, summarize } from "../aggregate";
import { blockScores, sessionScore, weightedScore } from "../score";
import { learningRuns } from "./session";
import { dur, focusPhases, eventsIn, INSIGHT_CONFIG as C, mean, minutes, type HistoryContext, type Insight } from "./types";
import { targetOf } from "../score";

type Scored = { b: SessionBundle; score: number; focusMs: number };

function scored(list: SessionBundle[], ctx: HistoryContext): Scored[] {
  return list
    .map((b) => ({ b, s: sessionScore(b, ctx.cfg) }))
    .filter((x) => x.s.score !== null)
    .map((x) => ({ b: x.b, score: x.s.score!, focusMs: x.s.focusMs }));
}

const enough = (ctx: HistoryContext) => scored(ctx.sessions, ctx).length >= C.minSessionsForHistory;
const sampleOf = (n: number) => `${n} sessions`;

/** Group scored sessions, keep groups with ≥ `min` sessions, compare best vs worst. */
function compareGroups(ctx: HistoryContext, keyOf: (b: SessionBundle) => string | null, minGroups: number, minPerGroup = 2) {
  const groups = new Map<string, Scored[]>();
  for (const s of scored(ctx.sessions, ctx)) {
    const k = keyOf(s.b);
    if (k !== null) groups.set(k, [...(groups.get(k) ?? []), s]);
  }
  const rows = [...groups]
    .filter(([, list]) => list.length >= minPerGroup)
    .map(([key, list]) => ({
      key,
      n: list.length,
      score: weightedScore(list.map((s) => ({ ...sessionScore(s.b, ctx.cfg) })))!,
    }));
  if (rows.length < minGroups) return null;
  const sorted = [...rows].sort((a, b) => b.score - a.score);
  const best = sorted[0];
  const worst = sorted[sorted.length - 1];
  if (best.score - worst.score < C.minScoreGap) return null;
  return { rows, best, worst };
}

// ---------- 1. time of day ----------

const PART_OF_DAY: [string, number, number][] = [
  ["Morning", 5, 12],
  ["Afternoon", 12, 17],
  ["Evening", 17, 22],
  ["Night", 22, 29],
];
const partOfDay = (ts: number) => {
  const h = new Date(ts).getHours();
  const hh = h < 5 ? h + 24 : h;
  return PART_OF_DAY.find(([, from, to]) => hh >= from && hh < to)![0];
};

export function bestTimeOfDay(ctx: HistoryContext): Insight | null {
  if (!enough(ctx)) return null;
  const g = compareGroups(ctx, (b) => partOfDay(b.session.started_at), 2);
  if (!g) return null;
  const order = PART_OF_DAY.map(([n]) => n);
  return {
    id: "time-of-day",
    tone: "info",
    title: `${g.best.key} sessions score ${g.best.score}, ${g.worst.key.toLowerCase()} ones ${g.worst.score}`,
    evidence: g.rows.map((r) => `${r.key} ${r.score} (${r.n})`).join(" · "),
    suggestion: `Put your hardest material in the ${g.best.key.toLowerCase()}.`,
    chart: { unit: "score", bars: [...g.rows].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)).map((r) => ({ label: r.key, value: r.score, highlight: r.key === g.best.key })) },
    sample: sampleOf(g.rows.reduce((s, r) => s + r.n, 0)),
    weight: Math.min(100, (g.best.score - g.worst.score) * 3),
  };
}

// ---------- 2. focus length ----------

export function bestFocusLength(ctx: HistoryContext): Insight | null {
  if (!enough(ctx)) return null;
  const g = compareGroups(ctx, (b) => `${b.session.focus_min}/${b.session.break_min}`, 2);
  if (!g) return null;
  return {
    id: "focus-length",
    tone: "info",
    title: `${g.best.key} sessions score ${g.best.score - g.worst.score} points higher than ${g.worst.key}`,
    evidence: g.rows.map((r) => `${r.key}: ${r.score} (${r.n})`).join(" · "),
    suggestion: `Default to ${g.best.key} (Settings → Timer).`,
    chart: { unit: "score", bars: g.rows.map((r) => ({ label: r.key, value: r.score, highlight: r.key === g.best.key })) },
    sample: sampleOf(g.rows.reduce((s, r) => s + r.n, 0)),
    weight: Math.min(100, (g.best.score - g.worst.score) * 3),
  };
}

// ---------- 3. weekday ----------

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function bestWeekday(ctx: HistoryContext): Insight | null {
  if (!enough(ctx)) return null;
  const g = compareGroups(ctx, (b) => WEEKDAYS[new Date(b.session.started_at).getDay()], 3);
  if (!g) return null;
  const order = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  return {
    id: "weekday",
    tone: "info",
    title: `${g.best.key} is your strongest day (${g.best.score}), ${g.worst.key} your weakest (${g.worst.score})`,
    evidence: g.rows.map((r) => `${r.key} ${r.score}`).join(" · "),
    chart: { unit: "score", bars: [...g.rows].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)).map((r) => ({ label: r.key, value: r.score, highlight: r.key === g.best.key })) },
    sample: sampleOf(g.rows.reduce((s, r) => s + r.n, 0)),
    weight: Math.min(100, (g.best.score - g.worst.score) * 2),
  };
}

// ---------- 4. ideal session length ----------

export function idealSessionLength(ctx: HistoryContext): Insight | null {
  if (!enough(ctx)) return null;
  const byIndex: number[][] = [];
  for (const b of ctx.sessions) {
    blockScores(b, ctx.cfg).forEach(({ score }, i) => {
      if (score.score !== null) (byIndex[i] ??= []).push(score.score);
    });
  }
  const avg = byIndex.map((xs) => (xs && xs.length >= 3 ? mean(xs)! : null));
  if (avg.length < 3 || avg[0] === null || avg[1] === null) return null;
  const base = (avg[0] + avg[1]) / 2;
  const drop = avg.findIndex((a, i) => i >= 2 && a !== null && a <= base - 10);
  if (drop < 0) return null;
  const typical = mean(ctx.sessions.map((b) => b.session.focus_min))!;
  return {
    id: "ideal-length",
    tone: "warn",
    title: `Your score drops after ${drop} focus blocks (~${Math.round((drop * typical) / 60 * 10) / 10} h)`,
    evidence: `Blocks 1–2 average ${Math.round(base)}, block ${drop + 1} averages ${Math.round(avg[drop]!)}.`,
    suggestion: `Plan sessions of ${drop} blocks, then a long break.`,
    chart: { unit: "avg score", bars: avg.flatMap((a, i) => (a === null ? [] : [{ label: `#${i + 1}`, value: Math.round(a), highlight: i >= drop }])) },
    sample: `${byIndex.flat().length} focus blocks`,
    weight: Math.min(100, Math.round(base - avg[drop]!) * 3),
  };
}

// ---------- 5. recurring distractions ----------

function distractionTime(list: SessionBundle[]): Map<string, number> {
  const by = new Map<string, number>();
  for (const b of list) {
    for (const p of focusPhases(b)) {
      for (const e of eventsIn(b, p)) if (e.category === "distraction") by.set(targetOf(e), (by.get(targetOf(e)) ?? 0) + dur(e));
    }
  }
  return by;
}

export function recurringDistractions(ctx: HistoryContext): Insight | null {
  if (!enough(ctx)) return null;
  const now = distractionTime(ctx.sessions);
  const before = distractionTime(ctx.previous);
  const total = [...now.values()].reduce((a, b) => a + b, 0);
  if (total < 5 * 60_000) return null;
  const top = [...now].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const trend = (t: string, ms: number) => {
    const prev = before.get(t) ?? 0;
    return prev === 0 ? "new" : ms > prev * 1.2 ? "↑" : ms < prev * 0.8 ? "↓" : "→";
  };
  return {
    id: "recurring",
    tone: "warn",
    title: `${top[0][0]} is your biggest time sink: ${minutes(top[0][1])} min during focus`,
    evidence: top.map(([t, ms]) => `${t} ${minutes(ms)} min ${trend(t, ms)}`).join(" · ") + " (vs the period before)",
    suggestion: `Block ${top[0][0]} harder: remove its override, or log out on study days.`,
    chart: { unit: "min", bars: top.map(([label, ms], i) => ({ label, value: minutes(ms), highlight: i === 0 })) },
    sample: sampleOf(ctx.sessions.length),
    weight: Math.min(100, minutes(total) * 2),
  };
}

// ---------- 6. task comparison ----------

export function taskComparison(ctx: HistoryContext): Insight | null {
  if (!enough(ctx)) return null;
  const g = compareGroups(ctx, (b) => b.session.task_label?.trim() || null, 2);
  if (!g) return null;
  return {
    id: "tasks",
    tone: "info",
    title: `"${g.best.key}" sessions score ${g.best.score}, "${g.worst.key}" ${g.worst.score}`,
    evidence: g.rows.map((r) => `${r.key} ${r.score} (${r.n})`).join(" · "),
    suggestion: `For "${g.worst.key}", try shorter blocks or a different time of day.`,
    chart: { unit: "score", bars: g.rows.map((r) => ({ label: r.key, value: r.score, highlight: r.key === g.best.key })) },
    sample: sampleOf(g.rows.reduce((s, r) => s + r.n, 0)),
    weight: Math.min(100, (g.best.score - g.worst.score) * 2),
  };
}

// ---------- 7. override trend ----------

const overridesPerHour = (list: SessionBundle[], ctx: HistoryContext) => {
  const s = summarize(list, ctx.cfg);
  return s.focusMs > 0 ? s.overrode / (s.focusMs / 3_600_000) : null;
};

export function overrideTrend(ctx: HistoryContext): Insight | null {
  if (!enough(ctx) || ctx.previous.length === 0) return null;
  const now = overridesPerHour(ctx.sessions, ctx);
  const before = overridesPerHour(ctx.previous, ctx);
  if (now === null || before === null || Math.abs(now - before) < 0.2) return null;
  const better = now < before;
  return {
    id: "overrides",
    tone: better ? "good" : "warn",
    title: better ? `Fewer overrides: ${now.toFixed(1)} per focus hour (was ${before.toFixed(1)})` : `More overrides: ${now.toFixed(1)} per focus hour (was ${before.toFixed(1)})`,
    evidence: "Compared with the period before.",
    suggestion: better ? undefined : "Every override is a decision; the 10-second wait is there to make it a conscious one.",
    sample: `${ctx.sessions.length} vs ${ctx.previous.length} sessions`,
    weight: Math.min(100, Math.round(Math.abs(now - before) * 30)),
  };
}

// ---------- 8. weekly summary ----------

export function periodSummary(ctx: HistoryContext): Insight | null {
  if (!enough(ctx) || ctx.previous.length === 0) return null;
  const now = summarize(ctx.sessions, ctx.cfg);
  const before = summarize(ctx.previous, ctx.cfg);
  const dFocus = minutes(now.focusMs - before.focusMs);
  const dScore = now.score !== null && before.score !== null ? now.score - before.score : null;
  const up = dFocus >= 0 && (dScore ?? 0) >= 0;
  return {
    id: "period",
    tone: up ? "good" : "info",
    title: `${minutes(now.focusMs)} min focus (${dFocus >= 0 ? "+" : ""}${dFocus}), score ${now.score ?? "—"}${dScore !== null ? ` (${dScore >= 0 ? "+" : ""}${dScore})` : ""}`,
    evidence: `Compared with the period before: ${minutes(before.focusMs)} min, score ${before.score ?? "—"}.`,
    sample: `${now.sessions} vs ${before.sessions} sessions`,
    weight: 25,
  };
}

// ---------- 9. streaks & personal bests ----------

export function streaksAndBests(ctx: HistoryContext): Insight | null {
  if (!enough(ctx)) return null;
  const days = new Set(ctx.sessions.map((b) => dayKey(b.session.started_at, ctx.dayStartHour)));
  const today = dayKey(ctx.now, ctx.dayStartHour);
  let day = days.has(today) ? today : addDays(today, -1);
  let streak = 0;
  while (days.has(day)) {
    streak += 1;
    day = addDays(day, -1);
  }
  const runs = ctx.sessions.flatMap((b) => learningRuns(b, ctx.cfg.debounceSec * 1000).map((r) => ({ ...r, b })));
  const best = runs.sort((a, b) => b.ms - a.ms)[0];
  if (streak < 2 && (!best || best.ms < C.deepWorkMin * 60_000)) return null;
  return {
    id: "streak",
    tone: "good",
    title: streak >= 2 ? `${streak}-day streak` : `Personal best: ${minutes(best.ms)} min of uninterrupted Learning`,
    evidence: best ? `Longest deep-work stretch in this period: ${minutes(best.ms)} min in ${best.main} (${new Date(best.b.session.started_at).toLocaleDateString()}).` : "",
    sample: `${days.size} study days`,
    weight: 20 + Math.min(30, streak * 3),
  };
}

export const HISTORY_INSIGHTS = [
  bestTimeOfDay,
  bestFocusLength,
  bestWeekday,
  idealSessionLength,
  recurringDistractions,
  taskComparison,
  overrideTrend,
  periodSummary,
  streaksAndBests,
];
