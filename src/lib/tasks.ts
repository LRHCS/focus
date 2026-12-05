/**
 * Tasks during a session (PLAN.md §9): the current task, the queue after it,
 * finishing a task, and saving "done" to Notion (retried while offline).
 * Tasks can also be typed in without Notion (`localTask`): they work the same,
 * but live only in Focus.
 * Storage is in Rust (db.rs); Notion calls go through notion.ts.
 */
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { notion, type NotionConfig, type Task } from "./notion";
import { getSetting } from "./settings";
import type { PhaseRow, SessionTaskRow } from "./session";

/** Mirrors `db::TaskRow`. */
export type TaskRow = Task & { id: number; done_pending: boolean };
export type SessionTasks = { current: SessionTaskRow | null; queue: TaskRow[] };

export const tasks = {
  get: () => invoke<SessionTasks | null>("get_session_tasks"),
  setQueue: (list: Task[]) => invoke<void>("set_task_queue", { tasks: list.map(toInput) }),
  start: (task: Task) => invoke<void>("start_task", { task: toInput(task) }),
  finish: (completed: boolean) => invoke<TaskRow | null>("finish_task", { completed }),
};

/** A task typed into Focus rather than picked from Notion. */
export const localTask = (title: string): Task => ({ page_id: `local:${crypto.randomUUID()}`, title: title.trim().slice(0, 500), due: null, url: null });
export const isLocal = (t: { page_id: string }) => t.page_id.startsWith("local:");

const toInput = (t: Task): Task => ({ page_id: t.page_id, title: t.title, due: t.due, url: t.url });

/** The saved Notion setup, or null if Notion isn't set up. */
export const getNotionConfig = () => getSetting<NotionConfig>("notion_config");

/** Current task + queue of the running session; follows changes from any window. */
export function useSessionTasks(): SessionTasks | null {
  const [value, setValue] = useState<SessionTasks | null>(null);
  useEffect(() => {
    const load = () => tasks.get().then(setValue).catch(() => setValue(null));
    load();
    const a = listen("tasks-changed", load);
    const b = listen("timer-state", load);
    return () => {
      a.then((f) => f());
      b.then((f) => f());
    };
  }, []);
  return value;
}

/**
 * ✓ Done: close the current task as completed, move on to the next one in the
 * queue, and save "done" in Notion. The session never waits for Notion: if it
 * is unreachable, the task stays pending and `syncPending` retries later.
 */
export async function completeCurrent(): Promise<void> {
  const state = await tasks.get();
  await tasks.finish(true);
  const next = state?.queue[0];
  if (next) await tasks.start(next);
  syncPending().catch(() => {});
}

/** Skip: stop the current task without marking it done, take the next one. */
export async function skipCurrent(): Promise<void> {
  const state = await tasks.get();
  await tasks.finish(false);
  const current = state?.current;
  const [next, ...rest] = state?.queue ?? [];
  if (next) await tasks.start(next);
  // The skipped task goes to the end of the queue, so it isn't lost.
  if (current) await tasks.setQueue([...rest, { page_id: current.page_id, title: current.title, due: null, url: null }]);
}

/** Save every pending "done" in Notion. Returns how many are still pending. */
export async function syncPending(): Promise<number> {
  const pending = await invoke<TaskRow[]>("pending_tasks");
  if (pending.length === 0) return 0;
  const cfg = await getNotionConfig();
  if (!cfg) return pending.length;
  let left = 0;
  for (const t of pending) {
    try {
      await notion.markDone(cfg, t.page_id);
      await invoke("task_synced", { id: t.id });
    } catch {
      left++;
    }
  }
  return left;
}

/**
 * Focus time spent on each task: the overlap of its stretches with focus
 * phases (breaks don't count). Keyed by task id.
 */
export function focusMsByTask(rows: SessionTaskRow[], phases: PhaseRow[], now = Date.now()): Map<number, number> {
  const out = new Map<number, number>();
  for (const r of rows) {
    const end = r.ended_at ?? now;
    let ms = 0;
    for (const p of phases) {
      if (p.kind !== "focus") continue;
      const overlap = Math.min(end, p.ended_at ?? now) - Math.max(r.started_at, p.started_at);
      if (overlap > 0) ms += overlap;
    }
    out.set(r.task_id, (out.get(r.task_id) ?? 0) + ms);
  }
  return out;
}
