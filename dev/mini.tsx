// Dev-only page (not part of the app build): the mini timer window at its real
// size with a fake backend. Open /dev/mini.html?m=table&h=2 (h = hours climbed).
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { createRoot } from "react-dom/client";
import "../src/index.css";
import MiniApp from "../src/MiniApp";

const q = new URLSearchParams(location.search);
const now = Date.now();
const since = now - 100 * 3_600_000;
const state = { session_id: 2, focus_min: 25, break_min: 5, long_rest: { min: 20, after: 100 }, task_label: null, kind: "focus", phase_id: 9, phase_started_at: now, ends_at: now + 19 * 60_000, paused: false, remaining_ms: null, focus_blocks_done: 1, last_focus_phase: null };
const event = (kind: string, at: number, mountain: string | null) => ({ uid: kind + at, at, kind, mountain, ms: null, ref: null });
const focused = Number(q.get("h") ?? 1) * 3_600_000;
const climb = { events: [event("start", since, q.get("m") ?? "table")], spans: [{ from: since, to: since + focused, ms: focused }] };
// In the console: fall()
Object.assign(window, { fall: () => (climb.events.push(event("fall", Date.now(), null)), emit("climb-changed")) });
mockWindows("mini");
mockIPC((cmd) => {
  if (cmd === "get_climb") return climb;
  if (cmd === "get_timer_state") return state;
  if (cmd === "get_session") return { session: {}, phases: [], events: [], blocks: [], tasks: [] };
  return null;
}, { shouldMockEvents: true });

// MiniApp fills the viewport: set the browser to 280 × 300, the real window size.
createRoot(document.getElementById("root")!).render(<MiniApp />);
