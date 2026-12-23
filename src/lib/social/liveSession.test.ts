import { expect, it, vi } from "vitest";

// The cloud: either it has no live_session table (schema.sql not run), or an empty one.
let tableExists = false;
vi.mock("./api", () => ({
  run: async (q: Promise<{ data: unknown; error: { message: string } | null }>) => {
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    return data;
  },
  supabase: {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => (tableExists ? { data: null, error: null } : { data: null, error: { message: "Could not find the table 'public.live_session' in the schema cache" } }),
        }),
      }),
    }),
  },
}));
vi.mock("../settings", () => ({ getSetting: async () => null }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string) => (cmd === "live_state" ? { live: null, clicks: 0 } : cmd === "sync_device_id" ? "pc1" : null),
}));

it("a session that can't be shared says so, until it works again", async () => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { shareSession, sharingError } = await import("./liveSession");
  const live = shareSession("me", () => {});

  live.check();
  await vi.waitFor(() => expect(sharingError()).toContain("supabase/schema.sql"));
  tableExists = true;
  live.check();
  await vi.waitFor(() => expect(sharingError()).toBeNull());
});
