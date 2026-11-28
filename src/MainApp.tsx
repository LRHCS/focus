import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { displaySeconds, formatClock, timer, useNow, useTimerState } from "./lib/timer";
import { formatDuration, getSession, summarize, type SessionDetail } from "./lib/session";

/** Dashboard window. For now: start screen, running-session card, session report. */
export default function MainApp() {
  const [reportId, setReportId] = useState<number | null>(null);
  const state = useTimerState();

  // Rust emits "session-ended" with the session id when you click End.
  useEffect(() => {
    const unlisten = listen<number>("session-ended", (e) => setReportId(e.payload));
    return () => {
      unlisten.then((f) => f());
    };
  }, []);

  return (
    <main className="min-h-screen bg-slate-950 p-8 text-slate-100">
      <h1 className="text-3xl font-semibold">Focus</h1>
      <div className="mt-8 max-w-xl">
        {reportId !== null ? (
          <SessionReport id={reportId} onClose={() => setReportId(null)} />
        ) : state ? (
          <RunningCard state={state} />
        ) : (
          <StartSession />
        )}
      </div>
    </main>
  );
}

const PRESETS: [number, number][] = [
  [25, 5],
  [50, 10],
  [90, 15],
];

function StartSession() {
  const [focusMin, setFocusMin] = useState(25);
  const [breakMin, setBreakMin] = useState(5);
  const [label, setLabel] = useState("");
  const [error, setError] = useState<string | null>(null);

  const start = () => timer.start(focusMin, breakMin, label || null).catch((e) => setError(String(e)));

  return (
    <section className="rounded-lg border border-slate-800 bg-slate-900 p-6">
      <h2 className="text-lg font-medium">Start a study session</h2>

      <div className="mt-4 flex gap-2">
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
        The session runs focus → break → focus … until you click End. Ctrl+Alt+F shows/hides the timer.
      </p>
    </section>
  );
}

function NumberField(props: { label: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  return (
    <label className="block flex-1 text-sm text-slate-400">
      {props.label}
      <input
        type="number"
        min={props.min}
        max={props.max}
        value={props.value}
        onChange={(e) => props.onChange(Number(e.target.value))}
        className="mt-1 block w-full rounded bg-slate-800 px-3 py-2 text-slate-100"
      />
    </label>
  );
}

function RunningCard({ state }: { state: NonNullable<ReturnType<typeof useTimerState>> }) {
  const now = useNow(1000);
  return (
    <section className="rounded-lg border border-slate-800 bg-slate-900 p-6">
      <h2 className="text-lg font-medium">Session running</h2>
      <p className="mt-2 text-slate-400">
        {state.paused ? "Paused" : state.kind} · {formatClock(displaySeconds(state, now))} ·{" "}
        {state.focus_blocks_done} focus blocks done
      </p>
      <button onClick={timer.end} className="mt-4 rounded bg-slate-700 px-4 py-2 hover:bg-slate-600">
        End session
      </button>
    </section>
  );
}

/** Placeholder report (M2). The full report with tracking data and insights comes in M7/M8. */
function SessionReport({ id, onClose }: { id: number; onClose: () => void }) {
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  useEffect(() => {
    getSession(id).then(setDetail);
  }, [id]);
  if (!detail) return null;

  const s = summarize(detail.phases);
  const { session } = detail;
  const time = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  return (
    <section className="rounded-lg border border-slate-800 bg-slate-900 p-6">
      <h2 className="text-lg font-medium">Session report</h2>
      <p className="mt-1 text-sm text-slate-400">
        {new Date(session.started_at).toLocaleDateString()} · {time(session.started_at)}–
        {session.ended_at ? time(session.ended_at) : "…"}
        {session.task_label && ` · ${session.task_label}`}
      </p>

      <dl className="mt-6 grid grid-cols-2 gap-4">
        <Stat label="Focus time" value={formatDuration(s.focusMs)} />
        <Stat label="Focus blocks" value={`${s.focusBlocksCompleted} completed / ${s.focusBlocksStarted} started`} />
        <Stat label="Break time" value={formatDuration(s.breakMs)} />
        <Stat label="Waiting after breaks" value={formatDuration(s.waitingMs)} />
        <Stat label="Paused" value={formatDuration(s.pausedMs)} />
        <Stat
          label="Avg. self-rating"
          value={s.avgRating === null ? "–" : `${s.avgRating.toFixed(1)} / 5 (${s.ratings.join(", ")})`}
        />
      </dl>

      <button onClick={onClose} className="mt-6 rounded bg-slate-700 px-4 py-2 hover:bg-slate-600">
        Back
      </button>
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-0.5">{value}</dd>
    </div>
  );
}
