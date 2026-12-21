import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Mountain, Pause, Play, SkipForward, Square } from "lucide-react";
import { beep } from "./lib/beep";
import { blockScores, type ScoreBreakdown } from "./lib/score";
import { getSession } from "./lib/session";
import { getSetting, useScoreSettings, useSetting } from "./lib/settings";
import { useAccent } from "./lib/theme";
import { MiniTask } from "./components/Tasks";
import { glass, glassText, MiniClimb } from "./components/Expedition";
import { displaySeconds, formatClock, PHASE_LABEL, phaseProgress, stateColor, timer, useNow, useTimerState } from "./lib/timer";

/** How long the measured block score stays on screen after a focus block ends. */
const BLOCK_SCORE_MS = 10_000;

/** The small always-on-top timer window. The background is a drag handle. */
export default function MiniApp() {
  useAccent();
  const state = useTimerState();
  const now = useNow();
  // Show the climb above the timer? The window resizes to match (set_setting in Rust).
  const { value: showClimb, save: setShowClimb } = useSetting("mini_climb", true);

  useEffect(() => {
    const unlisten = listen("phase-changed", async () => {
      if ((await getSetting<boolean>("sound")) !== false) beep();
    });
    return () => {
      unlisten.then((f) => f());
    };
  }, []);

  // When a focus block ends, compute its score from the tracked data (no
  // self-rating) and show it for a few seconds.
  const { config } = useScoreSettings();
  const [result, setResult] = useState<{ n: number; score: ScoreBreakdown } | null>(null);
  const lastFocus = state?.last_focus_phase ?? null;
  useEffect(() => {
    if (lastFocus === null || !state) return;
    let hide: ReturnType<typeof setTimeout>;
    getSession(state.session_id).then((d) => {
      const blocks = blockScores(d, config);
      const i = blocks.findIndex((b) => b.phase.id === lastFocus);
      if (i < 0) return;
      setResult({ n: i + 1, score: blocks[i].score });
      hide = setTimeout(() => setResult(null), BLOCK_SCORE_MS);
    });
    return () => clearTimeout(hide);
  }, [lastFocus]);

  if (!state) return <div className="h-screen bg-page" data-tauri-drag-region />;

  const color = stateColor(state);
  const progress = phaseProgress(state, now);
  const block = state.focus_blocks_done + (state.kind === "focus" ? 1 : 0);

  return (
    <div data-tauri-drag-region className={`relative flex h-screen select-none flex-col overflow-hidden ${showClimb ? "" : "bg-page"}`}>
      {/* The climb fills the window (part of the drag handle); the timer floats on
          frosted glass over its foot, like on the homepage. */}
      {showClimb && (
        <>
          <div className="absolute inset-0">
            <MiniClimb state={state} />
          </div>
          <div data-tauri-drag-region className="flex-1" />
        </>
      )}
    <div
      data-tauri-drag-region
      className={`relative flex flex-col overflow-hidden px-4 pb-3 pt-3.5 ${showClimb ? `m-2 mt-0 h-[150px] rounded-lg ${glass}` : "flex-1"}`}
      style={showClimb ? glassText : undefined}
    >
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
        <button
          onClick={() => setShowClimb(!showClimb)}
          className={`${state.task_label ? "" : "ml-auto "}shrink-0 rounded-[3px] p-0.5 hover:bg-hover ${showClimb ? "text-fg" : "text-faint"}`}
          title={showClimb ? "Hide the climb" : "Show the climb"}
          aria-label={showClimb ? "Hide the climb" : "Show the climb"}
        >
          <Mountain size={13} />
        </button>
      </div>
      <MiniTask />

      {result ? (
        <button onClick={() => setResult(null)} className="flex flex-1 items-center justify-center gap-4" title="Measured from your activity. Click to hide.">
          <div className="text-left">
            <div className="label">Stage {String(result.n).padStart(2, "0")} · measured</div>
            <div className="mt-1 font-mono text-[38px] font-medium leading-none tabular-nums">
              {result.score.score ?? "—"}
              <span className="ml-1 text-[13px] text-muted">/100</span>
            </div>
          </div>
          <div className="grid grid-cols-[auto_auto_auto_auto] gap-x-2 font-mono text-[11px] tabular-nums">
            <span className="text-muted">LEARN</span>
            <span>{result.score.learning}</span>
            <span className="text-muted">DISTR</span>
            <span>{result.score.distractions}</span>
            <span className="text-muted">DEEP</span>
            <span>{result.score.deepFocus}</span>
            <span className="text-muted">BLOCK</span>
            <span>{result.score.blocks}</span>
          </div>
        </button>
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
