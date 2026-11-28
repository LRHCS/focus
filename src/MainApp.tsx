import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { useTimerState } from "./lib/timer";
import SessionPage from "./pages/SessionPage";
import SessionReport from "./pages/SessionReport";
import RulesPage from "./pages/RulesPage";
import SettingsPage from "./pages/SettingsPage";

type Page = "session" | "rules" | "settings";
const PAGES: { id: Page; label: string }[] = [
  { id: "session", label: "Session" },
  { id: "rules", label: "Rules" },
  { id: "settings", label: "Settings" },
];

/** Dashboard window: navigation + pages. The report opens when a session ends. */
export default function MainApp() {
  const [page, setPage] = useState<Page>("session");
  const [reportId, setReportId] = useState<number | null>(null);
  const state = useTimerState();

  // Rust emits "session-ended" with the session id when you click End.
  useEffect(() => {
    const unlisten = listen<number>("session-ended", (e) => {
      setReportId(e.payload);
      setPage("session");
    });
    return () => {
      unlisten.then((f) => f());
    };
  }, []);

  return (
    <main className="min-h-screen bg-slate-950 text-slate-100">
      <nav className="flex items-center gap-1 border-b border-slate-800 px-8 py-3">
        <span className="mr-6 text-xl font-semibold">Focus</span>
        {PAGES.map((p) => (
          <button
            key={p.id}
            onClick={() => {
              setPage(p.id);
              setReportId(null);
            }}
            className={`rounded px-3 py-1.5 text-sm ${
              page === p.id && reportId === null ? "bg-slate-800" : "text-slate-400 hover:text-slate-100"
            }`}
          >
            {p.label}
          </button>
        ))}
      </nav>
      <div className="max-w-3xl p-8">
        {reportId !== null ? (
          <SessionReport id={reportId} onClose={() => setReportId(null)} />
        ) : page === "session" ? (
          <SessionPage state={state} />
        ) : page === "rules" ? (
          <RulesPage />
        ) : (
          <SettingsPage />
        )}
      </div>
    </main>
  );
}
