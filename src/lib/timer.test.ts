import { describe, expect, it } from "vitest";
import { displaySeconds, formatClock, type TimerState } from "./timer";

const base: NonNullable<TimerState> = {
  session_id: 1,
  focus_min: 25,
  break_min: 5,
  task_label: null,
  kind: "focus",
  phase_id: 1,
  phase_started_at: 0,
  ends_at: 25 * 60_000,
  paused: false,
  remaining_ms: 25 * 60_000,
  focus_blocks_done: 0,
  last_focus_phase: null,
  room: null,
};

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
