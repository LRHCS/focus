/** Focus Social: the sign-in screen that covers the main window until you're signed in (see Gate.tsx). */
import { useState } from "react";
import { Button, Field, Panel, TextInput } from "../../components/ui";
import { styledIconSvg } from "../icon";
import { useAccent, useIconStyle } from "../theme";
import { auth, configured, type OAuthProvider } from "./api";

export function LoginScreen() {
  const accent = useAccent();
  const style = useIconStyle();

  return (
    <div className="relative flex flex-1 items-center justify-center overflow-y-auto px-8 py-10">
      <div className="lab-grid pointer-events-none absolute inset-0" />
      <div className="rise relative grid w-full max-w-[880px] grid-cols-[1fr_400px] items-center gap-16">
        <div>
          <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(styledIconSvg(128, style, accent))}`} width={64} height={64} alt="" />
          <div className="label mt-8">
            <span className="text-accent">Focus</span> / Social
          </div>
          <h1 className="mt-2 text-[34px] font-semibold leading-tight tracking-tight">Your study, on every PC.</h1>
          <p className="mt-3 max-w-sm text-muted">
            Sign in to keep your sessions, tasks, rules and settings in step across your PCs. The event log (which apps and sites, window titles) stays on
            the PC where it was recorded.
          </p>
        </div>
        {!configured ? (
          <Panel className="px-6 py-6">
            <div className="label">Not set up</div>
            <p className="mt-2 text-[13px] text-muted">This build has no Supabase project. Fill in .env.social.local (README, “Focus Social”) and build again.</p>
          </Panel>
        ) : (
          <SignIn />
        )}
      </div>
    </div>
  );
}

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
      if (await auth.signUp(email.trim(), password)) setMessage({ error: false, text: "Check your email and click the link, then sign in here." });
    });
  const oauth = (p: OAuthProvider) =>
    act(async () => {
      await auth.oauth(p);
      setMessage({ error: false, text: "Finish signing in in your browser — this window continues by itself." });
    });

  return (
    <Panel className="px-6 py-6">
      <div className="label">{mode === "in" ? "Sign in" : "Create account"}</div>
      <div className="mt-4 grid grid-cols-3 gap-2">
        {(["google", "github", "notion"] as const).map((p) => (
          <Button key={p} onClick={() => oauth(p)} disabled={busy}>
            {{ google: "Google", github: "GitHub", notion: "Notion" }[p]}
          </Button>
        ))}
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
          <TextInput type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
        </Field>
        <Field label="Password" hint={mode === "up" ? "At least 8 characters." : undefined}>
          <TextInput
            type="password"
            autoComplete={mode === "in" ? "current-password" : "new-password"}
            minLength={mode === "up" ? 8 : undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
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
