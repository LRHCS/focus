import { describe, expect, it } from "vitest";
import { decide, isOver, phaseNow, type Live } from "./live";

const MIN = 60_000;
const NOW = 1_700_000_000_000;
/** A 25/5 session whose first focus started `ago` minutes ago. */
const live = (session: string, ago: number, more: Partial<Live> = {}): Live => ({
  session, started_at: NOW - ago * MIN, ended_at: null, focus_min: 25, break_min: 5, label: null, paused_since: null,
  phases: [{ kind: "focus", started_at: NOW - ago * MIN, ended_at: null, paused_ms: 0, completed: false }], ...more,
});
const ended = (session: string, ago: number, endedAgo: number) => live(session, ago, { ended_at: NOW - endedAgo * MIN });

describe("phaseNow", () => {
  it("moves on by itself, since only clicks are written down", () => {
    expect(phaseNow(live("a", 10), NOW)).toEqual({ kind: "focus", startedAt: NOW - 10 * MIN, endsAt: NOW + 15 * MIN, paused: false });
    expect(phaseNow(live("a", 27), NOW)).toEqual({ kind: "break", startedAt: NOW - 2 * MIN, endsAt: NOW + 3 * MIN, paused: false });
    expect(phaseNow(live("a", 40), NOW)).toEqual({ kind: "waiting", startedAt: NOW - 10 * MIN, endsAt: null, paused: false });
    expect(phaseNow(ended("a", 40, 1), NOW)).toBeNull();
  });
  it("makes the rest longer after enough focus", () => {
    const s = live("a", 27, { long_rest: { min: 20, after: 50 } });
    expect(phaseNow(s, NOW), "stage 1").toMatchObject({ kind: "break", endsAt: NOW + 3 * MIN });
    s.phases.unshift({ kind: "focus", started_at: NOW - 60 * MIN, ended_at: NOW - 35 * MIN, paused_ms: 0, completed: true });
    expect(phaseNow(s, NOW), "stage 2").toMatchObject({ kind: "break", endsAt: NOW + 18 * MIN });
  });
  it("stands still while paused; earlier pauses push the end back", () => {
    expect(phaseNow(live("a", 90, { paused_since: NOW - 80 * MIN }), NOW)).toMatchObject({ kind: "focus", endsAt: null, paused: true });
    const s = live("a", 27);
    s.phases[0].paused_ms = 5 * MIN;
    expect(phaseNow(s, NOW)).toMatchObject({ kind: "focus", endsAt: NOW + 3 * MIN });
  });
});

it("isOver: ended, or left standing for an hour (that PC crashed or shut down)", () => {
  expect(isOver(live("a", 10), NOW)).toBe(false);
  expect(isOver(ended("a", 10, 1), NOW)).toBe(true);
  expect(isOver(live("a", 30 + 59), NOW)).toBe(false);
  expect(isOver(live("a", 30 + 61), NOW)).toBe(true);
  expect(isOver(live("a", 70, { paused_since: NOW - 61 * MIN }), NOW)).toBe(true);
});

describe("decide", () => {
  const go = (mine: Live | null, row: Live | null, o: Partial<{ known: number; clicked: boolean; others: boolean; join: boolean }> = {}) =>
    decide({ mine, row: row && { version: 5, data: row }, known: o.known ?? null, clicked: o.clicked ?? false, others: o.others ?? true, join: o.join ?? true, now: NOW });

  it("joins a running session if the setting is on", () => {
    expect(go(null, live("a", 3))).toBe("follow");
    expect(go(null, live("a", 3), { join: false })).toBe("nothing");
    expect(go(null, ended("a", 3, 1))).toBe("nothing");
    expect(go(null, live("a", 200))).toBe("nothing");
    expect(go(ended("old", 90, 60), live("a", 3))).toBe("follow");
    expect(go(null, null)).toBe("nothing");
  });

  it("shares a session started here", () => {
    expect(go(live("a", 0), null, { clicked: true })).toBe("publish");
    expect(go(live("a", 0), ended("old", 90, 60), { clicked: true })).toBe("publish");
  });

  it("sends clicks, and follows the other PC's", () => {
    expect(go(live("a", 9), live("a", 9), { known: 5, clicked: true })).toBe("publish");
    expect(go(live("a", 9), live("a", 9), { known: 5 })).toBe("nothing");
    expect(go(live("a", 9), live("a", 9), { known: 4 })).toBe("follow");
    expect(go(live("a", 9), live("a", 9), { known: 4, clicked: true }), "the other PC was faster").toBe("follow");
    expect(go(live("a", 9), live("a", 9), { known: 4, join: false }), "started here, so it's shared anyway").toBe("follow");
  });

  it("End wins over a click at the same moment, but not over a PC that went on without this one", () => {
    expect(go(live("a", 9), ended("a", 9, 0), { known: 4 })).toBe("follow");
    expect(go(ended("a", 9, 0), live("a", 9), { known: 4, clicked: true })).toBe("publish");
    expect(go(ended("a", 90, 30), live("a", 90), { known: 4, clicked: true }), "was offline, the other PC clicked on").toBe("nothing");
    expect(go(ended("a", 40, 10), live("a", 40), { known: 5, clicked: true }), "was offline, nothing happened there").toBe("publish");
  });

  it("after a crash or Quit here (ended without a click): back in if another PC is still in it, else end it", () => {
    expect(go(ended("a", 9, 1), live("a", 9))).toBe("follow");
    expect(go(ended("a", 9, 1), live("a", 9), { join: false })).toBe("nothing");
    expect(go(ended("a", 9, 1), live("a", 9), { others: false })).toBe("publish");
    expect(go(live("b", 1), live("a", 9), { others: false }), "a new session here replaces the one that crashed").toBe("publish");
    expect(go(null, live("a", 9), { others: false }), "only this PC was in it").toBe("nothing");
  });

  it("two sessions: the one that started first wins, the same way on both PCs", () => {
    expect(go(live("b", 1), live("a", 2))).toBe("follow");
    expect(go(live("a", 2), live("b", 1))).toBe("publish");
    expect(go(live("b", 1), live("a", 1))).toBe("follow");
    expect(go(live("a", 1), live("b", 1))).toBe("publish");
    expect(go(live("b", 1), live("a", 2), { join: false }), "keeps its own session to itself").toBe("nothing");
    expect(go(live("a", 2), live("b", 1), { join: false })).toBe("nothing");
  });
});
