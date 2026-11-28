import { useEffect, useState } from "react";
import { ArrowLeft, Calendar, ChevronRight, Clock, Coffee, FileText, Hourglass, Layers, Pause, Star, Tag as TagIcon } from "lucide-react";
import { Button, categoryBar, PageHeader, Property, Section, Tag, UnclassifiedList } from "../components/ui";
import { formatDuration, getSession, summarize, timeByApp, type SessionDetail } from "../lib/session";

/** Report shown after a session. Score and insights come in M7/M8. */
export default function SessionReport({ id, onClose }: { id: number; onClose: () => void }) {
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [showEvents, setShowEvents] = useState(false);
  const load = () => getSession(id).then(setDetail);
  useEffect(() => {
    load();
  }, [id]);
  if (!detail) return null;

  const s = summarize(detail.phases);
  const { session } = detail;
  const time = (ms: number, seconds = false) =>
    new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: seconds ? "2-digit" : undefined });
  const apps = timeByApp(detail.events);
  const maxMs = apps[0]?.ms ?? 1;

  return (
    <>
      <Button variant="ghost" icon={ArrowLeft} onClick={onClose} className="-ml-3 mb-4">
        Back
      </Button>
      <PageHeader icon={FileText} title="Session report" />

      <div className="flex flex-col">
        <Property icon={Calendar} label="Date">
          {new Date(session.started_at).toLocaleDateString()} · {time(session.started_at)} –{" "}
          {session.ended_at ? time(session.ended_at) : "…"}
        </Property>
        <Property icon={TagIcon} label="Task">
          {session.task_label ?? <span className="text-faint">Empty</span>}
        </Property>
        <Property icon={Clock} label="Focus time">
          {formatDuration(s.focusMs)}
        </Property>
        <Property icon={Layers} label="Focus blocks">
          {s.focusBlocksCompleted} completed <span className="text-muted">of {s.focusBlocksStarted} started</span>
        </Property>
        <Property icon={Coffee} label="Break time">
          {formatDuration(s.breakMs)}
        </Property>
        <Property icon={Hourglass} label="Waiting after breaks">
          {formatDuration(s.waitingMs)}
        </Property>
        <Property icon={Pause} label="Paused">
          {formatDuration(s.pausedMs)}
        </Property>
        <Property icon={Star} label="Self-rating">
          {s.avgRating === null ? (
            <span className="text-faint">Empty</span>
          ) : (
            <>
              {s.avgRating.toFixed(1)} / 5 <span className="text-muted">({s.ratings.join(", ")})</span>
            </>
          )}
        </Property>
      </div>

      <div className="mt-10">
        <Section title="Time by app / site">
          {apps.length === 0 && <p className="text-muted">No activity recorded.</p>}
          <ul>
            {apps.slice(0, 10).map((a) => (
              <li key={a.app} className="-mx-2 flex h-9 items-center gap-3 rounded-md px-2 hover:bg-hover">
                <span className="w-48 truncate" title={a.app}>
                  {a.app}
                </span>
                <span className="flex flex-1 items-center">
                  <span className="h-1.5 rounded-full" style={{ width: `${Math.max(2, (a.ms / maxMs) * 100)}%`, background: categoryBar(a.category) }} />
                </span>
                <span className="w-16 text-right text-[13px] text-muted">{formatDuration(a.ms)}</span>
                <span className="w-24">
                  <Tag category={a.category} />
                </span>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="Unclassified in this session" description="Click a category to create a rule.">
          <UnclassifiedList sessionId={id} onChange={load} />
        </Section>

        <section className="mt-10">
          <button onClick={() => setShowEvents(!showEvents)} className="-ml-1 flex items-center gap-1 rounded px-1 py-0.5 font-semibold hover:bg-hover">
            <ChevronRight size={16} className={`transition-transform ${showEvents ? "rotate-90" : ""}`} />
            All tracked events <span className="font-normal text-muted">{detail.events.length}</span>
          </button>
          {showEvents && (
            <table className="mt-2 w-full text-left text-[13px]">
              <tbody>
                {detail.events.map((e) => (
                  <tr key={e.id} className="border-b border-line hover:bg-hover">
                    <td className="py-1.5 pr-3 tabular-nums text-muted">{time(e.started_at, true)}</td>
                    <td className="pr-3 text-right tabular-nums text-muted">{Math.round((e.ended_at - e.started_at) / 1000)} s</td>
                    <td className="pr-3">
                      <span className="mr-2 inline-block h-2 w-2 rounded-full" style={{ background: categoryBar(e.category) }} />
                      {e.domain ?? e.app}
                    </td>
                    <td className="max-w-xs truncate text-muted">{e.title ?? "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </>
  );
}
