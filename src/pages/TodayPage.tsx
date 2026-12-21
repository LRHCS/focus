import { useEffect, useState } from "react";
import { ChevronLeft, ChevronRight, Play } from "lucide-react";
import { CategoryBar, Offenders, ScorePanel, scoreDetail, Timeline, TopList } from "../components/charts";
import { Button, PageHeader, Panel, Readout, Section } from "../components/ui";
import { addDays, bundles, dayKey, dayRange, summarize, type SessionBundle } from "../lib/aggregate";
import { formatDuration, getRange } from "../lib/session";
import { useScoreSettings } from "../lib/settings";

/** One study day (04:00 → 04:00 by default): score, timeline, where the time went. */
export default function TodayPage({ onOpenReport, onStart }: { onOpenReport: (id: number) => void; onStart: () => void }) {
  const { config, dayStartHour } = useScoreSettings();
  const today = dayKey(Date.now(), dayStartHour);
  const [day, setDay] = useState(today);
  const [list, setList] = useState<SessionBundle[] | null>(null);

  useEffect(() => setDay(dayKey(Date.now(), dayStartHour)), [dayStartHour]);
  useEffect(() => {
    const [from, to] = dayRange(day, dayStartHour);
    getRange(from, to).then((r) => setList(bundles(r)));
  }, [day, dayStartHour]);

  const label = new Date(`${day}T12:00`).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
  const dayNav = (
    <div className="flex items-center gap-1">
      <Button variant="ghost" icon={ChevronLeft} onClick={() => setDay(addDays(day, -1))} aria-label="Previous day" className="px-2" />
      <Button variant="ghost" onClick={() => setDay(today)} disabled={day === today}>
        Today
      </Button>
      <Button variant="ghost" icon={ChevronRight} onClick={() => setDay(addDays(day, 1))} disabled={day === today} aria-label="Next day" className="px-2" />
    </div>
  );

  if (!list) return null;
  const s = summarize(list, config);
  const header = <PageHeader index="02" section="Today" title={day === today ? "Today" : label} description={day === today ? label : undefined} action={dayNav} />;

  if (list.length === 0)
    return (
      <>
        {header}
        <Panel className="px-6 py-10 text-center">
          <div className="label">No sessions</div>
          <p className="mt-2 text-muted">Nothing studied on this day{day === today ? " yet" : ""}.</p>
          {day === today && (
            <Button variant="primary" icon={Play} onClick={onStart} className="mt-5">
              Start an expedition
            </Button>
          )}
        </Panel>
      </>
    );

  const all = { phases: list.flatMap((b) => b.phases), events: list.flatMap((b) => b.events) };
  const min = (ms: number) => Math.round(ms / 60_000);
  return (
    <>
      {header}
      <ScorePanel s={{ ...s, detail: scoreDetail(s) }} title="Day score" />

      <Panel className="mt-4">
        <div className="grid grid-cols-4 divide-x divide-line">
          <Readout label="Focus time" value={min(s.focusMs)} unit="min" sub={`${s.sessions} expedition${s.sessions === 1 ? "" : "s"}`} />
          <Readout label="Stages" value={s.focusBlocksCompleted} sub="completed focus stages" />
          <Readout label="Distractions / h" value={s.distractionsPerHour.toFixed(1)} sub={`${s.distractionVisits} visits`} />
          <Readout label="Longest stretch" value={Math.round(s.longestLearningMs / 60_000)} unit="min" sub="uninterrupted Learning" />
        </div>
      </Panel>

      <div className="mt-12">
        <Section title="Timeline">
          <Timeline phases={all.phases} events={all.events} />
        </Section>

        <Section title="Focus time by category">
          <CategoryBar ms={s.categoryMs} />
        </Section>

        <div className="mt-12 grid grid-cols-2 gap-8">
          <div>
            <Section title="Top apps">
              <TopList items={s.topApps} empty="No apps tracked." />
            </Section>
          </div>
          <div>
            <Section title="Top sites">
              <TopList items={s.topSites} empty="No sites tracked." />
            </Section>
          </div>
        </div>

        <Section title={`Block attempts · ${s.returned + s.overrode}`} description={s.returned + s.overrode ? `${s.returned} × back to work · ${s.overrode} × override` : undefined}>
          <Offenders items={s.worstOffenders} />
        </Section>

        <Section title={`Expeditions · ${s.sessions}`}>
          <SessionList items={s.perSession} onOpen={onOpenReport} />
        </Section>
      </div>
    </>
  );
}

/** Clickable list of sessions with their score. */
export function SessionList({ items, onOpen }: { items: ReturnType<typeof summarize>["perSession"]; onOpen: (id: number) => void }) {
  const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return (
    <ul className="divide-y divide-line border-y border-line">
      {[...items].reverse().map(({ bundle, score }) => (
        <li key={bundle.session.id}>
          <button onClick={() => onOpen(bundle.session.id)} className="flex h-11 w-full items-center gap-4 px-1 text-left hover:bg-hover">
            <span className="w-28 font-mono text-[12px] tabular-nums text-muted">
              {new Date(bundle.session.started_at).toLocaleDateString([], { day: "2-digit", month: "2-digit" })} {time(bundle.session.started_at)}
            </span>
            <span className="flex-1 truncate">{bundle.session.task_label ?? <span className="text-faint">Untitled</span>}</span>
            <span className="w-20 text-right font-mono text-[12px] tabular-nums text-muted">{formatDuration(score.focusMs)}</span>
            <span className="w-14 text-right font-mono text-[13px] tabular-nums">{score.score ?? "—"}</span>
            <ChevronRight size={14} className="text-faint" />
          </button>
        </li>
      ))}
    </ul>
  );
}
