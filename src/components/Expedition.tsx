// The homepage's expedition: the mountain your focus time is climbing, in 3D,
// filling the page. `children` (the timer) float over the sky; how far up you
// are sits over the foot of the mountain; the picker opens on top.

import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, Mountain as MountainIcon } from "lucide-react";
import { Button, useConfirm } from "./ui";
import { getSetting } from "../lib/settings";
import { getRange, getSession } from "../lib/session";
import { climbStats, focusSince, hoursMinutes, mountainById, MOUNTAINS, type Climb, type Mountain } from "../lib/mountains";
import { useNow, type TimerState } from "../lib/timer";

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

export function Expedition({ state, children }: { state: TimerState; children?: ReactNode }) {
  const [climb, setClimb] = useState<Climb | null | undefined>(undefined); // undefined = loading
  const [banked, setBanked] = useState(0); // finished focus time since the climb started
  const [picking, setPicking] = useState(false);
  const now = useNow(1000);
  const confirm = useConfirm();

  useEffect(() => {
    getSetting<Climb>("climb").then((c) => setClimb(c ?? null));
  }, []);

  // Recount when the climb changes, a phase ends, or a session ends.
  const sessionId = state?.session_id ?? null;
  const phaseId = state?.phase_id ?? null;
  useEffect(() => {
    if (!climb) return;
    const since = climb.since;
    (async () => {
      const finished = await getRange(since, Date.now()); // finished sessions only
      let ms = focusSince(finished.phases, since);
      if (sessionId !== null) {
        const live = await getSession(sessionId);
        ms += focusSince(live.phases.filter((p) => p.ended_at !== null), since);
      }
      setBanked(ms);
    })();
  }, [climb, sessionId, phaseId]);

  if (climb === undefined) return <div className="h-full w-full bg-[#a9c6e2]" />;

  const m = climb ? mountainById(climb.mountain) : null;
  const liveMs = state && climb && state.phase_started_at >= climb.since ? liveFocusMs(state, now) : 0;
  const stats = m ? climbStats(m, banked + liveMs) : null;
  const summits = climb?.summits ?? [];

  const choose = async (next: Mountain) => {
    if (m && stats && !stats.done && stats.fraction > 0) {
      const ok = await confirm({
        title: `Switch to ${next.name}?`,
        message: `You're ${Math.round(stats.fraction * 100)} % up ${m.name}. That progress is lost.`,
        confirmLabel: "Switch",
        danger: true,
      });
      if (!ok) return;
    }
    const reached = m && stats?.done ? [...summits, { mountain: m.id, at: Date.now() }] : summits;
    const c = { mountain: next.id, since: Date.now(), summits: reached };
    await invoke("set_setting", { key: "climb", value: c });
    setClimb(c);
    setBanked(0);
    setPicking(false);
  };

  const showPicker = !m || !stats || picking;
  return (
    <div className="relative h-full w-full overflow-hidden bg-[#a9c6e2]">
      <Suspense fallback={null}>
        <Mountain3D mountain={m ?? MOUNTAINS[3]} fraction={stats?.fraction ?? 0} />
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
            </div>
          </div>

          <div className={`absolute inset-x-6 bottom-6 flex items-center gap-5 rounded-xl px-5 py-3.5 ${glass}`}>
            <div className="min-w-0 flex-1">
              <div className="h-1.5 overflow-hidden rounded-full bg-white/15">
                <div className="h-full rounded-full bg-[var(--ph-focus)] transition-[width] duration-1000" style={{ width: `${stats.fraction * 100}%` }} />
              </div>
              <div className="mt-2 truncate font-mono text-[12px] tabular-nums text-[#aab6c8]">
                {stats.done
                  ? "Summit reached"
                  : `${hoursMinutes(banked + liveMs)} of ${m.hours} h · ${hoursMinutes(stats.remainingMs)} to the summit · from ${m.startName}`}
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
            onPick={choose}
            onCancel={m ? () => setPicking(false) : undefined}
          />
        </div>
      )}
    </div>
  );
}

function Picker(props: {
  title: string;
  current: string | null;
  summits: Climb["summits"];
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
          <p className="mt-1 text-[13px] text-muted">One hour of focus is one hour of real climbing on the mountain's usual route.</p>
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
