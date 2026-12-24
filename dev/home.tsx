// Dev-only page (not part of the app build): the homepage with a fake backend,
// to look at the layout in a browser. /dev/home.html?running=1 shows a session.
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { createRoot } from "react-dom/client";
import "../src/index.css";
import { ConfirmProvider } from "../src/components/ui";
import SessionPage from "../src/pages/SessionPage";

const now = Date.now();
const since = now - 5 * 3_600_000;
const running = new URLSearchParams(location.search).has("running");
const event = (kind: string, at: number, mountain: string | null) => ({ uid: kind + at, at, kind, mountain, ms: null, ref: null });
const climb = {
  events: [event("old_summit", since - 1, "fuji"), event("start", since, "matterhorn")],
  spans: [{ from: since, to: since + 2.6 * 3_600_000, ms: 2.6 * 3_600_000 }],
};
// In the console: fall()
Object.assign(window, { fall: () => (climb.events.push(event("fall", Date.now(), null)), emit("climb-changed")) });
mockWindows("main");
mockIPC((cmd, args) => {
  const a = args as Record<string, unknown>;
  if (cmd === "get_climb") return climb;
  if (cmd === "get_range") return { sessions: [], events: [], blocks: [], tasks: [], phases: [] };
  if (cmd === "get_session") return { session: {}, phases: [], events: [], blocks: [], tasks: [] };
  return null;
}, { shouldMockEvents: true });

const state = running
  ? { session_id: 2, focus_min: 25, break_min: 5, long_rest: { min: 20, after: 100 }, task_label: "Analysis II – sheet 7", kind: "focus" as const, phase_id: 9, phase_started_at: now - 6 * 60_000, ends_at: now + 19 * 60_000, paused: false, remaining_ms: null, focus_blocks_done: 1, last_focus_phase: null }
  : null;

createRoot(document.getElementById("root")!).render(
  <ConfirmProvider>
    <SessionPage state={state} />
  </ConfirmProvider>,
);
