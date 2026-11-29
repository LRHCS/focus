/**
 * Focus Social (milestone 12): keeps a study room in step (renders nothing).
 * - Host: writes the timer to the room on every change, and at least once a
 *   minute (members treat a silent room as closed).
 * - Member: every "room-poll" (3 s, sent by Rust) reads the room and lets the
 *   local timer catch up; ends the session when the host closes the room.
 * - Both: tell the mini window who's in ("room-info").
 * Ending your session closes your room (host) or leaves it (member).
 */
import { useEffect, useRef } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { timer, useTimerState, type RoomRole } from "../timer";
import { followFromRoom, nameOf, ROOM_HEARTBEAT_MS, roomFromTimer, roomOpen } from "./model";
import { rooms, roomTimer } from "./rooms";

/** Payload of "room-info": names of everyone in the room, host first. */
export type RoomInfo = { names: string[] };

const quietly = (p: Promise<unknown>) => p.catch((e) => console.warn("room sync:", e));

export default function RoomSync() {
  const state = useTimerState();
  const latest = useRef(state);
  latest.current = state;
  const lastPublish = useRef(0);
  const busy = useRef(false);
  const lastRoom = useRef<RoomRole | null>(null);
  const room = state?.room ?? null;

  // Host: publish every timer change.
  useEffect(() => {
    if (!state?.room?.host) return;
    quietly(rooms.publish(roomFromTimer(state)).then(() => (lastPublish.current = Date.now())));
  }, [room?.code, room?.host, state?.kind, state?.paused, state?.ends_at, state?.phase_started_at, state?.task_label]);

  // Session over (or a different room): close or leave the old one.
  useEffect(() => {
    const prev = lastRoom.current;
    lastRoom.current = room;
    if (prev && prev.code !== room?.code) quietly(prev.host ? rooms.close() : rooms.leave());
  }, [room?.code]);

  useEffect(() => {
    const unlisten = listen("room-poll", async () => {
      const s = latest.current;
      if (!s?.room || busy.current) return; // skip a poll while the last one is still out
      busy.current = true;
      try {
        const r = await rooms.byCode(s.room.code);
        if (s.room.host) {
          if (Date.now() - lastPublish.current >= ROOM_HEARTBEAT_MS) {
            await rooms.publish(roomFromTimer(s));
            lastPublish.current = Date.now();
          }
        } else if (!roomOpen(r, Date.now())) {
          await timer.end(); // the host closed the room (or went offline)
          return;
        } else {
          await roomTimer.follow(followFromRoom(r));
        }
        if (r) await emit("room-info", { names: (await rooms.members(r.host)).map(nameOf) } satisfies RoomInfo);
      } catch (e) {
        console.warn("room sync:", e); // offline: the local timer keeps going; next poll retries
      } finally {
        busy.current = false;
      }
    });
    return () => {
      unlisten.then((f) => f());
    };
  }, []);

  return null;
}
