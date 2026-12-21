// Dev-only page (not part of the app build): the homepage with a fake backend,
// to look at the layout in a browser. /dev/home.html?running=1 shows a session.
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { createRoot } from "react-dom/client";
import "../src/index.css";
import { ConfirmProvider } from "../src/components/ui";
import SessionPage from "../src/pages/SessionPage";

const now = Date.now();
const since = now - 5 * 3_600_000;
const running = new URLSearchParams(location.search).has("running");
mockWindows("main");
mockIPC((cmd, args) => {
  const a = args as Record<string, unknown>;
  if (cmd === "get_setting") return a.key === "climb" ? { mountain: "matterhorn", since, summits: [{ mountain: "fuji", at: since - 1 }] } : null;
  if (cmd === "get_range")
    return { sessions: [], events: [], blocks: [], tasks: [], phases: [{ id: 1, session_id: 1, kind: "focus", started_at: since + 1000, ended_at: since + 1000 + 2.6 * 3_600_000, paused_ms: 0, completed: true }] };
  if (cmd === "get_session") return { session: {}, phases: [], events: [], blocks: [], tasks: [] };
  return null;
});

const state = running
  ? { session_id: 2, focus_min: 25, break_min: 5, task_label: "Analysis II – sheet 7", kind: "focus" as const, phase_id: 9, phase_started_at: now - 6 * 60_000, ends_at: now + 19 * 60_000, paused: false, remaining_ms: null, focus_blocks_done: 1, last_focus_phase: null }
  : null;

createRoot(document.getElementById("root")!).render(
  <ConfirmProvider>
    <SessionPage state={state} />
  </ConfirmProvider>,
);
