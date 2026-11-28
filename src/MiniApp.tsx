import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { Pause, Play, SkipForward, Square } from "lucide-react";
import { beep } from "./lib/beep";
import { getSetting } from "./lib/settings";
import { displaySeconds, formatClock, timer, useNow, useTimerState } from "./lib/timer";

const RATING_TIMEOUT_MS = 60_000;

const PHASE = {
  focus: { label: "Focus", color: "var(--bar-red)" },
  break: { label: "Break", color: "var(--bar-green)" },
  waiting: { label: "Break over", color: "#d9a03f" },
};

/** The small always-on-top timer window. The background is a drag handle. */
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

  if (!state) return <div className="h-screen bg-sidebar" data-tauri-drag-region />;

  const phase = PHASE[state.kind];
  const color = state.paused ? "var(--bar-gray)" : phase.color;
  // Progress through the current focus/break (waiting has no end).
  const total = (state.kind === "focus" ? state.focus_min : state.break_min) * 60;
  const progress = state.kind === "waiting" ? 1 : 1 - displaySeconds(state, now) / total;
  const block = state.focus_blocks_done + (state.kind === "focus" ? 1 : 0);

  return (
    <div data-tauri-drag-region className="relative flex h-screen select-none flex-col bg-sidebar px-4 pb-3 pt-3.5">
      <div className="absolute inset-x-0 top-0 h-[3px] bg-hover">
        <div className="h-full transition-[width] duration-300" style={{ width: `${progress * 100}%`, background: color }} />
      </div>

      <div data-tauri-drag-region className="flex items-center gap-2 text-[12px]">
        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: color }} />
        <span data-tauri-drag-region className="font-medium">
          {state.paused ? "Paused" : phase.label}
        </span>
        <span data-tauri-drag-region className="text-faint">
          #{block}
        </span>
        {state.task_label && (
          <span data-tauri-drag-region className="ml-auto truncate text-muted">
            {state.task_label}
          </span>
        )}
      </div>

      {pending !== null ? (
        <div className="flex flex-1 flex-col items-center justify-center">
          <p className="text-[13px] text-muted">How focused were you?</p>
          <div className="mt-2 flex items-center gap-1">
            {[1, 2, 3, 4, 5].map((r) => (
              <button
                key={r}
                onClick={() => timer.rate(pending, r)}
                className="h-8 w-8 rounded-md bg-hover font-medium transition-colors hover:bg-accent hover:text-white"
              >
                {r}
              </button>
            ))}
            <button onClick={() => timer.rate(pending, null)} className="ml-1 rounded px-1.5 py-1 text-[12px] text-faint hover:text-fg">
              Skip
            </button>
          </div>
        </div>
      ) : (
        <div data-tauri-drag-region className="flex flex-1 items-center justify-center font-mono text-[46px] font-semibold tabular-nums tracking-tight">
          {state.kind === "waiting" && <span className="text-[26px] text-muted">+</span>}
          {formatClock(displaySeconds(state, now))}
        </div>
      )}

      <div className="flex gap-1.5">
        {state.kind === "waiting" ? (
          <MiniButton onClick={timer.startFocus} icon={Play} primary>
            Start focus
          </MiniButton>
        ) : (
          <>
            {state.kind === "break" && (
              <MiniButton onClick={timer.startFocus} icon={SkipForward}>
                Skip
              </MiniButton>
            )}
            <MiniButton onClick={state.paused ? timer.resume : timer.pause} icon={state.paused ? Play : Pause}>
              {state.paused ? "Resume" : "Pause"}
            </MiniButton>
          </>
        )}
        <MiniButton onClick={timer.end} icon={Square}>
          End
        </MiniButton>
      </div>
    </div>
  );
}

function MiniButton(props: { onClick: () => unknown; icon: typeof Play; primary?: boolean; children: React.ReactNode }) {
  const Icon = props.icon;
  return (
    <button
      onClick={() => props.onClick()}
      className={`flex h-7 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-[12px] font-medium transition-colors ${
        props.primary ? "bg-accent text-white hover:bg-accent-hover" : "bg-hover text-fg hover:bg-active"
      }`}
    >
      <Icon size={13} strokeWidth={2} />
      {props.children}
    </button>
  );
}
