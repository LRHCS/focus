import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { Copy, Download, Eye, EyeOff, RefreshCw } from "lucide-react";
import { Button, PageHeader, Row, Rows, Section, Segmented, Select, Switch, Tabs, TextInput, useConfirm, useRemembered } from "../components/ui";
import { detectConfig, doneOption, notion, sourceName, type DoneMapping, type NotionConfig, type PropSchema } from "../lib/notion";
import { addDays, dayKey, dayRange } from "../lib/aggregate";
import { DEFAULT_SCORE_CONFIG, withDefaults, type ScoreConfig } from "../lib/score";
import { useScoreSettings, useSetting } from "../lib/settings";
import { iconSvg, styledIconSvg, type IconStyle } from "../lib/icon";
import { ACCENT_PRESETS, broadcastAccent, broadcastIconStyle, isHex, THEMES, useAccent, useIconStyle, type ThemeChoice } from "../lib/theme";
import { useNow } from "../lib/timer";
import AccountSettings from "../lib/social/AccountSettings";
import { useAccount } from "../lib/social/account";
import { auth, configured } from "../lib/social/api";


const TABS = [
  { value: "account", label: "Account" },
  { value: "general", label: "General" },
  { value: "tracking", label: "Tracking" },
  { value: "score", label: "Focus score" },
  { value: "notion", label: "Notion" },
  { value: "data", label: "Data" },
] as const;
type Tab = (typeof TABS)[number]["value"];

export default function SettingsPage() {
  const [tab, setTab] = useRemembered<Tab>("settings-tab", "general", TABS.map((t) => t.value));
  return (
    <>
      <PageHeader index="06" section="Settings" title="Tune the instrument" description="Saved instantly. Defaults are what the app ships with." />
      <Tabs tabs={[...TABS]} value={tab} onChange={setTab} />

      <div role="tabpanel" aria-labelledby={`tab-${tab}`}>
        {tab === "account" && <AccountSettings />}

        {tab === "general" && (
          <>
            <Section title="Appearance">
              <Rows>
                <ThemeRow />
                <AccentRow />
                <IconStyleRow />
              </Rows>
            </Section>

            <Section title="Timer">
              <Rows>
                <NumberRow settingKey="default_focus_min" label="Default focus length" hint="Pre-filled when you start an expedition." fallback={25} min={1} max={180} unit="min" />
                <NumberRow settingKey="default_break_min" label="Default rest length" fallback={5} min={1} max={60} unit="min" />
                <NumberRow settingKey="default_long_rest_min" label="Longer rest length" fallback={20} min={1} max={120} unit="min" />
                <NumberRow
                  settingKey="default_long_rest_after"
                  label="Longer rest after"
                  hint="Minutes of focus since the last longer rest, rounded up to whole stages. 0 = never."
                  fallback={100}
                  min={0}
                  max={600}
                  unit="min"
                />
                <BoolRow settingKey="sound" fallback label="Sound at phase changes" hint="A short chime when a focus stage or a rest ends." />
                <HotkeyRow />
              </Rows>
            </Section>

            <Section title="System">
              <Rows>
                <AutostartRow />
                <NumberRow
                  settingKey="day_start_hour"
                  label="A day starts at"
                  hint="Sessions before this hour count for the day before (late-night studying). 4 = 04:00."
                  fallback={4}
                  min={0}
                  max={12}
                  unit="h"
                />
              </Rows>
            </Section>
          </>
        )}

        {tab === "tracking" && (
          <>
            <Section title="Tracking">
              <Rows>
                <NumberRow
                  settingKey="idle_minutes"
                  label="Idle after"
                  hint="Without keyboard or mouse input. A fullscreen window or a Chrome tab playing sound never counts as idle."
                  fallback={2}
                  min={1}
                  max={30}
                  unit="min"
                />
                <BoolRow
                  settingKey="store_titles"
                  fallback
                  label="Store window titles"
                  hint="Titles can contain file names, chat names or email subjects. Off = only the app name (and in Chrome the site's domain) is saved."
                />
              </Rows>
            </Section>

            <Section title="Chrome extension" description="Lets the app see which site you're on. It only talks to this PC.">
              <Rows>
                <ExtensionSettings />
              </Rows>
            </Section>
          </>
        )}

        {tab === "score" && (
          <Section title="Focus score" description="How the score is computed: see the README. Changes apply to all past sessions too (nothing is stored).">
            <ScoreSettings />
          </Section>
        )}

        {tab === "notion" && (
          <Section
            title="Notion"
            description="Pick tasks from a Notion database for a session and tick them off. The only connection to the internet: it reads task titles, due dates and done state, and sets done. Tracking data never leaves this PC."
          >
            <Rows>
              <NotionSettings />
            </Rows>
          </Section>
        )}

        {tab === "data" && (
          <Section title="Data" description="Everything stays on this PC: %APPDATA%\ch.focus.app (database, plus a daily backup in backups\, last 14 days).">
            <ExportCsv />
          </Section>
        )}
      </div>
    </>
  );
}

function BoolRow(props: { settingKey: string; fallback: boolean; label: string; hint?: string }) {
  const { value, save, error } = useSetting(props.settingKey, props.fallback);
  return (
    <Row label={props.label} hint={props.hint} error={error}>
      <Switch checked={value} onChange={save} label={props.label} />
    </Row>
  );
}

/** Saved when the field loses focus, so half-typed numbers aren't rejected. */
function NumberRow(props: { settingKey: string; label: string; hint?: string; fallback: number; min: number; max: number; unit: string }) {
  const { value, save, error } = useSetting(props.settingKey, props.fallback);
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);

  return (
    <Row label={props.label} hint={props.hint} error={error}>
      <span className="inline-flex items-center gap-2">
        <TextInput
          type="number"
          min={props.min}
          max={props.max}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => Number(draft) !== value && save(Number(draft))}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          className="w-20 text-right font-mono tabular-nums"
        />
        <span className="w-7 font-mono text-[12px] text-faint">{props.unit}</span>
      </span>
    </Row>
  );
}

function HotkeyRow() {
  const { value, save, error } = useSetting("hotkey", "Ctrl+Alt+F");
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const changed = draft.trim() !== value;

  return (
    <Row label="Show / hide timer" hint="Global shortcut, e.g. Ctrl+Alt+F or Ctrl+Shift+P." error={error}>
      <span className="inline-flex items-center gap-2">
        <TextInput value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Enter" && changed && save(draft.trim())} className="w-40 font-mono text-[13px]" />
        <Button variant={changed ? "primary" : "secondary"} disabled={!changed} onClick={() => save(draft.trim())}>
          Save
        </Button>
      </span>
    </Row>
  );
}

type ExtensionInfo = { token: string; port: number; last_report_at: number | null; server_error: string | null };

/** Token for the Chrome extension + whether it's currently reporting. */
function ExtensionSettings() {
  const [info, setInfo] = useState<ExtensionInfo | null>(null);
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  const now = useNow(5000);
  const confirm = useConfirm();

  const load = () => invoke<ExtensionInfo>("get_extension_info").then(setInfo);
  useEffect(() => {
    load();
  }, [now]); // refresh the "last report" status every 5 s

  if (!info) return null;
  const connected = info.last_report_at !== null && now - info.last_report_at < 75_000;
  const copy = async () => {
    await navigator.clipboard.writeText(info.token);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  const regenerate = async () => {
    const ok = await confirm({
      title: "Create a new token?",
      message: "The extension stops working until you paste the new token into its options page.",
      confirmLabel: "Create new token",
      danger: false,
    });
    if (ok) {
      await invoke("regenerate_extension_token");
      load();
    }
  };

  return (
    <>
      <Row label="Status" error={info.server_error}>
        <span className="inline-flex items-center gap-2 text-[13px]">
          <span className={`h-1.5 w-1.5 rounded-full ${connected ? "animate-pulse" : ""}`} style={{ background: connected ? "var(--accent)" : "var(--faint)" }} />
          {connected ? (
            <span className="font-mono text-[12px]">
              ONLINE · {Math.round((now - info.last_report_at!) / 1000)}s ago
            </span>
          ) : (
            <span className="font-mono text-[12px] text-muted">OFFLINE</span>
          )}
        </span>
      </Row>
      <Row label="Token" hint="Paste it into the extension's options page (see README).">
        <span className="inline-flex items-center gap-1">
          <code className="w-64 truncate rounded-[3px] border border-line bg-panel-2 px-2.5 py-1.5 font-mono text-[12px]">
            {shown ? info.token : "•".repeat(32)}
          </code>
          <Button variant="ghost" icon={shown ? EyeOff : Eye} onClick={() => setShown(!shown)} aria-label={shown ? "Hide token" : "Show token"} className="px-2" />
          <Button variant="ghost" icon={Copy} onClick={copy} className="px-2">
            {copied ? "Copied" : ""}
          </Button>
          <Button variant="ghost" icon={RefreshCw} onClick={regenerate} aria-label="New token" className="px-2" />
        </span>
      </Row>
    </>
  );
}

/** The score constants, stored together as one setting. */
function ScoreSettings() {
  const { value, save, error } = useSetting<ScoreConfig>("score_config", DEFAULT_SCORE_CONFIG);
  const cfg = withDefaults(value);
  const set = (patch: Partial<ScoreConfig>) => save({ ...cfg, ...patch });
  const setWeight = (k: keyof ScoreConfig["weights"], v: number) => set({ weights: { ...cfg.weights, [k]: v } });
  const isDefault = JSON.stringify(cfg) === JSON.stringify(DEFAULT_SCORE_CONFIG);

  return (
    <Rows>
      <Row label="Weights" hint="Learning share · distractions · deep focus · blocks. Only their ratio matters." error={error}>
        <span className="inline-flex items-center gap-2">
          {(["learning", "distractions", "deepFocus", "blocks"] as const).map((k) => (
            <ConfigNumber key={k} value={cfg.weights[k]} min={0} max={100} onSave={(v) => setWeight(k, v)} label={k === "deepFocus" ? "deep" : k} />
          ))}
        </span>
      </Row>
      <Row label="Distractions for a zero" hint="This many visits to Distraction apps/sites per focus hour (or more) gives the distraction component 0. Switching between other apps never counts.">
        <ConfigNumber value={cfg.distractionsPerHourForZero} min={1} max={600} onSave={(v) => set({ distractionsPerHourForZero: v })} label="/h" />
      </Row>
      <Row label="Block penalties" hint="Points off the block component per “back to work” and per override.">
        <span className="inline-flex items-center gap-2">
          <ConfigNumber value={cfg.penaltyReturned} min={0} max={100} onSave={(v) => set({ penaltyReturned: v })} label="back" />
          <ConfigNumber value={cfg.penaltyOverrode} min={0} max={100} onSave={(v) => set({ penaltyOverrode: v })} label="override" />
        </span>
      </Row>
      <Row label="Ignore visits shorter than" hint="Quick glances below this don't count as a distraction or break a Learning stretch.">
        <ConfigNumber value={cfg.debounceSec} min={0} max={60} onSave={(v) => set({ debounceSec: v })} label="s" />
      </Row>
      <Row label="Defaults" hint="50 / 20 / 15 / 15 · 12 per hour · 10 / 25 · 5 s">
        <Button variant="secondary" disabled={isDefault} onClick={() => save(DEFAULT_SCORE_CONFIG)}>
          Reset
        </Button>
      </Row>
    </Rows>
  );
}

function ConfigNumber(props: { value: number; min: number; max: number; label: string; onSave: (v: number) => void }) {
  const [draft, setDraft] = useState(String(props.value));
  useEffect(() => setDraft(String(props.value)), [props.value]);
  return (
    <label className="inline-flex flex-col items-end">
      <TextInput
        type="number"
        min={props.min}
        max={props.max}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => Number(draft) !== props.value && props.onSave(Number(draft))}
        onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        className="w-16 text-right font-mono tabular-nums"
      />
      <span className="label mt-1 text-faint">{props.label}</span>
    </label>
  );
}

function AutostartRow() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    invoke<boolean>("get_autostart").then(setEnabled).catch((e) => setError(String(e)));
  }, []);
  const toggle = async (v: boolean) => {
    try {
      await invoke("set_autostart", { enabled: v });
      setEnabled(v);
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  };
  return (
    <Row label="Start with Windows" hint="Starts quietly in the tray when you log in, so the extension is always connected." error={error}>
      <Switch checked={enabled ?? false} onChange={toggle} label="Start with Windows" />
    </Row>
  );
}

type ExportRange = "today" | "7" | "30" | "all" | "custom";
const EXPORT_RANGES: { value: ExportRange; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "all", label: "All" },
  { value: "custom", label: "Custom" },
];

/** Pick a range, pick a folder, get four CSV files (see src-tauri/src/export.rs). */
function ExportCsv() {
  const { dayStartHour } = useScoreSettings();
  const today = dayKey(Date.now(), dayStartHour);
  const [range, setRange] = useState<ExportRange>("today");
  const [from, setFrom] = useState(addDays(today, -6));
  const [to, setTo] = useState(today);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  // Study days → [from, to) in ms, plus a file-name label.
  const bounds = (): [number, number, string] => {
    if (range === "all") return [0, dayRange(today, dayStartHour)[1], `all-until-${today}`];
    if (range === "today") return [...dayRange(today, dayStartHour), today];
    const first = range === "custom" ? from : addDays(today, -(Number(range) - 1));
    const last = range === "custom" ? to : today;
    return [dayRange(first, dayStartHour)[0], dayRange(last, dayStartHour)[1], `${first}_to_${last}`];
  };

  const run = async () => {
    const dir = await openDialog({ directory: true, title: "Choose a folder for the CSV files" });
    if (typeof dir !== "string") return; // cancelled
    const [f, t, label] = bounds();
    try {
      const files = await invoke<string[]>("export_csv", { from: f, to: t, label, dir });
      setResult({ ok: true, text: `Saved ${files.length} files: ${files.map((x) => x.split(/[\\/]/).pop()).join(", ")}` });
    } catch (e) {
      setResult({ ok: false, text: String(e) });
    }
  };

  return (
    <Rows>
      <Row label="Export to CSV" hint="Sessions, phases, events and block attempts — four files, ready for pandas or Excel.">
        <Button variant="primary" icon={Download} onClick={run}>
          Export…
        </Button>
      </Row>
      <div className="px-1 py-4">
        <Segmented options={EXPORT_RANGES} value={range} onChange={setRange} />
        {range === "custom" && (
          <div className="mt-3 flex items-center gap-2 font-mono text-[13px]">
            <TextInput type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="w-40" />
            <span className="text-muted">→</span>
            <TextInput type="date" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} className="w-40" />
          </div>
        )}
        {result && <p className={`mt-3 text-[12.5px] ${result.ok ? "text-muted" : "text-danger"}`}>{result.text}</p>}
      </div>
    </Rows>
  );
}

/** Light / dark / follow Windows, for every window (applied by Rust). */
function ThemeRow() {
  const { value, save, error } = useSetting<ThemeChoice>("theme", "system");
  const labels: Record<ThemeChoice, string> = { system: "Windows", light: "Light", dark: "Dark" };
  return (
    <Row label="Theme" hint="“Windows” follows your Windows light / dark setting." error={error}>
      <Segmented options={THEMES.map((t) => ({ value: t, label: labels[t] }))} value={value} onChange={save} />
    </Row>
  );
}

/** Accent colour: presets + any colour. Saved, applied to every window, and used for the app icon. */
function AccentRow() {
  const accent = useAccent();
  const [draft, setDraft] = useState(accent);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setDraft(accent), [accent]);

  const choose = async (hex: string) => {
    if (!isHex(hex)) return setError("Use a colour like #c6f432.");
    try {
      await invoke("set_setting", { key: "accent_color", value: hex.toLowerCase() });
      await broadcastAccent(hex.toLowerCase());
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  };

  return (
    <div className="flex items-start gap-8 px-1 py-4">
      <div className="min-w-0 flex-1">
        <div className="font-medium">Accent colour</div>
        <div className="mt-1 max-w-md text-[12.5px] text-muted">
          Buttons, the active page, the timer and the app icon (window, taskbar, tray). The icon of the installed .exe in the Start menu
          keeps the default.
        </div>
        {error && <div className="mt-1 text-[12.5px] text-danger">{error}</div>}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {ACCENT_PRESETS.map((p) => (
            <button
              key={p.hex}
              onClick={() => choose(p.hex)}
              title={p.name}
              aria-label={`${p.name} accent`}
              className={`h-7 w-7 rounded-[3px] transition-transform hover:scale-110 ${accent === p.hex ? "ring-2 ring-fg ring-offset-2 ring-offset-page" : ""}`}
              style={{ background: p.hex }}
            />
          ))}
          <span className="mx-1 h-5 w-px bg-line" />
          {/* Native colour picker + hex field for any other colour. */}
          <input
            type="color"
            value={isHex(draft) ? draft : accent}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => draft !== accent && choose(draft)}
            aria-label="Custom accent colour"
            className="h-7 w-9 cursor-default rounded-[3px] border border-line bg-transparent p-0.5"
          />
          <span className="w-24">
            <TextInput
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && choose(draft)}
              onBlur={() => draft !== accent && choose(draft)}
              className="h-7 font-mono text-[12px]"
              spellCheck={false}
            />
          </span>
        </div>
      </div>
      {/* Live preview of the app icon in this accent. */}
      <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(iconSvg(64, accent))}`} width={64} height={64} alt="Accent preview" className="shrink-0" />
    </div>
  );
}

/** App icon: accent-coloured, or monochrome like Notion's (white tile, dark dial). */
function IconStyleRow() {
  const style = useIconStyle();
  const accent = useAccent();
  const [error, setError] = useState<string | null>(null);
  const choose = async (s: IconStyle) => {
    try {
      await invoke("set_setting", { key: "icon_style", value: s });
      await broadcastIconStyle(s);
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  };
  const option = (s: IconStyle, label: string) => (
    <button
      onClick={() => choose(s)}
      className={`flex items-center gap-2.5 rounded-[3px] border px-3 py-2 text-[13px] transition-colors ${
        style === s ? "border-accent bg-accent-soft" : "border-line hover:border-line-strong"
      }`}
    >
      <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(styledIconSvg(32, s, accent))}`} width={32} height={32} alt="" />
      {label}
    </button>
  );
  return (
    <Row label="App icon" hint="Taskbar, tray, pinned button and the logo here. Mono = white tile with a dark dial." error={error}>
      <span className="flex gap-2">
        {option("accent", "Accent")}
        {option("mono", "Mono")}
      </span>
    </Row>
  );
}

/**
 * Connect Notion (secret stored in Windows Credential Manager by Rust), pick
 * the task database, and map its properties. Saved as the "notion_config" setting.
 */
function NotionSettings() {
  const account = useAccount();
  const [connected, setConnected] = useState<boolean | null>(null);
  const [secret, setSecret] = useState("");
  const [sources, setSources] = useState<{ id: string; name: string }[]>([]);
  const [props, setProps] = useState<Record<string, PropSchema>>({});
  const saved = useSetting<NotionConfig | null>("notion_config", null);
  const [draft, setDraft] = useState<NotionConfig | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const confirm = useConfirm();

  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    notion.connected().then(setConnected);
    // Connected by a Notion sign-in (Sync.tsx) while this page is open.
    const unlisten = listen("notion-connected", () => {
      setConnected(true);
      setStatus("Connected through your Notion sign-in. Pick the task database.");
    });
    return () => {
      unlisten.then((f) => f());
    };
  }, []);
  // Once connected: list the databases shared with the integration.
  useEffect(() => {
    if (connected) run(async () => setSources((await notion.sources()).map((d) => ({ id: d.id, name: sourceName(d) }))));
  }, [connected]);
  // Start from the saved setup and load its properties.
  useEffect(() => {
    if (!connected || !saved.value || draft) return;
    const cfg = saved.value;
    run(async () => {
      const schema = await notion.schema(cfg.dataSourceId);
      setProps(schema);
      const d = cfg.done;
      if (d.kind === "status" && !d.group && d.value) {
        const p = schema[d.prop];
        const id = p?.status?.options.find((o) => o.name === d.value)?.id;
        const group = p?.status?.groups?.find((g) => id && g.option_ids.includes(id))?.name;
        setDraft({ ...cfg, done: { kind: "status", prop: d.prop, group } });
      } else setDraft(cfg);
    });
  }, [connected, saved.value]);

  // Signed out: offer to sign in with Notion instead, which connects the tasks
  // and also syncs your study between PCs. "Just tasks" connects the secret.
  const connect = async () => {
    if (configured && account.session === null) {
      const signIn = await confirm({
        title: "Sign in with Notion?",
        message:
          "Signing in with Notion connects your tasks and also keeps your sessions, rules and settings in step across your PCs. On Notion's screen, share your task database. Or connect just the tasks with the secret you pasted.",
        confirmLabel: "Sign in with Notion",
        cancelLabel: "Just tasks",
        danger: false,
      });
      if (signIn) {
        run(async () => {
          await auth.notionWithTasks();
          setSecret("");
          setStatus("Finish signing in in your browser. Focus connects the tasks by itself.");
        });
        return;
      }
    }
    connectSecret();
  };

  const connectSecret = () =>
    run(async () => {
      const name = await notion.connect(secret);
      setSecret("");
      setConnected(true);
      setStatus(`Connected as “${name}”.`);
    });

  const disconnect = async () => {
    if (!(await confirm({ title: "Disconnect Notion?", message: "The secret is removed from this PC. Past sessions keep their task names.", confirmLabel: "Disconnect", danger: false }))) return;
    await run(async () => {
      await notion.disconnect();
      await saved.save(null);
      setConnected(false);
      setDraft(null);
      setSources([]);
      setStatus(null);
    });
  };

  const pickSource = (id: string) =>
    run(async () => {
      const schema = await notion.schema(id);
      setProps(schema);
      const guess = detectConfig(schema);
      const name = sources.find((s) => s.id === id)?.name ?? "";
      setDraft({ dataSourceId: id, dataSourceName: name, titleProp: guess.titleProp ?? "", dueProp: guess.dueProp ?? "", done: guess.done ?? { kind: "checkbox", prop: "" } });
      setStatus(guess.done && guess.dueProp ? "Properties detected. Check them, then Save." : "Some properties couldn't be detected. Pick them below.");
    });

  const test = () =>
    run(async () => {
      const [due, all] = await Promise.all([notion.tasks(draft!), notion.tasks(draft!, true)]);
      setStatus(`${due.length} open task${due.length === 1 ? "" : "s"} due in the next 7 days (${all.length} open in total).`);
    });

  const save = () =>
    run(async () => {
      await saved.save(draft);
      setStatus("Saved. Tasks show up when you start an expedition.");
    });

  if (connected === null) return null;

  if (!connected) {
    return (
      <Row
        label="Connect"
        hint={
          status ??
          "1. Create an internal integration at notion.so/my-integrations and copy its secret. 2. In Notion, open your task database → ••• → Connections → add the integration. 3. Paste the secret here. It's kept in Windows Credential Manager."
        }
        error={error}
      >
        <span className="flex gap-2">
          <TextInput type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder="ntn_…" className="w-56 font-mono" />
          <Button variant="primary" onClick={connect} disabled={busy || secret.trim().length < 10}>
            Connect
          </Button>
        </span>
      </Row>
    );
  }

  const byType = (...types: string[]) => Object.values(props).filter((p) => types.includes(p.type));
  const doneProp = draft ? props[draft.done.prop] : undefined;
  const setDone = (name: string) => {
    const p = props[name];
    if (!draft || !p) return;
    const complete = p.status?.groups?.find((g) => /complete/i.test(g.name))?.name ?? p.status?.groups?.slice(-1)[0]?.name ?? "";
    const done: DoneMapping =
      p.type === "checkbox" ? { kind: "checkbox", prop: name } : p.type === "status" ? { kind: "status", prop: name, group: complete } : { kind: "select", prop: name, value: doneOption(p) ?? "" };
    setDraft({ ...draft, done });
  };
  // Status: choose a group (all its options count as done). Select: choose one option.
  const options = (doneProp?.status ? (doneProp.status.groups ?? []) : (doneProp?.select?.options ?? [])).map((o) => o.name);
  const doneChoice = !draft ? "" : draft.done.kind === "status" ? (draft.done.group ?? "") : draft.done.kind === "select" ? draft.done.value : "";
  const setDoneChoice = (v: string) => {
    if (!draft) return;
    if (draft.done.kind === "status") setDraft({ ...draft, done: { kind: "status", prop: draft.done.prop, group: v } });
    if (draft.done.kind === "select") setDraft({ ...draft, done: { ...draft.done, value: v } });
  };
  const complete = draft && draft.titleProp && draft.dueProp && draft.done.prop && (draft.done.kind === "checkbox" || doneChoice);
  const changed = JSON.stringify(draft) !== JSON.stringify(saved.value);

  return (
    <>
      <Row label="Connection" hint={status ?? "Connected. Only databases you've shared with the integration are listed."} error={error}>
        <Button variant="ghost" onClick={disconnect} disabled={busy}>
          Disconnect
        </Button>
      </Row>
      <Row label="Task database" hint={sources.length === 0 && !busy ? "None shared yet: in Notion, database → ••• → Connections → add the integration." : undefined}>
        <Select value={draft?.dataSourceId ?? ""} onChange={(e) => pickSource(e.target.value)} className="w-64" disabled={busy}>
          <option value="" disabled>
            Choose…
          </option>
          {sources.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
      </Row>
      {draft && (
        <>
          <Row label="Title" hint="The task's name.">
            <PropSelect value={draft.titleProp} items={byType("title")} onChange={(v) => setDraft({ ...draft, titleProp: v })} />
          </Row>
          <Row label="Due date" hint="Tasks due in the next 7 days (and overdue ones) are listed.">
            <PropSelect value={draft.dueProp} items={byType("date")} onChange={(v) => setDraft({ ...draft, dueProp: v })} />
          </Row>
          <Row label="Done" hint="A checkbox, a status plus the group that means done (every option in it counts), or a select plus its done option.">
            <span className="flex gap-2">
              <PropSelect value={draft.done.prop} items={byType("checkbox", "status", "select")} onChange={setDone} />
              {draft.done.kind !== "checkbox" && (
                <Select value={doneChoice} onChange={(e) => setDoneChoice(e.target.value)} className="w-36">
                  <option value="" disabled>
                    {draft.done.kind === "status" ? "Group…" : "Option…"}
                  </option>
                  {options.map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </Select>
              )}
            </span>
          </Row>
          <Row label="Check & save" hint="Test lists how many tasks would show right now.">
            <span className="flex gap-2">
              <Button onClick={test} disabled={busy || !complete}>
                Test
              </Button>
              <Button variant="primary" onClick={save} disabled={busy || !complete || !changed}>
                Save
              </Button>
            </span>
          </Row>
        </>
      )}
    </>
  );
}

function PropSelect({ value, items, onChange }: { value: string; items: PropSchema[]; onChange: (v: string) => void }) {
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} className="w-44">
      <option value="" disabled>
        {items.length ? "Choose…" : "None found"}
      </option>
      {items.map((p) => (
        <option key={p.name} value={p.name}>
          {p.name} · {p.type}
        </option>
      ))}
    </Select>
  );
}
