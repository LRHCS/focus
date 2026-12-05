import { describe, expect, it } from "vitest";
import type { PhaseRow, SessionTaskRow } from "./session";
import { focusMsByTask, isLocal, localTask } from "./tasks";

const MIN = 60_000;
const phase = (id: number, kind: PhaseRow["kind"], from: number, to: number): PhaseRow => ({
  id,
  session_id: 1,
  kind,
  started_at: from * MIN,
  ended_at: to * MIN,
  paused_ms: 0,
  completed: true,
});
const row = (task_id: number, from: number, to: number | null): SessionTaskRow => ({
  id: task_id * 10 + from,
  session_id: 1,
  task_id,
  page_id: `p${task_id}`,
  title: `T${task_id}`,
  started_at: from * MIN,
  ended_at: to === null ? null : to * MIN,
  completed: false,
});

describe("focusMsByTask", () => {
  // focus 0–25, break 25–30, focus 30–55
  const phases = [phase(1, "focus", 0, 25), phase(2, "break", 25, 30), phase(3, "focus", 30, 55)];

  it("counts only focus time, across breaks", () => {
    const m = focusMsByTask([row(1, 0, 40), row(2, 40, 55)], phases);
    expect(m.get(1)).toBe(35 * MIN); // 25 + 10, the break isn't counted
    expect(m.get(2)).toBe(15 * MIN);
  });

  it("adds up a task worked on twice and runs an open one until now", () => {
    const m = focusMsByTask([row(1, 0, 10), row(2, 10, 20), row(1, 20, null)], phases, 50 * MIN);
    expect(m.get(1)).toBe((10 + 5 + 20) * MIN);
    expect(m.get(2)).toBe(10 * MIN);
  });
});

describe("typed tasks", () => {
  it("get a local id, a trimmed title and no Notion fields", () => {
    const t = localTask("  AuD sheet 3 ");
    expect(t.title).toBe("AuD sheet 3");
    expect(isLocal(t)).toBe(true);
    expect(t.page_id.length).toBeLessThanOrEqual(64); // Rust's limit
    expect(localTask("x").page_id).not.toBe(t.page_id);
    expect(isLocal({ page_id: "1f2e3d4c-notion" })).toBe(false);
  });
});
