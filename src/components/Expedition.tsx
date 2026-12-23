// The homepage's expedition: the mountain your focus time is climbing, in 3D,
// filling the page. `children` (the timer) float over the sky; how far up you
// are sits over the foot of the mountain; the picker opens on top.

import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Check, Mountain as MountainIcon } from "lucide-react";
import { Button } from "./ui";
import { replay, type Climb, type ClimbEvent, type FocusSpan } from "../lib/climb";
import { climbStats, hoursMinutes, mountainById, MOUNTAINS, type Mountain } from "../lib/mountains";
import { useNow, useTimerState, type TimerState } from "../lib/timer";

// three.js is big; load it only when the page shows.
const Mountain3D = lazy(() => import("./Mountain3D"));

/** Focus time of the running focus phase so far. */
function liveFocusMs(s: TimerState, now: number): number {
  if (!s || s.kind !== "focus") return 0;
  const remaining = s.paused || s.ends_at === null ? (s.remaining_ms ?? 0) : s.ends_at - now;
  return Math.max(0, s.focus_min * 60_000 - remaining);
}

/** Over the 3D scene: frosted dark glass, readable on sky, rock and snow. */
export const glass = "bg-[rgba(11,15,23,0.62)] text-[#e6edf7] backdrop-blur-md ring-1 ring-white/10";
/** On glass, the app's text and line colours turn light in both themes. */
export const glassText = {
  "--fg": "#e6edf7",
  "--muted": "#aab6c8",
  "--faint": "#7d8ba0",
  "--line": "rgba(255,255,255,0.14)",
  "--line-strong": "rgba(255,255,255,0.3)",
  "--hover": "rgba(255,255,255,0.08)",
} as CSSProperties;

/** How long a fall is announced. */
const FALL_SHOWN_MS = 8_000;

/**
 * The current climb and how far up it is (lib/climb.ts), live: finished focus
 * phases and falls from the database, plus the running focus phase. Used by
 * the homepage, the mini timer window, the block screen and History.
 */
export function useClimb(state: TimerState) {
  const [data, setData] = useState<{ events: ClimbEvent[]; spans: FocusSpan[]; phaseId: number | null }>();
  const last = useRef<Climb | null>(null);
  const now = useNow(1000);

  // Reload when a phase or session ends, and when Rust adds an event.
  const phaseId = state?.phase_id ?? null;
  useEffect(() => {
    let stale = false;
    const load = () =>
      invoke<{ events: ClimbEvent[]; spans: FocusSpan[] }>("get_climb").then((d) => {
        if (!stale) setData({ ...d, phaseId });
      });
    load();
    const unlisten = [listen("climb-changed", load), listen("sessions-imported", load)];
    return () => {
      stale = true;
      unlisten.forEach((u) => u.then((f) => f()));
    };
  }, [phaseId]);

  // Between a phase ending and the reload, keep the last answer (else the
  // finished phase would be missing for a moment and the climber would drop).
  if (data && data.phaseId === phaseId) {
    const live = liveFocusMs(state, now);
    const running = state && live > 0 && now > state.phase_started_at ? [{ from: state.phase_started_at, to: now, ms: live }] : [];
    last.current = replay(data.events, [...data.spans, ...running]);
  }
  const climb = data ? last.current : undefined; // undefined = loading, null = no mountain yet
  const m = climb ? mountainById(climb.mountain) : null;
  const fall = climb?.lastFall;
  return {
    climb,
    mountain: m,
    stats: climb && m ? climbStats(m, climb.ms) : null,
    /** Metres just lost, for a few seconds after a fall. */
    fell: fall && fall.metres > 0 && now - fall.at < FALL_SHOWN_MS ? fall.metres : null,
  };
}

/** "−100 m" next to the altitude, for a few seconds after a fall. */
function Fell({ metres }: { metres: number | null }) {
  if (!metres) return null;
  return (
    <span role="status" className="ml-1.5 rounded-[3px] bg-[#b42318] px-1.5 py-0.5 font-semibold text-white">
      −{metres} m
    </span>
  );
}

export function Expedition({ state, children }: { state: TimerState; children?: ReactNode }) {
  const { climb, mountain: m, stats, fell } = useClimb(state);
  const [picking, setPicking] = useState(false);
  const [profile, setProfile] = useState<{ id: string; points: [number, number, number][] } | null>(null);

  if (climb === undefined) return <div className="h-full w-full bg-[#a9c6e2]" />;
  const summits = climb?.summits ?? [];

  /** Switch mountains; the one you leave keeps its progress. */
  const choose = async (next: Mountain) => {
    await invoke("choose_mountain", { mountain: next.id });
    setPicking(false);
  };

  const showPicker = !m || !stats || picking;
  return (
    <div className="relative h-full w-full overflow-hidden bg-[#a9c6e2]">
      <Suspense fallback={null}>
        <Mountain3D mountain={m ?? MOUNTAINS[3]} fraction={stats?.fraction ?? 0} onProfile={(points) => setProfile({ id: (m ?? MOUNTAINS[3]).id, points })} />
      </Suspense>

      {m && stats && (
        <>
          {/* Name and altitude, dark on the pale sky. */}
          <div className="pointer-events-none absolute left-8 top-6 text-[#13233a]">
            <div className="font-mono text-[11px] uppercase tracking-wider opacity-70">
              {m.country} · {m.route}
            </div>
            <div className="mt-1 text-[34px] font-semibold leading-none tracking-tight">{m.name}</div>
            <div className="mt-2 font-mono text-[15px] tabular-nums">
              {stats.altitude.toLocaleString()} m <span className="opacity-55">/ {m.height.toLocaleString()} m</span>
              <Fell metres={fell} />
            </div>
            <SummitBadges summits={summits} className="mt-3" />
          </div>

          <div className={`absolute inset-x-6 bottom-6 flex items-center gap-5 rounded-xl px-5 py-3.5 ${glass}`}>
            <div className="min-w-0 flex-1">
              {profile?.id === m.id ? (
                <ElevationProfile points={profile.points} fraction={stats.fraction} />
              ) : (
                <div className="h-7" />
              )}
              <div className="mt-2 truncate font-mono text-[12px] tabular-nums text-[#aab6c8]">
                {stats.done
                  ? "Summit reached"
                  : `${hoursMinutes(climb!.ms)} of ${m.hours} h · ${hoursMinutes(stats.remainingMs)} to the summit · from ${m.startName}`}
              </div>
            </div>
            <button
              onClick={() => setPicking(true)}
              className={`flex h-9 shrink-0 items-center gap-2 rounded-lg px-3.5 text-[13px] ${
                stats.done ? "bg-accent font-medium text-accent-ink" : "ring-1 ring-white/20 hover:bg-white/10"
              }`}
            >
              <MountainIcon size={15} />
              {stats.done ? "Next expedition" : "Change"}
            </button>
          </div>
        </>
      )}

      {children && <div className="absolute right-6 top-6">{children}</div>}

      {showPicker && (
        <div className="absolute inset-0 flex items-center justify-center bg-[rgba(11,15,23,0.35)] p-8">
          <Picker
            title={!m ? "Choose your first expedition" : stats?.done ? `Summit of ${m.name} reached. Where next?` : "Choose an expedition"}
            current={m && !stats?.done ? m.id : null}
            summits={summits}
            progress={climb?.progress ?? {}}
            onPick={choose}
            onCancel={m ? () => setPicking(false) : undefined}
          />
        </div>
      )}
    </div>
  );
}

/**
 * Progress as the route's elevation profile: the climbed part filled in the
 * accent colour, the rest faint, a dot where the climber is.
 */
export function ElevationProfile({ points, fraction }: { points: [number, number, number][]; fraction: number }) {
  // Where the climber is along the distance: the first point whose progress reaches `fraction`.
  const k = Math.max(0, points.findIndex((p) => p[2] >= fraction));
  const at = points[k];
  const reached = at[0];
  const lo = Math.min(...points.map((p) => p[1])), hi = Math.max(...points.map((p) => p[1]));
  const y = (h: number) => 26 - ((h - lo) / Math.max(1, hi - lo)) * 24; // 28 px tall, 2 px headroom
  const line = points.map(([x, h]) => `${(x * 1000).toFixed(1)},${y(h).toFixed(1)}`).join(" L");
  const area = `M0,28 L${line} L1000,28 Z`;
  return (
    <div className="relative h-7">
      <svg viewBox="0 0 1000 28" preserveAspectRatio="none" className="absolute inset-0 h-full w-full" aria-hidden>
        <defs>
          <clipPath id="climbed">
            <rect x="0" y="0" width={reached * 1000} height="28" />
          </clipPath>
        </defs>
        <path d={area} fill="rgba(255,255,255,0.12)" />
        <path d={area} fill="var(--accent)" opacity="0.85" clipPath="url(#climbed)" />
      </svg>
      <span
        className="absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent ring-2 ring-white/80"
        style={{ left: `${reached * 100}%`, top: `${(y(at[1]) / 28) * 100}%` }}
      />
    </div>
  );
}

/** Summits reached, one badge per mountain (with how many times). */
export function SummitBadges({ summits, className = "" }: { summits: Climb["summits"]; className?: string }) {
  if (!summits.length) return null;
  const counts = new Map<string, number>();
  for (const s of summits) counts.set(s.mountain, (counts.get(s.mountain) ?? 0) + 1);
  return (
    <div className={`flex flex-wrap gap-1.5 ${className}`}>
      {[...counts].map(([id, n]) => (
        <span key={id} className="flex items-center gap-1 rounded-full bg-white/70 px-2 py-0.5 text-[11px] font-medium text-[#13233a] ring-1 ring-black/5" title={`Summit reached ${n}×`}>
          <MountainIcon size={11} />
          {mountainById(id).name}
          {n > 1 && <span className="opacity-60">×{n}</span>}
        </span>
      ))}
    </div>
  );
}

/** The mini timer window's view: the climber up close, with the altitude. */
export function MiniClimb({ state }: { state: TimerState }) {
  const { mountain: m, stats, fell } = useClimb(state);
  if (!m || !stats) return null;
  return (
    // pointer-events-none: the scene is part of the window's drag handle.
    <div className="pointer-events-none relative h-full w-full bg-[#a9c6e2]">
      <Suspense fallback={null}>
        <Mountain3D mountain={m} fraction={stats.fraction} follow />
      </Suspense>
      <div className={`absolute left-2 top-2 rounded-md px-2 py-1 ${glass}`} style={glassText}>
        <div className="text-[13px] font-semibold leading-tight">{m.name}</div>
        <div className="font-mono text-[11px] tabular-nums">
          {stats.altitude.toLocaleString()} m <span className="opacity-55">/ {m.height.toLocaleString()} m</span>
          <Fell metres={fell} />
        </div>
      </div>
    </div>
  );
}

/** On the block screen: what opening this just cost (nothing if it's the same slip again). */
export function FallNote({ since }: { since: number }) {
  const { climb, mountain: m, stats } = useClimb(useTimerState());
  const fall = climb?.lastFall;
  if (!m || !stats || !fall || fall.at < since || fall.metres === 0) return null;
  return (
    <p role="status" className="mt-3 text-[15px] text-danger">
      Your climber fell {fall.metres} m on {m.name}, down to {stats.altitude.toLocaleString()} m.
    </p>
  );
}

function Picker(props: {
  title: string;
  current: string | null;
  summits: Climb["summits"];
  progress: Record<string, number>;
  onPick: (m: Mountain) => void;
  onCancel?: () => void;
}) {
  const count = (id: string) => props.summits.filter((s) => s.mountain === id).length;
  return (
    <div className="max-h-full w-full max-w-xl overflow-y-auto rounded-xl border border-line bg-panel p-5 shadow-2xl">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="label">Expedition</div>
          <div className="mt-1 text-[17px] font-medium">{props.title}</div>
          <p className="mt-1 text-[13px] text-muted">
            One hour of focus is one hour of real climbing on the mountain's usual route. Switching keeps your progress on each mountain. Opening something blocked during focus makes you fall.
          </p>
        </div>
        {props.onCancel && (
          <Button variant="ghost" onClick={props.onCancel}>
            Cancel
          </Button>
        )}
      </div>
      <ul className="mt-4 flex flex-col divide-y divide-line border-y border-line">
        {MOUNTAINS.map((m) => (
          <li key={m.id}>
            <button
              onClick={() => props.onPick(m)}
              disabled={m.id === props.current}
              className="flex w-full items-center gap-3 px-2 py-2.5 text-left hover:bg-hover disabled:opacity-50"
            >
              <span className="flex-1">
                <span className="block text-[14px]">{m.name}</span>
                <span className="block font-mono text-[11px] text-muted">
                  {m.country} · {m.height.toLocaleString()} m · {m.route}
                </span>
              </span>
              {(props.progress[m.id] ?? 0) > 0 && (
                <span className="font-mono text-[11px] tabular-nums text-accent" title="How far up you are">
                  {Math.floor(climbStats(m, props.progress[m.id]).fraction * 100)} %
                </span>
              )}
              {count(m.id) > 0 && (
                <span className="flex items-center gap-1 font-mono text-[11px] text-muted" title="Times you reached the summit">
                  <Check size={12} /> {count(m.id)}
                </span>
              )}
              <span className="w-12 text-right font-mono text-[12px] tabular-nums">{m.hours} h</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
