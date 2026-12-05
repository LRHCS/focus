/**
 * Component kit for the "Night lab" look: hairline frames, mono labels,
 * one lime accent. Colours come from the CSS variables in index.css.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type SelectHTMLAttributes,
} from "react";
import { ChevronDown, type LucideIcon } from "lucide-react";
import { rules, type Rule, type RuleCategory, type Unclassified } from "../lib/rules";
import { formatDuration, type Category } from "../lib/session";

// ---------- categories ----------

export const CATEGORY_LABEL: Record<Category, string> = {
  learning: "Learning",
  neutral: "Neutral",
  distraction: "Distraction",
  idle: "Idle",
};

/** CSS colour of a category, for bars and dots. */
export const categoryColor = (c: Category) => `var(--cat-${c})`;

/** Tinted outline + text in the given colour, e.g. for tags. */
const tint = (color: string) => ({
  color,
  borderColor: `color-mix(in srgb, ${color} 45%, transparent)`,
  background: `color-mix(in srgb, ${color} 9%, transparent)`,
});

/** Small mono pill with a dot: "● LEARNING". The dot carries the colour; the
 *  text stays in text colour (readable, and never colour-only). */
export function Tag({ category }: { category: Category }) {
  return (
    <span
      className="inline-flex h-5 items-center gap-1.5 rounded-sm border px-1.5 font-mono text-[10.5px] font-medium uppercase tracking-wider text-fg"
      style={{ ...tint(categoryColor(category)), color: undefined }}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${category === "idle" ? "hatch" : ""}`} style={{ background: category === "idle" ? undefined : categoryColor(category) }} />
      {CATEGORY_LABEL[category]}
    </span>
  );
}

/** A select that looks like a Tag. */
export function TagSelect({ value, onChange }: { value: RuleCategory; onChange: (c: RuleCategory) => void }) {
  return (
    <span className="relative inline-flex">
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as RuleCategory)}
        className="h-5 appearance-none rounded-sm border pl-1.5 pr-5 font-mono text-[10.5px] font-medium uppercase tracking-wider outline-none"
        style={{ ...tint(categoryColor(value)), color: "var(--fg)" }}
      >
        {(["learning", "neutral", "distraction"] as const).map((c) => (
          <option key={c} value={c} className="bg-panel text-fg normal-case">
            {CATEGORY_LABEL[c]}
          </option>
        ))}
      </select>
      <ChevronDown size={11} className="pointer-events-none absolute right-1 top-1/2 -translate-y-1/2 text-muted" />
    </span>
  );
}

// ---------- layout ----------

/** "01 / SESSION" + title. */
export function PageHeader(props: { index: string; section: string; title: string; description?: ReactNode; action?: ReactNode }) {
  return (
    <header className="mb-10 flex items-end gap-6">
      <div className="min-w-0 flex-1">
        <div className="label">
          <span className="text-accent">{props.index}</span> / {props.section}
        </div>
        <h1 className="mt-2 text-[28px] font-semibold leading-tight tracking-tight">{props.title}</h1>
        {props.description && <p className="mt-2 max-w-xl text-muted">{props.description}</p>}
      </div>
      {props.action}
    </header>
  );
}

/** Section with a ruled mono heading: "TITLE ───────────". */
export function Section(props: { title: string; description?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-12 first:mt-0">
      <div className="flex items-center gap-3">
        <h2 className="label shrink-0">{props.title}</h2>
        <span className="h-px flex-1 bg-line" />
        {props.action}
      </div>
      {props.description && <p className="mt-2 text-[13px] text-muted">{props.description}</p>}
      <div className="mt-4">{props.children}</div>
    </section>
  );
}

/** Framed surface with small corner ticks, like a panel on an instrument. */
export function Panel({ children, className = "" }: { children: ReactNode; className?: string }) {
  const tick = "pointer-events-none absolute h-2 w-2 border-line-strong";
  return (
    <div className={`relative rounded-[3px] border border-line bg-panel ${className}`}>
      <span className={`${tick} -left-px -top-px border-l border-t`} />
      <span className={`${tick} -right-px -top-px border-r border-t`} />
      <span className={`${tick} -bottom-px -left-px border-b border-l`} />
      <span className={`${tick} -bottom-px -right-px border-b border-r`} />
      {children}
    </div>
  );
}

/** A measured value: mono label on top, big mono number below. */
export function Readout({ label, value, unit, sub }: { label: string; value: ReactNode; unit?: string; sub?: ReactNode }) {
  return (
    <div className="px-4 py-3.5">
      <div className="label">{label}</div>
      <div className="mt-1.5 font-mono text-[22px] font-medium leading-none tabular-nums">
        {value}
        {unit && <span className="ml-1 text-[13px] text-muted">{unit}</span>}
      </div>
      {sub && <div className="mt-1.5 text-[12px] text-muted">{sub}</div>}
    </div>
  );
}

/** Form field: label above the control (easier to scan than side-by-side). */
export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      <div className="mt-2">{children}</div>
      {hint && <span className="mt-1.5 block text-[12px] text-faint">{hint}</span>}
    </label>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-5 items-center rounded-sm border border-line bg-panel-2 px-1.5 font-mono text-[11px] text-muted">
      {children}
    </kbd>
  );
}

// ---------- controls ----------

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  icon?: LucideIcon;
  size?: "md" | "lg";
};

export function Button({ variant = "secondary", icon: Icon, size = "md", className = "", children, ...rest }: ButtonProps) {
  const styles = {
    primary: "bg-accent text-accent-ink hover:brightness-110 shadow-[0_0_24px_-6px_var(--accent-glow)]",
    secondary: "border border-line-strong text-fg hover:bg-hover",
    ghost: "text-muted hover:bg-hover hover:text-fg",
    danger: "bg-danger text-white hover:brightness-110",
  }[variant];
  const sizes = size === "lg" ? "h-10 px-5 text-[14px]" : "h-8 px-3 text-[13px]";
  return (
    <button
      {...rest}
      className={`inline-flex items-center justify-center gap-2 rounded-[3px] font-medium transition disabled:pointer-events-none disabled:opacity-35 ${sizes} ${styles} ${className}`}
    >
      {Icon && <Icon size={15} strokeWidth={2} />}
      {children}
    </button>
  );
}

const FIELD =
  "h-9 w-full rounded-[3px] border border-line bg-panel-2 px-3 text-[14px] text-fg outline-none transition-colors placeholder:text-faint hover:border-line-strong focus:border-accent";

export function TextInput({ className = "", ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...rest} className={`${FIELD} ${className}`} />;
}

export function Select({ className = "", children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={`relative inline-flex ${className}`}>
      <select {...rest} className={`${FIELD} appearance-none pr-8`}>
        {children}
      </select>
      <ChevronDown size={14} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-muted" />
    </span>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative h-[18px] w-8 shrink-0 rounded-[3px] border transition-colors ${
        checked ? "border-fg bg-fg" : "border-line-strong bg-panel-2"
      }`}
    >
      {/* Neutral on purpose: lime is kept for the one thing that matters on a screen. */}
      <span
        className={`absolute top-[2px] h-3 w-3 rounded-[2px] transition-[left] ${
          checked ? "left-[16px] bg-page" : "left-[2px] bg-muted"
        }`}
      />
    </button>
  );
}

/** Row of mono chips, one selected. */
export function Segmented<T extends string>(props: { options: { value: T; label: string }[]; value: T | null; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex gap-1">
      {props.options.map((o) => {
        const on = props.value === o.value;
        return (
          <button
            key={o.value}
            onClick={() => props.onChange(o.value)}
            className={`h-8 rounded-[3px] border px-3 font-mono text-[12.5px] tabular-nums transition-colors ${
              on ? "border-accent bg-accent-soft text-accent" : "border-line text-muted hover:border-line-strong hover:text-fg"
            }`}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Underlined tab bar (ARIA tabs: ←/→ move between tabs). The page renders the
 * panel for `value` itself.
 */
export function Tabs<T extends string>(props: { tabs: { value: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  const onKey = (e: ReactKeyboardEvent, i: number) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = props.tabs[(i + step + props.tabs.length) % props.tabs.length];
    props.onChange(next.value);
    document.getElementById(`tab-${next.value}`)?.focus();
  };
  return (
    <div role="tablist" className="sticky top-0 z-10 -mx-1 mb-8 flex gap-1 border-b border-line bg-page/90 px-1 backdrop-blur">
      {props.tabs.map((t, i) => {
        const on = t.value === props.value;
        return (
          <button
            key={t.value}
            id={`tab-${t.value}`}
            role="tab"
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            onClick={() => props.onChange(t.value)}
            onKeyDown={(e) => onKey(e, i)}
            className={`relative -mb-px h-10 px-3 text-[13.5px] transition-colors ${
              on ? "border-b-2 border-accent text-fg" : "border-b-2 border-transparent text-muted hover:text-fg"
            }`}
          >
            {t.label}
          </button>
        );
      })}
    </div>
  );
}

/** useState that's remembered across restarts (per PC). Storage can be unavailable, so it's guarded. */
export function useRemembered<T extends string>(key: string, fallback: T, allowed: readonly T[]): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const v = localStorage.getItem(key) as T | null;
      return v && allowed.includes(v) ? v : fallback;
    } catch {
      return fallback;
    }
  });
  const set = (v: T) => {
    setValue(v);
    try {
      localStorage.setItem(key, v);
    } catch {
      /* not critical */
    }
  };
  return [value, set];
}

// ---------- confirm dialog (replaces the browser's confirm()) ----------

type ConfirmRequest = { title: string; message: string; confirmLabel: string; cancelLabel?: string; danger: boolean; resolve: (ok: boolean) => void };
const ConfirmContext = createContext<(r: Omit<ConfirmRequest, "resolve">) => Promise<boolean>>(async () => false);

export const useConfirm = () => useContext(ConfirmContext);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const [req, setReq] = useState<ConfirmRequest | null>(null);
  const ask = useCallback(
    (r: Omit<ConfirmRequest, "resolve">) => new Promise<boolean>((resolve) => setReq({ ...r, resolve })),
    [],
  );
  const close = (ok: boolean) => {
    req?.resolve(ok);
    setReq(null);
  };

  useEffect(() => {
    if (!req) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <ConfirmContext.Provider value={ask}>
      {children}
      {req && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay)] backdrop-blur-[2px]" onClick={() => close(false)}>
          <div onClick={(e) => e.stopPropagation()} className="w-[400px]">
            <Panel className="p-5 shadow-2xl">
              <div className="label">{req.danger ? "Confirm · destructive" : "Confirm"}</div>
              <h3 className="mt-2 text-[16px] font-semibold">{req.title}</h3>
              <p className="mt-1.5 text-[13px] text-muted">{req.message}</p>
              <div className="mt-6 flex justify-end gap-2">
                <Button variant="ghost" onClick={() => close(false)}>
                  {req.cancelLabel ?? "Cancel"} <Kbd>Esc</Kbd>
                </Button>
                <Button variant={req.danger ? "danger" : "primary"} onClick={() => close(true)} autoFocus>
                  {req.confirmLabel}
                </Button>
              </div>
            </Panel>
          </div>
        </div>
      )}
    </ConfirmContext.Provider>
  );
}

// ---------- unclassified apps / sites ----------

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
  if (items.length === 0)
    return (
      <p className="flex items-center gap-2 text-[13px] text-muted">
        <span className="h-1.5 w-1.5 rounded-full bg-accent" /> Everything is classified.
      </p>
    );
  return (
    <ul className="divide-y divide-line border-y border-line">
      {items.map((u) => (
        <li key={`${u.kind}:${u.pattern}`} className="flex h-10 items-center gap-3 px-1 hover:bg-hover">
          <span className="min-w-0 flex-1 truncate font-mono text-[13px]" title={u.pattern}>
            {u.pattern}
          </span>
          <span className="label w-10 text-right">{u.kind === "app" ? "app" : "site"}</span>
          <span className="w-16 text-right font-mono text-[12px] tabular-nums text-muted">{formatDuration(u.ms)}</span>
          <span className="flex gap-1">
            {(["learning", "neutral", "distraction"] as const).map((c) => (
              <button key={c} onClick={() => classify(u, c)} className="opacity-70 transition-opacity hover:opacity-100" title={`Mark as ${CATEGORY_LABEL[c]}`}>
                <Tag category={c} />
              </button>
            ))}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Rules the app guessed for apps and sites you used (guess.rs): change any
 * that's wrong, or accept them all. Renders nothing when there are none.
 */
export function AutoRulesList({ onChange }: { onChange?: () => void }) {
  const [items, setItems] = useState<Rule[] | null>(null);
  const load = () => rules.list().then((all) => setItems(all.filter((r) => r.auto && !r.is_system)));
  useEffect(() => {
    load();
  }, []);
  const after = async (action: Promise<unknown>) => {
    await action;
    await load();
    onChange?.();
  };

  if (!items?.length) return null;
  return (
    <section className="mt-12">
      <div className="flex items-end gap-4">
        <div className="flex-1">
          <h2 className="label">Tagged by Focus · {items.length}</h2>
          <p className="mt-1 text-[13px] text-muted">Focus guessed these for you. Click a different tag to change one, or accept them all.</p>
        </div>
        <Button variant="primary" onClick={() => after(rules.confirmAuto())}>
          Looks right
        </Button>
      </div>
      <ul className="mt-4 divide-y divide-line border-y border-line">
        {items.map((r) => (
          <li key={r.id} className="flex h-10 items-center gap-3 px-1 hover:bg-hover">
            <span className="min-w-0 flex-1 truncate font-mono text-[13px]" title={r.pattern}>
              {r.pattern}
            </span>
            <span className="label w-10 text-right">{r.kind === "app" ? "app" : "site"}</span>
            <span className="flex gap-1">
              {(["learning", "neutral", "distraction"] as const).map((c) => (
                <button
                  key={c}
                  onClick={() => after(rules.classify(r.kind, r.pattern, c))}
                  className={`transition-opacity ${c === r.category ? "" : "opacity-30 hover:opacity-100"}`}
                  title={c === r.category ? `Focus's guess: ${CATEGORY_LABEL[c]}` : `Change to ${CATEGORY_LABEL[c]}`}
                >
                  <Tag category={c} />
                </button>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Rows separated by hairlines. */
export function Rows({ children }: { children: ReactNode }) {
  return <div className="divide-y divide-line border-y border-line">{children}</div>;
}

/** Label + description on the left, control on the right. */
export function Row({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: ReactNode }) {
  return (
    <div className="flex items-center gap-8 px-1 py-4">
      <div className="min-w-0 flex-1">
        <div className="font-medium">{label}</div>
        {hint && <div className="mt-1 max-w-md text-[12.5px] text-muted">{hint}</div>}
        {error && <div className="mt-1 text-[12.5px] text-danger">{error}</div>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}
