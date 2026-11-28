import { describe, expect, it } from "vitest";
import { activeMs, formatDuration, summarize, timeByApp, type EventRow, type PhaseRow } from "./session";

const MIN = 60_000;
let nextId = 1;
const phase = (p: Partial<PhaseRow> & Pick<PhaseRow, "kind" | "started_at" | "ended_at">): PhaseRow => ({
  id: nextId++,
  session_id: 1,
  paused_ms: 0,
  completed: true,
  self_rating: null,
  ...p,
});

describe("activeMs", () => {
  it("subtracts pauses", () => {
    expect(activeMs(phase({ kind: "focus", started_at: 0, ended_at: 30 * MIN, paused_ms: 5 * MIN }))).toBe(25 * MIN);
  });
  it("counts an open phase as 0", () => {
    expect(activeMs(phase({ kind: "focus", started_at: 0, ended_at: null }))).toBe(0);
  });
});

describe("summarize", () => {
  it("adds up a session with an early-ended last block", () => {
    const s = summarize([
      phase({ kind: "focus", started_at: 0, ended_at: 25 * MIN, self_rating: 4 }),
      phase({ kind: "break", started_at: 25 * MIN, ended_at: 30 * MIN }),
      phase({ kind: "waiting", started_at: 30 * MIN, ended_at: 33 * MIN }),
      phase({ kind: "focus", started_at: 33 * MIN, ended_at: 58 * MIN, self_rating: 2 }),
      phase({ kind: "break", started_at: 58 * MIN, ended_at: 60 * MIN, completed: false }), // skipped
      phase({ kind: "focus", started_at: 60 * MIN, ended_at: 70 * MIN, completed: false, paused_ms: 2 * MIN }), // ended early
    ]);
    expect(s.focusMs).toBe((25 + 25 + 8) * MIN); // early-ended block still counts as focus time
    expect(s.breakMs).toBe(7 * MIN);
    expect(s.waitingMs).toBe(3 * MIN);
    expect(s.pausedMs).toBe(2 * MIN);
    expect(s.focusBlocksCompleted).toBe(2);
    expect(s.focusBlocksStarted).toBe(3);
    expect(s.ratings).toEqual([4, 2]);
    expect(s.avgRating).toBe(3);
  });

  it("has no average rating without ratings", () => {
    expect(summarize([]).avgRating).toBeNull();
  });
});

describe("formatDuration", () => {
  it.each([
    [0, "0 min"],
    [90_000, "2 min"],
    [59 * MIN, "59 min"],
    [90 * MIN, "1 h 30 min"],
  ])("%i ms → %s", (ms, expected) => expect(formatDuration(ms)).toBe(expected));
});

describe("timeByApp", () => {
  const ev = (
    app: string,
    start: number,
    end: number,
    domain: string | null = null,
    category: EventRow["category"] = "neutral",
  ): EventRow => ({
    id: nextId++,
    session_id: 1,
    phase_id: 1,
    started_at: start,
    ended_at: end,
    app,
    title: null,
    domain,
    category,
  });

  it("sums per app, longest first, and groups browser time by domain", () => {
    expect(
      timeByApp([
        ev("Code.exe", 0, 10 * MIN, null, "learning"),
        ev("chrome.exe", 10 * MIN, 12 * MIN, "moodle.ethz.ch", "learning"),
        ev("Code.exe", 12 * MIN, 20 * MIN, null, "learning"),
        ev("chrome.exe", 20 * MIN, 21 * MIN, "youtube.com", "distraction"),
      ]),
    ).toEqual([
      { app: "Code.exe", ms: 18 * MIN, category: "learning" },
      { app: "moodle.ethz.ch", ms: 2 * MIN, category: "learning" },
      { app: "youtube.com", ms: 1 * MIN, category: "distraction" },
    ]);
  });
});
