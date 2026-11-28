/**
 * DEV ONLY: realistic fake history, generated in memory (never written to the
 * database), so the cross-session insights can be previewed before you have
 * weeks of real data. Deterministic: same seed → same history.
 */
import type { SessionBundle } from "../aggregate";
import { makeSession, type BlockSpec, type EventSpec } from "./fixtures";

/** Small seeded random generator (mulberry32). */
function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LEARNING: EventSpec[] = [
  ["Code.exe", "learning", 0],
  ["Notion.exe", "learning", 0],
  ["chrome.exe", "learning", 0, "moodle-app2.let.ethz.ch"],
  ["chrome.exe", "learning", 0, "leetcode.com"],
  ["Anki.exe", "learning", 0],
];
const OFF: EventSpec[] = [
  ["chrome.exe", "distraction", 0, "youtube.com"],
  ["chrome.exe", "distraction", 0, "reddit.com"],
  ["WhatsApp.exe", "neutral", 0],
  ["chrome.exe", "neutral", 0, "mail.google.com"],
];

export function sampleHistory(now: number, days = 30, seed = 7): SessionBundle[] {
  const r = rng(seed);
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const out: SessionBundle[] = [];
  for (let d = days - 1; d >= 0; d--) {
    if (r() < 0.25) continue; // some days off
    const sessions = r() < 0.4 ? 2 : 1;
    for (let k = 0; k < sessions; k++) {
      const evening = k === 1 || r() < 0.3;
      const hour = evening ? 19 + Math.floor(r() * 3) : 8 + Math.floor(r() * 4);
      const start = new Date(now - d * 86_400_000);
      start.setHours(hour, Math.floor(r() * 60), 0, 0);
      const long = r() < 0.35;
      const focusMin = long ? 50 : 25;
      const nBlocks = 2 + Math.floor(r() * 4);
      // Evenings and late blocks are worse — the patterns the insights should find.
      const blocks: BlockSpec[] = Array.from({ length: nBlocks }, (_, i) => {
        const offShare = Math.min(0.75, 0.08 + (evening ? 0.35 : 0) + (i >= 3 ? 0.3 : 0) + r() * 0.12);
        const events: EventSpec[] = [];
        let left = focusMin;
        while (left > 0) {
          const off = r() < offShare;
          const min = Math.min(left, off ? 1 + Math.floor(r() * 4) : 3 + Math.floor(r() * 12));
          const base = off ? pick(OFF) : pick(LEARNING);
          events.push([base[0], base[1], min, base[3]]);
          left -= min;
        }
        return { events, blocks: r() < 0.2 ? [r() < 0.5 ? "returned" : "overrode"] : [] };
      });
      out.push(
        makeSession({
          start: start.getTime(),
          focusMin,
          breakMin: long ? 10 : 5,
          label: pick(["Analysis II", "Algorithms & Data Structures", "LeetCode", null]),
          blocks,
          breakEvents: [["chrome.exe", "distraction", long ? 10 : 5, "youtube.com"]],
          waitingMin: evening ? 2 + Math.floor(r() * 6) : Math.floor(r() * 2),
        }),
      );
    }
  }
  return out;
}
