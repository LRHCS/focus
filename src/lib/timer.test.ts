import { describe, expect, it } from "vitest";
import { displaySeconds, formatClock, phaseProgress, restMin, stagesPerLongRest, type TimerState } from "./timer";

const base: NonNullable<TimerState> = {
  session_id: 1,
  focus_min: 25,
  break_min: 5,
  long_rest: { min: 20, after: 100 },
  task_label: null,
  kind: "focus",
  phase_id: 1,
  phase_started_at: 0,
  ends_at: 25 * 60_000,
  paused: false,
  remaining_ms: 25 * 60_000,
  focus_blocks_done: 0,
  last_focus_phase: null,
};

describe("the longer rest", () => {
  // The same cases as in timer.rs, so the clock and the timer agree.
  const rests = (focus_min: number, min: number, after: number) =>
    [1, 2, 3, 4, 5, 6, 7, 8, 9].map((done) => restMin({ focus_min, break_min: 5, long_rest: { min, after } }, done));
  it("comes after enough focus, in whole stages", () => {
    expect(rests(25, 20, 100)).toEqual([5, 5, 5, 20, 5, 5, 5, 20, 5]);
    expect(rests(90, 30, 100)).toEqual([5, 30, 5, 30, 5, 30, 5, 30, 5]);
    expect(rests(120, 30, 100)).toEqual(Array(9).fill(30));
  });
  it("never comes if it's off, or the session is from a PC that doesn't know it", () => {
    expect(rests(25, 20, 0)).toEqual(Array(9).fill(5));
    expect(stagesPerLongRest({ min: 20, after: 0 }, 25)).toBeNull();
    expect(restMin({ focus_min: 25, break_min: 5 }, 4)).toBe(5);
  });
  it("fills the dial over its own length", () => {
    const rest = { ...base, kind: "break" as const, ends_at: 10 * 60_000 };
    expect(phaseProgress({ ...rest, focus_blocks_done: 4 }, 0)).toBeCloseTo(0.5);
    expect(phaseProgress({ ...rest, focus_blocks_done: 4, ends_at: 20 * 60_000 }, 0)).toBeCloseTo(0);
  });
});

describe("displaySeconds", () => {
  it("shows the full duration at the start and counts down", () => {
    expect(displaySeconds(base, 0)).toBe(1500);
    expect(displaySeconds(base, 1)).toBe(1500); // 1499.999 s rounds up, so it never shows 24:59 at start
    expect(displaySeconds(base, 60_000)).toBe(1440);
  });

  it("never goes negative", () => {
    expect(displaySeconds(base, 30 * 60_000)).toBe(0);
  });

  it("uses the frozen remaining time while paused", () => {
    const paused = { ...base, paused: true, ends_at: null, remaining_ms: 600_000 };
    expect(displaySeconds(paused, 99_999_999)).toBe(600);
  });

  it("counts up while waiting after a break", () => {
    const waiting = { ...base, kind: "waiting" as const, ends_at: null, remaining_ms: null, phase_started_at: 1000 };
    expect(displaySeconds(waiting, 1000 + 75_500)).toBe(75);
  });
});

describe("formatClock", () => {
  it.each([
    [0, "0:00"],
    [75, "1:15"],
    [1500, "25:00"],
    [3725, "1:02:05"],
  ])("%i s → %s", (s, expected) => expect(formatClock(s)).toBe(expected));
});
