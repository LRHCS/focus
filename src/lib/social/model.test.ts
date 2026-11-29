import { describe, expect, it } from "vitest";
import { cleanRoomCode, cleanUsername, followFromRoom, friendLists, newRoomCode, ROOM_CODE, roomFromTimer, roomOpen, roomText, type RoomRow, liveFromTimer, liveText, statsFromSeries, suggestUsernames, USERNAME, weekStart, weeklyRanking, type DayStat, type Profile } from "./model";

const p = (id: string, username = id): Profile => ({ id, username, display_name: null });
const stat = (user_id: string, day: string, min: number, score: number | null = 80, pomodoros = 1): DayStat => ({ user_id, day, focus_ms: min * 60_000, pomodoros, score });

describe("friendLists", () => {
  it("splits friends, incoming and outgoing requests", () => {
    const rows = [
      { requester: "me", addressee: "a", status: "accepted" as const },
      { requester: "b", addressee: "me", status: "accepted" as const },
      { requester: "c", addressee: "me", status: "pending" as const },
      { requester: "me", addressee: "d", status: "pending" as const },
    ];
    expect(friendLists(rows, "me")).toEqual({ friends: ["a", "b"], incoming: ["c"], outgoing: ["d"] });
  });
});

describe("weekStart", () => {
  it("is the Monday of the week", () => {
    expect(weekStart("2026-11-28")).toBe("2026-11-23"); // Saturday → Monday
    expect(weekStart("2026-11-23")).toBe("2026-11-23");
    expect(weekStart("2026-11-29")).toBe("2026-11-23"); // Sunday still belongs to that week
    expect(weekStart("2026-12-02")).toBe("2026-11-30");
  });
});

describe("weeklyRanking", () => {
  const people = [p("me", "zoe"), p("a", "anna"), p("b", "ben")];

  it("ranks this week's focus time; last week doesn't count", () => {
    const stats = [stat("a", "2026-11-24", 120), stat("a", "2026-11-20", 999), stat("me", "2026-11-28", 60), stat("b", "2026-11-25", 30)];
    const r = weeklyRanking(people, stats, "me", "2026-11-28");
    expect(r.map((x) => [x.profile.id, x.rank, x.focusMs / 60_000])).toEqual([
      ["a", 1, 120],
      ["me", 2, 60],
      ["b", 3, 30],
    ]);
    expect(r[1].me).toBe(true);
  });

  it("weights the score by focus time and shares ranks on a tie", () => {
    const stats = [stat("a", "2026-11-24", 30, 100), stat("a", "2026-11-25", 90, 60), stat("b", "2026-11-24", 120, null)];
    const r = weeklyRanking(people, stats, "me", "2026-11-28");
    expect(r.map((x) => [x.profile.id, x.rank, x.score])).toEqual([
      ["a", 1, 70],
      ["b", 1, null],
      ["me", 3, null],
    ]);
  });
});

describe("liveText", () => {
  const now = Date.parse("2026-11-28T10:00:00Z");
  const row = (phase: "focus" | "break" | "paused" | null, endsInMin: number | null, updatedAgoMin = 0) => ({
    user_id: "a",
    phase,
    label: null,
    ends_at: endsInMin === null ? null : new Date(now + endsInMin * 60_000).toISOString(),
    updated_at: new Date(now - updatedAgoMin * 60_000).toISOString(),
  });

  it("describes the phase and time left", () => {
    expect(liveText(row("focus", 12), now)).toBe("Focusing · 12 min left");
    expect(liveText(row("break", 0.5), now)).toBe("On a break · 1 min left");
    expect(liveText(row("paused", null), now)).toBe("Paused");
  });

  it("is null when not studying or not refreshed for 3 minutes", () => {
    expect(liveText(row(null, null), now)).toBeNull();
    expect(liveText(row("focus", 12, 4), now)).toBeNull();
    expect(liveText(undefined, now)).toBeNull();
  });
});

describe("liveFromTimer", () => {
  const base = { session_id: 1, focus_min: 25, break_min: 5, task_label: "Analysis II", kind: "focus" as const, phase_id: 1, phase_started_at: 0, ends_at: 1_800_000, paused: false, remaining_ms: null, focus_blocks_done: 0, last_focus_phase: null, room: null };

  it("publishes phase, label and end; paused has no end", () => {
    expect(liveFromTimer(base)).toEqual({ phase: "focus", label: "Analysis II", ends_at: new Date(1_800_000).toISOString() });
    expect(liveFromTimer({ ...base, paused: true })).toEqual({ phase: "paused", label: "Analysis II", ends_at: null });
    expect(liveFromTimer(null)).toEqual({ phase: null, label: null, ends_at: null });
  });
});

describe("statsFromSeries", () => {
  it("sends only days with focus time", () => {
    const series = [
      { day: "2026-11-27", focusMs: 0, focusMin: 0, score: null, focusBlocks: 0, sessions: 0 },
      { day: "2026-11-28", focusMs: 1_500_000, focusMin: 25, score: 90, focusBlocks: 1, sessions: 1 },
    ];
    expect(statsFromSeries(series)).toEqual([{ day: "2026-11-28", focus_ms: 1_500_000, pomodoros: 1, score: 90 }]);
  });
});

describe("usernames", () => {
  it("cleans typed text", () => {
    expect(cleanUsername("Ana Müller!")).toBe("ana_m_ller_");
    expect(cleanUsername("x".repeat(30))).toHaveLength(20);
  });

  it("suggests free alternatives that stay valid", () => {
    expect(suggestUsernames("ana", new Set())).toEqual(["ana2", "ana_2", "ana3"]);
    expect(suggestUsernames("ana", new Set(["ana2", "ana_2"]))).toEqual(["ana3", "ana_3", "ana4"]);
    const long = suggestUsernames("a".repeat(20), new Set());
    expect(long.every((u) => USERNAME.test(u))).toBe(true);
  });
});

describe("study rooms", () => {
  const room: RoomRow = {
    host: "h",
    code: "K7Q2PX",
    focus_min: 25,
    break_min: 5,
    label: "Linalg",
    phase: "focus",
    phase_started_at: 0,
    ends_at: 25 * 60_000,
    paused: false,
    remaining_ms: null,
    updated_at: new Date(0).toISOString(),
  };

  it("makes valid codes without look-alike characters", () => {
    for (let i = 0; i < 50; i++) expect(newRoomCode()).toMatch(ROOM_CODE);
    expect(newRoomCode(() => 0)).toBe("AAAAAA");
    expect(newRoomCode(() => 0.999)).toBe("999999");
    expect(cleanRoomCode(" k7q-2px9 ")).toBe("K7Q2PX");
  });

  it("is open while the host is heard from", () => {
    expect(roomOpen(room, 3 * 60_000)).toBe(true);
    expect(roomOpen(room, 3 * 60_000 + 1)).toBe(false);
    expect(roomOpen({ ...room, phase: null }, 0)).toBe(false);
    expect(roomOpen(null, 0)).toBe(false);
  });

  it("round-trips the host's timer to what members follow", () => {
    const host = { session_id: 1, focus_min: 25, break_min: 5, task_label: "Linalg", kind: "focus" as const, phase_id: 1, phase_started_at: 0, ends_at: 25 * 60_000, paused: false, remaining_ms: null, focus_blocks_done: 0, last_focus_phase: null, room: { code: "K7Q2PX", host: true } };
    const row = { ...room, ...roomFromTimer(host) };
    expect(followFromRoom(row)).toEqual({ kind: "focus", started_at: 0, ends_at: 25 * 60_000, paused: false, remaining_ms: null });
    const paused = roomFromTimer({ ...host, paused: true, ends_at: null, remaining_ms: 60_000 });
    expect(paused).toMatchObject({ paused: true, ends_at: null, remaining_ms: 60_000 });
  });

  it("describes a room", () => {
    expect(roomText(room, 13 * 60_000)).toBe("Focus · 12 min left");
    expect(roomText({ ...room, paused: true }, 0)).toBe("Paused");
    expect(roomText({ ...room, phase: "waiting", ends_at: null }, 0)).toBe("Between blocks");
  });
});
