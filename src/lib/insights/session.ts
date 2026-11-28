/**
 * Insights about ONE session (shown at the top of its report).
 * Each function: (SessionContext) → Insight | null.
 */
import { blockScores, sessionScore, targetOf } from "../score";
import type { EventRow, PhaseRow } from "../session";
import { dur, eventsIn, focusPhases, INSIGHT_CONFIG as C, isDrift, mean, median, MIN, minutes, pct, type Insight, type SessionContext } from "./types";
import type { SessionBundle } from "../aggregate";

const debounce = (ctx: SessionContext) => ctx.cfg.debounceSec * 1000;
const blocksLabel = (n: number) => `${n} focus block${n === 1 ? "" : "s"}`;

// ---------- 1. focus curve ----------

/** Learning share per 5-minute slice of a focus block, summed over all blocks. */
export function curveBins(b: SessionBundle, binMs = C.curveBinMin * MIN): { learning: number; total: number }[] {
  const bins: { learning: number; total: number }[] = [];
  for (const phase of focusPhases(b)) {
    for (const e of eventsIn(b, phase)) {
      // Split the event across the bins it overlaps.
      let t = e.started_at;
      while (t < e.ended_at) {
        const offset = t - phase.started_at;
        const i = Math.floor(offset / binMs);
        const binEnd = phase.started_at + (i + 1) * binMs;
        const part = Math.min(e.ended_at, binEnd) - t;
        bins[i] ??= { learning: 0, total: 0 };
        bins[i].total += part;
        if (e.category === "learning") bins[i].learning += part;
        t += part;
      }
    }
  }
  return bins.map((x) => x ?? { learning: 0, total: 0 });
}

export function focusCurve(ctx: SessionContext): Insight | null {
  const bins = curveBins(ctx.current).filter((x) => x.total >= 2.5 * MIN);
  if (bins.length < 3) return null;
  const share = bins.map((x) => x.learning / x.total);
  const start = share[0];
  const dropAt = share.findIndex((s, i) => i > 0 && s <= start - 0.2);
  const chart = {
    unit: "% Learning",
    bars: share.map((s, i) => ({ label: `${i * C.curveBinMin}′`, value: pct(s), highlight: dropAt > 0 && i >= dropAt })),
  };
  const sample = `${bins.length} × ${C.curveBinMin}-min slices`;
  if (dropAt > 0) {
    const after = mean(share.slice(dropAt))!;
    return {
      id: "focus-curve",
      tone: "warn",
      title: `Your focus fades after minute ${dropAt * C.curveBinMin} of a block`,
      evidence: `Learning share ${pct(start)} % in the first ${C.curveBinMin} min, ${pct(after)} % from minute ${dropAt * C.curveBinMin} on.`,
      suggestion: `Try focus blocks of about ${Math.max(15, dropAt * C.curveBinMin)} minutes.`,
      chart,
      sample,
      weight: pct(start - after),
    };
  }
  if (Math.min(...share) >= 0.8) {
    return { id: "focus-curve", tone: "good", title: "Steady focus from start to end of each block", evidence: `Learning share never dropped below ${pct(Math.min(...share))} %.`, chart, sample, weight: 15 };
  }
  return null;
}

// ---------- 2. time to first drift ----------

/** Minutes from each block's start to the first drift (or block attempt); blocks without drift count their full length. */
function driftTimes(b: SessionBundle, debounceMs: number): number[] {
  return focusPhases(b).map((phase) => {
    const firstEvent = eventsIn(b, phase).find((e) => isDrift(e, debounceMs))?.started_at ?? Infinity;
    const firstBlock = Math.min(Infinity, ...b.blocks.filter((x) => x.phase_id === phase.id).map((x) => x.at));
    const end = phase.ended_at ?? phase.started_at;
    return Math.min(firstEvent, firstBlock, end) - phase.started_at;
  });
}

export function firstDrift(ctx: SessionContext): Insight | null {
  const times = driftTimes(ctx.current, debounce(ctx));
  const longestBlock = Math.max(0, ...focusPhases(ctx.current).map((p) => (p.ended_at ?? p.started_at) - p.started_at));
  if (times.length === 0 || longestBlock < 5 * MIN) return null; // too short to say anything
  const now = median(times)!;
  const past = ctx.history.flatMap((b) => driftTimes(b, debounce(ctx)));
  const usual = past.length >= C.minBaselineSessions ? median(past)! : null;
  const evidence = `Median over ${blocksLabel(times.length)}${usual !== null ? ` · your usual: ${minutes(usual)} min` : ""}.`;
  if (usual === null) {
    return { id: "first-drift", tone: "info", title: `First distraction after ${minutes(now)} min on average`, evidence, sample: blocksLabel(times.length), weight: 10 };
  }
  const ratio = now / Math.max(usual, MIN);
  if (ratio < 0.7)
    return {
      id: "first-drift",
      tone: "warn",
      title: `You drifted off sooner than usual: after ${minutes(now)} min`,
      evidence,
      suggestion: "Close chats and tabs before you press Start.",
      sample: `${blocksLabel(times.length)} vs ${past.length} earlier`,
      weight: Math.min(100, pct(1 - ratio)),
    };
  if (ratio > 1.3)
    return { id: "first-drift", tone: "good", title: `You stayed on track longer than usual: ${minutes(now)} min before the first distraction`, evidence, sample: `${blocksLabel(times.length)} vs ${past.length} earlier`, weight: Math.min(100, pct(ratio - 1)) };
  return null;
}

// ---------- 3. distraction triggers ----------

/** For each drift: what you were on right before it (not idle, not another distraction). */
export function triggersOf(b: SessionBundle, debounceMs: number): string[] {
  const out: string[] = [];
  for (const phase of focusPhases(b)) {
    const list = eventsIn(b, phase);
    list.forEach((e, i) => {
      if (e.category !== "distraction" || dur(e) < debounceMs) return;
      const before = list.slice(0, i).reverse().find((x) => x.category !== "idle" && x.category !== "distraction");
      if (before) out.push(targetOf(before));
    });
  }
  return out;
}

export function distractionTriggers(ctx: SessionContext): Insight | null {
  const triggers = triggersOf(ctx.current, debounce(ctx));
  if (triggers.length < 2) return null;
  const counts = new Map<string, number>();
  triggers.forEach((t) => counts.set(t, (counts.get(t) ?? 0) + 1));
  const [top, n] = [...counts].sort((a, b) => b[1] - a[1])[0];
  if (n < 2 || n / triggers.length < 0.4) return null;
  return {
    id: "triggers",
    tone: "warn",
    title: `${n} of ${triggers.length} distractions started right after ${top}`,
    evidence: `The moment you leave ${top} is when you tend to wander.`,
    suggestion: `When you finish something in ${top}, decide the next step before switching.`,
    chart: { unit: "distractions after…", bars: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([label, value], i) => ({ label, value, highlight: i === 0 })) },
    sample: `${triggers.length} distractions`,
    weight: Math.min(100, 30 + 10 * n),
  };
}

// ---------- 4. recovery time ----------

/** After each distraction: time until you had `recoveredAfterMin` of continuous Learning. */
export function recoveryTimes(b: SessionBundle, debounceMs: number): number[] {
  const need = C.recoveredAfterMin * MIN;
  const out: number[] = [];
  for (const phase of focusPhases(b)) {
    const list = eventsIn(b, phase);
    list.forEach((e, i) => {
      if (e.category !== "distraction" || dur(e) < debounceMs) return;
      let run = 0;
      let runStart = 0;
      for (const next of list.slice(i + 1)) {
        if (next.category === "learning") {
          if (run === 0) runStart = next.started_at;
          run += dur(next);
          if (run >= need) {
            out.push(Math.max(0, runStart - e.ended_at)); // back on track when the run began
            return;
          }
        } else if (dur(next) >= debounceMs) {
          run = 0; // a real interruption: the run starts over
        }
      }
    });
  }
  return out;
}

export function recovery(ctx: SessionContext): Insight | null {
  const times = recoveryTimes(ctx.current, debounce(ctx));
  if (times.length < 2) return null;
  const avg = mean(times)!;
  const slow = avg > 3 * MIN;
  return {
    id: "recovery",
    tone: slow ? "warn" : "good",
    title: slow ? `Getting back on track took ${(avg / MIN).toFixed(1)} min on average` : `You got back on track quickly: ${(avg / MIN).toFixed(1)} min on average`,
    evidence: `Time from the end of a distraction until ${C.recoveredAfterMin} min of uninterrupted Learning.`,
    suggestion: slow ? "Leave a one-line note of your next step before any break or detour." : undefined,
    sample: `${times.length} distractions`,
    weight: slow ? Math.min(100, minutes(avg) * 8) : 12,
  };
}

// ---------- 5. deep work ----------

/** All uninterrupted Learning runs (blips under the debounce don't break them), with their main app/site. */
export function learningRuns(b: SessionBundle, debounceMs: number): { ms: number; main: string }[] {
  const runs: { ms: number; main: string }[] = [];
  for (const phase of focusPhases(b)) {
    let ms = 0;
    let by = new Map<string, number>();
    const close = () => {
      if (ms > 0) runs.push({ ms, main: [...by].sort((a, b2) => b2[1] - a[1])[0][0] });
      ms = 0;
      by = new Map();
    };
    let lastEnd: number | null = null;
    for (const e of eventsIn(b, phase)) {
      if (lastEnd !== null && e.started_at - lastEnd > debounceMs) close();
      if (e.category === "learning") {
        ms += dur(e);
        by.set(targetOf(e), (by.get(targetOf(e)) ?? 0) + dur(e));
      } else if (dur(e) >= debounceMs) close();
      lastEnd = e.ended_at;
    }
    close();
  }
  return runs;
}

export function deepWork(ctx: SessionContext): Insight | null {
  const focusMs = sessionScore(ctx.current, ctx.cfg).focusMs;
  if (focusMs < 20 * MIN) return null;
  const runs = learningRuns(ctx.current, debounce(ctx));
  const deep = runs.filter((r) => r.ms >= C.deepWorkMin * MIN).sort((a, b) => b.ms - a.ms);
  if (deep.length === 0) {
    const best = Math.max(0, ...runs.map((r) => r.ms));
    return {
      id: "deep-work",
      tone: "warn",
      title: `No stretch of deep work (≥ ${C.deepWorkMin} min) this session`,
      evidence: `Your longest uninterrupted Learning run was ${minutes(best)} min.`,
      suggestion: "Pick one task per block and keep everything else closed.",
      sample: `${minutes(focusMs)} min focus`,
      weight: 45,
    };
  }
  return {
    id: "deep-work",
    tone: "good",
    title: `${deep.length} deep-work stretch${deep.length === 1 ? "" : "es"} (≥ ${C.deepWorkMin} min), longest ${minutes(deep[0].ms)} min in ${deep[0].main}`,
    evidence: `${minutes(deep.reduce((s, r) => s + r.ms, 0))} of ${minutes(focusMs)} focus minutes were deep work.`,
    sample: `${runs.length} Learning runs`,
    weight: 20 + 5 * deep.length,
  };
}

// ---------- 6. where Learning time went ----------

export function learningBreakdown(ctx: SessionContext): Insight | null {
  const by = new Map<string, number>();
  for (const phase of focusPhases(ctx.current)) {
    for (const e of eventsIn(ctx.current, phase)) {
      if (e.category === "learning") by.set(targetOf(e), (by.get(targetOf(e)) ?? 0) + dur(e));
    }
  }
  const total = [...by.values()].reduce((a, b) => a + b, 0);
  if (total < 5 * MIN || by.size < 2) return null;
  const top = [...by].sort((a, b) => b[1] - a[1]).slice(0, 4);
  return {
    id: "learning-where",
    tone: "info",
    title: `Learning time went to ${top.slice(0, 3).map(([t]) => t).join(", ")}`,
    evidence: top.map(([t, ms]) => `${t} ${minutes(ms)} min`).join(" · "),
    chart: { unit: "min", bars: top.map(([label, ms]) => ({ label, value: minutes(ms) })) },
    sample: `${minutes(total)} min Learning`,
    weight: 8,
  };
}

// ---------- 7. break discipline ----------

export function breakDiscipline(ctx: SessionContext): Insight | null {
  const b = ctx.current;
  const breaks = b.phases.filter((p) => p.kind === "break" && p.completed);
  if (breaks.length === 0) return null;
  const waiting = b.phases.filter((p) => p.kind === "waiting" && p.ended_at !== null);
  const overrun = waiting.reduce((s, p) => s + (p.ended_at! - p.started_at), 0) / breaks.length;
  // What you did in breaks + overruns (not idle).
  const ids = new Set([...breaks, ...waiting].map((p) => p.id));
  const by = new Map<string, number>();
  b.events.filter((e) => e.phase_id !== null && ids.has(e.phase_id) && e.category !== "idle").forEach((e) => by.set(targetOf(e), (by.get(targetOf(e)) ?? 0) + dur(e)));
  const top = [...by].sort((a, c) => c[1] - a[1])[0]?.[0];
  if (overrun > 2 * MIN)
    return {
      id: "breaks",
      tone: "warn",
      title: `Breaks ran ${minutes(overrun)} min over on average${top ? `, mostly ${top}` : ""}`,
      evidence: `${breaks.length} break${breaks.length === 1 ? "" : "s"} of ${b.session.break_min} min; the waiting time after each is what ran over.`,
      suggestion: "Do something away from the screen in breaks; it's easier to come back.",
      sample: `${breaks.length} breaks`,
      weight: Math.min(100, minutes(overrun) * 7),
    };
  if (overrun <= 1 * MIN) return { id: "breaks", tone: "good", title: "You came back on time after every break", evidence: `${breaks.length} break${breaks.length === 1 ? "" : "s"}, at most a minute over.`, sample: `${breaks.length} breaks`, weight: 10 };
  return null;
}

// ---------- 8. idle ----------

export function idleTime(ctx: SessionContext): Insight | null {
  const phases = focusPhases(ctx.current);
  const idleBy = phases.map((p) => eventsIn(ctx.current, p).filter((e) => e.category === "idle").reduce((s, e) => s + dur(e), 0));
  const idle = idleBy.reduce((a, b) => a + b, 0);
  const focusMs = sessionScore(ctx.current, ctx.cfg).focusMs;
  if (idle < 3 * MIN && idle < 0.1 * focusMs) return null;
  const worst = idleBy.indexOf(Math.max(...idleBy));
  return {
    id: "idle",
    tone: "warn",
    title: `${minutes(idle)} min idle during focus${phases.length > 1 ? `, mostly in block ${worst + 1}` : ""}`,
    evidence: `${pct(idle / Math.max(focusMs, 1))} % of focus time without keyboard or mouse (videos in fullscreen or with sound don't count).`,
    suggestion: "If you need to step away, pause the timer so the score stays honest.",
    chart: phases.length > 1 ? { unit: "min idle", bars: idleBy.map((ms, i) => ({ label: `#${i + 1}`, value: minutes(ms), highlight: i === worst })) } : undefined,
    sample: blocksLabel(phases.length),
    weight: Math.min(100, pct(idle / Math.max(focusMs, 1)) * 2),
  };
}

// ---------- 9. fatigue + 10. weakest block ----------

export function fatigue(ctx: SessionContext): Insight | null {
  const scored = blockScores(ctx.current, ctx.cfg).filter((b) => b.score.score !== null);
  if (scored.length < 4) return null;
  const early = mean(scored.slice(0, 3).map((b) => b.score.score!))!;
  const late = mean(scored.slice(3).map((b) => b.score.score!))!;
  if (early - late < 10) return null;
  return {
    id: "fatigue",
    tone: "warn",
    title: `Blocks 1–3 averaged ${Math.round(early)}, later blocks ${Math.round(late)}`,
    evidence: "Your measured score drops after the third focus block.",
    suggestion: "Take a longer break (15–20 min) after three blocks, or stop there.",
    chart: { unit: "score", bars: scored.map((b, i) => ({ label: `#${i + 1}`, value: b.score.score!, highlight: i >= 3 })) },
    sample: blocksLabel(scored.length),
    weight: Math.min(100, Math.round(early - late) * 2),
  };
}

export function weakestBlock(ctx: SessionContext): Insight | null {
  const scored = blockScores(ctx.current, ctx.cfg).filter((b) => b.score.score !== null);
  if (scored.length < 2) return null;
  const avg = mean(scored.map((b) => b.score.score!))!;
  const worstIdx = scored.reduce((w, b, i) => (b.score.score! < scored[w].score.score! ? i : w), 0);
  const worst = scored[worstIdx];
  if (avg - worst.score.score! < 15) return null;
  const off = new Map<string, number>();
  eventsIn(ctx.current, worst.phase as PhaseRow)
    .filter((e: EventRow) => e.category === "distraction" || e.category === "neutral")
    .forEach((e) => off.set(targetOf(e), (off.get(targetOf(e)) ?? 0) + dur(e)));
  const culprit = [...off].sort((a, b) => b[1] - a[1])[0];
  return {
    id: "weakest-block",
    tone: "warn",
    title: `Block ${worstIdx + 1} was your weakest (${worst.score.score})${culprit ? `: ${minutes(culprit[1])} min on ${culprit[0]}` : ""}`,
    evidence: `The other blocks averaged ${Math.round((avg * scored.length - worst.score.score!) / (scored.length - 1))}.`,
    chart: { unit: "score", bars: scored.map((b, i) => ({ label: `#${i + 1}`, value: b.score.score!, highlight: i === worstIdx })) },
    sample: blocksLabel(scored.length),
    weight: Math.min(100, Math.round(avg - worst.score.score!)),
  };
}

// ---------- 11. weakest component ----------

export function weakestComponent(ctx: SessionContext): Insight | null {
  const s = sessionScore(ctx.current, ctx.cfg);
  if (s.score === null) return null;
  const w = ctx.cfg.weights;
  const sum = w.learning + w.distractions + w.deepFocus + w.blocks;
  const lost = [
    { name: "Learning share", pts: (w.learning * (100 - s.learning)) / sum, tip: "Classify apps you use for studying as Learning, and keep other things for breaks." },
    { name: "Distractions", pts: (w.distractions * (100 - s.distractions)) / sum, tip: "Batch quick checks (chat, mail, feeds) into breaks instead of during focus." },
    { name: "Deep focus", pts: (w.deepFocus * (100 - s.deepFocus)) / sum, tip: "Leave chat, feeds and other distractions for the break, so each block stays one unbroken stretch." },
    { name: "Block attempts", pts: (w.blocks * (100 - s.blocks)) / sum, tip: "Remove the blocked apps from your taskbar / bookmarks bar for study days." },
  ].sort((a, b) => b.pts - a.pts);
  if (lost[0].pts < 5) return null;
  return {
    id: "weakest-component",
    tone: "warn",
    title: `${lost[0].name} cost you ${Math.round(lost[0].pts)} points`,
    evidence: lost.map((l) => `${l.name} −${Math.round(l.pts)}`).join(" · ") + ` → score ${s.score}`,
    suggestion: lost[0].tip,
    chart: { unit: "points lost", bars: lost.map((l, i) => ({ label: l.name.split(" ")[0], value: Math.round(l.pts), highlight: i === 0 })) },
    sample: `${minutes(s.focusMs)} min focus`,
    weight: Math.min(100, Math.round(lost[0].pts) * 2),
  };
}

// ---------- 12. vs your usual ----------

export function versusUsual(ctx: SessionContext): Insight | null {
  const now = sessionScore(ctx.current, ctx.cfg).score;
  const past = ctx.history.map((b) => sessionScore(b, ctx.cfg).score).filter((x): x is number => x !== null);
  if (now === null || past.length < C.minSessionsForHistory) return null;
  const better = past.filter((p) => p < now).length / past.length;
  const usual = median(past)!;
  return {
    id: "vs-usual",
    tone: better >= 0.6 ? "good" : better <= 0.3 ? "warn" : "info",
    title: `Better than ${pct(better)} % of your last ${past.length} sessions`,
    evidence: `This session ${now} · your median ${Math.round(usual)}.`,
    sample: `${past.length} earlier sessions`,
    weight: Math.abs(pct(better) - 50),
  };
}

export const SESSION_INSIGHTS = [
  focusCurve,
  firstDrift,
  distractionTriggers,
  recovery,
  deepWork,
  learningBreakdown,
  breakDiscipline,
  idleTime,
  fatigue,
  weakestBlock,
  weakestComponent,
  versusUsual,
];
