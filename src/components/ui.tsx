import { useEffect, useState, type ReactNode } from "react";
import { rules, type RuleCategory, type Unclassified } from "../lib/rules";
import { formatDuration, type Category } from "../lib/session";

export const CATEGORY_COLOR: Record<Category, string> = {
  learning: "bg-emerald-500",
  neutral: "bg-slate-400",
  distraction: "bg-rose-500",
  idle: "bg-zinc-600",
};

export const CATEGORY_LABEL: Record<Category, string> = {
  learning: "Learning",
  neutral: "Neutral",
  distraction: "Distraction",
  idle: "Idle",
};

export function Card({ title, children, className = "" }: { title?: string; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-lg border border-slate-800 bg-slate-900 p-6 ${className}`}>
      {title && <h2 className="mb-4 text-lg font-medium">{title}</h2>}
      {children}
    </section>
  );
}

export function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-0.5">{value}</dd>
    </div>
  );
}

export function NumberField(props: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="block flex-1 text-sm text-slate-400">
      {props.label}
      <input
        type="number"
        min={props.min}
        max={props.max}
        value={props.value}
        onChange={(e) => props.onChange(Number(e.target.value))}
        className="mt-1 block w-full rounded bg-slate-800 px-3 py-2 text-slate-100"
      />
    </label>
  );
}

/**
 * Apps / sites no rule matches yet, with one-click buttons to classify them.
 * `sessionId` limits the list to one session (report); null = everything.
 */
export function UnclassifiedList({ sessionId, onChange }: { sessionId: number | null; onChange?: () => void }) {
  const [items, setItems] = useState<Unclassified[] | null>(null);
  const load = () => rules.unclassified(sessionId).then(setItems);
  useEffect(() => {
    load();
  }, [sessionId]);

  const classify = async (u: Unclassified, category: RuleCategory) => {
    await rules.classify(u.kind, u.pattern, category);
    await load();
    onChange?.();
  };

  if (!items) return null;
  if (items.length === 0) return <p className="text-sm text-slate-500">Everything is classified.</p>;
  return (
    <ul className="space-y-1 text-sm">
      {items.map((u) => (
        <li key={`${u.kind}:${u.pattern}`} className="flex items-center gap-2">
          <span className="flex-1 truncate" title={u.pattern}>
            {u.pattern} <span className="text-xs text-slate-500">({u.kind})</span>
          </span>
          <span className="w-16 text-right text-slate-400">{formatDuration(u.ms)}</span>
          {(["learning", "neutral", "distraction"] as const).map((c) => (
            <button
              key={c}
              onClick={() => classify(u, c)}
              className="rounded bg-slate-800 px-2 py-0.5 text-xs hover:bg-slate-700"
            >
              <span className={`mr-1 inline-block h-2 w-2 rounded-full ${CATEGORY_COLOR[c]}`} />
              {CATEGORY_LABEL[c]}
            </button>
          ))}
        </li>
      ))}
    </ul>
  );
}
