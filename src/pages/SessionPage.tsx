import { useEffect, useState, type ReactNode } from "react";
import { Pause, Play, SkipForward, Square } from "lucide-react";
import { Dial } from "../components/Dial";
import { Expedition, glass, glassText } from "../components/Expedition";
import { Button, Field, Kbd, Panel, Readout, Segmented, TextInput, useConfirm } from "../components/ui";
import { getSetting } from "../lib/settings";
import { QueueEditor, SessionTasksPanel, TaskAdder, TaskPicker, useNotionConfig } from "../components/Tasks";
import type { Task } from "../lib/notion";
import { tasks } from "../lib/tasks";
import { displaySeconds, formatClock, PHASE_LABEL, phaseProgress, stagesPerLongRest, stateColor, timer, useNow, type TimerState } from "../lib/timer";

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
      <aside className="relative isolate flex w-[340px] shrink-0 flex-col gap-6 overflow-y-auto border-l border-line bg-panel px-6 py-6">
        <div className="contours pointer-events-none absolute inset-0 -z-10" />
        {children}
      </aside>
    </div>
  );
}

/** The dial on frosted glass, with light text in both themes (it sits on the 3D scene). */
function TimerDisc({ children }: { children: ReactNode }) {
  return (
    <div className={`rounded-full p-2 ${glass}`} style={glassText}>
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
  return h < 5 ? "Late night climb?" : h < 12 ? "Good morning." : h < 18 ? "Good afternoon." : "Good evening.";
}

function StartSession() {
  const [focusMin, setFocusMin] = useState(25);
  const [breakMin, setBreakMin] = useState(5);
  const [longRestMin, setLongRestMin] = useState(20);
  const [longRestAfter, setLongRestAfter] = useState(100); // 0 = never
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
    getSetting<number>("default_long_rest_min").then((v) => v !== null && setLongRestMin(v));
    getSetting<number>("default_long_rest_after").then((v) => v !== null && setLongRestAfter(v));
    getSetting<string>("hotkey").then((v) => v !== null && setHotkey(v));
  }, []);

  // The first chosen task becomes the current one, the rest wait in the queue.
  const start = async () => {
    if (starting) return;
    setStarting(true);
    setError(null);
    try {
      const [f, b, l] = [clampMin(focusMin, 180), clampMin(breakMin, 60), label.trim() || null]; // no label → named after the first task
      await timer.start(f, b, { min: clampMin(longRestMin, 120), after: clampMin(longRestAfter, 600, 0) }, l);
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
  const longRestEvery = stagesPerLongRest({ min: longRestMin, after: longRestAfter }, clampMin(focusMin, 180));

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
      <ColumnHeader section="Expedition" title={greeting()} />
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
        <Field label="Rest at camp">
          <MinutesInput value={breakMin} max={60} onChange={setBreakMin} />
        </Field>
        <Field label="Longer rest">
          <MinutesInput value={longRestMin} max={120} onChange={setLongRestMin} />
        </Field>
        <Field label="After focusing">
          <MinutesInput value={longRestAfter} min={0} max={600} onChange={setLongRestAfter} placeholder="never" />
        </Field>
        <p className="col-span-2 -mt-2 text-[12px] text-faint">
          {longRestEvery === null
            ? "Every rest is the same length."
            : longRestEvery === 1
              ? "Every rest is a longer one."
              : `The rest after every ${longRestEvery} stages is the longer one.`}
        </p>
      </div>
      <Field label="Tasks" hint={`Optional. Worked on in this order; tick each off with ✓ Done.${cfg ? "" : " Connect Notion in Settings to pick tasks from there."}`}>
        <div className="flex flex-col gap-2">
          <QueueEditor items={queue} onChange={setQueue} />
          <TaskAdder onAdd={(t) => setQueue([...queue, t])} />
          {cfg && <TaskPicker cfg={cfg} exclude={queue.map((t) => t.page_id)} onPick={(t) => setQueue([...queue, t])} />}
        </div>
      </Field>
      <Field label="Label" hint="Optional. Names the expedition in the timer and the report; defaults to the first task.">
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

/** min..max whole minutes (an emptied field counts as min). */
const clampMin = (v: number, max: number, min = 1) => Math.min(max, Math.max(min, Math.round(v) || min));

function MinutesInput({ value, min = 1, max, onChange, placeholder }: { value: number; min?: number; max: number; onChange: (v: number) => void; placeholder?: string }) {
  return (
    <div className="relative">
      <TextInput
        type="number"
        min={min}
        max={max}
        placeholder={placeholder}
        value={value || ""}
        onChange={(e) => onChange(Number(e.target.value))}
        onBlur={() => onChange(clampMin(value, max, min))}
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
  const longRestEvery = stagesPerLongRest(state.long_rest, state.focus_min);
  // The stage before the current or next rest.
  const stage = state.focus_blocks_done + (state.kind === "break" ? 0 : 1);
  const confirm = useConfirm();

  const end = async () => {
    const ok = await confirm({
      title: "End this expedition?",
      message: "The timer stops and the report opens. An ended expedition can't be resumed.",
      confirmLabel: "End expedition",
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
          <span className="mt-2 font-mono text-[11px] text-muted">stage {String(block).padStart(2, "0")}</span>
        </Dial>
      }
    >
      <ColumnHeader section="Expedition · live" title={state.task_label ?? "Untitled expedition"} />
      <Panel>
        <div className="grid grid-cols-2 divide-x divide-line">
          <Readout label="Stages done" value={state.focus_blocks_done} />
          <Readout
            label="Rhythm"
            value={`${state.focus_min}/${state.break_min}`}
            unit="min"
            sub={longRestEvery && `${state.long_rest.min} min after stage ${Math.ceil(stage / longRestEvery) * longRestEvery}`}
          />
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
              Skip rest
            </Button>
          )}
        </div>
        <p className="mt-3 flex items-center gap-2 text-[12px] text-faint">
          <Kbd>Space</Kbd> {state.kind === "waiting" ? "starts focus" : state.paused ? "resumes" : "pauses"}
        </p>
      </div>
      <SessionTasksPanel />
      <Button variant="ghost" icon={Square} onClick={end} className="mt-auto self-start">
        End expedition
      </Button>
    </Layout>
  );
}
