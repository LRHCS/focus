// Dev-only page (not part of the app build): the mini timer window at its real
// size with a fake backend. Open /dev/mini.html?m=table&h=2 (h = hours climbed).
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { createRoot } from "react-dom/client";
import "../src/index.css";
import MiniApp from "../src/MiniApp";

const q = new URLSearchParams(location.search);
const now = Date.now();
const since = now - 100 * 3_600_000;
const state = { session_id: 2, focus_min: 25, break_min: 5, task_label: null, kind: "focus", phase_id: 9, phase_started_at: now, ends_at: now + 19 * 60_000, paused: false, remaining_ms: null, focus_blocks_done: 1, last_focus_phase: null };
mockWindows("mini");
mockIPC((cmd, args) => {
  const a = args as Record<string, unknown>;
  if (cmd === "get_setting") return a.key === "climb" ? { mountain: q.get("m") ?? "table", since, summits: [] } : null;
  if (cmd === "get_range")
    return { sessions: [], events: [], blocks: [], tasks: [], phases: [{ id: 1, session_id: 1, kind: "focus", started_at: since + 1000, ended_at: since + 1000 + Number(q.get("h") ?? 1) * 3_600_000, paused_ms: 0, completed: true }] };
  if (cmd === "plugin:event|listen") return 1;
  if (cmd === "get_timer_state") return state;
  if (cmd === "get_session") return { session: {}, phases: [], events: [], blocks: [], tasks: [] };
  return null;
}, { shouldMockEvents: true });

// MiniApp fills the viewport: set the browser to 280 × 300, the real window size.
createRoot(document.getElementById("root")!).render(<MiniApp />);
