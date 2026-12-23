import { describe, expect, it } from "vitest";
import { altitudeClimbed, joinClimbs, replay, type ClimbEvent, type FocusSpan } from "./climb";
import { MOUNTAINS, mountainById } from "./mountains";

const H = 3_600_000;
const ev = (kind: ClimbEvent["kind"], at: number, rest: Partial<ClimbEvent> = {}): ClimbEvent => ({ uid: `${kind}${at}`, at, kind, mountain: null, ms: null, ref: null, ...rest });
const start = (at: number, mountain: string) => ev("start", at, { mountain });
/** `hours` of focus without pauses, from `from` (hours). */
const focus = (from: number, hours: number): FocusSpan => ({ from: from * H, to: (from + hours) * H, ms: hours * H });
/** What a fall costs on this mountain, in focus time. */
const cost = (id: string) => {
  const m = mountainById(id);
  return (m.fall / (m.height - m.start)) * m.hours * H;
};

describe("replay", () => {
  it("is null before the first mountain is chosen", () => {
    expect(replay([], [focus(0, 1)])).toBeNull();
  });

  it("counts focus after the mountain was chosen, also from the middle of a phase", () => {
    const c = replay([start(1 * H, "fuji")], [focus(0, 0.5), focus(0.5, 1), focus(3, 1)])!;
    expect(c.mountain).toBe("fuji");
    expect(c.ms).toBeCloseTo(1.5 * H);
  });

  it("leaves pauses out", () => {
    expect(replay([start(0, "fuji")], [{ from: 0, to: 2 * H, ms: 1 * H }])!.ms).toBeCloseTo(1 * H);
  });

  it("a fall costs the mountain's metres", () => {
    const c = replay([start(0, "matterhorn"), ev("fall", 2 * H)], [focus(0, 3)])!;
    expect(c.ms).toBeCloseTo(3 * H - cost("matterhorn"));
    expect(c.lastFall).toEqual({ at: 2 * H, metres: 120 });
  });

  it("never falls below the start, and what's climbed afterwards counts in full", () => {
    const c = replay([start(0, "table"), ev("fall", 0.1 * H), ev("fall", 0.1 * H + 1)], [focus(0, 0.5)])!;
    expect(c.ms).toBeCloseTo(0.4 * H, -2);
    expect(c.lastFall!.metres).toBe(0);
  });

  it("an undone fall didn't happen", () => {
    const c = replay([start(0, "fuji"), ev("fall", 1 * H), ev("undo", 1 * H + 5, { ref: `fall${H}` })], [focus(0, 2)])!;
    expect(c.ms).toBeCloseTo(2 * H);
    expect(c.lastFall).toBeNull();
  });

  it("a reached summit can't be lost, and choosing the next mountain records it", () => {
    const events = [start(0, "table"), ev("fall", 2.5 * H)];
    const top = replay(events, [focus(0, 3)])!;
    expect(top).toMatchObject({ done: true, ms: 2 * H, summits: [] });
    const next = replay([...events, start(3 * H, "fuji")], [focus(0, 3), focus(4, 1)])!;
    expect(next).toMatchObject({ mountain: "fuji", done: false, summits: [{ mountain: "table", at: 3 * H }] });
    expect(next.ms).toBeCloseTo(1 * H);
    expect(next.progress.table).toBe(0);
  });

  it("keeps the progress of a mountain you switch away from", () => {
    const c = replay([start(0, "fuji"), start(1 * H, "k2"), start(3 * H, "fuji")], [focus(0, 4)])!;
    expect(c.ms).toBeCloseTo(2 * H);
    expect(c.progress.k2).toBeCloseTo(2 * H);
  });

  it("carries over the climb from before the event list, whatever the order", () => {
    const events = [start(5, "k2"), ev("old_progress", 5, { mountain: "k2", ms: 2 * H }), ev("old_progress", 5, { uid: "x", mountain: "fuji", ms: H }), ev("old_summit", 1, { mountain: "table" })];
    expect(replay(events, [])).toMatchObject({ mountain: "k2", ms: 2 * H, progress: { fuji: H }, summits: [{ mountain: "table", at: 1 }] });
  });

  it("carried-over progress never lowers a climb, also the current one", () => {
    const events = [start(0, "fuji"), ev("old_progress", 2 * H, { mountain: "fuji", ms: 1 * H }), ev("old_progress", 2 * H, { uid: "b", mountain: "k2", ms: 5 * H })];
    expect(replay(events, [focus(0, 2)])).toMatchObject({ ms: 2 * H, progress: { k2: 5 * H } });
    expect(replay([...events, ev("old_progress", 2 * H, { uid: "c", mountain: "fuji", ms: 4 * H })], [focus(0, 3)])!.ms).toBeCloseTo(5 * H);
  });

  it("focusing on two PCs at once counts once", () => {
    expect(replay([start(0, "k2")], [focus(0, 2), focus(1, 2), focus(1.5, 0.5)])!.ms).toBeCloseTo(3 * H);
  });

  it("falls cost between 15 and 35 minutes of focus", () => {
    for (const m of MOUNTAINS) {
      expect(cost(m.id) / 60_000, m.id).toBeGreaterThan(15);
      expect(cost(m.id) / 60_000, m.id).toBeLessThan(35);
    }
  });
});

it("adds up the altitude of summits, saved climbs and the current one", () => {
  const gain = (id: string) => mountainById(id).height - mountainById(id).start;
  const c = replay([ev("old_summit", 0, { mountain: "fuji" }), start(0, "table"), start(1 * H, "k2")], [focus(0, 1)])!;
  expect(altitudeClimbed(c)).toBeCloseTo(gain("fuji") + gain("table") / 2, -1);
  // On the summit, before the next mountain is chosen: it counts already.
  expect(altitudeClimbed(replay([start(0, "table")], [focus(0, 2)])!)).toBe(gain("table"));
});

describe("joinClimbs (first sync of a PC, while another one's climb is in the cloud)", () => {
  const NOW = 100 * H;
  /** The cloud's climb after this PC (`mine`) joined. */
  const joined = (mine: ClimbEvent[], cloud: ClimbEvent[], spans: FocusSpan[]) => replay([...cloud, ...joinClimbs(mine, cloud, spans, NOW)], spans)!;
  const summit = (at: number, mountain: string) => ev("old_summit", at, { mountain });
  const saved = (at: number, mountain: string, hours: number) => ev("old_progress", at, { mountain, ms: hours * H });

  it("keeps the higher progress per mountain", () => {
    const mine = [saved(1, "fuji", 3), saved(1, "olympus", 1), start(1, "k2")];
    const cloud = [saved(2, "fuji", 1), saved(2, "olympus", 4), start(2, "k2")];
    const c = joined(mine, cloud, [focus(1, 2)]);
    expect(c).toMatchObject({ mountain: "k2", progress: { fuji: 3 * H, olympus: 4 * H } });
    expect(c.ms).toBeCloseTo(2 * H);
  });

  it("goes on with the mountain chosen last, and keeps both climbs", () => {
    const older = [start(1 * H, "fuji")], newer = [start(3 * H, "k2")];
    const spans = [focus(1, 5)];
    for (const [mine, cloud] of [[older, newer], [newer, older]]) {
      const c = joined(mine, cloud, spans);
      expect(c.mountain).toBe("k2");
      expect(c.ms).toBeCloseTo(3 * H);
      expect(c.progress.fuji).toBeCloseTo(5 * H);
    }
  });

  it("counts the same summit once and keeps the extra ones", () => {
    const mine = [summit(5, "table"), summit(6, "table"), summit(7, "olympus"), start(8, "k2")];
    const cloud = [summit(4, "table"), summit(4, "fuji"), start(9, "k2")];
    expect(joined(mine, cloud, []).summits.map((s) => s.mountain).sort()).toEqual(["fuji", "olympus", "table", "table"]);
  });

  it("standing on a summit here counts as that summit, once", () => {
    const spans = [focus(1, 2)]; // Table Mountain takes 2 h
    const here = [start(1 * H, "table")];
    expect(joined(here, [start(0, "k2")], spans)).toMatchObject({ mountain: "k2", summits: [{ mountain: "table" }] });
    expect(joined(here, [start(0, "table")], spans)).toMatchObject({ mountain: "table", done: true, summits: [] });
  });

  it("adds nothing if the cloud has it all", () => {
    const cloud = [summit(1, "fuji"), start(2, "k2")];
    expect(joinClimbs([start(1, "k2")], cloud, [focus(1, 1)], NOW)).toEqual([]);
  });
});
