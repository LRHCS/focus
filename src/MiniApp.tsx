import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { beep } from "./lib/beep";
import { getSetting } from "./lib/settings";
import { displaySeconds, formatClock, timer, useNow, useTimerState } from "./lib/timer";

const RATING_TIMEOUT_MS = 60_000;

/** The small always-on-top timer window. The whole background is a drag handle. */
export default function MiniApp() {
  const state = useTimerState();
  const now = useNow();

  useEffect(() => {
    const unlisten = listen("phase-changed", async () => {
      if ((await getSetting<boolean>("sound")) !== false) beep();
    });
    return () => {
      unlisten.then((f) => f());
    };
  }, []);

  // The rating prompt disappears by itself after 60 s (counts as skipped).
  const pending = state?.pending_rating ?? null;
  useEffect(() => {
    if (pending === null) return;
    const id = setTimeout(() => timer.rate(pending, null), RATING_TIMEOUT_MS);
    return () => clearTimeout(id);
  }, [pending]);

  if (!state) return <div className="h-screen bg-slate-800" data-tauri-drag-region />;

  const bg = state.paused
    ? "bg-slate-600"
    : { focus: "bg-rose-600", break: "bg-emerald-600", waiting: "bg-amber-500" }[state.kind];
  const label = state.paused
    ? "Paused"
    : { focus: "Focus", break: "Break", waiting: "Break over" }[state.kind];

  return (
    <div
      data-tauri-drag-region
      className={`flex h-screen cursor-default select-none flex-col justify-between p-3 text-white ${bg}`}
    >
      <div data-tauri-drag-region className="flex items-baseline justify-between text-xs uppercase tracking-wide">
        <span data-tauri-drag-region className="font-semibold">
          {label} · #{state.focus_blocks_done + (state.kind === "focus" ? 1 : 0)}
        </span>
        {state.task_label && (
          <span data-tauri-drag-region className="ml-2 truncate normal-case opacity-90">
            {state.task_label}
          </span>
        )}
      </div>

      {pending !== null ? (
        <div className="text-center">
          <p className="text-sm">How focused were you?</p>
          <div className="mt-1 flex justify-center gap-1">
            {[1, 2, 3, 4, 5].map((r) => (
              <button
                key={r}
                onClick={() => timer.rate(pending, r)}
                className="h-8 w-8 rounded bg-white/20 font-semibold hover:bg-white/35"
              >
                {r}
              </button>
            ))}
            <button onClick={() => timer.rate(pending, null)} className="ml-1 px-2 text-xs underline opacity-80">
              Skip
            </button>
          </div>
        </div>
      ) : (
        <div data-tauri-drag-region className="text-center font-mono text-5xl font-semibold tabular-nums">
          {state.kind === "waiting" && <span className="text-2xl">+</span>}
          {formatClock(displaySeconds(state, now))}
        </div>
      )}

      <div className="flex gap-2 text-sm">
        {state.kind === "waiting" ? (
          <Btn onClick={timer.startFocus} primary>
            Start focus
          </Btn>
        ) : (
          <>
            {state.kind === "break" && <Btn onClick={timer.startFocus}>Skip break</Btn>}
            <Btn onClick={state.paused ? timer.resume : timer.pause}>{state.paused ? "Resume" : "Pause"}</Btn>
          </>
        )}
        <Btn onClick={timer.end}>End</Btn>
      </div>
    </div>
  );
}

function Btn(props: { onClick: () => unknown; primary?: boolean; children: React.ReactNode }) {
  return (
    <button
      onClick={() => props.onClick()}
      className={`flex-1 whitespace-nowrap rounded px-1 py-1 font-medium ${
        props.primary ? "bg-white text-amber-700 hover:bg-white/90" : "bg-white/20 hover:bg-white/30"
      }`}
    >
      {props.children}
    </button>
  );
}
