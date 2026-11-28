import { describe, expect, it } from "vitest";
import { DEFAULT_SCORE_CONFIG } from "../score";
import { cleanBlock, makeSession, type BlockSpec } from "./fixtures";
import {
  breakDiscipline,
  curveBins,
  deepWork,
  distractionTriggers,
  fatigue,
  firstDrift,
  focusCurve,
  idleTime,
  learningBreakdown,
  recovery,
  recoveryTimes,
  versusUsual,
  weakestBlock,
  weakestComponent,
} from "./session";
import type { SessionContext } from "./types";

const T0 = new Date(2026, 10, 28, 9).getTime();
const cfg = DEFAULT_SCORE_CONFIG;
const ctx = (blocks: BlockSpec[], extra: Partial<Parameters<typeof makeSession>[0]> = {}, history: SessionContext["history"] = []): SessionContext => ({
  current: makeSession({ start: T0, blocks, ...extra }),
  history,
  cfg,
});

describe("focusCurve", () => {
  it("finds where Learning share drops inside blocks", () => {
    const fades: BlockSpec = { events: [["Code.exe", "learning", 15], ["chrome.exe", "distraction", 10, "youtube.com"]] };
    const r = focusCurve(ctx([fades, fades]))!;
    expect(r.title).toBe("Your focus fades after minute 15 of a block");
    expect(r.chart!.bars.map((b) => b.value)).toEqual([100, 100, 100, 0, 0]);
  });

  it("praises steady focus and needs 3 slices", () => {
    expect(focusCurve(ctx([cleanBlock()]))!.tone).toBe("good");
    expect(focusCurve(ctx([cleanBlock("Code.exe", 10)]))).toBeNull();
  });

  it("splits events across slices", () => {
    const bins = curveBins(makeSession({ start: T0, blocks: [{ events: [["Code.exe", "learning", 7], ["x.exe", "neutral", 3]] }] }));
    expect(bins.map((b) => [b.learning / 60_000, b.total / 60_000])).toEqual([[5, 5], [2, 5]]);
  });
});

describe("firstDrift", () => {
  const drifty: BlockSpec = { events: [["Code.exe", "learning", 4], ["chrome.exe", "distraction", 2, "reddit.com"], ["Code.exe", "learning", 19]] };
  const usual = () => makeSession({ start: T0 - 86_400_000, blocks: [{ events: [["Code.exe", "learning", 20], ["chrome.exe", "distraction", 5, "reddit.com"]] }] });

  it("compares with your usual", () => {
    const r = firstDrift(ctx([drifty, drifty], {}, [usual(), usual(), usual()]))!;
    expect(r.tone).toBe("warn");
    expect(r.title).toContain("after 4 min");
  });

  it("is informational without history, null for tiny sessions", () => {
    expect(firstDrift(ctx([drifty]))!.tone).toBe("info");
    expect(firstDrift(ctx([cleanBlock("Code.exe", 3)]))).toBeNull();
  });
});

describe("distractionTriggers", () => {
  it("names the app you leave before getting distracted", () => {
    const b: BlockSpec = {
      events: [
        ["Anki.exe", "learning", 5], ["chrome.exe", "distraction", 2, "youtube.com"],
        ["Code.exe", "learning", 5], ["Anki.exe", "learning", 3], ["chrome.exe", "distraction", 2, "reddit.com"],
        ["Code.exe", "learning", 5], ["chrome.exe", "distraction", 1, "x.com"],
      ],
    };
    const r = distractionTriggers(ctx([b]))!;
    expect(r.title).toBe("2 of 3 distractions started right after Anki.exe");
  });

  it("needs a repeated pattern", () => {
    const b: BlockSpec = { events: [["Anki.exe", "learning", 5], ["chrome.exe", "distraction", 2, "youtube.com"], ["Code.exe", "learning", 5], ["chrome.exe", "distraction", 2, "x.com"]] };
    expect(distractionTriggers(ctx([b]))).toBeNull();
  });
});

describe("recovery", () => {
  it("measures time until 2 min of continuous Learning", () => {
    const s = makeSession({
      start: T0,
      blocks: [{ events: [["Code.exe", "learning", 5], ["chrome.exe", "distraction", 3, "youtube.com"], ["x.exe", "neutral", 1], ["Code.exe", "learning", 1], ["chrome.exe", "neutral", 1, "mail.google.com"], ["Code.exe", "learning", 3]] }],
    });
    // distraction ends at 8 min; neutral 8–9, Code 9–10 (only 1 min), mail 10–11 breaks the run, Code from 11 → recovered at 11
    expect(recoveryTimes(s, 5000)).toEqual([3 * 60_000]);
  });

  it("reports the average with ≥ 2 distractions", () => {
    const b: BlockSpec = { events: [["Code.exe", "learning", 5], ["chrome.exe", "distraction", 2, "x.com"], ["chrome.exe", "neutral", 5, "mail.google.com"], ["Code.exe", "learning", 5], ["chrome.exe", "distraction", 2, "x.com"], ["chrome.exe", "neutral", 5, "mail.google.com"], ["Code.exe", "learning", 5]] };
    const r = recovery(ctx([b]))!;
    expect(r.tone).toBe("warn");
    expect(r.title).toContain("5.0 min");
  });
});

describe("deepWork", () => {
  it("counts stretches of 15+ min and names the app", () => {
    const r = deepWork(ctx([cleanBlock("Code.exe", 25), { events: [["Notion.exe", "learning", 16], ["chrome.exe", "distraction", 4, "x.com"], ["Code.exe", "learning", 5]] }]))!;
    expect(r.title).toBe("2 deep-work stretches (≥ 15 min), longest 25 min in Code.exe");
  });

  it("warns when nothing reached 15 min", () => {
    const choppy: BlockSpec = { events: [["Code.exe", "learning", 10], ["chrome.exe", "distraction", 2, "x.com"], ["Code.exe", "learning", 10]] };
    expect(deepWork(ctx([choppy]))!.tone).toBe("warn");
  });
});

describe("learningBreakdown", () => {
  it("lists where Learning time went", () => {
    const r = learningBreakdown(ctx([{ events: [["Code.exe", "learning", 15], ["chrome.exe", "learning", 8, "leetcode.com"]] }]))!;
    expect(r.evidence).toBe("Code.exe 15 min · leetcode.com 8 min");
  });
});

describe("breakDiscipline", () => {
  it("flags breaks that run over and names what you did", () => {
    const r = breakDiscipline(ctx([cleanBlock(), cleanBlock(), cleanBlock()], { waitingMin: 6, breakEvents: [["chrome.exe", "distraction", 5, "youtube.com"]] }))!;
    expect(r.title).toBe("Breaks ran 6 min over on average, mostly youtube.com");
  });

  it("praises punctual returns; null without breaks", () => {
    expect(breakDiscipline(ctx([cleanBlock(), cleanBlock()]))!.tone).toBe("good");
    expect(breakDiscipline(ctx([cleanBlock()]))).toBeNull();
  });
});

describe("idleTime", () => {
  it("reports idle time and the worst block", () => {
    const r = idleTime(ctx([cleanBlock(), { events: [["Code.exe", "learning", 15], ["(idle)", "idle", 10]] }]))!;
    expect(r.title).toBe("10 min idle during focus, mostly in block 2");
  });

  it("ignores a little idle", () => {
    expect(idleTime(ctx([{ events: [["Code.exe", "learning", 24], ["(idle)", "idle", 1]] }]))).toBeNull();
  });
});

describe("fatigue and weakestBlock", () => {
  const weak: BlockSpec = { events: [["Code.exe", "learning", 10], ["chrome.exe", "distraction", 15, "youtube.com"]] };

  it("detects a drop after three blocks", () => {
    const r = fatigue(ctx([cleanBlock(), cleanBlock(), cleanBlock(), weak, weak]))!;
    expect(r.title).toMatch(/^Blocks 1–3 averaged 100, later blocks \d+$/);
  });

  it("names the weakest block and its culprit", () => {
    const r = weakestBlock(ctx([cleanBlock(), weak, cleanBlock()]))!;
    expect(r.title).toMatch(/^Block 2 was your weakest \(\d+\): 15 min on youtube\.com$/);
  });

  it("stays quiet when blocks are similar", () => {
    expect(weakestBlock(ctx([cleanBlock(), cleanBlock()]))).toBeNull();
    expect(fatigue(ctx([cleanBlock(), cleanBlock(), cleanBlock()]))).toBeNull();
  });
});

describe("weakestComponent", () => {
  it("says which part of the score cost the most", () => {
    const r = weakestComponent(ctx([{ events: [["Code.exe", "learning", 10], ["notes.exe", "neutral", 15]] }]))!;
    expect(r.title).toBe("Learning share cost you 30 points");
  });

  it("is null for a perfect session", () => {
    expect(weakestComponent(ctx([cleanBlock()]))).toBeNull();
  });
});

describe("versusUsual", () => {
  it("ranks the session against earlier ones", () => {
    const meh = () => makeSession({ start: T0 - 86_400_000, blocks: [{ events: [["Code.exe", "learning", 10], ["notes.exe", "neutral", 15]] }] });
    const r = versusUsual(ctx([cleanBlock()], {}, [meh(), meh(), meh(), meh(), meh()]))!;
    expect(r.title).toBe("Better than 100 % of your last 5 sessions");
    expect(versusUsual(ctx([cleanBlock()], {}, [meh()]))).toBeNull();
  });
});
