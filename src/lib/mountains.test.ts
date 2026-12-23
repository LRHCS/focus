import { describe, expect, it } from "vitest";
import { climbStats, hoursMinutes, mountainById, MOUNTAINS } from "./mountains";

describe("mountains", () => {
  it("are listed from the shortest climb to the longest, with sane data", () => {
    const hours = MOUNTAINS.map((m) => m.hours);
    expect(hours).toEqual([...hours].sort((a, b) => a - b));
    for (const m of MOUNTAINS) expect(m.start).toBeLessThan(m.height);
    expect(new Set(MOUNTAINS.map((m) => m.id)).size).toBe(MOUNTAINS.length);
    expect(mountainById("nope").id).toBe("table");
  });

  it("climbs in proportion to focus time and stops at the summit", () => {
    const m = mountainById("matterhorn"); // 2583 → 4478 m in 7 h
    expect(climbStats(m, 0)).toMatchObject({ fraction: 0, altitude: 2583, done: false });
    const half = climbStats(m, 3.5 * 3_600_000);
    expect(half.fraction).toBeCloseTo(0.5);
    expect(half.altitude).toBe(Math.round(2583 + (4478 - 2583) / 2));
    expect(half.remainingMs).toBe(3.5 * 3_600_000);
    expect(climbStats(m, 9 * 3_600_000)).toMatchObject({ fraction: 1, altitude: 4478, remainingMs: 0, done: true });
  });

  it("formats remaining time", () => {
    expect(hoursMinutes(45 * 60_000)).toBe("45 min");
    expect(hoursMinutes(125 * 60_000 + 59_000)).toBe("2 h 05 min");
  });
});
