import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { Pause, Play, SkipForward, Square } from "lucide-react";
import { Dial } from "../components/Dial";
import { Expedition, glass } from "../components/Expedition";
import { Button, Field, Kbd, Panel, Readout, Segmented, TextInput, useConfirm } from "../components/ui";
import { getSetting } from "../lib/settings";
import { QueueEditor, SessionTasksPanel, TaskAdder, TaskPicker, useNotionConfig } from "../components/Tasks";
import type { Task } from "../lib/notion";
import { tasks } from "../lib/tasks";
import { displaySeconds, formatClock, PHASE_LABEL, phaseProgress, stateColor, timer, useNow, type TimerState } from "../lib/timer";

const PRESETS = ["25/5", "50/10", "90/15"] as const;

/** Start screen, or the running session if there is one. */
export default function SessionPage({ state }: { state: TimerState }) {
  return state ? <Running state={state} /> : <StartSession />;
}

/**
 * The homepage layout: the expedition fills the page with the timer floating
 * on it, and the controls sit in a column on the right.
 */
function Layout({ state, timer, children }: { state: TimerState; timer: ReactNode; children: ReactNode }) {
  return (
    <div className="flex h-full">
      <div className="min-w-0 flex-1">
        <Expedition state={state}>
          <TimerDisc>{timer}</TimerDisc>
        </Expedition>
      </div>
      <aside className="flex w-[340px] shrink-0 flex-col gap-6 overflow-y-auto border-l border-line bg-panel px-6 py-6">{children}</aside>
    </div>
  );
}

/** The dial on frosted glass, with light text in both themes (it sits on the 3D scene). */
function TimerDisc({ children }: { children: ReactNode }) {
  const light = { "--fg": "#e6edf7", "--muted": "#aab6c8", "--faint": "#7d8ba0", "--line": "rgba(255,255,255,0.14)", "--line-strong": "rgba(255,255,255,0.3)" } as CSSProperties;
  return (
    <div className={`rounded-full p-2 ${glass}`} style={light}>
      {children}
    </div>
  );
}

/** Small mono section label + title at the top of the side column. */
function ColumnHeader({ section, title }: { section: string; title: string }) {
  return (
    <header>
      <div className="label">{section}</div>
      <h1 className="mt-1 truncate text-[22px] font-semibold leading-tight tracking-tight">{title}</h1>
    </header>
  );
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
  const [starting, setStarting] = useState(false);

  // Pre-fill with the defaults from Settings.
  useEffect(() => {
    getSetting<number>("default_focus_min").then((v) => v !== null && setFocusMin(v));
    getSetting<number>("default_break_min").then((v) => v !== null && setBreakMin(v));
    getSetting<string>("hotkey").then((v) => v !== null && setHotkey(v));
  }, []);

  // The first chosen task becomes the current one, the rest wait in the queue.
  const start = async () => {
    if (starting) return;
    setStarting(true);
    setError(null);
    try {
      const [f, b, l] = [clampMin(focusMin, 180), clampMin(breakMin, 60), label.trim() || null]; // no label → named after the first task
      await timer.start(f, b, l);
      if (queue.length) {
        await tasks.setQueue(queue.slice(1));
        await tasks.start(queue[0]);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setStarting(false);
    }
  };
  const preset = PRESETS.find((p) => p === `${focusMin}/${breakMin}`) ?? null;

  return (
    <Layout
      state={null}
      timer={
        <Dial progress={0} color="var(--ph-focus)" size={220}>
          <span className="label">Ready</span>
          <span className="mt-1 font-mono text-[42px] font-medium leading-none tabular-nums tracking-tight">{String(focusMin).padStart(2, "0")}:00</span>
          <span className="mt-2 font-mono text-[11px] text-muted">+ {breakMin} min break</span>
        </Dial>
      }
    >
      <ColumnHeader section="Session" title={greeting()} />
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
      <Field label="Tasks" hint={`Optional. Worked on in this order; tick each off with ✓ Done.${cfg ? "" : " Connect Notion in Settings to pick tasks from there."}`}>
        <div className="flex flex-col gap-2">
          <QueueEditor items={queue} onChange={setQueue} />
          <TaskAdder onAdd={(t) => setQueue([...queue, t])} />
          {cfg && <TaskPicker cfg={cfg} exclude={queue.map((t) => t.page_id)} onPick={(t) => setQueue([...queue, t])} />}
        </div>
      </Field>
      <Field label="Label" hint="Optional. Names the session in the timer and the report; defaults to the first task.">
        <TextInput value={label} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => e.key === "Enter" && start()} placeholder="Analysis II – sheet 7" />
      </Field>
      <div className="mt-auto pt-2">
        {error && <p className="mb-3 text-center text-[13px] text-danger">{error}</p>}
        <Button variant="primary" size="lg" icon={Play} onClick={start} disabled={starting} className="w-full">
          Start expedition
        </Button>
        <p className="mt-3 flex items-center justify-center gap-2 text-[12px] text-faint">
          <Kbd>{hotkey}</Kbd> shows / hides the timer
        </p>
      </div>
    </Layout>
  );
}

/** 1..max whole minutes (an emptied field counts as 1). */
const clampMin = (v: number, max: number) => Math.min(max, Math.max(1, Math.round(v) || 1));

function MinutesInput({ value, max, onChange }: { value: number; max: number; onChange: (v: number) => void }) {
  return (
    <div className="relative">
      <TextInput
        type="number"
        min={1}
        max={max}
        value={value || ""}
        onChange={(e) => onChange(Number(e.target.value))}
        onBlur={() => onChange(clampMin(value, max))}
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
  const confirm = useConfirm();

  const end = async () => {
    const ok = await confirm({
      title: "End this session?",
      message: "The timer stops and the report opens. An ended session can't be resumed.",
      confirmLabel: "End session",
      danger: false,
    });
    if (ok) timer.end();
  };

  // Space pauses / resumes (or starts the next focus block), unless you're typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest("input, textarea, select, button, [contenteditable]");
      if (e.key !== " " || typing || e.repeat) return;
      e.preventDefault();
      if (state.kind === "waiting") timer.startFocus();
      else if (state.paused) timer.resume();
      else timer.pause();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state.kind, state.paused]);

  return (
    <Layout
      state={state}
      timer={
        <Dial progress={phaseProgress(state, now)} color={color} size={220}>
          <span className="label" style={{ color }}>
            {state.paused ? "Paused" : PHASE_LABEL[state.kind]}
          </span>
          <span className="mt-1 font-mono text-[42px] font-medium leading-none tabular-nums tracking-tight">
            {state.kind === "waiting" && <span className="text-[24px] text-muted">+</span>}
            {formatClock(displaySeconds(state, now))}
          </span>
          <span className="mt-2 font-mono text-[11px] text-muted">block {String(block).padStart(2, "0")}</span>
        </Dial>
      }
    >
      <ColumnHeader section="Session · live" title={state.task_label ?? "Untitled session"} />
      <Panel>
        <div className="grid grid-cols-2 divide-x divide-line">
          <Readout label="Blocks done" value={state.focus_blocks_done} />
          <Readout label="Rhythm" value={`${state.focus_min}/${state.break_min}`} unit="min" />
        </div>
      </Panel>
      <div>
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
        <p className="mt-3 flex items-center gap-2 text-[12px] text-faint">
          <Kbd>Space</Kbd> {state.kind === "waiting" ? "starts focus" : state.paused ? "resumes" : "pauses"}
        </p>
      </div>
      <SessionTasksPanel />
      <Button variant="ghost" icon={Square} onClick={end} className="mt-auto self-start">
        End session
      </Button>
    </Layout>
  );
}
