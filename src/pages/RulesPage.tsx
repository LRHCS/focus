import { useEffect, useState } from "react";
import { AppWindow, Globe, Plus, Search, Trash2 } from "lucide-react";
import { AutoRulesList, Button, CATEGORY_LABEL, PageHeader, Section, Select, Switch, TagSelect, TextInput, UnclassifiedList, useConfirm } from "../components/ui";
import { rules, type Rule, type RuleCategory, type RuleKind } from "../lib/rules";

export default function RulesPage() {
  const [list, setList] = useState<Rule[]>([]);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<RuleKind | "all">("all");
  const [showSystem, setShowSystem] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0); // bump to refresh the unclassified list
  const confirm = useConfirm();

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

  const remove = async (r: Rule) => {
    const ok = await confirm({
      title: `Delete rule "${r.pattern}"?`,
      message: r.is_system
        ? "This is a system rule. Without it, this app may get blocked during focus."
        : "Past sessions will be re-categorised without it.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (ok) run(rules.remove(r.id));
  };

  const shown = list.filter(
    (r) => (showSystem || !r.is_system) && (kind === "all" || r.kind === kind) && r.pattern.includes(query.trim().toLowerCase()),
  );
  const count = (c: RuleCategory) => list.filter((r) => !r.is_system && r.category === c).length;

  return (
    <>
      <PageHeader
        index="05"
        section="Rules"
        title="What counts as learning"
        description={
          <>
            <code className="font-mono text-[13px] text-fg">ethz.ch</code> covers its subdomains,{" "}
            <code className="font-mono text-[13px] text-fg">*</code> matches anything, the most specific rule wins. Changes update past
            sessions too.
          </>
        }
      />

      <div className="mb-12 flex gap-8 font-mono">
        {(["learning", "neutral", "distraction"] as const).map((c) => (
          <div key={c}>
            <div className="text-[26px] font-medium leading-none tabular-nums" style={{ color: `var(--cat-${c})` }}>
              {String(count(c)).padStart(2, "0")}
            </div>
            <div className="label mt-1.5">{CATEGORY_LABEL[c]}</div>
          </div>
        ))}
      </div>

      <AutoRulesList key={`auto-${version}`} onChange={() => run(Promise.resolve())} />

      <Section title="Unclassified" description="Apps and sites you used that no rule covers and Focus couldn't guess. They count as Neutral and aren't blocked.">
        <UnclassifiedList key={version} sessionId={null} onChange={load} />
      </Section>

      <Section title="New rule">
        <AddRule onAdd={(r) => run(rules.save({ id: null, ...r }))} />
        {error && <p className="mt-2 text-[13px] text-danger">{error}</p>}
      </Section>

      <Section
        title={`All rules · ${shown.length}`}
        action={
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />
              <TextInput value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" className="h-8 w-40 pl-8 text-[13px]" />
            </div>
            <Select value={kind} onChange={(e) => setKind(e.target.value as RuleKind | "all")} className="w-28 [&_select]:h-8 [&_select]:text-[13px]">
              <option value="all">All types</option>
              <option value="app">Apps</option>
              <option value="domain">Sites</option>
            </Select>
            <label className="label ml-1 flex items-center gap-2">
              <Switch checked={showSystem} onChange={setShowSystem} label="Show system rules" />
              System
            </label>
          </div>
        }
      >
        <table className="w-full border-y border-line text-left">
          <thead>
            <tr className="border-b border-line">
              <th className="label h-9 pl-1 font-medium">Pattern</th>
              <th className="label w-24 font-medium">Type</th>
              <th className="label w-36 font-medium">Category</th>
              <th className="label w-32 font-medium" title="Allowed during focus; everything else gets blocked (milestone 6)">
                In focus
              </th>
              <th className="w-10" />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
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
                onDelete={() => remove(r)}
              />
            ))}
          </tbody>
        </table>
        {shown.length === 0 && <p className="py-4 text-[13px] text-muted">No rules match.</p>}
      </Section>
    </>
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
    <div className="flex flex-wrap items-center gap-2">
      <Select value={kind} onChange={(e) => setKind(e.target.value as RuleKind)} className="w-24">
        <option value="domain">Site</option>
        <option value="app">App</option>
      </Select>
      <TextInput
        value={pattern}
        onChange={(e) => setPattern(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && add()}
        placeholder={kind === "domain" ? "overleaf.com  ·  *.ethz.ch" : "zotero.exe"}
        className="min-w-48 flex-1 font-mono text-[13px]"
      />
      <Select
        value={category}
        onChange={(e) => {
          const c = e.target.value as RuleCategory;
          setCategory(c);
          setAllowed(c === "learning"); // sensible default, can still be changed
        }}
        className="w-32"
      >
        {(["learning", "neutral", "distraction"] as const).map((c) => (
          <option key={c} value={c}>
            {CATEGORY_LABEL[c]}
          </option>
        ))}
      </Select>
      <label className="label flex items-center gap-2 px-1">
        <Switch checked={allowed} onChange={setAllowed} label="Allowed in focus" />
        In focus
      </label>
      <Button variant="primary" icon={Plus} onClick={add} className="h-9">
        Add
      </Button>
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
  const KindIcon = rule.kind === "app" ? AppWindow : Globe;

  return (
    <tr className="group hover:bg-hover">
      <td className="py-1 pr-2">
        <input
          value={pattern}
          onChange={(e) => setPattern(e.target.value)}
          onBlur={() => pattern !== rule.pattern && props.onSave({ pattern })}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          className="h-7 w-full rounded-[3px] border border-transparent bg-transparent px-1 font-mono text-[13px] outline-none focus:border-accent focus:bg-panel-2"
        />
      </td>
      <td className="text-muted">
        <span className="flex items-center gap-1.5 text-[12.5px]">
          <KindIcon size={13} strokeWidth={1.75} />
          {rule.kind === "app" ? "App" : "Site"}
          {rule.is_system && <span className="label text-faint">sys</span>}
        </span>
      </td>
      <td>
        <TagSelect value={rule.category} onChange={(category) => props.onSave({ category })} />
      </td>
      <td>
        <Switch checked={rule.allowed_in_focus} onChange={(allowed) => props.onSave({ allowed })} label="Allowed in focus" />
      </td>
      <td className="pr-1 text-right">
        <button
          onClick={props.onDelete}
          className="rounded-[3px] p-1 text-faint opacity-0 transition-opacity hover:text-danger focus-visible:opacity-100 group-hover:opacity-100"
          aria-label={`Delete ${rule.pattern}`}
        >
          <Trash2 size={14} />
        </button>
      </td>
    </tr>
  );
}
