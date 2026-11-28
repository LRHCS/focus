import { ArrowRight, CircleAlert, CircleCheck, Info } from "lucide-react";
import type { Insight } from "../lib/insights";

const TONE = {
  good: { icon: CircleCheck, color: "var(--accent)", label: "Good" },
  warn: { icon: CircleAlert, color: "var(--ph-waiting)", label: "Watch" },
  info: { icon: Info, color: "var(--muted)", label: "Note" },
};

/** One insight: finding → evidence → small chart → suggestion → sample size. */
export function InsightCard({ insight }: { insight: Insight }) {
  const tone = TONE[insight.tone];
  const Icon = tone.icon;
  const max = Math.max(1, ...(insight.chart?.bars.map((b) => b.value) ?? [1]));
  return (
    <article className="relative flex flex-col rounded-[3px] border border-line bg-panel p-4">
      <div className="flex items-center gap-2">
        <Icon size={14} strokeWidth={2} style={{ color: tone.color }} />
        <span className="label">{tone.label}</span>
        <span className="label ml-auto text-faint">{insight.sample}</span>
      </div>
      <h3 className="mt-2.5 text-[15px] font-semibold leading-snug">{insight.title}</h3>
      <p className="mt-1.5 text-[13px] text-muted">{insight.evidence}</p>

      {insight.chart && insight.chart.bars.length > 0 && (
        <div className="mt-4">
          <div className="flex h-14 items-end gap-[2px]">
            {insight.chart.bars.map((b, i) => (
              <div key={i} className="flex h-full flex-1 flex-col items-center justify-end" title={`${b.label}: ${b.value} ${insight.chart!.unit}`}>
                <div
                  className="w-full max-w-7 rounded-t-[3px]"
                  style={{ height: `${Math.max(3, (b.value / max) * 100)}%`, background: b.highlight ? tone.color : "var(--line-strong)" }}
                />
              </div>
            ))}
          </div>
          <div className="mt-1 flex gap-[2px]">
            {insight.chart.bars.map((b, i) => (
              <span key={i} className="flex-1 truncate text-center font-mono text-[10px] text-faint" title={b.label}>
                {b.label}
              </span>
            ))}
          </div>
          <div className="mt-0.5 text-right font-mono text-[10px] text-faint">{insight.chart.unit}</div>
        </div>
      )}

      {insight.suggestion && (
        <p className="mt-3 flex items-start gap-1.5 border-t border-line pt-3 text-[13px]">
          <ArrowRight size={14} className="mt-0.5 shrink-0 text-accent" />
          {insight.suggestion}
        </p>
      )}
    </article>
  );
}

/** Responsive grid of cards; shows the first `initial`, rest behind a toggle. */
export function InsightGrid({ items, initial = 4, onToggle, expanded }: { items: Insight[]; initial?: number; expanded: boolean; onToggle: () => void }) {
  const shown = expanded ? items : items.slice(0, initial);
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        {shown.map((i) => (
          <InsightCard key={i.id} insight={i} />
        ))}
      </div>
      {items.length > initial && (
        <button onClick={onToggle} className="label mt-3 hover:text-fg">
          {expanded ? "Show fewer" : `Show all ${items.length} insights`}
        </button>
      )}
    </>
  );
}
