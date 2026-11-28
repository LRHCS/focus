import { describe, expect, it } from "vitest";
import { buildQuery, detectConfig, doneUpdate, dueLabel, dueSoon, move, parseTask, resolveDone, type NotionConfig, type PropSchema } from "./notion";

const cfg = (done: NotionConfig["done"]): NotionConfig => ({ dataSourceId: "ds", dataSourceName: "Tasks", titleProp: "Name", dueProp: "Due", done });

describe("detectConfig", () => {
  it("prefers a status's Complete group over a checkbox", () => {
    const props: Record<string, PropSchema> = {
      Name: { name: "Name", type: "title" },
      Created: { name: "Created", type: "date" },
      Deadline: { name: "Deadline", type: "date" },
      Archived: { name: "Archived", type: "checkbox" },
      Status: {
        name: "Status",
        type: "status",
        status: {
          options: [
            { id: "1", name: "Not started" },
            { id: "2", name: "In progress" },
            { id: "3", name: "Finished ✓" },
          ],
          groups: [
            { name: "To-do", option_ids: ["1"] },
            { name: "In progress", option_ids: ["2"] },
            { name: "Complete", option_ids: ["3"] },
          ],
        },
      },
    };
    expect(detectConfig(props)).toEqual({ titleProp: "Name", dueProp: "Deadline", done: { kind: "status", prop: "Status", group: "Complete" } });
  });

  it("falls back to a checkbox named like done, then a select with a done option", () => {
    expect(
      detectConfig({
        Task: { name: "Task", type: "title" },
        Pinned: { name: "Pinned", type: "checkbox" },
        Erledigt: { name: "Erledigt", type: "checkbox" },
      }).done,
    ).toEqual({ kind: "checkbox", prop: "Erledigt" });
    expect(
      detectConfig({
        Task: { name: "Task", type: "title" },
        Stage: { name: "Stage", type: "select", select: { options: [{ id: "a", name: "Open" }, { id: "b", name: "Done" }] } },
      }).done,
    ).toEqual({ kind: "select", prop: "Stage", value: "Done" });
  });

  it("leaves parts it can't find empty", () => {
    expect(detectConfig({ Name: { name: "Name", type: "title" } })).toEqual({ titleProp: "Name", dueProp: undefined });
  });
});

describe("queries and updates", () => {
  const now = new Date(2026, 10, 28, 15).getTime(); // 28 Nov 2026, local

  it("filters open tasks due within 7 days, overdue included", () => {
    expect(buildQuery(cfg({ kind: "checkbox", prop: "Done" }), now)).toEqual({
      filter: { and: [{ property: "Done", checkbox: { equals: false } }, { property: "Due", date: { on_or_before: "2026-12-05" } }] },
      sorts: [{ property: "Due", direction: "ascending" }],
      page_size: 100,
    });
  });

  it("drops the date filter when showing all open tasks", () => {
    expect(buildQuery(cfg({ kind: "select", prop: "Stage", value: "Done" }), now, true).filter).toEqual({
      property: "Stage",
      select: { does_not_equal: "Done" },
    });
  });

  it("treats every option in the status group as done", () => {
    const schema: Record<string, PropSchema> = {
      Status: {
        name: "Status",
        type: "status",
        status: {
          options: [
            { id: "1", name: "Not Started" },
            { id: "2", name: "Good" },
            { id: "3", name: "Completed" },
          ],
          groups: [
            { name: "To-do", option_ids: ["1"] },
            { name: "Complete", option_ids: ["2", "3"] },
          ],
        },
      },
    };
    const done = resolveDone({ kind: "status", prop: "Status", group: "Complete" }, schema);
    expect(buildQuery(cfg(done), now, true).filter).toEqual({
      and: [
        { property: "Status", status: { does_not_equal: "Good" } },
        { property: "Status", status: { does_not_equal: "Completed" } },
      ],
    });
    // ✓ Done sets the option that reads like "done", not just the first one.
    expect(doneUpdate(done)).toEqual({ properties: { Status: { status: { name: "Completed" } } } });
    // Old setups that saved one option keep working.
    expect(resolveDone({ kind: "status", prop: "Status", value: "Good" }, schema)).toMatchObject({ options: ["Good"] });
  });

  it("sets the right value for each done mapping", () => {
    expect(doneUpdate({ kind: "checkbox", prop: "Done" })).toEqual({ properties: { Done: { checkbox: true } } });
    expect(doneUpdate({ kind: "status", prop: "Status", group: "Complete", options: ["Done"] })).toEqual({ properties: { Status: { status: { name: "Done" } } } });
    expect(doneUpdate({ kind: "select", prop: "Stage", value: "Fertig" })).toEqual({ properties: { Stage: { select: { name: "Fertig" } } } });
  });

  it("reads title, due date and url from a page", () => {
    const page = {
      id: "abc",
      url: "https://www.notion.so/abc",
      properties: {
        Name: { type: "title", title: [{ plain_text: "Analysis II " }, { plain_text: "– sheet 7" }] },
        Due: { type: "date", date: { start: "2026-12-01T10:00:00.000+01:00", end: null } },
      },
    };
    expect(parseTask(page, cfg({ kind: "checkbox", prop: "Done" }))).toEqual({ page_id: "abc", title: "Analysis II – sheet 7", due: "2026-12-01", url: "https://www.notion.so/abc" });
    expect(parseTask({ id: "x", properties: { Due: { date: null } } }, cfg({ kind: "checkbox", prop: "Done" }))).toEqual({ page_id: "x", title: "Untitled", due: null, url: null });
  });

  it("uses the end of a date range as the due date", () => {
    const page = (start: string, end: string | null) => ({ id: "r", properties: { Due: { date: { start, end } } } });
    const c = cfg({ kind: "checkbox", prop: "Done" });
    expect(parseTask(page("2026-11-20", "2026-12-03"), c).due).toBe("2026-12-03");
    expect(parseTask(page("2026-11-20", null), c).due).toBe("2026-11-20");
  });

  it("keeps tasks due within 7 days by their real due date and sorts by it", () => {
    const t = (page_id: string, due: string | null) => ({ page_id, title: page_id, due, url: null });
    // "later" started this week (so Notion returned it) but ends next month.
    const list = [t("later", "2026-12-20"), t("soon", "2026-12-02"), t("late", "2026-11-20"), t("none", null)];
    expect(dueSoon(list, now).map((x) => x.page_id)).toEqual(["late", "soon"]);
    expect(dueSoon(list, now, true).map((x) => x.page_id)).toEqual(["late", "soon", "later", "none"]);
  });

  it("labels due dates relative to today", () => {
    expect(dueLabel("2026-11-25", now)).toBe("Overdue 3 d");
    expect(dueLabel("2026-11-28", now)).toBe("Today");
    expect(dueLabel("2026-11-29", now)).toBe("Tomorrow");
    expect(dueLabel("2026-11-30", now)).toBe("Mon 30");
    expect(dueLabel(null, now)).toBe("");
  });
});

describe("queue", () => {
  it("moves items and ignores moves past the ends", () => {
    expect(move(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    expect(move(["a", "b", "c"], 0, 1)).toEqual(["b", "a", "c"]);
    expect(move(["a", "b"], 0, -1)).toEqual(["a", "b"]);
  });
});
