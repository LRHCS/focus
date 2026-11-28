/**
 * Small component kit, styled after Notion's look: no boxes, hairline
 * dividers, soft hover backgrounds, tag-coloured pills, one blue accent.
 * Colours come from the CSS variables in index.css (light + dark).
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
} from "react";
import { ChevronDown, type LucideIcon } from "lucide-react";
import { rules, type RuleCategory, type Unclassified } from "../lib/rules";
import { formatDuration, type Category } from "../lib/session";

// ---------- categories ----------

export const CATEGORY_LABEL: Record<Category, string> = {
  learning: "Learning",
  neutral: "Neutral",
  distraction: "Distraction",
  idle: "Idle",
};

const TAG_VARS: Record<Category, [bg: string, fg: string, bar: string]> = {
  learning: ["var(--tag-green-bg)", "var(--tag-green-fg)", "var(--bar-green)"],
  neutral: ["var(--tag-gray-bg)", "var(--tag-gray-fg)", "var(--bar-gray)"],
  distraction: ["var(--tag-red-bg)", "var(--tag-red-fg)", "var(--bar-red)"],
  idle: ["var(--tag-default-bg)", "var(--tag-default-fg)", "var(--bar-default)"],
};

/** Colour for bars / dots of a category. */
export const categoryBar = (c: Category) => TAG_VARS[c][2];

/** Notion-style coloured label. */
export function Tag({ category, children }: { category: Category; children?: ReactNode }) {
  const [bg, fg] = TAG_VARS[category];
  return (
    <span className="inline-flex h-5 items-center rounded px-1.5 text-[13px] leading-none" style={{ background: bg, color: fg }}>
      {children ?? CATEGORY_LABEL[category]}
    </span>
  );
}

/** A select that looks like a tag; the dropdown opens on click. */
export function TagSelect({ value, onChange }: { value: RuleCategory; onChange: (c: RuleCategory) => void }) {
  const [bg, fg] = TAG_VARS[value];
  return (
    <span className="relative inline-flex">
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as RuleCategory)}
        className="h-5 appearance-none rounded pl-1.5 pr-5 text-[13px] leading-none outline-none"
        style={{ background: bg, color: fg }}
      >
        {(["learning", "neutral", "distraction"] as const).map((c) => (
          <option key={c} value={c} className="bg-popover text-fg">
            {CATEGORY_LABEL[c]}
          </option>
        ))}
      </select>
      <ChevronDown size={12} className="pointer-events-none absolute right-1 top-1/2 -translate-y-1/2" style={{ color: fg }} />
    </span>
  );
}

// ---------- layout ----------

/** Big page title with an icon, like the top of a Notion page. */
export function PageHeader({ icon: Icon, title, description }: { icon: LucideIcon; title: string; description?: ReactNode }) {
  return (
    <header className="mb-8">
      <Icon size={44} strokeWidth={1.5} className="mb-3 text-muted" />
      <h1 className="text-[32px] font-bold leading-tight tracking-tight">{title}</h1>
      {description && <p className="mt-1.5 text-muted">{description}</p>}
    </header>
  );
}

/** A titled block separated by a hairline, no box. */
export function Section(props: { title: string; description?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="mt-10 first:mt-0">
      <div className="flex items-end justify-between border-b border-line pb-1.5">
        <h2 className="text-[15px] font-semibold">{props.title}</h2>
        {props.action}
      </div>
      {props.description && <p className="mt-2 text-[13px] text-muted">{props.description}</p>}
      <div className="mt-3">{props.children}</div>
    </section>
  );
}

/** Label + value rows, like page properties in Notion. */
export function Property({ icon: Icon, label, children }: { icon: LucideIcon; label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-[34px] items-center">
      <div className="flex w-48 shrink-0 items-center gap-1.5 text-muted">
        <Icon size={15} strokeWidth={1.75} />
        <span>{label}</span>
      </div>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

// ---------- controls ----------

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  icon?: LucideIcon;
};

export function Button({ variant = "secondary", icon: Icon, className = "", children, ...rest }: ButtonProps) {
  const styles = {
    primary: "bg-accent text-white hover:bg-accent-hover",
    secondary: "border border-line text-fg hover:bg-hover",
    ghost: "text-muted hover:bg-hover hover:text-fg",
    danger: "bg-danger text-white hover:opacity-90",
  }[variant];
  return (
    <button
      {...rest}
      className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-3 text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-40 ${styles} ${className}`}
    >
      {Icon && <Icon size={15} strokeWidth={2} />}
      {children}
    </button>
  );
}

const FIELD =
  "h-8 w-full rounded-md bg-field px-2.5 text-sm text-fg outline-none ring-1 ring-line placeholder:text-faint focus:ring-2 focus:ring-[var(--field-ring)]";

export function TextInput({ className = "", ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...rest} className={`${FIELD} ${className}`} />;
}

export function Select({ className = "", children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <span className={`relative inline-flex ${className}`}>
      <select {...rest} className={`${FIELD} appearance-none pr-7`}>
        {children}
      </select>
      <ChevronDown size={14} className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-muted" />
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
      className={`relative h-[18px] w-[30px] shrink-0 rounded-full transition-colors ${checked ? "bg-accent" : "bg-active"}`}
    >
      <span
        className={`absolute top-[2px] h-[14px] w-[14px] rounded-full bg-white shadow transition-[left] ${
          checked ? "left-[14px]" : "left-[2px]"
        }`}
      />
    </button>
  );
}

/** Segmented control (e.g. timer presets). */
export function Segmented<T extends string | number>(props: {
  options: { value: T; label: string }[];
  value: T | null;
  onChange: (v: T) => void;
}) {
  return (
    <div className="inline-flex rounded-md bg-field p-0.5 ring-1 ring-line">
      {props.options.map((o) => (
        <button
          key={String(o.value)}
          onClick={() => props.onChange(o.value)}
          className={`h-7 rounded px-3 text-sm transition-colors ${
            props.value === o.value ? "bg-page font-medium text-fg shadow-sm" : "text-muted hover:text-fg"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ---------- confirm dialog (replaces the browser's confirm()) ----------

type ConfirmRequest = { title: string; message: string; confirmLabel: string; danger: boolean; resolve: (ok: boolean) => void };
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
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay)]" onClick={() => close(false)}>
          <div className="w-[380px] rounded-xl bg-popover p-5 shadow-2xl ring-1 ring-line" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-[15px] font-semibold">{req.title}</h3>
            <p className="mt-1.5 text-sm text-muted">{req.message}</p>
            <div className="mt-5 flex justify-end gap-2">
              <Button variant="secondary" onClick={() => close(false)}>
                Cancel
              </Button>
              <Button variant={req.danger ? "danger" : "primary"} onClick={() => close(true)} autoFocus>
                {req.confirmLabel}
              </Button>
            </div>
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
  if (items.length === 0) return <p className="py-1 text-muted">Everything is classified.</p>;
  return (
    <ul>
      {items.map((u) => (
        <li key={`${u.kind}:${u.pattern}`} className="-mx-2 flex h-9 items-center gap-3 rounded-md px-2 hover:bg-hover">
          <span className="min-w-0 flex-1 truncate" title={u.pattern}>
            {u.pattern}
            <span className="ml-2 text-[13px] text-faint">{u.kind === "app" ? "App" : "Site"}</span>
          </span>
          <span className="w-16 text-right text-[13px] text-muted">{formatDuration(u.ms)}</span>
          <span className="flex gap-1">
            {(["learning", "neutral", "distraction"] as const).map((c) => (
              <button key={c} onClick={() => classify(u, c)} className="rounded opacity-80 hover:opacity-100" title={`Mark as ${CATEGORY_LABEL[c]}`}>
                <Tag category={c} />
              </button>
            ))}
          </span>
        </li>
      ))}
    </ul>
  );
}
