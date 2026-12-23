import { describe, expect, it } from "vitest";
import { addDays, bundles, dailySeries, dayKey, dayRange, summarize, type SessionBundle } from "./aggregate";
import type { BlockRow, Category, EventRow, PhaseRow, SessionRow } from "./session";

const MIN = 60_000;
const at = (y: number, m: number, d: number, h: number, min = 0) => new Date(y, m - 1, d, h, min).getTime();

let id = 1;
function bundle(start: number, focusMin: number, events: [string, Category, string | null, number][] = [], blocks: BlockRow["outcome"][] = []): SessionBundle {
  const sid = id++;
  const session: SessionRow = { id: sid, started_at: start, ended_at: start + focusMin * MIN, focus_min: 25, break_min: 5, task_label: null, origin: null, remote_score: null, shared_id: null, used_ms: 0 };
  const p: PhaseRow = { id: id++, session_id: sid, kind: "focus", started_at: start, ended_at: start + focusMin * MIN, paused_ms: 0, completed: true };
  let t = start;
  const evs: EventRow[] = events.map(([app, category, domain, min]) => {
    const e = { id: id++, session_id: sid, phase_id: p.id, started_at: t, ended_at: t + min * MIN, app, title: null, domain, category };
    t += min * MIN;
    return e;
  });
  const bl: BlockRow[] = blocks.map((outcome) => ({ session_id: sid, phase_id: p.id, at: start, kind: "app", target: "steam.exe", outcome }));
  return { session, phases: [p], events: evs, blocks: bl };
}

describe("study days", () => {
  it("start at 04:00: 03:59 still belongs to the day before", () => {
    expect(dayKey(at(2026, 11, 28, 3, 59))).toBe("2026-11-27");
    expect(dayKey(at(2026, 11, 28, 4, 0))).toBe("2026-11-28");
    expect(dayKey(at(2026, 11, 28, 23, 59))).toBe("2026-11-28");
  });

  it("the boundary hour is configurable", () => {
    expect(dayKey(at(2026, 11, 28, 1, 0), 0)).toBe("2026-11-28");
  });

  it("dayRange covers exactly one study day", () => {
    const [from, to] = dayRange("2026-11-28");
    expect(from).toBe(at(2026, 11, 28, 4));
    expect(to).toBe(at(2026, 11, 29, 4));
  });

  it("addDays crosses month ends", () => {
    expect(addDays("2026-11-30", 1)).toBe("2026-12-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });
});

describe("bundles", () => {
  it("groups rows by session", () => {
    const a = bundle(at(2026, 11, 28, 9), 25, [["Code.exe", "learning", null, 25]]);
    const b = bundle(at(2026, 11, 28, 14), 25);
    const range = {
      sessions: [a.session, b.session],
      phases: [...a.phases, ...b.phases],
      events: [...a.events, ...b.events],
      blocks: [...a.blocks, ...b.blocks],
      tasks: [],
    };
    const out = bundles(range);
    expect(out.map((x) => x.events.length)).toEqual([1, 0]);
  });
});

describe("summarize", () => {
  it("splits apps and sites, sorts by time, and ranks offenders", () => {
    const s = summarize([
      bundle(
        at(2026, 11, 28, 9),
        30,
        [
          ["Code.exe", "learning", null, 12],
          ["chrome.exe", "learning", "moodle.ethz.ch", 8],
          ["chrome.exe", "distraction", "youtube.com", 2],
          ["(idle)", "idle", null, 3],
          ["Code.exe", "learning", null, 5],
        ],
        ["returned", "overrode", "returned"],
      ),
    ]);
    expect(s.topApps).toEqual([{ target: "Code.exe", kind: "app", category: "learning", ms: 17 * MIN }]);
    expect(s.topSites.map((t) => t.target)).toEqual(["moodle.ethz.ch", "youtube.com"]);
    expect(s.categoryMs).toEqual({ learning: 25 * MIN, neutral: 0, distraction: 2 * MIN, idle: 3 * MIN });
    expect(s.worstOffenders).toEqual([{ target: "steam.exe", kind: "app", count: 3, overrode: 1 }]);
    expect(s.returned).toBe(2);
  });

  it("weights the day score by focus time", () => {
    const good = bundle(at(2026, 11, 28, 9), 30, [["Code.exe", "learning", null, 30]]); // 100
    const meh = bundle(at(2026, 11, 28, 14), 10, [["notes.exe", "neutral", null, 10]]); // L 0, D 100, W 100, B 100 → 50
    expect(summarize([good, meh]).score).toBe(Math.round((100 * 30 + 50 * 10) / 40)); // 88
  });
});

describe("dailySeries", () => {
  it("has one point per day, with empty days as zero / no score", () => {
    const list = [
      bundle(at(2026, 11, 26, 10), 25, [["Code.exe", "learning", null, 25]]),
      bundle(at(2026, 11, 28, 2), 25, [["Code.exe", "learning", null, 25]]), // 02:00 → belongs to the 27th
    ];
    const series = dailySeries(list, "2026-11-26", 3);
    expect(series.map((p) => [p.day, p.focusMin, p.score, p.sessions])).toEqual([
      ["2026-11-26", 25, 100, 1],
      ["2026-11-27", 25, 100, 1],
      ["2026-11-28", 0, null, 0],
    ]);
  });
});
