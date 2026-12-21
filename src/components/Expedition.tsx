// The homepage's expedition: a 3D view of the mountain your focus time is
// climbing, how far up you are, and a picker for the next climb.

import { lazy, Suspense, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Check, Mountain as MountainIcon } from "lucide-react";
import { Button, Panel, useConfirm } from "./ui";
import { getSetting } from "../lib/settings";
import { getRange, getSession } from "../lib/session";
import { climbStats, focusSince, hoursMinutes, mountainById, MOUNTAINS, type Climb, type Mountain } from "../lib/mountains";
import { useNow, type TimerState } from "../lib/timer";

// three.js is big; load it only when the panel shows.
const Mountain3D = lazy(() => import("./Mountain3D"));

/** Focus time of the running focus phase so far. */
function liveFocusMs(s: TimerState, now: number): number {
  if (!s || s.kind !== "focus") return 0;
  const remaining = s.paused || s.ends_at === null ? (s.remaining_ms ?? 0) : s.ends_at - now;
  return Math.max(0, s.focus_min * 60_000 - remaining);
}

export function Expedition({ state }: { state: TimerState }) {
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

  const save = async (c: Climb) => {
    await invoke("set_setting", { key: "climb", value: c });
    setClimb(c);
    setBanked(0);
    setPicking(false);
  };

  if (climb === undefined) return null;

  const m = climb ? mountainById(climb.mountain) : null;
  const liveMs = state && state.phase_started_at >= (climb?.since ?? Infinity) ? liveFocusMs(state, now) : 0;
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
    await save({ mountain: next.id, since: Date.now(), summits: reached });
  };

  if (!m || !stats || picking)
    return (
      <Picker
        title={!m ? "Choose your first expedition" : stats?.done ? `Summit of ${m.name} reached. Where next?` : "Choose an expedition"}
        current={m && !stats?.done ? m.id : null}
        summits={summits}
        onPick={choose}
        onCancel={m ? () => setPicking(false) : undefined}
      />
    );

  return (
    <Panel className="w-full overflow-hidden">
      <div className="relative h-[300px]">
        <Suspense fallback={<div className="h-full w-full bg-[#a9c8e6]" />}>
          <Mountain3D mountain={m} fraction={stats.fraction} />
        </Suspense>
        {/* Text over the sky: dark on the light-blue background in both themes. */}
        <div className="pointer-events-none absolute left-5 top-4 text-[#1b2a38]">
          <div className="font-mono text-[11px] uppercase tracking-wider opacity-70">
            {m.country} · {m.route}
          </div>
          <div className="mt-1 text-[22px] font-medium leading-tight">{m.name}</div>
          <div className="mt-1 font-mono text-[13px] tabular-nums">
            {stats.altitude.toLocaleString()} m <span className="opacity-60">/ {m.height.toLocaleString()} m</span>
          </div>
        </div>
      </div>
      <div className="flex items-center gap-4 border-t border-line px-5 py-3">
        <div className="flex-1">
          <div className="h-1.5 overflow-hidden rounded-full bg-hover">
            <div className="h-full rounded-full bg-[var(--ph-focus)] transition-[width] duration-1000" style={{ width: `${stats.fraction * 100}%` }} />
          </div>
          <div className="mt-1.5 font-mono text-[12px] tabular-nums text-muted">
            {stats.done
              ? "Summit reached"
              : `${hoursMinutes(banked + liveMs)} of ${m.hours} h · ${hoursMinutes(stats.remainingMs)} of focus to the summit · from ${m.startName}`}
          </div>
        </div>
        <Button variant={stats.done ? "primary" : "ghost"} icon={MountainIcon} onClick={() => setPicking(true)}>
          {stats.done ? "Next expedition" : "Change"}
        </Button>
      </div>
    </Panel>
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
    <Panel className="w-full px-5 py-4">
      <div className="flex items-center justify-between">
        <div>
          <div className="label">Expedition</div>
          <div className="mt-1 text-[15px] font-medium">{props.title}</div>
          <p className="mt-1 text-[13px] text-muted">One hour of focus is one hour of real climbing on the mountain's usual route.</p>
        </div>
        {props.onCancel && (
          <Button variant="ghost" onClick={props.onCancel}>
            Cancel
          </Button>
        )}
      </div>
      <ul className="mt-4 grid grid-cols-2 gap-2">
        {MOUNTAINS.map((m) => (
          <li key={m.id}>
            <button
              onClick={() => props.onPick(m)}
              disabled={m.id === props.current}
              className="flex w-full items-center gap-3 rounded-md border border-line px-3 py-2 text-left hover:bg-hover disabled:opacity-50"
            >
              <span className="flex-1">
                <span className="block text-[14px]">{m.name}</span>
                <span className="block font-mono text-[11px] text-muted">
                  {m.country} · {m.height.toLocaleString()} m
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
    </Panel>
  );
}
