/**
 * Focus Social (milestones 11–12): find friends, this week's ranking by focus
 * time, who is studying right now, and friends' study rooms to join. Only in the Social build; signing in happens
 * on the login screen (lib/social/Login.tsx) before the app shows.
 */
import { useEffect, useState } from "react";
import { Check, LogIn, RefreshCw, UserPlus, X } from "lucide-react";
import { Button, PageHeader, Section, TextInput, useConfirm } from "../components/ui";
import { dayKey } from "../lib/aggregate";
import { formatDuration } from "../lib/session";
import { useScoreSettings } from "../lib/settings";
import { useNow, useTimerState } from "../lib/timer";
import { useAccount } from "../lib/social/account";
import { social } from "../lib/social/api";
import { joinRoom, rooms } from "../lib/social/rooms";
import {
  cleanRoomCode,
  friendLists,
  liveText,
  nameOf,
  ROOM_CODE,
  roomOpen,
  roomText,
  USERNAME,
  weekStart,
  weeklyRanking,
  type DayStat,
  type Friendship,
  type LiveRow,
  type Profile,
  type RoomRow,
} from "../lib/social/model";

export default function FriendsPage() {
  const { profile } = useAccount(); // always set here: the login gate comes first
  return (
    <>
      <PageHeader
        index="07"
        section="Friends"
        title="Study with friends"
        description="Your focus time, score and live status, shared only with friends you accept."
        action={profile && <span className="font-mono text-[13px] text-muted">@{profile.username}</span>}
      />
      {profile && <Social me={profile} />}
    </>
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

      <StudyTogether me={me} person={person} />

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

/** Friends' open rooms, and joining one by code. */
function StudyTogether({ me, person }: { me: Profile; person: (id: string) => Profile }) {
  const state = useTimerState();
  const now = useNow(30_000);
  const [list, setList] = useState<RoomRow[]>([]);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = () => rooms.visible().then(setList, (e) => setError(e instanceof Error ? e.message : String(e)));
  useEffect(() => {
    load();
    const id = setInterval(load, 30_000);
    return () => clearInterval(id);
  }, []);

  const join = async (c: string) => {
    setBusy(true);
    setError(null);
    try {
      await joinRoom(c); // the mini timer opens; this window hides
      setCode("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  // Not your own room, nor the one you are in (mentioned above).
  const open = list.filter((r) => r.host !== me.id && r.code !== state?.room?.code && roomOpen(r, now));
  const blocked = Boolean(state) || busy;

  return (
    <Section title="Study together" description="Join a room and your timer follows the host's. To open your own, switch on “Open a room” when you start a session.">
      {state && <p className="mb-4 text-[13px] text-muted">{state.room ? `You're in room ${state.room.code}.` : "End your current session to join a room."}</p>}
      {open.length === 0 ? (
        <p className="text-[13px] text-muted">No friend has a room open right now.</p>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {open.map((r) => (
            <li key={r.host} className="flex h-14 items-center gap-3 px-1">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[14px]">{nameOf(person(r.host))}'s room</div>
                <div className="truncate text-[12px] text-muted">
                  {roomText(r, now)} · {r.focus_min}/{r.break_min} min{r.label && <span className="text-faint"> · {r.label}</span>}
                </div>
              </div>
              <Button variant="primary" icon={LogIn} onClick={() => join(r.code)} disabled={blocked}>
                Join
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form
        className="mt-4 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (ROOM_CODE.test(code)) join(code);
        }}
      >
        <TextInput value={code} onChange={(e) => setCode(cleanRoomCode(e.target.value))} placeholder="Room code" className="max-w-[10rem] font-mono tracking-wider" />
        <Button type="submit" icon={LogIn} disabled={blocked || !ROOM_CODE.test(code)}>
          Join with code
        </Button>
      </form>
      {error && <p className="mt-3 text-[13px] text-danger">{error}</p>}
    </Section>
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
