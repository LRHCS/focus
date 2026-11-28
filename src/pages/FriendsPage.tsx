/**
 * Focus Social (milestone 11): sign in, find friends, this week's ranking by
 * focus time, and who is studying right now. Only in the Social build.
 */
import { useEffect, useState, type ReactNode } from "react";
import { Check, LogOut, RefreshCw, UserPlus, X } from "lucide-react";
import { Button, Field, PageHeader, Panel, Section, TextInput, useConfirm } from "../components/ui";
import { dayKey } from "../lib/aggregate";
import { formatDuration } from "../lib/session";
import { useScoreSettings } from "../lib/settings";
import { useNow } from "../lib/timer";
import { auth, configured, social, useSession, type OAuthProvider } from "../lib/social/api";
import { friendLists, liveText, nameOf, PROFILE_CREATED, USERNAME, weekStart, weeklyRanking, type DayStat, type Friendship, type LiveRow, type Profile } from "../lib/social/model";

export default function FriendsPage() {
  const session = useSession();
  const [profile, setProfile] = useState<Profile | null | undefined>(undefined);
  const me = session?.user.id;

  useEffect(() => {
    setProfile(undefined);
    if (me) social.myProfile(me).then(setProfile, () => setProfile(null));
  }, [me]);

  const header = (action?: ReactNode) => (
    <PageHeader index="07" section="Friends" title="Study with friends" description="Your focus time, score and live status, shared only with friends you accept." action={action} />
  );

  if (!configured)
    return (
      <>
        {header()}
        <Panel className="px-6 py-8">
          <div className="label">Not set up</div>
          <p className="mt-2 text-muted">This build has no Supabase project. Fill in .env.social.local (see the README, “Focus Social”) and build again.</p>
        </Panel>
      </>
    );
  if (session === undefined) return null;
  if (!session || !me)
    return (
      <>
        {header()}
        <SignIn />
      </>
    );
  if (profile === undefined) return header();

  const account = (
    <div className="flex items-center gap-3">
      {profile && <span className="font-mono text-[13px] text-muted">@{profile.username}</span>}
      <Button variant="ghost" icon={LogOut} onClick={() => auth.signOut()}>
        Sign out
      </Button>
    </div>
  );
  return (
    <>
      {header(account)}
      {profile ? <Social me={profile} /> : <ChooseUsername id={me} onDone={setProfile} />}
    </>
  );
}

// ---------- signed out ----------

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
    <Panel className="mx-auto max-w-md px-6 py-6">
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
    <Panel className="mx-auto max-w-md px-6 py-6">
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

// ---------- signed in ----------

type Data = { rows: Friendship[]; people: Map<string, Profile>; stats: DayStat[]; live: LiveRow[] };

function Social({ me }: { me: Profile }) {
  const { dayStartHour } = useScoreSettings();
  const now = useNow(30_000);
  const today = dayKey(now, dayStartHour);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const confirm = useConfirm();

  const load = async () => {
    setLoading(true);
    try {
      const rows = await social.friendships();
      const lists = friendLists(rows, me.id);
      const all = [...lists.friends, ...lists.incoming, ...lists.outgoing];
      const [profiles, stats, live] = await Promise.all([
        social.profiles(all),
        social.stats([me.id, ...lists.friends], weekStart(today)),
        social.live(lists.friends),
      ]);
      setData({ rows, people: new Map([me, ...profiles].map((p) => [p.id, p])), stats, live });
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    load();
    const id = setInterval(load, 60_000);
    return () => clearInterval(id);
  }, [me.id, today]);

  const act = async (f: () => Promise<unknown>) => {
    try {
      await f();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    await load();
  };

  if (!data) return error ? <p className="text-[13px] text-danger">{error}</p> : null;
  const lists = friendLists(data.rows, me.id);
  const person = (id: string) => data.people.get(id) ?? { id, username: "unknown", display_name: null };
  const ranking = weeklyRanking([me, ...lists.friends.map(person)], data.stats, me.id, today);
  const liveOf = (id: string) => data.live.find((l) => l.user_id === id);

  const unfriend = async (p: Profile) => {
    if (await confirm({ title: `Remove ${nameOf(p)}?`, message: "You stop seeing each other's stats. You can add each other again later.", confirmLabel: "Remove", danger: true }))
      act(() => social.remove(me.id, p.id));
  };

  return (
    <>
      {error && <p className="mb-6 text-[13px] text-danger">{error}</p>}

      <Section
        title={`This week · since ${new Date(`${weekStart(today)}T12:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}`}
        action={<Button variant="ghost" icon={RefreshCw} onClick={load} disabled={loading} aria-label="Reload" className="px-2" />}
      >
        {lists.friends.length === 0 ? (
          <p className="text-[13px] text-muted">Add a friend below — the ranking starts once someone accepts.</p>
        ) : (
          <ol className="divide-y divide-line border-y border-line">
            <li className="label flex h-8 items-center gap-4 px-1 text-faint" aria-hidden>
              <span className="w-8 text-right">#</span>
              <span className="flex-1">Name</span>
              <span className="w-24 text-right">Focus</span>
              <span className="w-16 text-right">Blocks</span>
              <span className="w-12 text-right">Score</span>
            </li>
            {ranking.map((r) => {
              const live = r.me ? null : liveText(liveOf(r.profile.id), now);
              const label = live ? liveOf(r.profile.id)?.label : null;
              return (
                <li key={r.profile.id} className={`flex h-14 items-center gap-4 px-1 ${r.me ? "bg-accent-soft" : ""}`}>
                  <span className={`w-8 text-right font-mono text-[18px] tabular-nums ${r.rank === 1 ? "text-accent" : "text-muted"}`}>{r.rank}</span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[14px]">
                      {nameOf(r.profile)} {r.me && <span className="label ml-1 text-faint">you</span>}
                    </div>
                    {live && (
                      <div className="flex items-center gap-1.5 truncate text-[12px] text-muted">
                        <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[var(--ph-focus)]" />
                        {live}
                        {label && <span className="truncate text-faint">· {label}</span>}
                      </div>
                    )}
                  </div>
                  <span className="w-24 text-right font-mono text-[14px] tabular-nums">{formatDuration(r.focusMs)}</span>
                  <span className="w-16 text-right font-mono text-[12px] tabular-nums text-muted" title="Completed focus blocks">
                    {r.pomodoros}
                  </span>
                  <span className="w-12 text-right font-mono text-[12px] tabular-nums text-muted" title="Average focus score">
                    {r.score ?? "—"}
                  </span>
                </li>
              );
            })}
          </ol>
        )}
      </Section>

      {(lists.incoming.length > 0 || lists.outgoing.length > 0) && (
        <Section title="Requests">
          <ul className="divide-y divide-line border-y border-line">
            {lists.incoming.map((id) => (
              <li key={id} className="flex h-11 items-center gap-3 px-1">
                <span className="flex-1 truncate">
                  {nameOf(person(id))} <span className="font-mono text-[12px] text-faint">@{person(id).username}</span>
                </span>
                <Button variant="primary" icon={Check} onClick={() => act(() => social.accept(id))}>
                  Accept
                </Button>
                <Button variant="ghost" icon={X} onClick={() => act(() => social.remove(me.id, id))}>
                  Decline
                </Button>
              </li>
            ))}
            {lists.outgoing.map((id) => (
              <li key={id} className="flex h-11 items-center gap-3 px-1">
                <span className="flex-1 truncate">
                  {nameOf(person(id))} <span className="font-mono text-[12px] text-faint">@{person(id).username}</span>
                </span>
                <span className="label text-faint">Waiting</span>
                <Button variant="ghost" onClick={() => act(() => social.remove(me.id, id))}>
                  Cancel
                </Button>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <Section title="Add a friend">
        <AddFriend onAdd={(u) => act(() => social.addFriend(me.id, u))} />
      </Section>

      {lists.friends.length > 0 && (
        <Section title={`Friends · ${lists.friends.length}`}>
          <ul className="divide-y divide-line border-y border-line">
            {lists.friends.map(person).map((p) => (
              <li key={p.id} className="group flex h-11 items-center gap-3 px-1">
                <span className="flex-1 truncate">
                  {nameOf(p)} <span className="font-mono text-[12px] text-faint">@{p.username}</span>
                </span>
                <Button variant="ghost" onClick={() => unfriend(p)} className="opacity-0 focus-visible:opacity-100 group-hover:opacity-100">
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

function AddFriend({ onAdd }: { onAdd: (username: string) => void }) {
  const [username, setUsername] = useState("");
  const add = () => {
    if (!USERNAME.test(username)) return;
    onAdd(username);
    setUsername("");
  };
  return (
    <form
      className="flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        add();
      }}
    >
      <TextInput value={username} onChange={(e) => setUsername(e.target.value.toLowerCase().trim())} placeholder="Their username" className="max-w-xs font-mono" />
      <Button variant="primary" icon={UserPlus} type="submit" disabled={!USERNAME.test(username)}>
        Send request
      </Button>
    </form>
  );
}
