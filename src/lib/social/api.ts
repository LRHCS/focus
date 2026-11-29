/**
 * Focus Social: everything that talks to Supabase. Only bundled in the Social
 * build (MainApp imports it lazily behind `SOCIAL`).
 *
 * Sign-in:
 * - Email + password: straight to Supabase.
 * - Google / GitHub / Notion: PKCE. Supabase gives us a URL, Rust opens it in your
 *   browser (`open_sign_in`), the browser comes back to the app's local server
 *   (127.0.0.1:47821/auth/callback), which hands the code to this window
 *   ("oauth-code" event), and we trade it for a session.
 * The session (refresh token) is kept in this app's local storage.
 */
import { createClient, type Session } from "@supabase/supabase-js";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import type { DayStat, Friendship, LiveRow, Profile } from "./model";

const url = import.meta.env.VITE_SUPABASE_URL;
// Supabase calls it "anon" (older projects) or "publishable" (newer); both work.
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? import.meta.env.VITE_SUPABASE_ANON_KEY;

/** False when the build has no Supabase project configured (.env.social.local). */
export const configured = Boolean(url && key);

export const supabase = createClient(url ?? "https://missing.supabase.co", key ?? "missing", {
  auth: { flowType: "pkce", persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
});

const REDIRECT = "http://127.0.0.1:47821/auth/callback";

export type OAuthProvider = "google" | "github" | "notion";

/** The provider of the sign-in started from this window, until the browser comes back. */
let pendingProvider: OAuthProvider | null = null;

/** Throw Supabase errors as plain Errors with their message. */
export async function run<R extends { data: unknown; error: { message: string } | null }>(q: PromiseLike<R>): Promise<R["data"]> {
  const { data, error } = await q;
  if (error) throw new Error(error.message);
  return data;
}

// ---------- auth ----------

export const auth = {
  signIn: (email: string, password: string) => run(supabase.auth.signInWithPassword({ email, password })),
  /** Returns true if Supabase wants the email confirmed first. */
  signUp: async (email: string, password: string) => !(await run(supabase.auth.signUp({ email, password }))).session,
  signOut: () => supabase.auth.signOut(),
  oauth: async (provider: OAuthProvider) => {
    const { url } = await run(supabase.auth.signInWithOAuth({ provider, options: { redirectTo: REDIRECT, skipBrowserRedirect: true } }));
    if (!url) throw new Error("Supabase didn't return a sign-in page.");
    pendingProvider = provider;
    await invoke("open_sign_in", { url });
  },
};

/** Current session (undefined while loading, null when signed out). */
export function useSession(): Session | null | undefined {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);
  return session;
}

/**
 * Finish Google / GitHub / Notion sign-ins when the browser comes back with a
 * code. Mounted once (SocialSync), so each code is exchanged exactly once.
 * `onNotion` gets Notion's access token after a Notion sign-in: it can read the
 * pages you shared on Notion's consent screen, so it can also be used for tasks.
 */
export function useOAuthCallback(onNotion: (token: string) => void) {
  useEffect(() => {
    const unlisten = listen<string>("oauth-code", async (e) => {
      try {
        const provider = pendingProvider;
        pendingProvider = null;
        const { session } = await run(supabase.auth.exchangeCodeForSession(e.payload));
        // Only a token from a Notion sign-in started here goes to Notion. (Not
        // app_metadata.provider: that's how the account was first created, so after
        // a Google sign-in it could still say "notion" and leak the Google token.)
        // Belt and braces: the account must also have a Notion identity. (A Google
        // code arriving after you clicked Notion can't get here anyway: starting the
        // Notion sign-in replaced the PKCE verifier that code needs.)
        const hasNotion = session?.user.identities?.some((i) => i.provider === "notion");
        if (provider === "notion" && hasNotion && session?.provider_token) onNotion(session.provider_token);
      } catch (err) {
        console.error("sign-in failed", err);
      }
    });
    return () => {
      unlisten.then((f) => f());
    };
  }, []);
}

// ---------- profile & friends ----------

const PROFILE = "id, username, display_name";

export const social = {
  myProfile: async (id: string) => (await run(supabase.from("profiles").select(PROFILE).eq("id", id).maybeSingle())) as Profile | null,
  createProfile: (id: string, username: string, display_name: string | null) =>
    run(supabase.from("profiles").insert({ id, username, display_name })),
  updateProfile: (id: string, changes: { username?: string; display_name?: string | null }) => run(supabase.from("profiles").update(changes).eq("id", id)),
  /** Which of these usernames are already in use (one query). */
  usernamesTaken: async (names: string[]) =>
    new Set(names.length ? ((await run(supabase.from("profiles").select("username").in("username", names))) as { username: string }[]).map((r) => r.username) : []),
  profiles: async (ids: string[]) => (ids.length ? ((await run(supabase.from("profiles").select(PROFILE).in("id", ids))) as Profile[]) : []),
  friendships: async () => (await run(supabase.from("friendships").select("requester, addressee, status"))) as Friendship[],

  /** Send a friend request by username. */
  addFriend: async (me: string, username: string) => {
    const other = (await run(supabase.from("profiles").select("id").eq("username", username.toLowerCase()).maybeSingle())) as { id: string } | null;
    if (!other) throw new Error(`No one is called "${username}".`);
    if (other.id === me) throw new Error("That's you.");
    try {
      await run(supabase.from("friendships").insert({ requester: me, addressee: other.id }));
    } catch (e) {
      if (/duplicate|unique/i.test(String(e))) throw new Error("You're already friends, or a request is waiting.");
      throw e;
    }
  },
  accept: (from: string) => run(supabase.rpc("accept_friend", { from_user: from })),
  /** Decline, cancel or unfriend: removes the pair either way round. */
  remove: (me: string, other: string) =>
    run(supabase.from("friendships").delete().or(`and(requester.eq.${me},addressee.eq.${other}),and(requester.eq.${other},addressee.eq.${me})`)),

  stats: async (ids: string[], fromDay: string) =>
    ids.length ? ((await run(supabase.from("daily_stats").select("user_id, day, focus_ms, pomodoros, score").in("user_id", ids).gte("day", fromDay))) as DayStat[]) : [],
  live: async (ids: string[]) => (ids.length ? ((await run(supabase.from("live_status").select("user_id, phase, label, ends_at, updated_at").in("user_id", ids))) as LiveRow[]) : []),

  // ---------- publishing my own data ----------
  pushStats: (me: string, rows: Omit<DayStat, "user_id">[]) =>
    rows.length ? run(supabase.from("daily_stats").upsert(rows.map((r) => ({ ...r, user_id: me, updated_at: new Date().toISOString() })))) : Promise.resolve(null),
  pushLive: (me: string, live: Pick<LiveRow, "phase" | "label" | "ends_at">) =>
    run(supabase.from("live_status").upsert({ user_id: me, ...live, updated_at: new Date().toISOString() })),
};
