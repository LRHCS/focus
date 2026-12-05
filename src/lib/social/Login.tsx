/**
 * Settings → Account while signed out: sign in (optional) to sync your study
 * between your PCs. Without a Supabase project in the build (.env.local),
 * signing in isn't available and Focus stays the offline app.
 */
import { useState } from "react";
import { Button, Field, Panel, Section, TextInput } from "../../components/ui";
import { auth, configured, type OAuthProvider } from "./api";

export function SignInSection() {
  return (
    <Section
      title="Account"
      description="Optional. Sign in to keep your sessions, tasks, rules and settings in step across your PCs, and to block distractions on one PC while another one focuses. Without an account Focus works fully offline. The event log (which apps and sites, window titles) never leaves the PC where it was recorded."
    >
      {configured ? (
        <div className="max-w-[400px]">
          <SignIn />
        </div>
      ) : (
        <p className="text-[13px] text-muted">This build has no Supabase project, so signing in isn't available (README, “Accounts and sync”).</p>
      )}
    </Section>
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
          <TextInput type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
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
