/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** "1" in the Focus Social build (`--mode social`), unset in the offline build. */
  readonly VITE_SOCIAL?: string;
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
  readonly VITE_SUPABASE_PUBLISHABLE_KEY?: string;
}
