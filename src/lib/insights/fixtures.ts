/**
 * Builds realistic sessions from a compact description. Used by the insight
 * tests and by the dev-only sample-data preview (sample.ts).
 *
 *   makeSession({ start, blocks: [{ events: [["Code.exe", "learning", 20], ["chrome.exe", "distraction", 5, "youtube.com"]] }] })
 */
import type { SessionBundle } from "../aggregate";
import type { BlockRow, Category, EventRow, PhaseRow } from "../session";

const MIN = 60_000;

/** [app, category, minutes, domain?] */
export type EventSpec = [string, Category, number, string?];

export type BlockSpec = {
  events: EventSpec[];
  /** Block attempts during this block. */
  blocks?: BlockRow["outcome"][];
  /** Ended early (End clicked). */
  cutShort?: boolean;
};

export type SessionSpec = {
  start: number;
  focusMin?: number;
  breakMin?: number;
  label?: string | null;
  blocks: BlockSpec[];
  /** What happened during each break (same for all breaks). */
  breakEvents?: EventSpec[];
  /** Minutes between a break ending and clicking "Start focus". */
  waitingMin?: number;
};

let nextId = 1;

export function makeSession(spec: SessionSpec): SessionBundle {
  const sid = nextId++;
  const phases: PhaseRow[] = [];
  const events: EventRow[] = [];
  const blocks: BlockRow[] = [];
  let t = spec.start;

  const addEvents = (phase: PhaseRow, list: EventSpec[]) => {
    let et = phase.started_at;
    for (const [app, category, min, domain] of list) {
      events.push({ id: nextId++, session_id: sid, phase_id: phase.id, started_at: et, ended_at: et + min * MIN, app, title: null, domain: domain ?? null, category });
      et += min * MIN;
    }
    return et;
  };

  spec.blocks.forEach((b, i) => {
    const focusLen = b.events.reduce((s, e) => s + e[2], 0) * MIN;
    const focus: PhaseRow = { id: nextId++, session_id: sid, kind: "focus", started_at: t, ended_at: t + focusLen, paused_ms: 0, completed: !b.cutShort };
    phases.push(focus);
    addEvents(focus, b.events);
    for (const outcome of b.blocks ?? []) {
      blocks.push({ session_id: sid, phase_id: focus.id, at: t + focusLen / 2, kind: "app", target: "steam.exe", outcome });
    }
    t += focusLen;
    if (i === spec.blocks.length - 1) return;

    const breakLen = (spec.breakMin ?? 5) * MIN;
    const brk: PhaseRow = { id: nextId++, session_id: sid, kind: "break", started_at: t, ended_at: t + breakLen, paused_ms: 0, completed: true };
    phases.push(brk);
    if (spec.breakEvents) addEvents(brk, spec.breakEvents);
    t += breakLen;
    const waitLen = (spec.waitingMin ?? 0) * MIN;
    if (waitLen > 0) {
      const wait: PhaseRow = { id: nextId++, session_id: sid, kind: "waiting", started_at: t, ended_at: t + waitLen, paused_ms: 0, completed: true };
      phases.push(wait);
      if (spec.breakEvents) addEvents(wait, [[spec.breakEvents[0][0], spec.breakEvents[0][1], spec.waitingMin!, spec.breakEvents[0][3]]]);
      t += waitLen;
    }
  });

  return {
    session: { id: sid, started_at: spec.start, ended_at: t, focus_min: spec.focusMin ?? 25, break_min: spec.breakMin ?? 5, task_label: spec.label ?? null, origin: null, remote_score: null, shared_id: null, used_ms: 0 },
    phases,
    events,
    blocks,
  };
}

/** A clean 25-minute block of one Learning app. */
export const cleanBlock = (app = "Code.exe", min = 25): BlockSpec => ({ events: [[app, "learning", min]] });
