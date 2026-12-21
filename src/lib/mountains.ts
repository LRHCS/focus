// Expeditions: your focus time climbs a real mountain. One focused hour is one
// hour of climbing on the mountain's usual route, so a climb takes several days
// of study. Times are typical ascent times (no descent):
//   Table Mountain  Platteklip Gorge, ~2 h
//   Mount Olympus   Prionia → Refuge A → Mytikas, ~6 h
//   Mount Fuji      Yoshida Trail from the 5th station, 5–7 h
//   Matterhorn      Schwarzsee → Hörnli hut ~2 h, hut → summit 4–5 h
//   Mont Blanc      Goûter route from the Nid d'Aigle, 9–11 h
// The long ones are shortened: only the climb itself from the start point,
// without acclimatisation trips, load carries and rest days (the real
// expeditions take 1–8 weeks).

import { activeMs, type PhaseRow } from "./session";

export type Mountain = {
  id: string;
  name: string;
  country: string;
  /** Summit, metres. */
  height: number;
  /** Where the climb starts, metres. */
  start: number;
  startName: string;
  route: string;
  /** Focus hours to the summit. */
  hours: number;
};

export const MOUNTAINS: Mountain[] = [
  { id: "table", name: "Table Mountain", country: "South Africa", height: 1085, start: 360, startName: "Tafelberg Road", route: "Platteklip Gorge", hours: 2 },
  { id: "olympus", name: "Mount Olympus", country: "Greece", height: 2918, start: 1100, startName: "Prionia", route: "Via Refuge A", hours: 6 },
  { id: "fuji", name: "Mount Fuji", country: "Japan", height: 3776, start: 2305, startName: "5th station", route: "Yoshida Trail", hours: 6 },
  { id: "matterhorn", name: "Matterhorn", country: "Switzerland", height: 4478, start: 2583, startName: "Schwarzsee", route: "Hörnli Ridge", hours: 7 },
  { id: "montblanc", name: "Mont Blanc", country: "France / Italy", height: 4806, start: 2372, startName: "Nid d'Aigle", route: "Goûter Route", hours: 10 },
  { id: "kilimanjaro", name: "Kilimanjaro", country: "Tanzania", height: 5895, start: 1800, startName: "Machame Gate", route: "Machame Route", hours: 20 },
  { id: "aconcagua", name: "Aconcagua", country: "Argentina", height: 6961, start: 2950, startName: "Horcones", route: "Normal Route", hours: 25 },
  { id: "denali", name: "Denali", country: "USA", height: 6190, start: 2200, startName: "Kahiltna base camp", route: "West Buttress", hours: 30 },
  { id: "k2", name: "K2", country: "Pakistan / China", height: 8611, start: 5150, startName: "Base camp", route: "Abruzzi Spur", hours: 35 },
  { id: "everest", name: "Everest", country: "Nepal / China", height: 8849, start: 5364, startName: "Base camp", route: "South Col", hours: 40 },
];

export const mountainById = (id: string) => MOUNTAINS.find((m) => m.id === id) ?? MOUNTAINS[0];

/** The `climb` setting: the current mountain, since when, and earlier summits. */
export type Climb = {
  mountain: string;
  /** When climbing this mountain was (re)started; focus time after it counts. */
  since: number;
  summits: { mountain: string; at: number }[];
  /** Focus ms saved per mountain when switching away, so a climb can be resumed. */
  progress?: Record<string, number>;
};

/** How far `focusMs` of focus time gets you on `m`. */
export function climbStats(m: Mountain, focusMs: number) {
  const totalMs = m.hours * 3_600_000;
  const fraction = Math.min(1, Math.max(0, focusMs / totalMs));
  return {
    fraction,
    altitude: Math.round(m.start + fraction * (m.height - m.start)),
    remainingMs: Math.max(0, totalMs - focusMs),
    done: fraction >= 1,
  };
}

/**
 * Metres climbed in all expeditions: every summit reached (from the start to
 * the top), progress saved on mountains you switched away from, and the
 * current climb (`currentMs` of focus on `climb.mountain`, saved part included).
 */
export function altitudeClimbed(climb: Climb, currentMs: number): number {
  const gain = (id: string, ms: number) => {
    const m = mountainById(id);
    return climbStats(m, ms).altitude - m.start;
  };
  let metres = climb.summits.reduce((sum, s) => sum + mountainById(s.mountain).height - mountainById(s.mountain).start, 0);
  for (const [id, ms] of Object.entries(climb.progress ?? {})) if (id !== climb.mountain) metres += gain(id, ms);
  return metres + gain(climb.mountain, currentMs);
}

/** Focus time of finished focus phases that started at or after `since`. */
export function focusSince(phases: PhaseRow[], since: number): number {
  return phases.filter((p) => p.kind === "focus" && p.started_at >= since).reduce((sum, p) => sum + activeMs(p), 0);
}

/** "2 h 05 min" / "45 min" (rounded down, so it never says done too early). */
export function hoursMinutes(ms: number): string {
  const min = Math.floor(ms / 60_000);
  const h = Math.floor(min / 60);
  return h ? `${h} h ${String(min % 60).padStart(2, "0")} min` : `${min} min`;
}
