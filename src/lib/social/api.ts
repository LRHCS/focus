/**
 * Everything that talks to Supabase (optional account: sign-in and sync).
 * Nothing is sent while you're signed out.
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

const url = import.meta.env.VITE_SUPABASE_URL;
// Supabase calls it "anon" (older projects) or "publishable" (newer); both work.
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? import.meta.env.VITE_SUPABASE_ANON_KEY;

/** False when the build has no Supabase project configured (.env.social.local). */
export const configured = Boolean(url && key);

export const supabase = createClient(url ?? "https://missing.supabase.co", key ?? "missing", {
  auth: { flowType: "pkce", persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  // Keeps the live connection (Sync.tsx) alive while the window is hidden.
  realtime: { worker: true, workerUrl: "/heartbeat.js" },
});

const REDIRECT = "http://127.0.0.1:47821/auth/callback";

export type OAuthProvider = "google" | "github" | "notion";

/** The provider of the sign-in started from this window, until the browser comes back. */
let pendingProvider: OAuthProvider | null = null;
/** That sign-in was started from Settings → Notion: connect the tasks without asking. */
let tasksAfterSignIn = false;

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
    tasksAfterSignIn = false;
    await invoke("open_sign_in", { url });
  },
  /** Settings → Notion while signed out: sign in with Notion and use it for tasks too. */
  notionWithTasks: async () => {
    await auth.oauth("notion");
    tasksAfterSignIn = true;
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
export function useOAuthCallback(onNotion: (token: string, forTasks: boolean) => void) {
  useEffect(() => {
    const unlisten = listen<string>("oauth-code", async (e) => {
      try {
        const provider = pendingProvider;
        const forTasks = tasksAfterSignIn;
        pendingProvider = null;
        tasksAfterSignIn = false;
        const { session } = await run(supabase.auth.exchangeCodeForSession(e.payload));
        // Only a token from a Notion sign-in started here goes to Notion. (Not
        // app_metadata.provider: that's how the account was first created, so after
        // a Google sign-in it could still say "notion" and leak the Google token.)
        // Belt and braces: the account must also have a Notion identity. (A Google
        // code arriving after you clicked Notion can't get here anyway: starting the
        // Notion sign-in replaced the PKCE verifier that code needs.)
        const hasNotion = session?.user.identities?.some((i) => i.provider === "notion");
        if (provider === "notion" && hasNotion && session?.provider_token) onNotion(session.provider_token, forTasks);
      } catch (err) {
        console.error("sign-in failed", err);
      }
    });
    return () => {
      unlisten.then((f) => f());
    };
  }, []);
}
