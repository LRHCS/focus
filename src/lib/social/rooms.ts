/**
 * Focus Social (milestone 12): study rooms in Supabase (tables `rooms` and
 * `room_members`, see supabase/schema.sql). The host's app writes its timer to
 * its room row; members' apps read it every few seconds (RoomSync.tsx).
 */
import { invoke } from "@tauri-apps/api/core";
import { timer, type Follow } from "../timer";
import { run, supabase } from "./api";
import { followFromRoom, newRoomCode, roomOpen, type Profile, type RoomRow } from "./model";

const ROOM = "host, code, focus_min, break_min, label, phase, phase_started_at, ends_at, paused, remaining_ms, updated_at";

/** The Rust side of rooms (timer.rs). Here, not in timer.ts, so the offline build has none of it. */
export const roomTimer = {
  host: (code: string) => invoke("host_room", { code }),
  join: (focusMin: number, breakMin: number, taskLabel: string | null, code: string, follow: Follow) =>
    invoke("join_room", { focusMin, breakMin, taskLabel, code, follow }),
  follow: (follow: Follow) => invoke("follow_room", { follow }),
};

const stamp = () => new Date().toISOString();

async function me(): Promise<string> {
  const { data } = await supabase.auth.getSession();
  if (!data.session) throw new Error("Sign in first.");
  return data.session.user.id;
}

export const rooms = {
  /**
   * Open your room with a new code and join it yourself. Called before the
   * timer starts, so a failure (offline) leaves nothing half-started.
   */
  open: async (focus_min: number, break_min: number, label: string | null): Promise<string> => {
    const host = await me();
    await run(supabase.from("room_members").delete().eq("room", host)); // people left over from your last room
    const now = Date.now();
    for (let attempt = 0; ; attempt++) {
      const code = newRoomCode();
      const row = { host, code, focus_min, break_min, label, phase: "focus", phase_started_at: now, ends_at: now + focus_min * 60_000, paused: false, remaining_ms: null, updated_at: stamp() };
      try {
        await run(supabase.from("rooms").upsert(row));
        await run(supabase.rpc("join_room", { room_code: code }));
        return code;
      } catch (e) {
        // Another room has this code: try a new one (1 in a billion, but cheap to handle).
        if (attempt < 3 && /duplicate|unique/i.test(String(e))) continue;
        throw e;
      }
    }
  },
  /** Host: write the timer (also the heartbeat members check). */
  publish: async (fields: Partial<RoomRow>) => run(supabase.from("rooms").update({ ...fields, updated_at: stamp() }).eq("host", await me())),
  /** Host: close the room; everyone in it ends their session. */
  close: async () => {
    const host = await me();
    await run(supabase.from("rooms").update({ phase: null, updated_at: stamp() }).eq("host", host));
    await run(supabase.from("room_members").delete().eq("room", host));
  },

  byCode: async (code: string) => (await run(supabase.from("rooms").select(ROOM).eq("code", code).maybeSingle())) as RoomRow | null,
  /** Open rooms you can see: your friends' (row-level security filters the rest). */
  visible: async () => (await run(supabase.from("rooms").select(ROOM).not("phase", "is", null))) as RoomRow[],
  join: async (code: string) => (await run(supabase.rpc("join_room", { room_code: code }))) as RoomRow,
  leave: async () => run(supabase.from("room_members").delete().eq("user_id", await me())),

  /** Everyone in a room, host first. */
  members: async (host: string): Promise<Profile[]> => {
    const rows = (await run(supabase.from("room_members").select("user_id, joined_at").eq("room", host).order("joined_at"))) as { user_id: string }[];
    const ids = [host, ...rows.map((r) => r.user_id).filter((id) => id !== host)];
    const people = (await run(supabase.from("profiles").select("id, username, display_name").in("id", ids))) as Profile[];
    return ids.map((id) => people.find((p) => p.id === id)).filter((p): p is Profile => Boolean(p));
  },
};

/** Host: open a room, then start your session in it. */
export async function startRoom(focusMin: number, breakMin: number, label: string | null) {
  const code = await rooms.open(focusMin, breakMin, label);
  try {
    await timer.start(focusMin, breakMin, label);
    await roomTimer.host(code);
  } catch (e) {
    await rooms.close().catch(() => {});
    throw e;
  }
}

/** Member: join by code and start a session that follows the host's timer. */
export async function joinRoom(code: string) {
  const r = await rooms.join(code);
  try {
    if (!roomOpen(r, Date.now())) throw new Error("That room's host seems to be offline.");
    await roomTimer.join(r.focus_min, r.break_min, r.label, r.code, followFromRoom(r));
  } catch (e) {
    await rooms.leave().catch(() => {});
    throw e;
  }
}
