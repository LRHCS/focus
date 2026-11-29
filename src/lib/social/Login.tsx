/**
 * Focus Social: the sign-in screen that covers the main window until you're
 * signed in and have a username (see Gate.tsx), plus the username field that
 * Settings → Account reuses.
 */
import { useEffect, useState } from "react";
import { Check } from "lucide-react";
import { Button, Field, Panel, TextInput } from "../../components/ui";
import { styledIconSvg } from "../icon";
import { useAccent, useIconStyle } from "../theme";
import { useAccount } from "./account";
import { auth, configured, social, type OAuthProvider } from "./api";
import { cleanUsername, suggestionCandidates, suggestUsernames, USERNAME } from "./model";

export function LoginScreen() {
  const { session } = useAccount();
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
          <h1 className="mt-2 text-[34px] font-semibold leading-tight tracking-tight">Study on your own, together.</h1>
          <p className="mt-3 max-w-sm text-muted">
            Sign in to see your friends' week, who's focusing right now, and where you stand. Only focus time, score and live status are shared — your apps
            and sites stay on this PC.
          </p>
        </div>
        {!configured ? (
          <Panel className="px-6 py-6">
            <div className="label">Not set up</div>
            <p className="mt-2 text-[13px] text-muted">This build has no Supabase project. Fill in .env.social.local (README, “Focus Social”) and build again.</p>
          </Panel>
        ) : session ? (
          <ChooseUsername id={session.user.id} />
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

function ChooseUsername({ id }: { id: string }) {
  const { setProfile } = useAccount();
  const [username, setUsername] = useState("");
  const [available, setAvailable] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    try {
      await social.createProfile(id, username, name.trim() || null);
      setProfile({ id, username, display_name: name.trim() || null });
    } catch (e) {
      // Someone took it between the check and now: the database refuses duplicates.
      setError(/duplicate|unique/i.test(String(e)) ? `@${username} was just taken. Pick another.` : String(e));
      setAvailable(false);
    }
  };

  return (
    <Panel className="px-6 py-6">
      <div className="label">One more step</div>
      <p className="mt-2 text-[13px] text-muted">Pick a username. Friends add you by it, so it's unique.</p>
      <form
        className="mt-5 flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (available) save();
        }}
      >
        <UsernameField value={username} onChange={setUsername} onAvailable={setAvailable} />
        <Field label="Display name" hint="Optional. Shown instead of the username; doesn't have to be unique.">
          <TextInput value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder="Ana" />
        </Field>
        {error && <p className="text-[13px] text-danger">{error}</p>}
        <Button variant="primary" type="submit" disabled={!available}>
          Continue
        </Button>
      </form>
      <button className="mt-4 w-full text-center text-[12px] text-muted hover:text-fg" onClick={() => auth.signOut()}>
        Use a different account
      </button>
    </Panel>
  );
}

/**
 * Username input with a live check: "@ana is free" or "@ana is taken — try
 * ana2, ana_2, ana3". `current` (your own username) always counts as free.
 */
export function UsernameField(props: { value: string; onChange: (v: string) => void; onAvailable: (ok: boolean) => void; current?: string }) {
  const { value, current } = props;
  const [state, setState] = useState<{ checked: string; free: boolean; suggestions: string[] } | null>(null);
  const valid = USERNAME.test(value);

  useEffect(() => {
    setState(null);
    props.onAvailable(false);
    if (!valid) return;
    let stale = false;
    // Wait until typing pauses, then check the name and some alternatives in one query.
    const id = setTimeout(async () => {
      try {
        const taken = await social.usernamesTaken([value, ...suggestionCandidates(value)]);
        if (stale) return;
        const free = value === current || !taken.has(value);
        setState({ checked: value, free, suggestions: free ? [] : suggestUsernames(value, taken) });
        props.onAvailable(free);
      } catch {
        if (!stale) setState(null);
      }
    }, 350);
    return () => {
      stale = true;
      clearTimeout(id);
    };
  }, [value, current]);

  const hint = !value ? (
    "3–20 characters: a–z, 0–9 and _"
  ) : !valid ? (
    <span className="text-danger">3–20 characters: a–z, 0–9 and _</span>
  ) : !state ? (
    "Checking…"
  ) : state.free ? (
    <span className="inline-flex items-center gap-1 text-accent">
      <Check size={12} /> @{value} is {value === current ? "yours" : "free"}
    </span>
  ) : (
    <span className="flex flex-wrap items-center gap-1.5">
      <span className="text-danger">@{value} is taken.</span>
      {state.suggestions.length > 0 && "Try"}
      {state.suggestions.map((s) => (
        <button key={s} type="button" onClick={() => props.onChange(s)} className="rounded-[3px] border border-line px-1.5 font-mono text-fg hover:border-accent">
          {s}
        </button>
      ))}
    </span>
  );

  return (
    <Field label="Username" hint={hint}>
      <TextInput value={value} onChange={(e) => props.onChange(cleanUsername(e.target.value))} placeholder="ana_eth" className="font-mono" autoComplete="off" spellCheck={false} />
    </Field>
  );
}
