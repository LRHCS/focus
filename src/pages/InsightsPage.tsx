import { useEffect, useState } from "react";
import { InsightGrid } from "../components/InsightCard";
import { Play } from "lucide-react";
import { Button, PageHeader, Panel, Section, Segmented, Switch } from "../components/ui";
import { addDays, bundles, dayKey, dayRange, type SessionBundle } from "../lib/aggregate";
import { historyInsights } from "../lib/insights";
import { sampleHistory } from "../lib/insights/sample";
import { INSIGHT_CONFIG } from "../lib/insights/types";
import { getRange } from "../lib/session";
import { useScoreSettings } from "../lib/settings";

const RANGES = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "all", label: "All time" },
] as const;
type Range = (typeof RANGES)[number]["value"];

/** Patterns across sessions: when, how long and on what you study best. */
export default function InsightsPage({ onStart }: { onStart: () => void }) {
  const { config, dayStartHour } = useScoreSettings();
  const [range, setRange] = useState<Range>("30");
  const [sample, setSample] = useState(false);
  const [data, setData] = useState<{ sessions: SessionBundle[]; previous: SessionBundle[] } | null>(null);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    const now = Date.now();
    if (sample) {
      // In-memory demo data; nothing is written to your database.
      const all = sampleHistory(now, 60);
      const days = range === "all" ? 60 : Number(range);
      const cut = now - days * 86_400_000;
      setData({ sessions: all.filter((b) => b.session.started_at >= cut), previous: all.filter((b) => b.session.started_at < cut && b.session.started_at >= cut - days * 86_400_000) });
      return;
    }
    const today = dayKey(now, dayStartHour);
    const [, to] = dayRange(today, dayStartHour);
    if (range === "all") {
      getRange(0, to).then((r) => setData({ sessions: bundles(r), previous: [] }));
      return;
    }
    const days = Number(range);
    const [from] = dayRange(addDays(today, -(days - 1)), dayStartHour);
    const [prevFrom] = dayRange(addDays(today, -(2 * days - 1)), dayStartHour);
    // One query for both windows, split afterwards.
    getRange(prevFrom, to).then((r) => {
      const all = bundles(r);
      setData({ sessions: all.filter((b) => b.session.started_at >= from), previous: all.filter((b) => b.session.started_at < from) });
    });
  }, [range, sample, dayStartHour]);

  const insights = data ? historyInsights({ ...data, cfg: config, now: Date.now(), dayStartHour }) : [];
  const need = INSIGHT_CONFIG.minSessionsForHistory;

  return (
    <>
      <PageHeader
        index="04"
        section="Insights"
        title="What your data says"
        description="Patterns across sessions — computed on this PC from what you actually did."
        action={<Segmented options={RANGES.map((r) => ({ ...r }))} value={range} onChange={(v) => setRange(v as Range)} />}
      />

      {import.meta.env.DEV && (
        <label className="label mb-6 flex items-center gap-2">
          <Switch checked={sample} onChange={setSample} label="Preview with sample data" />
          Dev: preview with sample data (not saved)
        </label>
      )}

      {data && data.sessions.length < need ? (
        <Panel className="px-6 py-10 text-center">
          <div className="label">Not enough data yet</div>
          <p className="mt-2 text-muted">
            Insights across sessions need at least {need} sessions in this period — you have {data.sessions.length}. Per-session insights are
            already in each session report.
          </p>
          <Button variant="primary" icon={Play} onClick={onStart} className="mt-5">
            Start an expedition
          </Button>
        </Panel>
      ) : (
        <Section title={`Insights · ${insights.length}`} description={sample ? "Sample data — your real sessions aren't shown." : undefined}>
          {insights.length === 0 ? (
            <p className="text-[13px] text-muted">No clear patterns in this period. That's fine — keep studying, they show up with more sessions.</p>
          ) : (
            <InsightGrid items={insights} initial={6} expanded={expanded} onToggle={() => setExpanded(!expanded)} />
          )}
        </Section>
      )}
    </>
  );
}
