/**
 * Device sync (when signed in), the cloud side (the database side is
 * src-tauri/src/sync.rs). Runs every minute while you're signed in:
 *
 * 1. Upload this PC's finished sessions (no event log; the score goes along).
 * 2. Download sessions from your other PCs.
 * 3. Upload rule and setting changes made here.
 * 4. Download rule and setting changes; the newer change wins.
 *
 * Downloads ask for rows written since the last download (`synced_at`, set by
 * the server). Getting a row twice is harmless: saving it again changes nothing.
 * Tables: supabase/schema.sql.
 */
import { invoke } from "@tauri-apps/api/core";
import { getSession, type SessionDetail } from "../session";
import { remoteScore, withDefaults, type ScoreConfig } from "../score";
import { getSetting } from "../settings";
import { broadcastAccent, broadcastIconStyle } from "../theme";
import type { IconStyle } from "../icon";
import { run, supabase } from "./api";

const PAGE = 500;

type SyncedRule = { kind: string; pattern: string; category: string; allowed_in_focus: boolean; auto: boolean; deleted: boolean; updated_at: number };
type SyncedSetting = { key: string; value: unknown; updated_at: number };
type Changes = { rules: SyncedRule[]; settings: SyncedSetting[] };

/** Where the last sync got to, per account (kept in this window's local storage). */
function mark(user: string, name: string) {
  const key = `focus.sync.${user}.${name}`;
  return { get: () => localStorage.getItem(key), set: (v: string) => localStorage.setItem(key, v) };
}

/** A session as it's stored in the cloud (sync.rs `SyncedSession`). */
export function toSynced(d: SessionDetail, cfg: ScoreConfig) {
  const s = d.session;
  return {
    started_at: s.started_at,
    ended_at: s.ended_at ?? s.started_at,
    focus_min: s.focus_min,
    break_min: s.break_min,
    task_label: s.task_label,
    phases: d.phases.map(({ id, kind, started_at, ended_at, paused_ms, completed }) => ({ id, kind, started_at, ended_at, paused_ms, completed })),
    blocks: d.blocks.map(({ phase_id, at, kind, target, outcome }) => ({ phase_id, at, kind, target, outcome })),
    tasks: d.tasks.map(({ page_id, title, started_at, ended_at, completed }) => ({ page_id, title, started_at, ended_at, completed })),
    score: remoteScore(d, cfg),
  };
}

async function uploadSessions(user: string, device: string) {
  const cfg = withDefaults(await getSetting<Partial<ScoreConfig>>("score_config"));
  // 50 at a time; stop after 40 rounds (2000 sessions) and carry on next minute.
  for (let round = 0; round < 40; round++) {
    const ids = await invoke<number[]>("sync_sessions_to_upload");
    if (ids.length === 0) return;
    const details = await Promise.all(ids.map(getSession));
    const rows = details.map((d) => ({ user_id: user, device_id: device, local_id: d.session.id, started_at: d.session.started_at, data: toSynced(d, cfg) }));
    await run(supabase.from("sync_sessions").upsert(rows, { onConflict: "user_id,device_id,local_id" }));
    await invoke("sync_mark_uploaded", { ids });
  }
}

/** Rows of `table` written since the last download, page by page. */
async function since<T extends { synced_at: string }>(table: string, columns: string, from: string, filter = (q: any) => q): Promise<T[]> {
  const all: T[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const q = supabase.from(table).select(`${columns},synced_at`).gte("synced_at", from).order("synced_at").range(offset, offset + PAGE - 1);
    const rows = (await run(filter(q))) as T[];
    all.push(...rows);
    if (rows.length < PAGE) return all;
  }
}

/**
 * Where the next download starts: the newest row seen, minus a minute, since a
 * write that was still finishing can carry a slightly earlier time.
 */
function nextFrom(rows: { synced_at: string }[], from: string): string {
  if (rows.length === 0) return from;
  const newest = Math.max(...rows.map((r) => Date.parse(r.synced_at)));
  return new Date(Math.max(Date.parse(from), newest - 60_000)).toISOString();
}

async function downloadSessions(user: string, device: string) {
  const pulled = mark(user, "sessions");
  const from = pulled.get() ?? "1970-01-01T00:00:00Z";
  const rows = await since<{ device_id: string; local_id: number; data: unknown; synced_at: string }>(
    "sync_sessions",
    "device_id,local_id,data",
    from,
    (q) => q.neq("device_id", device),
  );
  if (rows.length > 0) {
    const sessions = rows.map((r) => ({ origin: `${r.device_id}:${r.local_id}`, data: r.data }));
    await invoke<number>("sync_import_sessions", { sessions });
  }
  pulled.set(nextFrom(rows, from));
}

async function uploadChanges(user: string) {
  const rulesMark = mark(user, "rules-sent");
  const settingsMark = mark(user, "settings-sent");
  const changes = await invoke<Changes>("sync_local_changes", {
    rulesSince: Number(rulesMark.get() ?? -1),
    settingsSince: Number(settingsMark.get() ?? -1),
  });
  const newest = (list: { updated_at: number }[]) => Math.max(...list.map((x) => x.updated_at));
  if (changes.rules.length > 0) {
    const rows = changes.rules.map((r) => ({ user_id: user, ...r }));
    for (let i = 0; i < rows.length; i += PAGE) {
      await run(supabase.from("sync_rules").upsert(rows.slice(i, i + PAGE), { onConflict: "user_id,kind,pattern" }));
    }
    rulesMark.set(String(newest(changes.rules)));
  }
  if (changes.settings.length > 0) {
    const rows = changes.settings.map((s) => ({ user_id: user, ...s }));
    await run(supabase.from("sync_settings").upsert(rows, { onConflict: "user_id,key" }));
    settingsMark.set(String(newest(changes.settings)));
  }
}

async function downloadChanges(user: string) {
  const pulled = mark(user, "changes");
  const from = pulled.get() ?? "1970-01-01T00:00:00Z";
  const rules = await since<SyncedRule & { synced_at: string }>("sync_rules", "kind,pattern,category,allowed_in_focus,auto,deleted,updated_at", from);
  const settings = await since<SyncedSetting & { synced_at: string }>("sync_settings", "key,value,updated_at", from);
  if (rules.length + settings.length > 0) {
    const strip = <T extends { synced_at: string }>({ synced_at: _, ...rest }: T) => rest;
    const applied = await invoke<string[]>("sync_apply", { changes: { rules: rules.map(strip), settings: settings.map(strip) } });
    // The other windows follow these at once; the rest is read when a page opens.
    for (const s of settings.filter((s) => applied.includes(s.key))) {
      if (s.key === "accent_color") broadcastAccent(s.value as string);
      if (s.key === "icon_style") broadcastIconStyle(s.value as IconStyle);
    }
  }
  pulled.set(nextFrom([...rules, ...settings], from));
}

// ---------- block on my other PCs ----------
// Each PC writes whether it's in a focus block (device_status.focus_until). A PC
// with "block on my other PCs" on reads the others' and blocks distractions
// while one of them is focusing. It doesn't track anything or start a session.

/** A PC that hasn't written for this long is treated as not focusing (closed, offline). */
const STALE_MS = 3 * 60_000;

/** Tell your other PCs until when this one is in a focus block (null = it isn't). */
export async function publishFocus(user: string, focusUntil: number | null) {
  const device = await invoke<string>("sync_device_id");
  await run(supabase.from("device_status").upsert({ user_id: user, device_id: device, focus_until: focusUntil }, { onConflict: "user_id,device_id" }));
}

/** Until when another of your PCs is in a focus block (null = none is). */
export async function otherPcFocusUntil(): Promise<number | null> {
  const device = await invoke<string>("sync_device_id");
  const fresh = new Date(Date.now() - STALE_MS).toISOString();
  const rows = (await run(
    supabase.from("device_status").select("focus_until").neq("device_id", device).gt("focus_until", Date.now()).gte("synced_at", fresh),
  )) as { focus_until: number }[];
  return rows.length > 0 ? Math.max(...rows.map((r) => r.focus_until)) : null;
}

let running = false;

/** One full sync. Skipped if one is already running. */
export async function syncNow(user: string): Promise<void> {
  if (running) return;
  running = true;
  try {
    const device = await invoke<string>("sync_device_id");
    await uploadSessions(user, device);
    await downloadSessions(user, device);
    await uploadChanges(user);
    await downloadChanges(user);
    localStorage.setItem("focus.sync.status", JSON.stringify({ at: Date.now(), error: null }));
  } catch (e) {
    markSyncFailed(String(e));
    throw e;
  } finally {
    running = false;
  }
}

export const markSyncFailed = (error: string) => localStorage.setItem("focus.sync.status", JSON.stringify({ at: Date.now(), error }));

/** When the last sync ran and how it went (Settings → Account). */
export function lastSync(): { at: number; error: string | null } | null {
  try {
    return JSON.parse(localStorage.getItem("focus.sync.status") ?? "null");
  } catch {
    return null;
  }
}
