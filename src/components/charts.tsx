/**
 * Dashboard pieces: score panel, category bar, timeline, top lists.
 * Rules followed (dataviz skill): thin marks with rounded ends, 2 px gaps
 * between segments, a legend whenever several colours appear, text in text
 * colours (colour only on marks), a hover tooltip on every mark.
 */
import { useState, type ReactNode } from "react";
import type { Offender, Summary, TargetTime } from "../lib/aggregate";
import type { ScoreBreakdown } from "../lib/score";
import { formatDuration, type Category, type EventRow, type PhaseRow } from "../lib/session";
import { CATEGORY_LABEL, categoryColor, Panel, Tag } from "./ui";

const CATEGORIES: Category[] = ["learning", "neutral", "distraction", "idle"];
const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** Hover tooltip that follows the mouse inside its parent. */
export function useTooltip() {
  const [tip, setTip] = useState<{ x: number; y: number; content: ReactNode } | null>(null);
  const bind = (content: ReactNode) => ({
    onMouseMove: (e: React.MouseEvent) => {
      const box = (e.currentTarget as HTMLElement).closest("[data-tip-root]")!.getBoundingClientRect();
      setTip({ x: e.clientX - box.left, y: e.clientY - box.top, content });
    },
    onMouseLeave: () => setTip(null),
  });
  const node = tip && (
    <div
      className="pointer-events-none absolute z-20 -translate-x-1/2 -translate-y-[calc(100%+10px)] whitespace-nowrap rounded-[3px] border border-line-strong bg-panel-2 px-2.5 py-1.5 text-[12px] shadow-lg"
      style={{ left: tip.x, top: tip.y }}
    >
      {tip.content}
    </div>
  );
  return { bind, node };
}

// ---------- score ----------

/** Big score + the three components, each with the raw numbers behind it. */
export function ScorePanel({ s, title = "Focus score" }: { s: Pick<Summary, "score" | "learning" | "distractions" | "deepFocus" | "blocks"> & { detail: ScoreDetail } ; title?: string }) {
  const rows: [string, number | null, string][] = [
    ["Learning share", s.learning, s.detail.learning],
    ["Distractions", s.distractions, s.detail.distractions],
    ["Deep focus", s.deepFocus, s.detail.deepFocus],
    ["Blocks", s.blocks, s.detail.blocks],
  ];
  return (
    <Panel>
      <div className="grid grid-cols-[200px_1fr] divide-x divide-line">
        <div className="flex flex-col justify-center px-5 py-5">
          <div className="label">{title}</div>
          <div className="mt-2 font-mono text-[56px] font-medium leading-none tabular-nums">
            {s.score ?? "—"}
            {s.score !== null && <span className="ml-1 text-[16px] text-muted">/100</span>}
          </div>
          {s.score === null && <div className="mt-2 text-[12px] text-muted">Needs at least 1 min of focus.</div>}
        </div>
        <div className="flex flex-col justify-center gap-3 px-5 py-4">
          {rows.map(([label, value, detail]) => (
            <div key={label}>
              <div className="flex items-baseline justify-between">
                <span className="text-[13px]">{label}</span>
                <span className="font-mono text-[13px] tabular-nums">{value ?? "—"}</span>
              </div>
              <div className="mt-1 h-1 rounded-full bg-line">
                <div className="h-full rounded-full bg-accent" style={{ width: `${value ?? 0}%` }} />
              </div>
              <div className="mt-1 text-[12px] text-muted">{detail}</div>
            </div>
          ))}
        </div>
      </div>
    </Panel>
  );
}

export type ScoreDetail = { learning: string; distractions: string; deepFocus: string; blocks: string };

/** Plain-language explanation of each component's raw inputs. */
export function scoreDetail(s: Pick<ScoreBreakdown, "learningMs" | "focusMs" | "distractionVisits" | "distractionsPerHour" | "deepMs" | "returned" | "overrode">): ScoreDetail {
  return {
    learning: `${formatDuration(s.learningMs)} of ${formatDuration(s.focusMs)} focus time on Learning`,
    distractions:
      s.distractionVisits === 0 ? "No visits to distractions" : `${s.distractionVisits} visit${s.distractionVisits === 1 ? "" : "s"} to distractions · ${s.distractionsPerHour.toFixed(1)} per focus hour`,
    deepFocus: `${formatDuration(s.deepMs)} of ${formatDuration(s.focusMs)} in each block's longest stretch without distractions`,
    blocks: s.returned + s.overrode === 0 ? "No block attempts" : `${s.returned} × back to work, ${s.overrode} × override`,
  };
}

// ---------- category bar ----------

/** One stacked bar of focus time by category, with a legend that doubles as a table. */
export function CategoryBar({ ms }: { ms: Record<Category, number> }) {
  const total = CATEGORIES.reduce((s, c) => s + ms[c], 0);
  const { bind, node } = useTooltip();
  if (total === 0) return <p className="text-[13px] text-muted">No tracked focus time.</p>;
  return (
    <div data-tip-root className="relative">
      <div className="flex h-2.5 gap-[2px]">
        {CATEGORIES.filter((c) => ms[c] > 0).map((c) => (
          <div
            key={c}
            {...bind(
              <>
                {CATEGORY_LABEL[c]} · {formatDuration(ms[c])} · {Math.round((100 * ms[c]) / total)}%
              </>,
            )}
            className={`h-full first:rounded-l-full last:rounded-r-full ${c === "idle" ? "hatch" : ""}`}
            style={{ width: `${(100 * ms[c]) / total}%`, background: c === "idle" ? undefined : categoryColor(c) }}
          />
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1.5">
        {CATEGORIES.map((c) => (
          <span key={c} className="flex items-center gap-2 text-[12.5px]">
            <span className={`h-2 w-2 rounded-full ${c === "idle" ? "hatch" : ""}`} style={{ background: c === "idle" ? undefined : categoryColor(c) }} />
            <span className="text-muted">{CATEGORY_LABEL[c]}</span>
            <span className="font-mono tabular-nums">{formatDuration(ms[c])}</span>
          </span>
        ))}
      </div>
      {node}
    </div>
  );
}

// ---------- timeline ----------

/**
 * Two lanes over time: phases (focus / break) and what you were doing
 * (coloured by category, idle hatched). Hover any piece for details.
 */
export function Timeline({ phases, events }: { phases: PhaseRow[]; events: EventRow[] }) {
  const { bind, node } = useTooltip();
  const times = [...phases.flatMap((p) => [p.started_at, p.ended_at ?? p.started_at]), ...events.flatMap((e) => [e.started_at, e.ended_at])];
  if (times.length === 0) return <p className="text-[13px] text-muted">Nothing recorded.</p>;
  const from = Math.min(...times);
  const to = Math.max(...times);
  const span = Math.max(1, to - from);
  const pos = (t: number) => `${((t - from) / span) * 100}%`;
  const width = (a: number, b: number) => `max(${((b - a) / span) * 100}%, 1px)`;

  // ~5 evenly spaced time labels
  const ticks = Array.from({ length: 5 }, (_, i) => from + (span * i) / 4);
  const phaseColor = { focus: "var(--ph-focus)", break: "var(--ph-break)", waiting: "var(--ph-waiting)" };

  return (
    <div data-tip-root className="relative">
      <div className="grid grid-cols-[64px_1fr] items-center gap-y-2">
        <span className="label">Phase</span>
        <div className="relative h-2">
          {phases.map((p) => (
            <div
              key={p.id}
              {...bind(
                <>
                  {p.kind} · {clock(p.started_at)}–{clock(p.ended_at ?? p.started_at)}
                </>,
              )}
              className="absolute inset-y-0 rounded-full"
              style={{ left: pos(p.started_at), width: width(p.started_at, p.ended_at ?? p.started_at), background: phaseColor[p.kind], opacity: p.kind === "focus" ? 1 : 0.55 }}
            />
          ))}
        </div>
        <span className="label">Activity</span>
        <div className="relative h-5">
          {events.map((e) => (
            <div
              key={e.id}
              {...bind(
                <>
                  <span className="font-mono">{e.domain ?? e.app}</span>
                  <span className="text-muted">
                    {" "}
                    · {CATEGORY_LABEL[e.category]} · {clock(e.started_at)} · {formatDuration(e.ended_at - e.started_at)}
                  </span>
                </>,
              )}
              className={`absolute inset-y-0 rounded-[2px] ${e.category === "idle" ? "hatch" : ""}`}
              style={{
                left: pos(e.started_at),
                width: width(e.started_at, e.ended_at),
                background: e.category === "idle" ? undefined : categoryColor(e.category),
                boxShadow: "0 0 0 1px var(--panel)", // hairline gap between neighbours
              }}
            />
          ))}
        </div>
        <span />
        <div className="relative h-4">
          {ticks.map((t, i) => (
            <span
              key={i}
              className="absolute top-0 whitespace-nowrap font-mono text-[10.5px] tabular-nums text-faint"
              style={{ left: pos(t), transform: i === 0 ? "none" : i === ticks.length - 1 ? "translateX(-100%)" : "translateX(-50%)" }}
            >
              {clock(t)}
            </span>
          ))}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 pl-16 text-[12px] text-muted">
        {(["focus", "break"] as const).map((k) => (
          <span key={k} className="flex items-center gap-1.5">
            <span className="h-1.5 w-3 rounded-full" style={{ background: phaseColor[k], opacity: k === "focus" ? 1 : 0.55 }} />
            {k === "focus" ? "Focus" : "Break"}
          </span>
        ))}
        {CATEGORIES.map((c) => (
          <span key={c} className="flex items-center gap-1.5">
            <span className={`h-2 w-2 rounded-[2px] ${c === "idle" ? "hatch" : ""}`} style={{ background: c === "idle" ? undefined : categoryColor(c) }} />
            {CATEGORY_LABEL[c]}
          </span>
        ))}
      </div>
      {node}
    </div>
  );
}

// ---------- lists ----------

/** Apps or sites by time, each with its category. */
export function TopList({ items, empty }: { items: TargetTime[]; empty: string }) {
  const { bind, node } = useTooltip();
  if (items.length === 0) return <p className="text-[13px] text-muted">{empty}</p>;
  const max = items[0].ms;
  return (
    <ul data-tip-root className="relative divide-y divide-line border-y border-line">
      {items.map((t) => (
        <li key={t.target} className="flex h-9 items-center gap-3 px-1 hover:bg-hover" {...bind(<>{CATEGORY_LABEL[t.category]} · {formatDuration(t.ms)}</>)}>
          <span className="w-36 truncate font-mono text-[12.5px]" title={t.target}>
            {t.target}
          </span>
          <span className="flex flex-1 items-center">
            <span className="h-1.5 rounded-full" style={{ width: `${Math.max(2, (100 * t.ms) / max)}%`, background: categoryColor(t.category) }} />
          </span>
          <span className="w-14 text-right font-mono text-[12px] tabular-nums text-muted">{formatDuration(t.ms)}</span>
        </li>
      ))}
      {node}
    </ul>
  );
}

export function Offenders({ items }: { items: Offender[] }) {
  if (items.length === 0)
    return (
      <p className="flex items-center gap-2 text-[13px] text-muted">
        <span className="h-1.5 w-1.5 rounded-full bg-accent" /> No block attempts. Clean.
      </p>
    );
  return (
    <ul className="divide-y divide-line border-y border-line">
      {items.map((o) => (
        <li key={`${o.kind}:${o.target}`} className="flex h-9 items-center gap-3 px-1 text-[12.5px]">
          <span className="flex-1 truncate font-mono">{o.target}</span>
          <span className="label w-10">{o.kind}</span>
          <span className="w-24 text-right font-mono tabular-nums">{o.count}× blocked</span>
          <span className="w-24 text-right font-mono tabular-nums text-muted">{o.overrode}× overrode</span>
        </li>
      ))}
    </ul>
  );
}

export { Tag };
