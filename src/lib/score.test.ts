import { describe, expect, it } from "vitest";
import { blockScores, countSwitches, DEFAULT_SCORE_CONFIG, longestLearning, sessionScore, weightedScore, type ScoreInput } from "./score";
import type { BlockRow, Category, EventRow, PhaseRow } from "./session";

const S = 1000;
const MIN = 60_000;

let id = 1;
function phase(kind: PhaseRow["kind"], start: number, end: number, paused = 0): PhaseRow {
  return { id: id++, session_id: 1, kind, started_at: start, ended_at: end, paused_ms: paused, completed: true };
}
function ev(p: PhaseRow, start: number, end: number, app: string, category: Category, domain: string | null = null): EventRow {
  return { id: id++, session_id: 1, phase_id: p.id, started_at: start, ended_at: end, app, title: null, domain, category };
}
function block(p: PhaseRow, outcome: BlockRow["outcome"], target = "steam.exe"): BlockRow {
  return { session_id: 1, phase_id: p.id, at: p.started_at, kind: "app", target, outcome };
}

describe("sessionScore", () => {
  it("is null without enough focus time", () => {
    expect(sessionScore({ phases: [], events: [], blocks: [] }).score).toBeNull();
    const p = phase("focus", 0, 30 * S);
    expect(sessionScore({ phases: [p], events: [ev(p, 0, 30 * S, "Code.exe", "learning")], blocks: [] }).score).toBeNull();
  });

  it("is 100 for 25 min of pure learning with no switches or blocks", () => {
    const p = phase("focus", 0, 25 * MIN);
    const r = sessionScore({ phases: [p], events: [ev(p, 0, 25 * MIN, "Code.exe", "learning")], blocks: [] });
    expect(r).toMatchObject({ score: 100, learning: 100, switches: 100, blocks: 100, switchCount: 0 });
  });

  it("counts idle as not learning", () => {
    const p = phase("focus", 0, 20 * MIN);
    const r = sessionScore({
      phases: [p],
      events: [ev(p, 0, 15 * MIN, "Code.exe", "learning"), ev(p, 15 * MIN, 20 * MIN, "(idle)", "idle")],
      blocks: [],
    });
    expect(r.learning).toBe(75);
  });

  it("excludes paused time from focus time", () => {
    const p = phase("focus", 0, 30 * MIN, 10 * MIN); // 20 min active
    const r = sessionScore({ phases: [p], events: [ev(p, 0, 20 * MIN, "Code.exe", "learning")], blocks: [] });
    expect(r.focusMs).toBe(20 * MIN);
    expect(r.learning).toBe(100);
  });

  it("ignores breaks entirely", () => {
    const f = phase("focus", 0, 25 * MIN);
    const b = phase("break", 25 * MIN, 30 * MIN);
    const r = sessionScore({
      phases: [f, b],
      events: [ev(f, 0, 25 * MIN, "Code.exe", "learning"), ev(b, 25 * MIN, 30 * MIN, "chrome.exe", "distraction", "youtube.com")],
      blocks: [],
    });
    expect(r.score).toBe(100);
  });

  it("maps switch rate linearly and clamps at 60/h", () => {
    const p = phase("focus", 0, 60 * MIN);
    // 30 alternating 2-minute visits = 29 switches in 1 h → S = 100 − 100·29/60 ≈ 52
    const events = Array.from({ length: 30 }, (_, i) => ev(p, i * 2 * MIN, (i + 1) * 2 * MIN, i % 2 ? "A.exe" : "B.exe", "learning"));
    expect(sessionScore({ phases: [p], events, blocks: [] }).switches).toBe(52);
    // 120 visits of 30 s = 119 switches/h → clamped to 0
    const many = Array.from({ length: 120 }, (_, i) => ev(p, i * 30 * S, (i + 1) * 30 * S, i % 2 ? "A.exe" : "B.exe", "learning"));
    expect(sessionScore({ phases: [p], events: many, blocks: [] }).switches).toBe(0);
  });

  it("penalises blocks: 10 per return, 25 per override, never below 0", () => {
    const p = phase("focus", 0, 25 * MIN);
    const e = [ev(p, 0, 25 * MIN, "Code.exe", "learning")];
    expect(sessionScore({ phases: [p], events: e, blocks: [block(p, "returned"), block(p, "overrode")] }).blocks).toBe(65);
    const lots = Array.from({ length: 5 }, () => block(p, "overrode"));
    expect(sessionScore({ phases: [p], events: e, blocks: lots }).blocks).toBe(0);
  });

  it("combines components with the weights", () => {
    const p = phase("focus", 0, 20 * MIN);
    const input: ScoreInput = {
      phases: [p],
      events: [ev(p, 0, 10 * MIN, "Code.exe", "learning"), ev(p, 10 * MIN, 20 * MIN, "notes.exe", "neutral")],
      blocks: [],
    };
    // L = 50, S = 100 − 100·(1 switch / (1/3 h)) / 60 = 95, B = 100
    const r = sessionScore(input);
    expect(r).toMatchObject({ learning: 50, switches: 95, blocks: 100 });
    expect(r.score).toBe(Math.round((60 * 50 + 25 * 95 + 15 * 100) / 100)); // 69
    const onlyLearning = sessionScore(input, { ...DEFAULT_SCORE_CONFIG, weights: { learning: 1, switches: 0, blocks: 0 } });
    expect(onlyLearning.score).toBe(50);
  });
});

describe("README example", () => {
  it("50 min focus, 40 min Learning, 6 switches, one back-to-work → 84", () => {
    const p = phase("focus", 0, 50 * MIN);
    // 7 visits alternating Learning (Code) and Neutral (notes) = 6 switches; Learning totals 40 min.
    const plan: [string, Category, number][] = [
      ["Code.exe", "learning", 10], ["notes.exe", "neutral", 3], ["Code.exe", "learning", 10],
      ["notes.exe", "neutral", 4], ["Code.exe", "learning", 10], ["notes.exe", "neutral", 3], ["Code.exe", "learning", 10],
    ];
    let t = 0;
    const events = plan.map(([app, cat, min]) => ev(p, t, (t += min * MIN), app, cat));
    const r = sessionScore({ phases: [p], events, blocks: [block(p, "returned")] });
    expect(r).toMatchObject({ learning: 80, switches: 88, blocks: 90, switchCount: 6, score: 84 });
  });
});

describe("countSwitches", () => {
  const p = phase("focus", 0, 60 * MIN);
  const debounce = 5 * S;

  it("a 4 s blip is not a switch", () => {
    const events = [ev(p, 0, 10 * MIN, "Code.exe", "learning"), ev(p, 10 * MIN, 10 * MIN + 4 * S, "Discord.exe", "distraction"), ev(p, 10 * MIN + 4 * S, 20 * MIN, "Code.exe", "learning")];
    expect(countSwitches(events, debounce)).toBe(0);
  });

  it("a 5 s visit is two switches (there and back)", () => {
    const events = [ev(p, 0, 10 * MIN, "Code.exe", "learning"), ev(p, 10 * MIN, 10 * MIN + 5 * S, "Discord.exe", "distraction"), ev(p, 10 * MIN + 5 * S, 20 * MIN, "Code.exe", "learning")];
    expect(countSwitches(events, debounce)).toBe(2);
  });

  it("idle in between is not a switch; different tabs of one site are one place", () => {
    const events = [
      ev(p, 0, 5 * MIN, "Code.exe", "learning"),
      ev(p, 5 * MIN, 8 * MIN, "(idle)", "idle"),
      ev(p, 8 * MIN, 10 * MIN, "Code.exe", "learning"),
      ev(p, 10 * MIN, 12 * MIN, "chrome.exe", "learning", "moodle.ethz.ch"),
      ev(p, 12 * MIN, 14 * MIN, "chrome.exe", "learning", "moodle.ethz.ch"),
    ];
    expect(countSwitches(events, debounce)).toBe(1);
  });
});

describe("longestLearning", () => {
  const p = phase("focus", 0, 60 * MIN);
  const debounce = 5 * S;

  it("joins learning across short blips and different learning apps", () => {
    const events = [
      ev(p, 0, 10 * MIN, "Code.exe", "learning"),
      ev(p, 10 * MIN, 10 * MIN + 3 * S, "Discord.exe", "distraction"),
      ev(p, 10 * MIN + 3 * S, 20 * MIN, "Notion.exe", "learning"),
    ];
    expect(longestLearning(events, debounce)).toBe(20 * MIN - 3 * S);
  });

  it("is broken by a real distraction or a recording gap", () => {
    const events = [
      ev(p, 0, 10 * MIN, "Code.exe", "learning"),
      ev(p, 10 * MIN, 12 * MIN, "Discord.exe", "distraction"),
      ev(p, 12 * MIN, 18 * MIN, "Code.exe", "learning"),
      ev(p, 25 * MIN, 32 * MIN, "Code.exe", "learning"), // after a pause
    ];
    expect(longestLearning(events, debounce)).toBe(10 * MIN);
  });
});

describe("blockScores", () => {
  it("scores each focus block from its own data only", () => {
    const f1 = phase("focus", 0, 25 * MIN);
    const br = phase("break", 25 * MIN, 30 * MIN);
    const f2 = phase("focus", 30 * MIN, 55 * MIN);
    const r = blockScores({
      phases: [f2, br, f1], // any order in, time order out
      events: [
        ev(f1, 0, 25 * MIN, "Code.exe", "learning"),
        ev(br, 25 * MIN, 30 * MIN, "chrome.exe", "distraction", "youtube.com"),
        ev(f2, 30 * MIN, 55 * MIN, "notes.exe", "neutral"),
      ],
      blocks: [block(f2, "overrode")],
    });
    expect(r.map((b) => b.phase.id)).toEqual([f1.id, f2.id]);
    expect(r.map((b) => b.score.score)).toEqual([100, Math.round((60 * 0 + 25 * 100 + 15 * 75) / 100)]);
  });
});

describe("weightedScore", () => {
  it("weights sessions by focus time and skips unscored ones", () => {
    const make = (score: number | null, focusMs: number) => ({ ...sessionScore({ phases: [], events: [], blocks: [] }), score, focusMs });
    expect(weightedScore([make(100, 3 * MIN), make(50, 1 * MIN), make(null, 0)])).toBe(88);
    expect(weightedScore([make(null, 0)])).toBeNull();
  });
});
