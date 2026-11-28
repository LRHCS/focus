import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Card } from "../components/ui";
import { useSetting } from "../lib/settings";
import { useNow } from "../lib/timer";

export default function SettingsPage() {
  return (
    <div className="space-y-6">
      <Card title="Timer">
        <div className="flex gap-4">
          <NumberSetting settingKey="default_focus_min" label="Default focus (min)" fallback={25} min={1} max={180} className="" />
          <NumberSetting settingKey="default_break_min" label="Default break (min)" fallback={5} min={1} max={60} className="" />
        </div>
        <BoolSetting settingKey="sound" fallback label="Sound at phase changes" />
        <HotkeySetting />
      </Card>

      <Card title="Tracking">
        <NumberSetting
          className=""
          settingKey="idle_minutes"
          label="Idle after (min without input)"
          fallback={2}
          min={1}
          max={30}
          hint="A fullscreen window or a Chrome tab playing sound never counts as idle."
        />
        <BoolSetting
          settingKey="store_titles"
          fallback
          label="Store window titles"
          hint="Titles can contain file names, chat names or email subjects. Off = only the app name (and, in Chrome, the site's domain) is saved."
        />
      </Card>

      <Card title="Chrome extension">
        <ExtensionSettings />
      </Card>
    </div>
  );
}

function BoolSetting(props: { settingKey: string; fallback: boolean; label: string; hint?: string }) {
  const { value, save, error } = useSetting(props.settingKey, props.fallback);
  return (
    <label className="mt-4 flex items-start gap-3 text-sm">
      <input type="checkbox" checked={value} onChange={(e) => save(e.target.checked)} className="mt-1" />
      <span>
        {props.label}
        {props.hint && <span className="block text-slate-500">{props.hint}</span>}
        {error && <span className="block text-red-400">{error}</span>}
      </span>
    </label>
  );
}

/** Saved when the field loses focus, so half-typed numbers aren't rejected. */
function NumberSetting(props: {
  settingKey: string;
  label: string;
  fallback: number;
  min: number;
  max: number;
  hint?: string;
  className?: string; // spacing; defaults to a top margin
}) {
  const { value, save, error } = useSetting(props.settingKey, props.fallback);
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);

  return (
    <label className={`block flex-1 text-sm text-slate-400 ${props.className ?? "mt-4"}`}>
      {props.label}
      <input
        type="number"
        min={props.min}
        max={props.max}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => Number(draft) !== value && save(Number(draft))}
        className="mt-1 block w-full rounded bg-slate-800 px-3 py-2 text-slate-100"
      />
      {props.hint && <span className="mt-1 block text-slate-500">{props.hint}</span>}
      {error && <span className="mt-1 block text-red-400">{error}</span>}
    </label>
  );
}

function HotkeySetting() {
  const { value, save, error } = useSetting("hotkey", "Ctrl+Alt+F");
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);

  return (
    <label className="mt-4 block text-sm text-slate-400">
      Show/hide timer hotkey
      <div className="mt-1 flex gap-2">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className="flex-1 rounded bg-slate-800 px-3 py-2 font-mono text-slate-100"
        />
        <button
          onClick={() => save(draft.trim())}
          disabled={draft.trim() === value}
          className="rounded bg-slate-800 px-3 hover:bg-slate-700 disabled:opacity-40"
        >
          Save
        </button>
      </div>
      <span className="mt-1 block text-slate-500">Format like Ctrl+Alt+F or Ctrl+Shift+P.</span>
      {error && <span className="mt-1 block text-red-400">{error}</span>}
    </label>
  );
}

type ExtensionInfo = { token: string; port: number; last_report_at: number | null; server_error: string | null };

/** Token for the Chrome extension + whether it's currently reporting. */
function ExtensionSettings() {
  const [info, setInfo] = useState<ExtensionInfo | null>(null);
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  const now = useNow(5000);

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
    if (!confirm("Create a new token? You'll have to paste it into the extension again.")) return;
    await invoke("regenerate_extension_token");
    load();
  };

  return (
    <div className="text-sm">
      <p>
        <span className={connected ? "text-emerald-400" : "text-slate-500"}>●</span>{" "}
        {connected
          ? `Connected · last report ${Math.round((now - info.last_report_at!) / 1000)} s ago`
          : "Not connected"}
      </p>
      {info.server_error && <p className="mt-1 text-red-400">{info.server_error}</p>}
      <div className="mt-2 flex items-center gap-2">
        <code className="flex-1 truncate rounded bg-slate-800 px-2 py-1.5 font-mono text-xs">
          {shown ? info.token : "•".repeat(32)}
        </code>
        <button onClick={() => setShown(!shown)} className="rounded bg-slate-800 px-2 py-1 hover:bg-slate-700">
          {shown ? "Hide" : "Show"}
        </button>
        <button onClick={copy} className="rounded bg-slate-800 px-2 py-1 hover:bg-slate-700">
          {copied ? "Copied" : "Copy"}
        </button>
        <button onClick={regenerate} className="rounded bg-slate-800 px-2 py-1 hover:bg-slate-700">
          New token
        </button>
      </div>
      <p className="mt-1 text-slate-500">Paste the token into the extension's options page (see README).</p>
    </div>
  );
}
