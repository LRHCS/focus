import { useEffect, useState } from "react";
import { AppWindow, CheckSquare, Globe, Plus, Search, ShieldCheck, Tags, Trash2, Type } from "lucide-react";
import { Button, CATEGORY_LABEL, PageHeader, Section, Select, Switch, TagSelect, TextInput, UnclassifiedList, useConfirm } from "../components/ui";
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

  return (
    <>
      <PageHeader
        icon={ShieldCheck}
        title="Rules"
        description={
          <>
            Decide what counts as Learning. <code className="rounded bg-hover px-1 text-[13px]">ethz.ch</code> also covers its
            subdomains, <code className="rounded bg-hover px-1 text-[13px]">*</code> matches anything, the most specific rule
            wins. Changes also update past sessions.
          </>
        }
      />

      <Section title="Unclassified" description="Apps and sites you used that no rule covers yet. They count as Neutral and are blocked during focus.">
        <UnclassifiedList key={version} sessionId={null} onChange={load} />
      </Section>

      <Section title="Add a rule">
        <AddRule onAdd={(r) => run(rules.save({ id: null, ...r }))} />
        {error && <p className="mt-2 text-sm text-danger">{error}</p>}
      </Section>

      <section className="mt-10">
        <div className="flex items-center gap-2 border-b border-line pb-2">
          <h2 className="mr-auto text-[15px] font-semibold">
            All rules <span className="font-normal text-muted">{shown.length}</span>
          </h2>
          <div className="relative">
            <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />
            <TextInput value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search" className="w-44 pl-8" />
          </div>
          <Select value={kind} onChange={(e) => setKind(e.target.value as RuleKind | "all")} className="w-32">
            <option value="all">All types</option>
            <option value="app">Apps</option>
            <option value="domain">Sites</option>
          </Select>
          <label className="ml-2 flex items-center gap-2 text-[13px] text-muted">
            <Switch checked={showSystem} onChange={setShowSystem} label="Show system rules" />
            System
          </label>
        </div>

        <table className="w-full text-left">
          <thead>
            <tr className="border-b border-line text-[13px] text-muted">
              <Th icon={Type}>Pattern</Th>
              <Th icon={AppWindow} className="w-24">
                Type
              </Th>
              <Th icon={Tags} className="w-36">
                Category
              </Th>
              <Th icon={CheckSquare} className="w-36" title="Allowed during focus; everything else gets blocked (milestone 6)">
                Allowed in focus
              </Th>
              <th className="w-10" />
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
                onDelete={() => remove(r)}
              />
            ))}
          </tbody>
        </table>
        {shown.length === 0 && <p className="py-4 text-muted">No rules match.</p>}
      </section>
    </>
  );
}

function Th({ icon: Icon, children, className = "", title }: { icon: typeof Type; children: React.ReactNode; className?: string; title?: string }) {
  return (
    <th className={`h-9 font-normal ${className}`} title={title}>
      <span className="flex items-center gap-1.5">
        <Icon size={14} strokeWidth={1.75} />
        {children}
      </span>
    </th>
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
        placeholder={kind === "domain" ? "overleaf.com or *.ethz.ch" : "zotero.exe"}
        className="min-w-48 flex-1"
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
      <label className="flex items-center gap-2 px-1 text-[13px] text-muted">
        <Switch checked={allowed} onChange={setAllowed} label="Allowed in focus" />
        Allowed in focus
      </label>
      <Button variant="primary" icon={Plus} onClick={add}>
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
    <tr className="group border-b border-line hover:bg-hover">
      <td className="py-1 pr-2">
        <input
          value={pattern}
          onChange={(e) => setPattern(e.target.value)}
          onBlur={() => pattern !== rule.pattern && props.onSave({ pattern })}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          className="h-7 w-full rounded bg-transparent px-1.5 outline-none focus:bg-field focus:ring-1 focus:ring-[var(--field-ring)]"
        />
      </td>
      <td className="text-muted">
        <span className="flex items-center gap-1.5 text-[13px]">
          <KindIcon size={14} strokeWidth={1.75} />
          {rule.kind === "app" ? "App" : "Site"}
          {rule.is_system && <span className="text-faint">· system</span>}
        </span>
      </td>
      <td>
        <TagSelect value={rule.category} onChange={(category) => props.onSave({ category })} />
      </td>
      <td>
        <Switch checked={rule.allowed_in_focus} onChange={(allowed) => props.onSave({ allowed })} label="Allowed in focus" />
      </td>
      <td className="text-right">
        <button
          onClick={props.onDelete}
          className="rounded p-1 text-faint opacity-0 transition-opacity hover:bg-active hover:text-danger group-hover:opacity-100"
          aria-label={`Delete ${rule.pattern}`}
        >
          <Trash2 size={15} />
        </button>
      </td>
    </tr>
  );
}
