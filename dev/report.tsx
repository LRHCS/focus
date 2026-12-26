// Dev-only page (not part of the app build): a session report with sample data,
// in a browser. The landing page's screenshot comes from here (website/scripts/shots.mjs).
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { createRoot } from "react-dom/client";
import "../src/index.css";
import { ConfirmProvider } from "../src/components/ui";
import { makeSession } from "../src/lib/insights/fixtures";
import { sampleHistory } from "../src/lib/insights/sample";
import SessionReport from "../src/pages/SessionReport";

const start = new Date("2026-12-14T09:10:00").getTime();
const history = sampleHistory(start - 86_400_000);
const session = makeSession({
  start,
  label: "Linear algebra, sheet 7",
  blocks: [
    { events: [["Code.exe", "learning", 9], ["chrome.exe", "learning", 16, "overleaf.com"]] },
    { events: [["Notion.exe", "learning", 12], ["chrome.exe", "distraction", 2, "youtube.com"], ["Notion.exe", "learning", 11]], blocks: ["returned"] },
    { events: [["Anki.exe", "learning", 25]] },
    { events: [["Code.exe", "learning", 18], ["WhatsApp.exe", "neutral", 1], ["Code.exe", "learning", 6]] },
  ],
  waitingMin: 1,
});
mockWindows("main");
mockIPC((cmd) => {
  if (cmd === "get_session") return { ...session, tasks: [] };
  if (cmd === "get_range")
    return { sessions: history.map((b) => b.session), phases: history.flatMap((b) => b.phases), events: history.flatMap((b) => b.events), blocks: history.flatMap((b) => b.blocks), tasks: [] };
  if (cmd === "get_setting") return null;
  return [];
}, { shouldMockEvents: true });

createRoot(document.getElementById("root")!).render(
  <ConfirmProvider>
    <main style={{ maxWidth: 1000, margin: "0 auto", padding: 32 }}>
      <SessionReport id={session.session.id} onClose={() => {}} />
    </main>
  </ConfirmProvider>,
);
