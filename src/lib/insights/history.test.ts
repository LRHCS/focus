import { describe, expect, it } from "vitest";
import type { SessionBundle } from "../aggregate";
import { DEFAULT_SCORE_CONFIG } from "../score";
import { cleanBlock, makeSession, type BlockSpec } from "./fixtures";
import {
  bestFocusLength,
  bestTimeOfDay,
  bestWeekday,
  idealSessionLength,
  overrideTrend,
  periodSummary,
  recurringDistractions,
  streaksAndBests,
  taskComparison,
} from "./history";
import { historyInsights } from "./index";
import { sampleHistory } from "./sample";
import type { HistoryContext } from "./types";

const DAY = 86_400_000;
const NOW = new Date(2026, 10, 28, 20).getTime(); // Sat 28 Nov 2026, 20:00
const at = (daysAgo: number, hour: number) => {
  const d = new Date(NOW - daysAgo * DAY);
  d.setHours(hour, 0, 0, 0);
  return d.getTime();
};

/** Learning-heavy block (score 100) or a weak one (score ~40). */
const good = cleanBlock();
const weak: BlockSpec = { events: [["Code.exe", "learning", 5], ["notes.exe", "neutral", 20]] };

const ctx = (sessions: SessionBundle[], previous: SessionBundle[] = []): HistoryContext => ({
  sessions,
  previous,
  cfg: DEFAULT_SCORE_CONFIG,
  now: NOW,
  dayStartHour: 4,
});

const s = (daysAgo: number, hour: number, blocks: BlockSpec[], extra: Partial<Parameters<typeof makeSession>[0]> = {}) =>
  makeSession({ start: at(daysAgo, hour), blocks, ...extra });

describe("history insights need enough sessions", () => {
  it("return nothing with fewer than 5 scored sessions", () => {
    const few = [s(1, 9, [good]), s(2, 9, [good]), s(3, 20, [weak]), s(4, 20, [weak])];
    expect(historyInsights(ctx(few))).toEqual([]);
  });
});

describe("bestTimeOfDay", () => {
  it("compares mornings with evenings", () => {
    const list = [s(1, 9, [good]), s(2, 9, [good]), s(3, 10, [good]), s(1, 20, [weak]), s(2, 20, [weak])];
    const r = bestTimeOfDay(ctx(list))!;
    expect(r.title).toMatch(/^Morning sessions score 100, evening ones \d+$/);
  });

  it("needs a real difference", () => {
    const list = [s(1, 9, [good]), s(2, 9, [good]), s(3, 10, [good]), s(1, 20, [good]), s(2, 20, [good])];
    expect(bestTimeOfDay(ctx(list))).toBeNull();
  });
});

describe("bestFocusLength", () => {
  it("compares rhythms", () => {
    const list = [
      s(1, 9, [good], { focusMin: 50, breakMin: 10 }),
      s(2, 9, [good], { focusMin: 50, breakMin: 10 }),
      s(3, 9, [good], { focusMin: 50, breakMin: 10 }),
      s(4, 9, [weak], { focusMin: 25, breakMin: 5 }),
      s(5, 9, [weak], { focusMin: 25, breakMin: 5 }),
    ];
    expect(bestFocusLength(ctx(list))!.title).toMatch(/^50\/10 sessions score \d+ points higher than 25\/5$/);
  });
});

describe("bestWeekday", () => {
  it("needs three weekdays with two sessions each", () => {
    const list = [s(0, 9, [good]), s(7, 9, [good]), s(1, 9, [weak]), s(8, 9, [weak]), s(2, 9, [good]), s(9, 9, [good])];
    const r = bestWeekday(ctx(list))!;
    expect(r.title).toContain("Fri your weakest");
  });
});

describe("idealSessionLength", () => {
  it("finds where block scores drop across sessions", () => {
    const long = () => [good, good, weak, weak];
    const list = [0, 1, 2, 3, 4].map((d) => s(d, 9, long()));
    expect(idealSessionLength(ctx(list))!.title).toMatch(/^Your score drops after 2 focus blocks/);
  });
});

describe("recurringDistractions", () => {
  it("names the biggest time sink with a trend", () => {
    const yt: BlockSpec = { events: [["Code.exe", "learning", 20], ["chrome.exe", "distraction", 5, "youtube.com"]] };
    const list = [0, 1, 2, 3, 4].map((d) => s(d, 9, [yt]));
    const before = [s(8, 9, [{ events: [["Code.exe", "learning", 24], ["chrome.exe", "distraction", 1, "youtube.com"]] }])];
    const r = recurringDistractions(ctx(list, before))!;
    expect(r.title).toBe("youtube.com is your biggest time sink: 25 min during focus");
    expect(r.evidence).toContain("youtube.com 25 min ↑");
  });
});

describe("taskComparison", () => {
  it("compares task labels", () => {
    const list = [
      s(0, 9, [good], { label: "LeetCode" }),
      s(1, 9, [good], { label: "LeetCode" }),
      s(2, 9, [weak], { label: "Analysis II" }),
      s(3, 9, [weak], { label: "Analysis II" }),
      s(4, 9, [good]),
    ];
    expect(taskComparison(ctx(list))!.title).toMatch(/^"LeetCode" sessions score 100, "Analysis II" \d+$/);
  });
});

describe("overrideTrend", () => {
  it("reports fewer overrides than before", () => {
    const calm = [0, 1, 2, 3, 4].map((d) => s(d, 9, [good]));
    const before = [s(8, 9, [{ events: [["Code.exe", "learning", 25]], blocks: ["overrode", "overrode"] }])];
    const r = overrideTrend(ctx(calm, before))!;
    expect(r.tone).toBe("good");
    expect(r.title).toBe("Fewer overrides: 0.0 per focus hour (was 4.8)");
  });
});

describe("periodSummary", () => {
  it("compares with the period before", () => {
    const list = [0, 1, 2, 3, 4].map((d) => s(d, 9, [good]));
    const r = periodSummary(ctx(list, [s(8, 9, [weak])]))!;
    expect(r.title).toMatch(/^125 min focus \(\+100\), score 100 \(\+\d+\)$/);
  });
});

describe("streaksAndBests", () => {
  it("counts consecutive study days up to today", () => {
    const list = [0, 1, 2, 4, 5].map((d) => s(d, 9, [good]));
    expect(streaksAndBests(ctx(list))!.title).toBe("3-day streak");
  });
});

describe("sample history (dev preview)", () => {
  it("is deterministic and surfaces the patterns built into it", () => {
    const all = sampleHistory(NOW, 30);
    expect(sampleHistory(NOW, 30).length).toBe(all.length);
    const ids = historyInsights(ctx(all)).map((i) => i.id);
    expect(ids).toEqual(expect.arrayContaining(["time-of-day", "recurring"]));
  });
});

describe("ranking", () => {
  it("sorts by weight, strongest first", () => {
    const list = [s(0, 9, [good]), s(1, 9, [good]), s(2, 10, [good]), s(1, 20, [weak]), s(2, 20, [weak])];
    const all = historyInsights(ctx(list));
    expect(all.length).toBeGreaterThan(1);
    expect(all.map((i) => i.weight)).toEqual([...all.map((i) => i.weight)].sort((a, b) => b - a));
  });
});
