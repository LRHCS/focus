import { useEffect, useState } from "react";
import { LogOut, Pause, Play, SkipForward, Square, Users } from "lucide-react";
import { Dial } from "../components/Dial";
import { Button, Field, Kbd, PageHeader, Panel, Readout, Segmented, Switch, TextInput, useConfirm } from "../components/ui";
import { getSetting } from "../lib/settings";
import { QueueEditor, SessionTasksPanel, TaskPicker, useNotionConfig } from "../components/Tasks";
import type { Task } from "../lib/notion";
import { tasks } from "../lib/tasks";
import { displaySeconds, formatClock, isMember, PHASE_LABEL, phaseProgress, stateColor, timer, useNow, type TimerState } from "../lib/timer";

const PRESETS = ["25/5", "50/10", "90/15"] as const;

const SOCIAL = import.meta.env.VITE_SOCIAL === "1";
/** Social build only: open a study room and start in it (Vite drops this otherwise). */
const startRoom = SOCIAL
  ? (f: number, b: number, label: string | null) => import("../lib/social/rooms").then((m) => m.startRoom(f, b, label))
  : null;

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
  const [room, setRoom] = useState(false);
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
      if (room && startRoom) await startRoom(f, b, l);
      else await timer.start(f, b, l);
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
            {startRoom && (
              <Field label="Study together" hint="Friends see your room on their Friends page; anyone else can join with its code. Everyone follows your timer.">
                <Switch checked={room} onChange={setRoom} label="Open a room" />
              </Field>
            )}
          </div>
        </div>

        <div className="w-full max-w-sm">
          {error && <p className="mb-3 text-center text-[13px] text-danger">{error}</p>}
          <Button variant="primary" size="lg" icon={room && startRoom ? Users : Play} onClick={start} disabled={starting} className="w-full">
            {room && startRoom ? "Open room & start" : "Start focus"}
          </Button>
          <p className="mt-3 flex items-center justify-center gap-2 text-[12px] text-faint">
            <Kbd>{hotkey}</Kbd> shows / hides the timer
          </p>
        </div>
      </div>
    </>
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
  const cfg = useNotionConfig();
  const confirm = useConfirm();
  const member = isMember(state);

  const end = async () => {
    const ok = await confirm({
      title: member ? "Leave the room?" : "End this session?",
      message: member
        ? "Your session ends and its report opens. The others keep going."
        : state.room
          ? "Your room closes: everyone's session ends and each gets a report."
          : "The timer stops and the report opens. An ended session can't be resumed.",
      confirmLabel: member ? "Leave" : "End session",
      danger: false,
    });
    if (ok) timer.end();
  };

  // Space pauses / resumes (or starts the next focus block), unless you're typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement).closest("input, textarea, select, button, [contenteditable]");
      if (e.key !== " " || typing || e.repeat || member) return;
      e.preventDefault();
      if (state.kind === "waiting") timer.startFocus();
      else if (state.paused) timer.resume();
      else timer.pause();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state.kind, state.paused, member]);

  return (
    <>
      <PageHeader index="01" section="Session · live" title={state.task_label ?? "Untitled session"} />

      {/* Same layout as the start screen: clock on top, controls left, tasks right. */}
      <div className="mx-auto flex max-w-3xl flex-col items-center gap-10">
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

        <div className={`grid w-full items-start gap-10 ${cfg ? "grid-cols-2" : "max-w-sm"}`}>
          <div className="flex flex-col gap-6">
            <Panel>
              <div className="grid grid-cols-2 divide-x divide-line">
                <Readout label="Blocks done" value={state.focus_blocks_done} />
                <Readout label="Rhythm" value={`${state.focus_min}/${state.break_min}`} unit="min" />
              </div>
            </Panel>
            {state.room && (
              <Panel className="flex items-center gap-3 px-4 py-3">
                <Users size={15} className="text-muted" />
                <div className="text-[13px]">
                  <span className="text-muted">{member ? "In a room" : "Your room"} · code </span>
                  <span className="font-mono font-medium tracking-wider">{state.room.code}</span>
                  <div className="text-[12px] text-faint">{member ? "The host runs the timer; yours follows it." : "Give the code to anyone who isn't your friend yet."}</div>
                </div>
              </Panel>
            )}
            {!member && (
              <>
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
                <p className="-mt-3 flex items-center gap-2 text-[12px] text-faint">
                  <Kbd>Space</Kbd> {state.kind === "waiting" ? "starts focus" : state.paused ? "resumes" : "pauses"}
                </p>
              </>
            )}
            <Button variant="ghost" icon={member ? LogOut : Square} onClick={end} className="self-start">
              {member ? "Leave room" : "End session"}
            </Button>
          </div>
          {cfg && <SessionTasksPanel />}
        </div>
      </div>
    </>
  );
}
