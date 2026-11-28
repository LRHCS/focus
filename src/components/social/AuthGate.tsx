/**
 * Focus Social: until you're signed in and have a username, this full-window
 * screen is shown instead of the app (sidebar and pages). Signing out brings
 * it back. Timer and tracking keep running underneath.
 * Without a configured Supabase project the app shows as usual.
 */
import { useEffect, useState, type ReactNode } from "react";
import { LogOut } from "lucide-react";
import { Button, Field, Panel, TextInput } from "../ui";
import { TitleBar } from "../TitleBar";
import { styledIconSvg } from "../../lib/icon";
import { useAccent, useIconStyle } from "../../lib/theme";
import { auth, configured, social, useSession, type OAuthProvider } from "../../lib/social/api";
import { PROFILE_CREATED, USERNAME, type Profile } from "../../lib/social/model";

export default function AuthGate({ children }: { children: ReactNode }) {
  const session = useSession();
  const me = session?.user.id;
  // undefined = still checking; null = signed in but no username yet.
  const [profile, setProfile] = useState<Profile | null | undefined>(undefined);

  useEffect(() => {
    setProfile(undefined);
    // If the profile can't be loaded (offline), let you in rather than lock you out.
    if (me) social.myProfile(me).then(setProfile, () => setProfile({ id: me, username: "", display_name: null }));
  }, [me]);

  if (!configured) return <>{children}</>;
  if (session === undefined || (session && profile === undefined)) return <Screen />;
  if (!session || !me)
    return (
      <Screen>
        <SignIn />
      </Screen>
    );
  if (!profile)
    return (
      <Screen>
        <ChooseUsername id={me} onDone={setProfile} />
        <Button variant="ghost" icon={LogOut} onClick={() => auth.signOut()} className="mt-4 self-center">
          Use another account
        </Button>
      </Screen>
    );
  return <>{children}</>;
}

/** The window without the app: title bar (drag, minimise, close), logo, content. */
function Screen({ children }: { children?: ReactNode }) {
  const accent = useAccent();
  const style = useIconStyle();
  return (
    <div className="relative flex h-full flex-col bg-page">
      <div className="lab-grid pointer-events-none absolute inset-0" />
      <TitleBar />
      <main className="relative flex flex-1 justify-center overflow-y-auto px-6 pb-16">
        <div className="rise flex w-full max-w-[400px] flex-col pt-6">
          <div className="mb-8 flex flex-col items-center text-center">
            <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(styledIconSvg(96, style, accent))}`} width={48} height={48} alt="" />
            <div className="mt-4 font-mono text-[13px] font-semibold tracking-[0.2em]">FOCUS</div>
            <h1 className="mt-3 text-[24px] font-semibold tracking-tight">Study together</h1>
            <p className="mt-2 text-[13px] text-muted">Sign in to see your friends' week and who's studying right now.</p>
          </div>
          {children}
          {children && (
            <p className="mt-6 text-center text-[12px] leading-relaxed text-faint">
              Friends see your daily focus time, score and live status. Apps, sites and window titles never leave this PC.
            </p>
          )}
        </div>
      </main>
    </div>
  );
}

// ---------- forms ----------

function SignIn() {
  const [mode, setMode] = useState<"in" | "up">("in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  const act = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setMessage(null);
    try {
      await f();
    } catch (e) {
      setMessage({ error: true, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  const submit = () =>
    act(async () => {
      if (mode === "in") return auth.signIn(email.trim(), password);
      const confirm = await auth.signUp(email.trim(), password);
      if (confirm) setMessage({ error: false, text: "Check your email and click the link, then sign in here." });
    });
  const oauth = (p: OAuthProvider) =>
    act(async () => {
      await auth.oauth(p);
      setMessage({ error: false, text: "Finish signing in in your browser — this window updates by itself." });
    });

  return (
    <Panel className="w-full px-6 py-6">
      <div className="label">{mode === "in" ? "Sign in" : "Create account"}</div>
      <div className="mt-4 grid grid-cols-3 gap-2">
        <Button onClick={() => oauth("google")} disabled={busy}>
          Google
        </Button>
        <Button onClick={() => oauth("github")} disabled={busy}>
          GitHub
        </Button>
        <Button onClick={() => oauth("notion")} disabled={busy}>
          Notion
        </Button>
      </div>
      <div className="my-5 flex items-center gap-3 text-[12px] text-faint">
        <span className="h-px flex-1 bg-line" /> or with email <span className="h-px flex-1 bg-line" />
      </div>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Field label="Email">
          <TextInput type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </Field>
        <Field label="Password" hint={mode === "up" ? "At least 8 characters." : undefined}>
          <TextInput type="password" autoComplete={mode === "in" ? "current-password" : "new-password"} minLength={mode === "up" ? 8 : undefined} value={password} onChange={(e) => setPassword(e.target.value)} required />
        </Field>
        {message && <p className={`text-[13px] ${message.error ? "text-danger" : "text-muted"}`}>{message.text}</p>}
        <Button variant="primary" type="submit" disabled={busy}>
          {mode === "in" ? "Sign in" : "Create account"}
        </Button>
      </form>
      <p className="mt-4 text-center text-[13px] text-muted">
        {mode === "in" ? "No account yet? " : "Already have one? "}
        <button className="text-fg underline underline-offset-2" onClick={() => (setMode(mode === "in" ? "up" : "in"), setMessage(null))}>
          {mode === "in" ? "Create one" : "Sign in"}
        </button>
      </p>
    </Panel>
  );
}

function ChooseUsername({ id, onDone }: { id: string; onDone: (p: Profile) => void }) {
  const [username, setUsername] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const valid = USERNAME.test(username);

  const save = async () => {
    try {
      await social.createProfile(id, username, name.trim() || null);
      window.dispatchEvent(new Event(PROFILE_CREATED));
      onDone({ id, username, display_name: name.trim() || null });
    } catch (e) {
      setError(/duplicate|unique/i.test(String(e)) ? "That username is taken." : String(e));
    }
  };

  return (
    <Panel className="w-full px-6 py-6">
      <div className="label">One more step</div>
      <p className="mt-2 text-[13px] text-muted">Friends find you by your username.</p>
      <form
        className="mt-5 flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) save();
        }}
      >
        <Field label="Username" hint="3–20 characters: a–z, 0–9 and _">
          <TextInput value={username} onChange={(e) => setUsername(e.target.value.toLowerCase())} placeholder="ana_eth" className="font-mono" autoFocus />
        </Field>
        <Field label="Display name" hint="Optional. Shown instead of the username.">
          <TextInput value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="Ana" />
        </Field>
        {error && <p className="text-[13px] text-danger">{error}</p>}
        <Button variant="primary" type="submit" disabled={!valid}>
          Continue
        </Button>
      </form>
    </Panel>
  );
}

