// Where the climber is. Nothing stores the height: it's worked out from a list
// of events (mountain chosen, fall, …, kept by src-tauri/src/climb.rs) and your
// focus phases. Events are only ever added, so the lists of two PCs can be
// joined without one overwriting the other.

import { climbStats, mountainById } from "./mountains";

/** Mirrors `climb::Event` in src-tauri/src/climb.rs. */
export type ClimbEvent = {
  uid: string;
  at: number;
  /**
   * start: `mountain` chosen · fall: something blocked was opened · undo: the
   * fall `ref` didn't count (tagged as no distraction) · old_…: summits and
   * progress (`ms`) carried over, from before this list existed (1.4.x) or
   * from a PC that joined later (joinClimbs).
   */
  kind: "start" | "fall" | "undo" | "old_summit" | "old_progress";
  mountain: string | null;
  ms: number | null;
  ref: string | null;
};

/** A focus phase: from … to, with `ms` of focus in it (less than its length if paused). */
export type FocusSpan = { from: number; to: number; ms: number };

export type Climb = {
  mountain: string;
  /** Focus time that counts on this mountain, falls taken off; at most what the summit takes. */
  ms: number;
  /** On the summit (it joins `summits` when the next mountain is chosen). */
  done: boolean;
  summits: { mountain: string; at: number }[];
  /** Focus ms on every mountain, the current one included (0 once on its summit). */
  progress: Record<string, number>;
  /** The latest fall on this mountain; 0 metres if the climber was at the start already. */
  lastFall: { at: number; metres: number } | null;
};

/** The climb after all events and focus. Null if no mountain was chosen yet. */
export function replay(events: ClimbEvent[], spans: FocusSpan[]): Climb | null {
  // At the same moment, what's carried over comes before the mountain is chosen.
  const rank = (e: ClimbEvent) => (e.kind.startsWith("old_") ? 0 : 1);
  const list = [...events].sort((a, b) => a.at - b.at || rank(a) - rank(b) || (a.uid < b.uid ? -1 : 1));
  const undone = new Set(list.map((e) => e.ref));

  // Focus time between each event and the next.
  const gained = list.map(() => 0);
  let first = 0, counted = 0; // focus up to here is counted: two PCs at once count once
  for (const span of [...spans].sort((a, b) => a.from - b.from)) {
    const from = Math.max(span.from, counted);
    if (from >= span.to) continue;
    const s = { from, to: span.to, ms: (span.ms * (span.to - from)) / (span.to - span.from) };
    counted = span.to;
    while (first + 1 < list.length && list[first + 1].at <= s.from) first++;
    for (let i = first; i < list.length && list[i].at < s.to; i++) {
      const until = Math.min(s.to, list[i + 1]?.at ?? Infinity);
      const overlap = until - Math.max(s.from, list[i].at);
      if (overlap > 0) gained[i] += (s.ms * overlap) / (s.to - s.from);
    }
  }

  const c: Climb = { mountain: "", ms: 0, done: false, summits: [], progress: {}, lastFall: null };
  list.forEach((e, i) => {
    if (e.kind === "old_summit") c.summits.push({ mountain: e.mountain!, at: e.at });
    if (e.kind === "old_progress") {
      const ms = (c.progress[e.mountain!] = Math.max(c.progress[e.mountain!] ?? 0, e.ms!));
      if (e.mountain === c.mountain && !c.done) c.ms = Math.max(c.ms, ms);
    }
    if (e.kind === "start") {
      if (c.done) c.summits.push({ mountain: c.mountain, at: e.at });
      c.mountain = e.mountain!;
      c.ms = c.progress[c.mountain] ?? 0;
      c.done = false;
      c.lastFall = null;
    }
    if (!c.mountain) return;
    const m = mountainById(c.mountain);
    const total = m.hours * 3_600_000, metresPerMs = (m.height - m.start) / total;
    if (e.kind === "fall" && !undone.has(e.uid) && !c.done) {
      const lost = Math.min(c.ms, m.fall / metresPerMs);
      c.ms -= lost;
      c.lastFall = { at: e.at, metres: Math.round(lost * metresPerMs) };
    }
    c.ms = Math.min(total, c.ms + gained[i]);
    c.done = c.ms >= total;
    c.progress[c.mountain] = c.done ? 0 : c.ms;
  });
  return c.mountain ? c : null;
}

/**
 * This PC syncs for the first time and the cloud already has a climb: what to
 * add to the cloud's events so nothing from here (`mine`) is lost. Joining the
 * two lists as they are would go wrong, since both PCs climbed at the same time.
 * Summits: the ones this PC has more of. Progress: where it got higher. The
 * mountain chosen last stays the current one.
 */
export function joinClimbs(mine: ClimbEvent[], cloud: ClimbEvent[], spans: FocusSpan[], now: number): ClimbEvent[] {
  const here = replay(mine, spans), there = replay(cloud, spans);
  if (!here || !there) return mine;
  const add = (kind: ClimbEvent["kind"], at: number, mountain: string, ms: number | null = null): ClimbEvent => ({ uid: crypto.randomUUID(), at, kind, mountain, ms, ref: null });
  const chosenAt = (list: ClimbEvent[]) => Math.max(...list.filter((e) => e.kind === "start").map((e) => e.at));
  // All summits, the one being stood on included.
  const summits = (c: Climb) => (c.done ? [...c.summits, { mountain: c.mountain, at: now }] : c.summits);

  const events: ClimbEvent[] = [];
  const known = summits(there).map((s) => s.mountain);
  for (const s of summits(here)) {
    const i = known.indexOf(s.mountain);
    if (i >= 0) known.splice(i, 1); // the cloud has this one too
    else events.push(add("old_summit", s.at, s.mountain));
  }
  for (const [id, ms] of Object.entries(here.progress)) {
    if (ms > (there.progress[id] ?? 0) && !(there.done && there.mountain === id)) events.push(add("old_progress", now, id, ms));
  }
  if (!here.done && here.mountain !== there.mountain && chosenAt(mine) > chosenAt(cloud)) events.push(add("start", now, here.mountain));
  return events;
}

/** Metres climbed in all expeditions: summits, saved climbs and the current one. */
export function altitudeClimbed(c: Climb): number {
  const gain = (id: string, ms: number) => climbStats(mountainById(id), ms).altitude - mountainById(id).start;
  const full = (id: string) => mountainById(id).height - mountainById(id).start;
  const saved = Object.entries(c.progress).reduce((sum, [id, ms]) => sum + gain(id, ms), 0);
  return c.summits.reduce((sum, s) => sum + full(s.mountain), saved) + (c.done ? full(c.mountain) : 0);
}
