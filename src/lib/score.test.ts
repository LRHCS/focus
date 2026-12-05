import { describe, expect, it } from "vitest";
import { blockScores, countDistractions, DEFAULT_SCORE_CONFIG, longestLearning, longestOnTask, remoteScore, sessionScore, weightedScore, withDefaults, type ScoreInput } from "./score";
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
    expect(r).toMatchObject({ score: 100, learning: 100, distractions: 100, deepFocus: 100, blocks: 100, distractionVisits: 0 });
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

  it("doesn't penalise switching between study apps (video in Chrome, notes in Notion)", () => {
    const p = phase("focus", 0, 60 * MIN);
    // 120 alternating 30 s visits: lots of switching, but never to a distraction.
    const events = Array.from({ length: 120 }, (_, i) =>
      i % 2 ? ev(p, i * 30 * S, (i + 1) * 30 * S, "chrome.exe", "learning", "youtube.com") : ev(p, i * 30 * S, (i + 1) * 30 * S, "Notion.exe", "learning"),
    );
    expect(sessionScore({ phases: [p], events, blocks: [] })).toMatchObject({ score: 100, distractions: 100, deepFocus: 100 });
  });

  it("maps distraction visits linearly and clamps at 12/h", () => {
    const p = phase("focus", 0, 60 * MIN);
    // n × (learning, then 1 min on a distraction) over one hour
    const visits = (n: number) =>
      Array.from({ length: n }, (_, i) => {
        const len = 60 / n;
        const t = i * len * MIN;
        return [ev(p, t, t + (len - 1) * MIN, "Code.exe", "learning"), ev(p, t + (len - 1) * MIN, t + len * MIN, "Discord.exe", "distraction")];
      }).flat();
    expect(sessionScore({ phases: [p], events: visits(6), blocks: [] })).toMatchObject({ distractions: 50, distractionVisits: 6 });
    expect(sessionScore({ phases: [p], events: visits(12), blocks: [] }).distractions).toBe(0);
  });

  it("deep focus: each block's longest stretch without distractions", () => {
    const p = phase("focus", 0, 25 * MIN);
    const neutralBetween = [ev(p, 0, 10 * MIN, "Code.exe", "learning"), ev(p, 10 * MIN, 15 * MIN, "explorer.exe", "neutral"), ev(p, 15 * MIN, 25 * MIN, "Code.exe", "learning")];
    expect(sessionScore({ phases: [p], events: neutralBetween, blocks: [] }).deepFocus).toBe(100);
    const distracted = [ev(p, 0, 10 * MIN, "Code.exe", "learning"), ev(p, 10 * MIN, 12 * MIN, "Discord.exe", "distraction"), ev(p, 12 * MIN, 25 * MIN, "Code.exe", "learning")];
    expect(sessionScore({ phases: [p], events: distracted, blocks: [] }).deepFocus).toBe(52); // 13 of 25 min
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
    // L = 50; neutral is no distraction and doesn't break the stretch: D = 100, W = 100; B = 100
    const r = sessionScore(input);
    expect(r).toMatchObject({ learning: 50, distractions: 100, deepFocus: 100, blocks: 100 });
    expect(r.score).toBe(75); // (50·50 + 20·100 + 15·100 + 15·100) / 100
    const onlyLearning = sessionScore(input, { ...DEFAULT_SCORE_CONFIG, weights: { learning: 1, distractions: 0, deepFocus: 0, blocks: 0 } });
    expect(onlyLearning.score).toBe(50);
  });
});

describe("README example", () => {
  it("50 min focus, 40 min Learning, 10 min notes, one visit to a distraction, one back-to-work → 78", () => {
    const p = phase("focus", 0, 50 * MIN);
    // Learning (Code) and Neutral (notes) alternate, then 5 min on a distraction mid-way. Learning totals 40 min.
    const plan: [string, Category, number][] = [
      ["Code.exe", "learning", 10], ["notes.exe", "neutral", 3], ["Code.exe", "learning", 10],
      ["Discord.exe", "distraction", 5], ["Code.exe", "learning", 10], ["notes.exe", "neutral", 2], ["Code.exe", "learning", 10],
    ];
    let t = 0;
    const events = plan.map(([app, cat, min]) => ev(p, t, (t += min * MIN), app, cat));
    const r = sessionScore({ phases: [p], events, blocks: [block(p, "returned")] });
    // L = 80 · D = 100 − 100·1.2/12 = 90 · W = 100·23/50 = 46 (longest stretch 10+3+10 min) · B = 90
    expect(r).toMatchObject({ learning: 80, distractions: 90, deepFocus: 46, blocks: 90, distractionVisits: 1 });
    expect(r.score).toBe(Math.round((50 * 80 + 20 * 90 + 15 * 46 + 15 * 90) / 100)); // 78
  });
});

describe("countDistractions", () => {
  const p = phase("focus", 0, 60 * MIN);
  const debounce = 5 * S;
  const around = (ms: number) => [ev(p, 0, 10 * MIN, "Code.exe", "learning"), ev(p, 10 * MIN, 10 * MIN + ms, "Discord.exe", "distraction"), ev(p, 10 * MIN + ms, 20 * MIN, "Code.exe", "learning")];

  it("a 4 s glance doesn't count, a 5 s visit is one", () => {
    expect(countDistractions(around(4 * S), debounce)).toBe(0);
    expect(countDistractions(around(5 * S), debounce)).toBe(1);
  });

  it("distractions in a row are one visit, idle in between included", () => {
    const events = [
      ev(p, 0, 5 * MIN, "Code.exe", "learning"),
      ev(p, 5 * MIN, 6 * MIN, "chrome.exe", "distraction", "youtube.com"),
      ev(p, 6 * MIN, 7 * MIN, "chrome.exe", "distraction", "reddit.com"),
      ev(p, 7 * MIN, 9 * MIN, "(idle)", "idle"),
      ev(p, 9 * MIN, 10 * MIN, "Discord.exe", "distraction"),
      ev(p, 10 * MIN, 14 * MIN, "Code.exe", "learning"),
    ];
    expect(countDistractions(events, debounce)).toBe(1);
  });

  it("switching between non-distractions never counts", () => {
    const events = [ev(p, 0, 5 * MIN, "Code.exe", "learning"), ev(p, 5 * MIN, 8 * MIN, "explorer.exe", "neutral"), ev(p, 8 * MIN, 10 * MIN, "chrome.exe", "learning", "moodle.ethz.ch")];
    expect(countDistractions(events, debounce)).toBe(0);
  });
});

describe("longestOnTask", () => {
  const p = phase("focus", 0, 60 * MIN);
  it("joins Learning and Neutral; idle breaks it", () => {
    const events = [
      ev(p, 0, 10 * MIN, "Code.exe", "learning"),
      ev(p, 10 * MIN, 15 * MIN, "explorer.exe", "neutral"),
      ev(p, 15 * MIN, 20 * MIN, "(idle)", "idle"),
      ev(p, 20 * MIN, 22 * MIN, "Code.exe", "learning"),
    ];
    expect(longestOnTask(events, 5 * S)).toBe(15 * MIN);
  });
});

describe("withDefaults", () => {
  it("resets weights saved before the switch component was replaced", () => {
    const old = { weights: { learning: 70, switches: 20, blocks: 10 }, debounceSec: 8 } as never;
    expect(withDefaults(old)).toMatchObject({ weights: DEFAULT_SCORE_CONFIG.weights, debounceSec: 8 });
    const now = { weights: { learning: 1, distractions: 1, deepFocus: 1, blocks: 1 } };
    expect(withDefaults(now).weights).toEqual(now.weights);
    expect(withDefaults(null)).toEqual(DEFAULT_SCORE_CONFIG);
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
    // Block 2: all Neutral (L 0, D 100, W 100) with an override (B 75)
    expect(r.map((b) => b.score.score)).toEqual([100, Math.round((50 * 0 + 20 * 100 + 15 * 100 + 15 * 75) / 100)]);
  });
});

describe("weightedScore", () => {
  it("weights sessions by focus time and skips unscored ones", () => {
    const make = (score: number | null, focusMs: number) => ({ ...sessionScore({ phases: [], events: [], blocks: [] }), score, focusMs });
    expect(weightedScore([make(100, 3 * MIN), make(50, 1 * MIN), make(null, 0)])).toBe(88);
    expect(weightedScore([make(null, 0)])).toBeNull();
  });
});

describe("sessions from another PC (sync)", () => {
  it("use the score sent along, since their events stay on that PC", () => {
    const a = phase("focus", 0, 25 * MIN);
    const b = phase("focus", 30 * MIN, 55 * MIN);
    const recorded: ScoreInput = {
      phases: [a, b],
      events: [ev(a, 0, 25 * MIN, "Code.exe", "learning"), ev(b, 30 * MIN, 55 * MIN, "steam.exe", "distraction")],
      blocks: [],
    };
    const sent = remoteScore(recorded);
    // Here: same phases, no events.
    const here: ScoreInput = { phases: [a, b], events: [], blocks: [], session: { remote_score: sent } };
    expect(sessionScore(here)).toEqual(sessionScore(recorded));
    expect(blockScores(here).map((x) => x.score.score)).toEqual(blockScores(recorded).map((x) => x.score.score));
  });
});
