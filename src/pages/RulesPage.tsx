import { useEffect, useState } from "react";
import { Card, CATEGORY_COLOR, CATEGORY_LABEL, UnclassifiedList } from "../components/ui";
import { rules, type Rule, type RuleCategory, type RuleKind } from "../lib/rules";

const CATEGORIES: RuleCategory[] = ["learning", "neutral", "distraction"];

export default function RulesPage() {
  const [list, setList] = useState<Rule[]>([]);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<RuleKind | "all">("all");
  const [showSystem, setShowSystem] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0); // bump to refresh the unclassified list

  const load = () => rules.list().then(setList);
  useEffect(() => {
    load();
  }, []);

  /** Run a change, then refresh everything (or show why it failed). */
  const run = async (action: Promise<unknown>) => {
    try {
      await action;
      setError(null);
    } catch (e) {
      setError(String(e));
    }
    await load();
    setVersion((v) => v + 1);
  };

  const shown = list.filter(
    (r) =>
      (showSystem || !r.is_system) &&
      (kind === "all" || r.kind === kind) &&
      r.pattern.includes(query.trim().toLowerCase()),
  );

  return (
    <div className="space-y-6">
      <Card title="Unclassified">
        <p className="-mt-2 mb-3 text-sm text-slate-500">
          Apps and sites you used that no rule covers yet. They count as Neutral and are blocked during focus.
        </p>
        <UnclassifiedList key={version} sessionId={null} onChange={load} />
      </Card>

      <Card title="Rules">
        <p className="-mt-2 mb-4 text-sm text-slate-500">
          <code>ethz.ch</code> also covers its subdomains; <code>*</code> matches anything. The most specific rule
          wins. Changing a rule also updates past sessions.
        </p>

        <AddRule onAdd={(r) => run(rules.save({ id: null, ...r }))} />
        {error && <p className="mt-2 text-sm text-red-400">{error}</p>}

        <div className="mt-6 flex flex-wrap items-center gap-3 text-sm">
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search…"
            className="w-48 rounded bg-slate-800 px-3 py-1.5"
          />
          <select
            value={kind}
            onChange={(e) => setKind(e.target.value as RuleKind | "all")}
            className="rounded bg-slate-800 px-2 py-1.5"
          >
            <option value="all">Apps and sites</option>
            <option value="app">Apps</option>
            <option value="domain">Sites</option>
          </select>
          <label className="flex items-center gap-2 text-slate-400">
            <input type="checkbox" checked={showSystem} onChange={(e) => setShowSystem(e.target.checked)} />
            Show system rules
          </label>
          <span className="ml-auto text-slate-500">{shown.length} rules</span>
        </div>

        <table className="mt-3 w-full text-left text-sm">
          <thead className="text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="py-2">Pattern</th>
              <th>Type</th>
              <th>Category</th>
              <th title="Allowed during focus phases (otherwise blocked from milestone 6 on)">Allowed in focus</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <RuleRow
                key={r.id}
                rule={r}
                onSave={(changes) =>
                  run(
                    rules.save({
                      id: r.id,
                      kind: r.kind,
                      pattern: changes.pattern ?? r.pattern,
                      category: changes.category ?? r.category,
                      allowedInFocus: changes.allowed ?? r.allowed_in_focus,
                    }),
                  )
                }
                onDelete={() => {
                  const warning = r.is_system
                    ? `"${r.pattern}" is a system rule. Without it, this app may get blocked during focus. Delete anyway?`
                    : `Delete the rule for "${r.pattern}"?`;
                  if (confirm(warning)) run(rules.remove(r.id));
                }}
              />
            ))}
          </tbody>
        </table>
      </Card>
    </div>
  );
}

function AddRule({ onAdd }: { onAdd: (r: { kind: RuleKind; pattern: string; category: RuleCategory; allowedInFocus: boolean }) => void }) {
  const [kind, setKind] = useState<RuleKind>("domain");
  const [pattern, setPattern] = useState("");
  const [category, setCategory] = useState<RuleCategory>("learning");
  const [allowed, setAllowed] = useState(true);

  const add = () => {
    if (!pattern.trim()) return;
    onAdd({ kind, pattern, category, allowedInFocus: allowed });
    setPattern("");
  };

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <select value={kind} onChange={(e) => setKind(e.target.value as RuleKind)} className="rounded bg-slate-800 px-2 py-1.5">
        <option value="domain">Site</option>
        <option value="app">App</option>
      </select>
      <input
        value={pattern}
        onChange={(e) => setPattern(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && add()}
        placeholder={kind === "domain" ? "overleaf.com or *.ethz.ch" : "zotero.exe"}
        className="flex-1 rounded bg-slate-800 px-3 py-1.5"
      />
      <select
        value={category}
        onChange={(e) => {
          const c = e.target.value as RuleCategory;
          setCategory(c);
          setAllowed(c === "learning"); // sensible default, can still be changed
        }}
        className="rounded bg-slate-800 px-2 py-1.5"
      >
        {CATEGORIES.map((c) => (
          <option key={c} value={c}>
            {CATEGORY_LABEL[c]}
          </option>
        ))}
      </select>
      <label className="flex items-center gap-1.5 text-slate-400">
        <input type="checkbox" checked={allowed} onChange={(e) => setAllowed(e.target.checked)} />
        Allowed in focus
      </label>
      <button onClick={add} className="rounded bg-rose-600 px-3 py-1.5 font-medium hover:bg-rose-500">
        Add
      </button>
    </div>
  );
}

function RuleRow(props: {
  rule: Rule;
  onSave: (changes: { pattern?: string; category?: RuleCategory; allowed?: boolean }) => void;
  onDelete: () => void;
}) {
  const { rule } = props;
  const [pattern, setPattern] = useState(rule.pattern);
  useEffect(() => setPattern(rule.pattern), [rule.pattern]);

  return (
    <tr className="border-t border-slate-800">
      <td className="py-1.5 pr-2">
        <input
          value={pattern}
          onChange={(e) => setPattern(e.target.value)}
          onBlur={() => pattern !== rule.pattern && props.onSave({ pattern })}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          className="w-full rounded bg-transparent px-1 py-0.5 hover:bg-slate-800 focus:bg-slate-800"
        />
      </td>
      <td className="text-slate-400">
        {rule.kind === "app" ? "App" : "Site"}
        {rule.is_system && <span className="ml-1 text-xs text-slate-500">(system)</span>}
      </td>
      <td>
        <span className={`mr-1.5 inline-block h-2 w-2 rounded-full ${CATEGORY_COLOR[rule.category]}`} />
        <select
          value={rule.category}
          onChange={(e) => props.onSave({ category: e.target.value as RuleCategory })}
          className="rounded bg-transparent py-0.5 hover:bg-slate-800"
        >
          {CATEGORIES.map((c) => (
            <option key={c} value={c} className="bg-slate-900">
              {CATEGORY_LABEL[c]}
            </option>
          ))}
        </select>
      </td>
      <td>
        <input
          type="checkbox"
          checked={rule.allowed_in_focus}
          onChange={(e) => props.onSave({ allowed: e.target.checked })}
        />
      </td>
      <td className="text-right">
        <button onClick={props.onDelete} className="rounded px-2 py-0.5 text-slate-500 hover:bg-slate-800 hover:text-red-400">
          Delete
        </button>
      </td>
    </tr>
  );
}
