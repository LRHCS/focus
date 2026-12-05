import { useEffect, useState } from "react";
import { ArrowLeft, Check, ChevronRight } from "lucide-react";
import { CategoryBar, Offenders, ScorePanel, scoreDetail, Timeline, TopList } from "../components/charts";
import { AutoRulesList, Button, categoryColor, PageHeader, Panel, Readout, Section, UnclassifiedList } from "../components/ui";
import { bundles, summarize as summarizeBundles, type SessionBundle } from "../lib/aggregate";
import { InsightGrid } from "../components/InsightCard";
import { sessionInsights } from "../lib/insights";
import { blockScores } from "../lib/score";
import { getRange, getSession, summarize, type SessionDetail } from "../lib/session";
import { useScoreSettings } from "../lib/settings";
import { focusMsByTask } from "../lib/tasks";

/** Report for one session: score, timeline, where the time went, blocks. Insights come in M8. */
export default function SessionReport({ id, onClose }: { id: number; onClose: () => void }) {
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [showEvents, setShowEvents] = useState(false);
  const [history, setHistory] = useState<SessionBundle[]>([]);
  const [allInsights, setAllInsights] = useState(false);
  const { config } = useScoreSettings();
  const load = () => getSession(id).then(setDetail);
  useEffect(() => {
    load();
  }, [id]);
  // The 30 days before this session, to compare with "your usual".
  useEffect(() => {
    if (!detail) return;
    const start = detail.session.started_at;
    getRange(start - 30 * 86_400_000, start).then((r) => setHistory(bundles(r)));
  }, [detail?.session.started_at]);
  if (!detail) return null;

  const phases = summarize(detail.phases);
  const sum = summarizeBundles([detail], config);
  const score = sum.perSession[0].score;
  const { session } = detail;
  const time = (ms: number, seconds = false) =>
    new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: seconds ? "2-digit" : undefined });
  const date = new Date(session.started_at).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
  const min = (ms: number) => Math.round(ms / 60_000);
  const insights = sessionInsights({ current: detail, history, cfg: config });
  // Synced from another PC: its score came along, its app and site details stayed there.
  const remote = session.origin !== null;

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
            {remote && " · recorded on another PC (apps and sites stay there)"}
          </span>
        }
      />

      {insights.length > 0 && (
        <div className="mb-10">
          <Section title={`Insights · ${insights.length}`} description="What the data says about this session — strongest first.">
            <InsightGrid items={insights} initial={4} expanded={allInsights} onToggle={() => setAllInsights(!allInsights)} />
          </Section>
        </div>
      )}

      <ScorePanel s={{ ...sum, detail: scoreDetail(score) }} />

      <Panel className="mt-4">
        <div className="grid grid-cols-4 divide-x divide-line">
          <Readout label="Focus time" value={min(phases.focusMs)} unit="min" sub={`${min(phases.breakMs)} min breaks`} />
          <Readout label="Focus blocks" value={phases.focusBlocksCompleted} sub={`${phases.focusBlocksStarted} started`} />
          <Readout label="Longest stretch" value={min(score.longestLearningMs)} unit="min" sub="uninterrupted Learning" />
          <Readout label="Distractions / h" value={score.distractionsPerHour.toFixed(1)} sub={`${score.distractionVisits} visits`} />
        </div>
      </Panel>

      <div className="mt-12">
        <Section title="Focus blocks · measured score each" description="Every block scored on its own from what you actually did — no self-rating.">
          <BlockList items={blockScores(detail, config)} />
        </Section>

        {detail.tasks.length > 0 && (
          <Section
            title={`Tasks · ${new Set(detail.tasks.filter((t) => t.completed).map((t) => t.task_id)).size} done`}
            description="Focus time per Notion task (breaks not counted)."
          >
            <TaskList detail={detail} />
          </Section>
        )}

        <Section title="Timeline">
          <Timeline phases={detail.phases} events={detail.events} />
        </Section>

        {!remote && (
          <Section title="Focus time by category">
            <CategoryBar ms={sum.categoryMs} />
          </Section>
        )}

        <div className={`mt-12 grid grid-cols-2 gap-8 ${remote ? "hidden" : ""}`}>
          <div>
            <Section title="Top apps">
              <TopList items={sum.topApps} empty="No apps tracked." />
            </Section>
          </div>
          <div>
            <Section title="Top sites">
              <TopList items={sum.topSites} empty="No sites tracked." />
            </Section>
          </div>
        </div>

        <Section title={`Block attempts · ${sum.returned + sum.overrode}`} description={sum.returned + sum.overrode ? `${sum.returned} × back to work · ${sum.overrode} × override` : undefined}>
          <Offenders items={sum.worstOffenders} />
        </Section>

        <AutoRulesList onChange={load} />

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
                      <span
                        className={`mr-2 inline-block h-1.5 w-1.5 rounded-full ${e.category === "idle" ? "hatch" : ""}`}
                        style={{ background: e.category === "idle" ? undefined : categoryColor(e.category) }}
                      />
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

function BlockList({ items }: { items: ReturnType<typeof blockScores> }) {
  const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (items.length === 0) return <p className="text-[13px] text-muted">No focus blocks.</p>;
  return (
    <ul className="divide-y divide-line border-y border-line">
      {items.map(({ phase, score }, i) => (
        <li key={phase.id} className="flex h-10 items-center gap-4 px-1 text-[12.5px]">
          <span className="label w-8">#{String(i + 1).padStart(2, "0")}</span>
          <span className="w-28 font-mono tabular-nums text-muted">
            {time(phase.started_at)}–{phase.ended_at ? time(phase.ended_at) : "…"}
          </span>
          <span className="flex flex-1 items-center">
            <span className="h-1 w-full rounded-full bg-line">
              <span className="block h-full rounded-full bg-accent" style={{ width: `${score.score ?? 0}%` }} />
            </span>
          </span>
          <span className="w-56 text-right font-mono text-[11px] tabular-nums text-muted" title="Learning · Distractions · Deep focus · Blocks">
            L {score.learning} · D {score.distractions} · W {score.deepFocus} · B {score.blocks}
          </span>
          <span className="w-10 text-right font-mono text-[14px] tabular-nums">{score.score ?? "—"}</span>
          {!phase.completed && <span className="label text-faint">cut short</span>}
        </li>
      ))}
    </ul>
  );
}

/** One line per task: focus minutes, ✓ if it was finished in this session. */
function TaskList({ detail }: { detail: SessionDetail }) {
  const ms = focusMsByTask(detail.tasks, detail.phases, detail.session.ended_at ?? Date.now());
  const seen = new Map<number, { title: string; done: boolean }>();
  for (const t of detail.tasks) seen.set(t.task_id, { title: t.title, done: (seen.get(t.task_id)?.done ?? false) || t.completed });
  const max = Math.max(1, ...ms.values());
  return (
    <ul className="divide-y divide-line border-y border-line">
      {[...seen].map(([id, t]) => (
        <li key={id} className="flex h-10 items-center gap-4 px-1 text-[13px]">
          <span className="w-4 text-accent">{t.done && <Check size={14} strokeWidth={2.5} />}</span>
          <span className="min-w-0 flex-1 truncate">{t.title}</span>
          <span className="w-40">
            <span className="block h-1 rounded-full bg-line">
              <span className="block h-full rounded-full bg-accent" style={{ width: `${((ms.get(id) ?? 0) / max) * 100}%` }} />
            </span>
          </span>
          <span className="w-16 text-right font-mono tabular-nums">{Math.round((ms.get(id) ?? 0) / 60_000)} min</span>
        </li>
      ))}
    </ul>
  );
}
