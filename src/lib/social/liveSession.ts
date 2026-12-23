/**
 * The running focus session, shared between your PCs (when signed in). The
 * rules are in ../live.ts; this reads and writes the one row they're about
 * (`live_session`, supabase/schema.sql).
 *
 * A PC writes only when you click something. The others hear about it over the
 * live connection (deviceSync.ts onRemoteChange) and once a minute in case that
 * got lost. Every write raises the row's version and only counts if nobody else
 * wrote in between, so two clicks at once can't overwrite each other.
 */
import { invoke } from "@tauri-apps/api/core";
import { decide, phaseNow, type Live } from "../live";
import { getSetting } from "../settings";
import { run, supabase } from "./api";

/** `pcs`: the devices in this session. */
type Row = { version: number; data: Live; pcs: string[] };

/** Setting "Join focus from my other PCs"; not chosen yet = on where "Block on this PC …" is on. */
const joins = async () => (await getSetting<boolean>("join_other_pcs")) ?? (await getSetting<boolean>("block_with_other_pcs")) ?? false;

const ERROR = "focus.sharing.error";

/** Why sharing the session doesn't work right now (Settings → Account), or null. */
export const sharingError = () => localStorage.getItem(ERROR);

/** Without its table, Supabase says "Could not find the table … in the schema cache". */
const explain = (message: string) =>
  message.includes("Could not find the table")
    ? "Can't share sessions yet: your Supabase project is missing a table. Run supabase/schema.sql in its SQL Editor, then restart Focus on every PC."
    : `Can't share sessions right now: ${message}`;

/** `onEnded`: the session ended because another PC ended it. */
export function shareSession(user: string, onEnded: () => void) {
  let row: Row | null | undefined; // undefined = not read yet
  let known: number | null = null; // the version this PC last wrote or followed
  let sentClicks = 0; // clicks here the others know about
  let stopped = false;

  const read = async () => {
    row = (await run(supabase.from("live_session").select("version,data,pcs").eq("user_id", user).maybeSingle())) as Row | null;
  };

  /** False if another PC was faster; `row` is then what it wrote. */
  const write = async (data: Live, pcs: string[]) => {
    const next: Row = { version: (row?.version ?? 0) + 1, data, pcs };
    const table = supabase.from("live_session");
    const query = row
      ? table.update(next).eq("user_id", user).eq("version", row.version)
      : table.upsert({ user_id: user, ...next }, { onConflict: "user_id", ignoreDuplicates: true });
    const written = (await run(query.select("version"))) as unknown[];
    if (written.length === 0) {
      await read();
      return false;
    }
    row = next;
    known = next.version;
    return true;
  };

  const step = async () => {
    if (row === undefined) await read();
    const me = await invoke<string>("sync_device_id");
    const join = await joins();
    // Again if another PC was faster; it won't be five times in a row.
    for (let attempt = 0; attempt < 5; attempt++) {
      const { live: mine, clicks } = await invoke<{ live: Live | null; clicks: number }>("live_state");
      if (stopped) return;
      const others = row?.pcs.some((pc) => pc !== me) ?? false;
      const what = decide({ mine, row: row ?? null, known, clicked: clicks > sentClicks, others, join, now: Date.now() });
      if (what === "publish") {
        const same = row?.data.session === mine!.session;
        if (!(await write(mine!, same ? [...new Set([...row!.pcs, me])] : [me]))) continue;
        sentClicks = clicks;
      } else if (what === "follow") {
        const { data, pcs, version } = row!;
        await invoke("live_follow", { live: data });
        known = version;
        sentClicks = clicks;
        if (data.ended_at !== null) onEnded();
        else if (!pcs.includes(me) && !(await write(data, [...pcs, me]))) continue;
      }
      break;
    }

    // "Block on this PC while another one focuses", for a PC that didn't join.
    const phase = row ? phaseNow(row.data, Date.now()) : null;
    const block = phase?.kind === "focus" && (await getSetting<boolean>("block_with_other_pcs"));
    if (!stopped) await invoke("set_other_pc_focus", { until: block ? phase!.endsAt : null });
  };

  // One step at a time, in order.
  let queue = Promise.resolve();
  const next = (before?: () => void | Promise<void>) => {
    queue = queue
      .then(async () => {
        if (stopped) return;
        await before?.();
        await step();
        localStorage.removeItem(ERROR);
      })
      .catch((e) => {
        console.error("sharing the session failed", e);
        localStorage.setItem(ERROR, explain(e instanceof Error ? e.message : String(e)));
      });
  };

  return {
    /** The timer or a setting changed here. */
    changed: () => next(),
    /** Another PC (or this one) wrote the row. */
    pushed: (r: unknown) => {
      const { version, data, pcs } = r as Row;
      next(() => {
        if (!row || version > row.version) row = { version, data, pcs };
      });
    },
    /** Look at the row again, in case a change got lost. */
    check: () => next(read),
    stop: () => {
      stopped = true;
      localStorage.removeItem(ERROR);
      invoke("set_other_pc_focus", { until: null }); // signed out: stop blocking for them
    },
  };
}
