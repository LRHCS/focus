import { useEffect, useState } from "react";
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Play } from "lucide-react";
import { Button, Panel, PageHeader, Readout, Section, Segmented } from "../components/ui";
import { addDays, bundles, dailySeries, dayKey, dayRange, summarize, type DayPoint, type SessionBundle } from "../lib/aggregate";
import { useScoreSettings } from "../lib/settings";
import { getRange } from "../lib/session";
import { SessionList } from "./TodayPage";
import { SummitBadges, useClimb } from "../components/Expedition";
import { altitudeClimbed } from "../lib/climb";
import { MOUNTAINS } from "../lib/mountains";

const RANGES = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
] as const;

/**
 * Trends over 7 / 30 days. One measure per chart (focus time, score, focus
 * blocks) — never two y-axes in one chart.
 */
export default function HistoryPage({ onOpenReport, onStart }: { onOpenReport: (id: number) => void; onStart: () => void }) {
  const { config, dayStartHour } = useScoreSettings();
  const [days, setDays] = useState<"7" | "30">("7");
  const [list, setList] = useState<SessionBundle[] | null>(null);
  const today = dayKey(Date.now(), dayStartHour);
  const first = addDays(today, -(Number(days) - 1));

  useEffect(() => {
    const [from] = dayRange(first, dayStartHour);
    const [, to] = dayRange(today, dayStartHour);
    getRange(from, to).then((r) => setList(bundles(r)));
  }, [days, dayStartHour]);

  if (!list) return null;
  const series = dailySeries(list, first, Number(days), dayStartHour, config);
  const s = summarize(list, config);
  const studied = series.filter((p) => p.sessions > 0).length;

  return (
    <>
      <PageHeader
        index="03"
        section="History"
        title="The longer view"
        action={<Segmented options={RANGES.map((r) => ({ ...r }))} value={days} onChange={(v) => setDays(v as "7" | "30")} />}
      />

      <Panel>
        <div className="grid grid-cols-4 divide-x divide-line">
          <Readout label="Focus time" value={(s.focusMs / 3_600_000).toFixed(1)} unit="h" sub={`${Math.round(s.focusMs / 60_000 / Number(days))} min per day`} />
          <Readout label="Avg. score" value={s.score ?? "—"} sub="weighted by focus time" />
          <Readout label="Stages" value={s.focusBlocksCompleted} sub={`${s.sessions} expeditions`} />
          <Readout label="Days studied" value={`${studied}/${days}`} />
        </div>
      </Panel>

      <ExpeditionsPanel />

      <div className="mt-12">
        <Section title="Focus time · minutes per day">
          <DayBars data={series} dataKey="focusMin" unit="min" />
        </Section>
        <Section title="Focus score · per day">
          <ScoreLine data={series} />
        </Section>
        <Section title="Stages · completed focus stages per day">
          <DayBars data={series} dataKey="focusBlocks" unit="" />
        </Section>
        <Section title={`Expeditions · ${s.sessions}`}>
          {s.sessions === 0 ? (
            <div className="flex items-center gap-4">
              <p className="text-[13px] text-muted">No expeditions in this period.</p>
              <Button variant="primary" icon={Play} onClick={onStart}>
                Start an expedition
              </Button>
            </div>
          ) : (
            <SessionList items={s.perSession} onOpen={onOpenReport} />
          )}
        </Section>
      </div>
    </>
  );
}

/** All-time expedition numbers: altitude climbed, summits, the current climb. */
function ExpeditionsPanel() {
  const { climb, mountain, stats } = useClimb(null);
  if (!climb || !mountain || !stats) return null;
  const metres = altitudeClimbed(climb);
  const everests = metres / MOUNTAINS[MOUNTAINS.length - 1].height;
  return (
    <div className="mt-12">
      <Section title="Expeditions · all time">
        <Panel>
          <div className="grid grid-cols-3 divide-x divide-line">
            <Readout label="Altitude climbed" value={metres.toLocaleString()} unit="m" sub={everests >= 0.1 ? `${everests.toFixed(1)} × Everest` : "of focus, in metres"} />
            <Readout label="Summits" value={climb.summits.length} sub={climb.summits.length ? undefined : "none yet"} />
            <Readout label="Climbing" value={`${Math.floor(stats.fraction * 100)} %`} sub={`${mountain.name} · ${stats.altitude.toLocaleString()} m`} />
          </div>
        </Panel>
        <SummitBadges summits={climb.summits} className="mt-4" />
      </Section>
    </div>
  );
}

const axis = { stroke: "var(--faint)", fontSize: 11, fontFamily: "var(--font-mono)", tickLine: false, axisLine: false };
const shortDay = (key: string) => {
  const d = new Date(`${key}T12:00`);
  return `${d.getDate()}.${d.getMonth() + 1}`;
};

function ChartTooltip({ active, payload, label, unit }: { active?: boolean; payload?: { value: number | null }[]; label?: string; unit: string }) {
  if (!active || !payload?.length || !label) return null;
  const v = payload[0].value;
  return (
    <div className="rounded-[3px] border border-line-strong bg-panel-2 px-2.5 py-1.5 text-[12px] shadow-lg">
      <div className="text-muted">{new Date(`${label}T12:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}</div>
      <div className="font-mono tabular-nums">{v === null ? "no score" : `${v}${unit ? ` ${unit}` : ""}`}</div>
    </div>
  );
}

function DayBars({ data, dataKey, unit }: { data: DayPoint[]; dataKey: "focusMin" | "focusBlocks"; unit: string }) {
  return (
    <div className="h-44">
      <ResponsiveContainer>
        <BarChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: -18 }} barCategoryGap={data.length > 10 ? 2 : 10}>
          <CartesianGrid vertical={false} stroke="var(--line)" />
          <XAxis dataKey="day" tickFormatter={shortDay} {...axis} interval="preserveStartEnd" minTickGap={16} />
          <YAxis allowDecimals={false} {...axis} width={44} />
          <Tooltip cursor={{ fill: "var(--hover)" }} content={<ChartTooltip unit={unit} />} />
          <Bar dataKey={dataKey} fill="var(--accent)" radius={[4, 4, 0, 0]} maxBarSize={28} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function ScoreLine({ data }: { data: DayPoint[] }) {
  return (
    <div className="h-44">
      <ResponsiveContainer>
        <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -18 }}>
          <CartesianGrid vertical={false} stroke="var(--line)" />
          <XAxis dataKey="day" tickFormatter={shortDay} {...axis} interval="preserveStartEnd" minTickGap={16} />
          <YAxis domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} {...axis} width={44} />
          <Tooltip cursor={{ stroke: "var(--line-strong)" }} content={<ChartTooltip unit="" />} />
          {/* Days without a score leave a gap instead of pretending to be 0. */}
          <Line dataKey="score" stroke="var(--accent)" strokeWidth={2} dot={{ r: 4, strokeWidth: 2, stroke: "var(--page)", fill: "var(--accent)" }} activeDot={{ r: 5 }} connectNulls={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}
