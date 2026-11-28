import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Copy, Eye, EyeOff, RefreshCw } from "lucide-react";
import { Button, PageHeader, Section, Switch, TextInput, useConfirm } from "../components/ui";
import { DEFAULT_SCORE_CONFIG, type ScoreConfig } from "../lib/score";
import { useSetting } from "../lib/settings";
import { useNow } from "../lib/timer";

export default function SettingsPage() {
  return (
    <>
      <PageHeader index="06" section="Settings" title="Tune the instrument" description="Saved instantly. Defaults are what the app ships with." />

      <Section title="Timer">
        <Rows>
        <NumberRow settingKey="default_focus_min" label="Default focus length" hint="Pre-filled when you start a session." fallback={25} min={1} max={180} unit="min" />
        <NumberRow settingKey="default_break_min" label="Default break length" fallback={5} min={1} max={60} unit="min" />
        <BoolRow settingKey="sound" fallback label="Sound at phase changes" hint="A short chime when a focus block or break ends." />
        <HotkeyRow />
        </Rows>
      </Section>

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

      <Section title="Focus score" description="How the score is computed: see the README. Changes apply to all past sessions too (nothing is stored).">
        <ScoreSettings />
      </Section>

      <Section title="Days">
        <Rows>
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

      <Section title="Chrome extension" description="Lets the app see which site you're on. It only talks to this PC.">
        <Rows>
          <ExtensionSettings />
        </Rows>
      </Section>
    </>
  );
}

/** Rows separated by hairlines. */
function Rows({ children }: { children: ReactNode }) {
  return <div className="divide-y divide-line border-y border-line">{children}</div>;
}

/** Label + description on the left, control on the right. */
function Row({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: ReactNode }) {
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
  const cfg = { ...DEFAULT_SCORE_CONFIG, ...value };
  const set = (patch: Partial<ScoreConfig>) => save({ ...cfg, ...patch });
  const setWeight = (k: keyof ScoreConfig["weights"], v: number) => set({ weights: { ...cfg.weights, [k]: v } });
  const isDefault = JSON.stringify(cfg) === JSON.stringify(DEFAULT_SCORE_CONFIG);

  return (
    <Rows>
      <Row label="Weights" hint="Learning share · switch rate · blocks. Only their ratio matters." error={error}>
        <span className="inline-flex items-center gap-2">
          {(["learning", "switches", "blocks"] as const).map((k) => (
            <ConfigNumber key={k} value={cfg.weights[k]} min={0} max={100} onSave={(v) => setWeight(k, v)} label={k} />
          ))}
        </span>
      </Row>
      <Row label="Switches for a zero" hint="This many switches per focus hour (or more) gives the switch component 0.">
        <ConfigNumber value={cfg.switchesPerHourForZero} min={1} max={600} onSave={(v) => set({ switchesPerHourForZero: v })} label="/h" />
      </Row>
      <Row label="Block penalties" hint="Points off the block component per “back to work” and per override.">
        <span className="inline-flex items-center gap-2">
          <ConfigNumber value={cfg.penaltyReturned} min={0} max={100} onSave={(v) => set({ penaltyReturned: v })} label="back" />
          <ConfigNumber value={cfg.penaltyOverrode} min={0} max={100} onSave={(v) => set({ penaltyOverrode: v })} label="override" />
        </span>
      </Row>
      <Row label="Ignore switches shorter than" hint="Quick Alt+Tab glances below this don't count as a switch.">
        <ConfigNumber value={cfg.debounceSec} min={0} max={60} onSave={(v) => set({ debounceSec: v })} label="s" />
      </Row>
      <Row label="Defaults" hint="60 / 25 / 15 · 60 per hour · 10 / 25 · 5 s">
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
