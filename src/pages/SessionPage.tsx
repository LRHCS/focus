import { useEffect, useState } from "react";
import { Coffee, Pause, Play, Square, Tag as TagIcon, Target, Timer } from "lucide-react";
import { Button, PageHeader, Property, Segmented, TextInput } from "../components/ui";
import { getSetting } from "../lib/settings";
import { displaySeconds, formatClock, timer, useNow, type TimerState } from "../lib/timer";

const PRESETS = ["25/5", "50/10", "90/15"] as const;

/** Start screen, or the running session if there is one. */
export default function SessionPage({ state }: { state: TimerState }) {
  return state ? <Running state={state} /> : <StartSession />;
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
  const preset = PRESETS.find((p) => p === `${focusMin}/${breakMin}`) ?? null;

  return (
    <>
      <PageHeader
        icon={Timer}
        title="Study session"
        description="Focus and break alternate until you end the session. Afterwards you get a report."
      />

      <div className="flex flex-col">
        <Property icon={Target} label="Preset">
          <Segmented
            options={PRESETS.map((p) => ({ value: p, label: p.replace("/", " / ") }))}
            value={preset}
            onChange={(p) => {
              const [f, b] = p.split("/").map(Number);
              setFocusMin(f);
              setBreakMin(b);
            }}
          />
        </Property>
        <Property icon={Timer} label="Focus">
          <MinutesInput value={focusMin} max={180} onChange={setFocusMin} />
        </Property>
        <Property icon={Coffee} label="Break">
          <MinutesInput value={breakMin} max={60} onChange={setBreakMin} />
        </Property>
        <Property icon={TagIcon} label="Task">
          <TextInput
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && start()}
            placeholder="Optional, e.g. Analysis II – exercise sheet 7"
            className="max-w-md"
          />
        </Property>
      </div>

      {error && <p className="mt-4 text-sm text-danger">{error}</p>}

      <div className="mt-8 flex items-center gap-4">
        <Button variant="primary" icon={Play} onClick={start} className="h-9 px-5">
          Start focus
        </Button>
        <span className="text-[13px] text-faint">
          <kbd className="rounded bg-hover px-1.5 py-0.5 font-sans">{hotkey}</kbd> shows / hides the timer
        </span>
      </div>
    </>
  );
}

function MinutesInput({ value, max, onChange }: { value: number; max: number; onChange: (v: number) => void }) {
  return (
    <span className="inline-flex items-center gap-2">
      <TextInput type="number" min={1} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-20 text-right" />
      <span className="text-muted">min</span>
    </span>
  );
}

function Running({ state }: { state: NonNullable<TimerState> }) {
  const now = useNow(250);
  const label = state.paused ? "Paused" : { focus: "Focus", break: "Break", waiting: "Break over" }[state.kind];
  const color = state.paused ? "var(--bar-gray)" : { focus: "var(--bar-red)", break: "var(--bar-green)", waiting: "#d9a03f" }[state.kind];

  return (
    <>
      <PageHeader icon={Timer} title="Study session" description={state.task_label ?? "No task label"} />
      <div className="flex items-center gap-2 text-muted">
        <span className="h-2.5 w-2.5 rounded-full" style={{ background: color }} />
        {label} · block {state.focus_blocks_done + (state.kind === "focus" ? 1 : 0)}
      </div>
      <div className="mt-2 font-mono text-[88px] font-semibold leading-none tracking-tight tabular-nums">
        {state.kind === "waiting" && <span className="text-[48px] text-muted">+</span>}
        {formatClock(displaySeconds(state, now))}
      </div>
      <div className="mt-8 flex gap-2">
        {state.kind === "waiting" ? (
          <Button variant="primary" icon={Play} onClick={timer.startFocus}>
            Start focus
          </Button>
        ) : (
          <Button icon={state.paused ? Play : Pause} onClick={state.paused ? timer.resume : timer.pause}>
            {state.paused ? "Resume" : "Pause"}
          </Button>
        )}
        {state.kind === "break" && <Button onClick={timer.startFocus}>Skip break</Button>}
        <Button variant="ghost" icon={Square} onClick={timer.end}>
          End session
        </Button>
      </div>
    </>
  );
}
