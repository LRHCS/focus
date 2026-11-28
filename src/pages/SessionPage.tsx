import { useEffect, useState } from "react";
import { Pause, Play, SkipForward, Square } from "lucide-react";
import { Dial } from "../components/Dial";
import { Button, Field, Kbd, PageHeader, Panel, Readout, Segmented, TextInput } from "../components/ui";
import { getSetting } from "../lib/settings";
import { QueueEditor, SessionTasksPanel, TaskPicker, useNotionConfig } from "../components/Tasks";
import type { Task } from "../lib/notion";
import { tasks } from "../lib/tasks";
import { displaySeconds, formatClock, PHASE_LABEL, phaseProgress, stateColor, timer, useNow, type TimerState } from "../lib/timer";

const PRESETS = ["25/5", "50/10", "90/15"] as const;

/** Start screen, or the running session if there is one. */
export default function SessionPage({ state }: { state: TimerState }) {
  return state ? <Running state={state} /> : <StartSession />;
}

function greeting(): string {
  const h = new Date().getHours();
  return h < 5 ? "Late night session?" : h < 12 ? "Good morning." : h < 18 ? "Good afternoon." : "Good evening.";
}

function StartSession() {
  const [focusMin, setFocusMin] = useState(25);
  const [breakMin, setBreakMin] = useState(5);
  const [label, setLabel] = useState("");
  const [queue, setQueue] = useState<Task[]>([]);
  const cfg = useNotionConfig();
  const [hotkey, setHotkey] = useState("Ctrl+Alt+F");
  const [error, setError] = useState<string | null>(null);

  // Pre-fill with the defaults from Settings.
  useEffect(() => {
    getSetting<number>("default_focus_min").then((v) => v !== null && setFocusMin(v));
    getSetting<number>("default_break_min").then((v) => v !== null && setBreakMin(v));
    getSetting<string>("hotkey").then((v) => v !== null && setHotkey(v));
  }, []);

  // The first chosen task becomes the current one, the rest wait in the queue.
  const start = async () => {
    try {
      await timer.start(focusMin, breakMin, label.trim() || null); // no label → named after the first task
      if (queue.length) {
        await tasks.setQueue(queue.slice(1));
        await tasks.start(queue[0]);
      }
    } catch (e) {
      setError(String(e));
    }
  };
  const preset = PRESETS.find((p) => p === `${focusMin}/${breakMin}`) ?? null;

  return (
    <>
      <PageHeader index="01" section="Session" title={greeting()} description="Set the clock, name what you're working on, and go." />

      {/* Clock on top; timing on the left, tasks and label on the right; Start below both. */}
      <div className="mx-auto flex max-w-3xl flex-col items-center gap-10">
        <Dial progress={0} color="var(--ph-focus)">
          <span className="label">Ready</span>
          <span className="mt-2 font-mono text-[56px] font-medium leading-none tabular-nums tracking-tight">
            {String(focusMin).padStart(2, "0")}:00
          </span>
          <span className="mt-3 font-mono text-[12px] text-muted">+ {breakMin} min break</span>
        </Dial>

        <div className="grid w-full grid-cols-2 items-start gap-10">
          <div className="flex flex-col gap-6">
            <Field label="Preset">
              <Segmented
                options={PRESETS.map((p) => ({ value: p, label: p.replace("/", " / ") }))}
                value={preset}
                onChange={(p) => {
                  const [f, b] = p.split("/").map(Number);
                  setFocusMin(f);
                  setBreakMin(b);
                }}
              />
            </Field>
            <div className="grid grid-cols-2 gap-4">
              <Field label="Focus">
                <MinutesInput value={focusMin} max={180} onChange={setFocusMin} />
              </Field>
              <Field label="Break">
                <MinutesInput value={breakMin} max={60} onChange={setBreakMin} />
              </Field>
            </div>
          </div>

          <div className="flex flex-col gap-6">
            {cfg && (
              <Field label="Notion tasks" hint="Optional. Worked on in this order; tick each off with ✓ Done.">
                <div className="flex flex-col gap-2">
                  <QueueEditor items={queue} onChange={setQueue} />
                  <TaskPicker cfg={cfg} exclude={queue.map((t) => t.page_id)} onPick={(t) => setQueue([...queue, t])} />
                </div>
              </Field>
            )}
            <Field label={cfg ? "Label" : "Task"} hint={cfg ? "Optional. Defaults to the first task." : "Optional. Shown in the timer and the report. Connect Notion in Settings to pick tasks."}>
              <TextInput
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && start()}
                placeholder="Analysis II – sheet 7"
              />
            </Field>
          </div>
        </div>

        <div className="w-full max-w-sm">
          {error && <p className="mb-3 text-center text-[13px] text-danger">{error}</p>}
          <Button variant="primary" size="lg" icon={Play} onClick={start} className="w-full">
            Start focus
          </Button>
          <p className="mt-3 flex items-center justify-center gap-2 text-[12px] text-faint">
            <Kbd>{hotkey}</Kbd> shows / hides the timer
          </p>
        </div>
      </div>
    </>
  );
}

function MinutesInput({ value, max, onChange }: { value: number; max: number; onChange: (v: number) => void }) {
  return (
    <div className="relative">
      <TextInput
        type="number"
        min={1}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="pr-12 font-mono tabular-nums"
      />
      <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 font-mono text-[12px] text-faint">min</span>
    </div>
  );
}

function Running({ state }: { state: NonNullable<TimerState> }) {
  const now = useNow(250);
  const color = stateColor(state);
  const block = state.focus_blocks_done + (state.kind === "focus" ? 1 : 0);

  return (
    <>
      <PageHeader index="01" section="Session · live" title={state.task_label ?? "Untitled session"} />

      <div className="grid grid-cols-[300px_1fr] items-center gap-12">
        <Dial progress={phaseProgress(state, now)} color={color}>
          <span className="label" style={{ color }}>
            {state.paused ? "Paused" : PHASE_LABEL[state.kind]}
          </span>
          <span className="mt-2 font-mono text-[56px] font-medium leading-none tabular-nums tracking-tight">
            {state.kind === "waiting" && <span className="text-[30px] text-muted">+</span>}
            {formatClock(displaySeconds(state, now))}
          </span>
          <span className="mt-3 font-mono text-[12px] text-muted">block {String(block).padStart(2, "0")}</span>
        </Dial>

        <div className="flex max-w-sm flex-col gap-6">
          <Panel>
            <div className="grid grid-cols-2 divide-x divide-line">
              <Readout label="Blocks done" value={state.focus_blocks_done} />
              <Readout label="Rhythm" value={`${state.focus_min}/${state.break_min}`} unit="min" />
            </div>
          </Panel>
          <div className="flex flex-wrap gap-2">
            {state.kind === "waiting" ? (
              <Button variant="primary" size="lg" icon={Play} onClick={timer.startFocus} className="flex-1">
                Start focus
              </Button>
            ) : (
              <Button size="lg" icon={state.paused ? Play : Pause} onClick={state.paused ? timer.resume : timer.pause} className="flex-1">
                {state.paused ? "Resume" : "Pause"}
              </Button>
            )}
            {state.kind === "break" && (
              <Button size="lg" icon={SkipForward} onClick={timer.startFocus}>
                Skip break
              </Button>
            )}
          </div>
          <SessionTasksPanel />
          <Button variant="ghost" icon={Square} onClick={timer.end} className="self-start">
            End session
          </Button>
        </div>
      </div>
    </>
  );
}
