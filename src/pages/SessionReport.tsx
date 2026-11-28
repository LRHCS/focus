import { useEffect, useState } from "react";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { Button, categoryColor, PageHeader, Panel, Readout, Section, Tag, UnclassifiedList } from "../components/ui";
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
  const date = new Date(session.started_at).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
  const apps = timeByApp(detail.events);
  const maxMs = apps[0]?.ms ?? 1;
  const min = (ms: number) => Math.round(ms / 60_000);

  return (
    <>
      <Button variant="ghost" icon={ArrowLeft} onClick={onClose} className="-ml-3 mb-6">
        Back
      </Button>
      <PageHeader
        index="01"
        section="Session · report"
        title={session.task_label ?? "Session report"}
        description={
          <span className="font-mono text-[13px]">
            {date} · {time(session.started_at)} → {session.ended_at ? time(session.ended_at) : "…"}
          </span>
        }
      />

      <Panel>
        <div className="grid grid-cols-3 divide-x divide-line">
          <Readout label="Focus time" value={min(s.focusMs)} unit="min" />
          <Readout label="Focus blocks" value={s.focusBlocksCompleted} sub={`${s.focusBlocksStarted} started`} />
          <Readout
            label="Self-rating"
            value={s.avgRating === null ? "—" : s.avgRating.toFixed(1)}
            unit={s.avgRating === null ? undefined : "/ 5"}
            sub={s.ratings.length ? s.ratings.join(" · ") : "no ratings"}
          />
        </div>
        <div className="grid grid-cols-3 divide-x divide-line border-t border-line">
          <Readout label="Breaks" value={min(s.breakMs)} unit="min" />
          <Readout label="Waiting after breaks" value={min(s.waitingMs)} unit="min" />
          <Readout label="Paused" value={min(s.pausedMs)} unit="min" />
        </div>
      </Panel>

      <div className="mt-12">
        <Section title="Time by app / site">
          {apps.length === 0 && <p className="text-[13px] text-muted">No activity recorded.</p>}
          <ul className="divide-y divide-line border-y border-line">
            {apps.slice(0, 10).map((a) => (
              <li key={a.app} className="flex h-10 items-center gap-4 px-1 hover:bg-hover">
                <span className="w-48 truncate font-mono text-[13px]" title={a.app}>
                  {a.app}
                </span>
                <span className="relative h-1 flex-1 bg-line">
                  <span
                    className="absolute inset-y-0 left-0"
                    style={{ width: `${Math.max(1.5, (a.ms / maxMs) * 100)}%`, background: categoryColor(a.category) }}
                  />
                </span>
                <span className="w-16 text-right font-mono text-[12px] tabular-nums text-muted">{formatDuration(a.ms)}</span>
                <span className="w-28">
                  <Tag category={a.category} />
                </span>
              </li>
            ))}
          </ul>
        </Section>

        <Section title={`Block attempts · ${detail.blocks.length}`}>
          {detail.blocks.length === 0 ? (
            <p className="flex items-center gap-2 text-[13px] text-muted">
              <span className="h-1.5 w-1.5 rounded-full bg-accent" /> Nothing blocked. Clean session.
            </p>
          ) : (
            <ul className="divide-y divide-line border-y border-line">
              {detail.blocks.map((b, i) => (
                <li key={i} className="flex h-10 items-center gap-4 px-1 font-mono text-[12.5px] hover:bg-hover">
                  <span className="w-20 tabular-nums text-muted">{time(b.at, true)}</span>
                  <span className="flex-1 truncate">{b.target}</span>
                  <span className="label w-10">{b.kind}</span>
                  <span
                    className="w-24 text-right uppercase tracking-wider"
                    style={{ color: b.outcome === "returned" ? "var(--accent)" : "var(--danger)" }}
                  >
                    {b.outcome === "returned" ? "returned" : "overrode"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="Unclassified" description="Pick a category to create a rule. Applies to past sessions too.">
          <UnclassifiedList sessionId={id} onChange={load} />
        </Section>

        <section className="mt-12">
          <button onClick={() => setShowEvents(!showEvents)} className="flex w-full items-center gap-3 text-left">
            <ChevronRight size={14} className={`text-muted transition-transform ${showEvents ? "rotate-90" : ""}`} />
            <span className="label">Event log · {detail.events.length}</span>
            <span className="h-px flex-1 bg-line" />
          </button>
          {showEvents && (
            <table className="mt-4 w-full border-y border-line text-left font-mono text-[12px]">
              <tbody className="divide-y divide-line">
                {detail.events.map((e) => (
                  <tr key={e.id} className="hover:bg-hover">
                    <td className="py-2 pl-1 pr-4 tabular-nums text-muted">{time(e.started_at, true)}</td>
                    <td className="pr-4 text-right tabular-nums text-muted">{Math.round((e.ended_at - e.started_at) / 1000)}s</td>
                    <td className="pr-4">
                      <span className="mr-2 inline-block h-1.5 w-1.5 rounded-full" style={{ background: categoryColor(e.category) }} />
                      {e.domain ?? e.app}
                    </td>
                    <td className="max-w-xs truncate font-sans text-muted">{e.title ?? "—"}</td>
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
