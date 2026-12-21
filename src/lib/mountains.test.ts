import { describe, expect, it } from "vitest";
import { altitudeClimbed, climbStats, focusSince, hoursMinutes, mountainById, MOUNTAINS } from "./mountains";
import type { PhaseRow } from "./session";

const phase = (kind: PhaseRow["kind"], started_at: number, minutes: number): PhaseRow =>
  ({ id: started_at, session_id: 1, kind, started_at, ended_at: started_at + minutes * 60_000, paused_ms: 0, completed: true }) as PhaseRow;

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

  it("counts only focus phases since the climb started", () => {
    const phases = [phase("focus", 1_000, 25), phase("break", 5_000_000, 5), phase("focus", 6_000_000, 50), phase("focus", 500, 10)];
    expect(focusSince(phases, 1_000)).toBe(75 * 60_000);
  });

  it("formats remaining time", () => {
    expect(hoursMinutes(45 * 60_000)).toBe("45 min");
    expect(hoursMinutes(125 * 60_000 + 59_000)).toBe("2 h 05 min");
  });
  it("adds up the altitude of summits, saved climbs and the current one", () => {
    const fuji = mountainById("fuji"), k2 = mountainById("k2"), table = mountainById("table");
    const climb = {
      mountain: "k2",
      since: 0,
      summits: [{ mountain: "fuji", at: 1 }],
      // Half of Table Mountain saved; K2's own saved time is part of currentMs, not counted twice.
      progress: { table: (table.hours * 3_600_000) / 2, k2: 999 },
    };
    const k2Half = (k2.hours * 3_600_000) / 2;
    const expected = fuji.height - fuji.start + Math.round((table.height - table.start) / 2) + Math.round((k2.height - k2.start) / 2);
    expect(altitudeClimbed(climb, k2Half)).toBeCloseTo(expected, -1);
    expect(altitudeClimbed({ mountain: "k2", since: 0, summits: [] }, 0)).toBe(0);
  });
});
