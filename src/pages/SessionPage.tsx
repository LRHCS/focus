import { useEffect, useState } from "react";
import { Card, NumberField } from "../components/ui";
import { getSetting } from "../lib/settings";
import { displaySeconds, formatClock, timer, useNow, type TimerState } from "../lib/timer";

const PRESETS: [number, number][] = [
  [25, 5],
  [50, 10],
  [90, 15],
];

/** Start screen, or the running session if there is one. */
export default function SessionPage({ state }: { state: TimerState }) {
  return state ? <RunningCard state={state} /> : <StartSession />;
}

function StartSession() {
  const [focusMin, setFocusMin] = useState(25);
  const [breakMin, setBreakMin] = useState(5);
  const [label, setLabel] = useState("");
  const [hotkey, setHotkey] = useState("Ctrl+Alt+F");
  const [error, setError] = useState<string | null>(null);

  // Pre-fill with the defaults from Settings.
  useEffect(() => {
    getSetting<number>("default_focus_min").then((v) => v !== null && setFocusMin(v));
    getSetting<number>("default_break_min").then((v) => v !== null && setBreakMin(v));
    getSetting<string>("hotkey").then((v) => v !== null && setHotkey(v));
  }, []);

  const start = () => timer.start(focusMin, breakMin, label || null).catch((e) => setError(String(e)));

  return (
    <Card title="Start a study session">
      <div className="flex gap-2">
        {PRESETS.map(([f, b]) => (
          <button
            key={f}
            onClick={() => {
              setFocusMin(f);
              setBreakMin(b);
            }}
            className={`rounded px-3 py-1.5 text-sm ${
              focusMin === f && breakMin === b ? "bg-rose-600" : "bg-slate-800 hover:bg-slate-700"
            }`}
          >
            {f} / {b}
          </button>
        ))}
      </div>

      <div className="mt-4 flex gap-4">
        <NumberField label="Focus (min)" value={focusMin} min={1} max={180} onChange={setFocusMin} />
        <NumberField label="Break (min)" value={breakMin} min={1} max={60} onChange={setBreakMin} />
      </div>

      <label className="mt-4 block text-sm text-slate-400">
        Task (optional)
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && start()}
          placeholder="e.g. Analysis II, exercise sheet 7"
          className="mt-1 block w-full rounded bg-slate-800 px-3 py-2 text-slate-100 placeholder:text-slate-500"
        />
      </label>

      {error && <p className="mt-3 text-sm text-red-400">{error}</p>}

      <button onClick={start} className="mt-6 w-full rounded bg-rose-600 py-2.5 font-medium hover:bg-rose-500">
        Start focus
      </button>
      <p className="mt-2 text-xs text-slate-500">
        The session runs focus → break → focus … until you click End. {hotkey} shows/hides the timer.
      </p>
    </Card>
  );
}

function RunningCard({ state }: { state: NonNullable<TimerState> }) {
  const now = useNow(1000);
  return (
    <Card title="Session running">
      <p className="text-slate-400">
        {state.paused ? "Paused" : state.kind} · {formatClock(displaySeconds(state, now))} ·{" "}
        {state.focus_blocks_done} focus blocks done
      </p>
      <button onClick={timer.end} className="mt-4 rounded bg-slate-700 px-4 py-2 hover:bg-slate-600">
        End session
      </button>
    </Card>
  );
}
