/**
 * Notion tasks (PLAN.md §9): which properties hold title / due / done, the
 * query for due tasks, reading pages, and marking a page done. Pure functions
 * (tested in notion.test.ts); the HTTP calls go through Rust (`notion_request`),
 * which holds the secret and only allows these few endpoints.
 */
import { invoke } from "@tauri-apps/api/core";

/** How "done" is stored in the database. */
export type DoneMapping =
  | { kind: "checkbox"; prop: string }
  | { kind: "status" | "select"; prop: string; value: string };

/** Saved in the "notion_config" setting. */
export type NotionConfig = {
  dataSourceId: string;
  dataSourceName: string;
  titleProp: string;
  dueProp: string;
  done: DoneMapping;
};

/** A property as Notion describes it in a data source's schema. */
export type PropSchema = {
  name: string;
  type: string;
  status?: { options: { id: string; name: string }[]; groups?: { name: string; option_ids: string[] }[] };
  select?: { options: { id: string; name: string }[] };
};

export type Task = { page_id: string; title: string; due: string | null; url: string | null };

const DUE_NAME = /due|deadline|fällig|frist|date|datum/i;
const DONE_NAME = /done|complete|finished|erledigt|fertig/i;

/** Guess the mapping from a data source's properties. Missing parts stay undefined. */
export function detectConfig(props: Record<string, PropSchema>): Partial<Omit<NotionConfig, "dataSourceId" | "dataSourceName">> {
  const list = Object.entries(props).map(([name, p]) => ({ ...p, name }));
  const prefer = (items: typeof list, re: RegExp) => items.find((p) => re.test(p.name)) ?? items[0];
  const out: Partial<Omit<NotionConfig, "dataSourceId" | "dataSourceName">> = {};

  out.titleProp = list.find((p) => p.type === "title")?.name;
  out.dueProp = prefer(list.filter((p) => p.type === "date"), DUE_NAME)?.name;

  const statuses = list.filter((p) => p.type === "status");
  const checkboxes = list.filter((p) => p.type === "checkbox");
  const selects = list.filter((p) => p.type === "select");
  const status = prefer(statuses, /status|state/i);
  const statusDone = status && doneOption(status);
  if (status && statusDone) {
    out.done = { kind: "status", prop: status.name, value: statusDone };
  } else if (checkboxes.length) {
    out.done = { kind: "checkbox", prop: prefer(checkboxes, DONE_NAME).name };
  } else {
    const select = selects.find((s) => doneOption(s));
    if (select) out.done = { kind: "select", prop: select.name, value: doneOption(select)! };
  }
  return out;
}

/** The option that means "done": in Notion's "Complete" status group, else one named like done. */
export function doneOption(p: PropSchema): string | undefined {
  const options = p.status?.options ?? p.select?.options ?? [];
  const complete = p.status?.groups?.find((g) => /complete/i.test(g.name));
  const inGroup = complete && options.find((o) => complete.option_ids.includes(o.id));
  return (inGroup ?? options.find((o) => DONE_NAME.test(o.name)))?.name;
}

/** "YYYY-MM-DD" in local time. */
export function localDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Filter: not done. */
function notDone(done: DoneMapping) {
  return done.kind === "checkbox"
    ? { property: done.prop, checkbox: { equals: false } }
    : { property: done.prop, [done.kind]: { does_not_equal: done.value } };
}

/**
 * Body for POST /v1/data_sources/{id}/query: open tasks due within the next
 * `days` days (overdue included), soonest first. `all` = every open task.
 */
export function buildQuery(cfg: NotionConfig, now: number, all = false, days = 7) {
  const due = { property: cfg.dueProp, date: { on_or_before: localDate(now + days * 86_400_000) } };
  return {
    filter: all ? notDone(cfg.done) : { and: [notDone(cfg.done), due] },
    sorts: [{ property: cfg.dueProp, direction: "ascending" }],
    page_size: 100,
  };
}

/** Body for PATCH /v1/pages/{id}: set the done value. */
export function doneUpdate(done: DoneMapping) {
  const value = done.kind === "checkbox" ? { checkbox: true } : { [done.kind]: { name: done.value } };
  return { properties: { [done.prop]: value } };
}

type RichText = { plain_text: string }[];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Page = { id: string; url?: string; properties: Record<string, any> };

/** A page from a query result → Task. */
export function parseTask(page: Page, cfg: NotionConfig): Task {
  const title = ((page.properties[cfg.titleProp]?.title ?? []) as RichText).map((t) => t.plain_text).join("").trim();
  const due: string | null = page.properties[cfg.dueProp]?.date?.start ?? null;
  return { page_id: page.id, title: title || "Untitled", due: due ? due.slice(0, 10) : null, url: page.url ?? null };
}

/** "Overdue 2 d", "Today", "Tomorrow", "Fri 5", or "" without a date. */
export function dueLabel(due: string | null, now: number): string {
  if (!due) return "";
  const [y, m, d] = due.split("-").map(Number);
  const today = new Date(now);
  const days = Math.round((new Date(y, m - 1, d).getTime() - new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()) / 86_400_000);
  if (days < 0) return `Overdue ${-days} d`;
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  return new Date(y, m - 1, d).toLocaleDateString("en", { weekday: "short", day: "numeric" });
}

/** Move the item at `from` to `to` (for reordering the queue). */
export function move<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length) return list;
  const out = [...list];
  const [item] = out.splice(from, 1);
  out.splice(to, 0, item);
  return out;
}

/** Name of a data source (its title). */
export function sourceName(ds: { title?: RichText }): string {
  return (ds.title ?? []).map((t) => t.plain_text).join("") || "Untitled";
}

// ---------- calls (through Rust) ----------

const request = <T>(method: string, path: string, body?: unknown) => invoke<T>("notion_request", { method, path, body });

export const notion = {
  connected: () => invoke<boolean>("notion_connected"),
  connect: (secret: string) => invoke<string>("notion_connect", { secret }),
  disconnect: () => invoke<void>("notion_disconnect"),
  /** Data sources shared with the integration. */
  sources: async () =>
    (await request<{ results: { id: string; title?: RichText }[] }>("POST", "/v1/search", { filter: { property: "object", value: "data_source" }, page_size: 100 })).results,
  schema: async (id: string) => (await request<{ properties: Record<string, PropSchema> }>("GET", `/v1/data_sources/${id}`)).properties,
  tasks: async (cfg: NotionConfig, all = false) =>
    (await request<{ results: Page[] }>("POST", `/v1/data_sources/${cfg.dataSourceId}/query`, buildQuery(cfg, Date.now(), all))).results.map((p) => parseTask(p, cfg)),
  markDone: (cfg: NotionConfig, pageId: string) => request("PATCH", `/v1/pages/${pageId}`, doneUpdate(cfg.done)),
};
