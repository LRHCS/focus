import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { Pause, Play, SkipForward, Square } from "lucide-react";
import { beep } from "./lib/beep";
import { getSetting } from "./lib/settings";
import { displaySeconds, formatClock, PHASE_LABEL, phaseProgress, stateColor, timer, useNow, useTimerState } from "./lib/timer";

const RATING_TIMEOUT_MS = 60_000;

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

  if (!state) return <div className="h-screen bg-page" data-tauri-drag-region />;

  const color = stateColor(state);
  const progress = phaseProgress(state, now);
  const block = state.focus_blocks_done + (state.kind === "focus" ? 1 : 0);

  return (
    <div data-tauri-drag-region className="relative flex h-screen select-none flex-col border border-line bg-page px-4 pb-3 pt-3.5">
      {/* Progress as a row of segments, like a level meter. */}
      <div className="absolute inset-x-0 top-0 flex h-[3px] gap-px">
        {Array.from({ length: 24 }, (_, i) => (
          <span key={i} className="flex-1 transition-colors" style={{ background: i / 24 < progress ? color : "var(--line)" }} />
        ))}
      </div>

      <div data-tauri-drag-region className="flex items-center gap-2">
        <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full" style={{ background: color }} />
        <span data-tauri-drag-region className="label" style={{ color }}>
          {state.paused ? "Paused" : PHASE_LABEL[state.kind]}
        </span>
        <span data-tauri-drag-region className="label text-faint">
          #{String(block).padStart(2, "0")}
        </span>
        {state.task_label && (
          <span data-tauri-drag-region className="ml-auto truncate text-[12px] text-muted">
            {state.task_label}
          </span>
        )}
      </div>

      {pending !== null ? (
        <div className="flex flex-1 flex-col items-center justify-center">
          <p className="label">How focused were you?</p>
          <div className="mt-2.5 flex items-center gap-1">
            {[1, 2, 3, 4, 5].map((r) => (
              <button
                key={r}
                onClick={() => timer.rate(pending, r)}
                className="h-8 w-8 rounded-[3px] border border-line font-mono text-[13px] transition-colors hover:border-accent hover:bg-accent hover:text-accent-ink"
              >
                {r}
              </button>
            ))}
            <button onClick={() => timer.rate(pending, null)} className="label ml-1.5 px-1 hover:text-fg">
              Skip
            </button>
          </div>
        </div>
      ) : (
        <div data-tauri-drag-region className="flex flex-1 items-center justify-center font-mono text-[44px] font-medium tabular-nums tracking-tight">
          {state.kind === "waiting" && <span className="text-[24px] text-muted">+</span>}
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
      className={`flex h-7 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-[3px] text-[12px] font-medium transition-colors ${
        props.primary ? "bg-accent text-accent-ink hover:brightness-110" : "border border-line text-fg hover:bg-hover"
      }`}
    >
      <Icon size={13} strokeWidth={2} />
      {props.children}
    </button>
  );
}
