import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Minus, Settings, ShieldCheck, Square, Timer, X, type LucideIcon } from "lucide-react";
import { ConfirmProvider } from "./components/ui";
import { displaySeconds, formatClock, useNow, useTimerState, type TimerState } from "./lib/timer";
import SessionPage from "./pages/SessionPage";
import SessionReport from "./pages/SessionReport";
import RulesPage from "./pages/RulesPage";
import SettingsPage from "./pages/SettingsPage";

type Page = "session" | "rules" | "settings";
const PAGES: { id: Page; label: string; icon: LucideIcon }[] = [
  { id: "session", label: "Session", icon: Timer },
  { id: "rules", label: "Rules", icon: ShieldCheck },
  { id: "settings", label: "Settings", icon: Settings },
];

/** Dashboard window: sidebar + custom title bar + the current page. */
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

  const go = (p: Page) => {
    setPage(p);
    setReportId(null);
  };

  return (
    <ConfirmProvider>
      <div className="flex h-full">
        <Sidebar page={reportId === null ? page : null} onNavigate={go} timer={state} />
        <div className="flex min-w-0 flex-1 flex-col">
          <TitleBar />
          {/* `key` remounts the scroll area on navigation, so every page starts at the top. */}
          <main key={`${page}-${reportId}`} className="flex-1 overflow-y-auto">
            <div className="mx-auto max-w-[760px] px-12 pb-24 pt-6">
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
        </div>
      </div>
    </ConfirmProvider>
  );
}

function Sidebar({ page, onNavigate, timer }: { page: Page | null; onNavigate: (p: Page) => void; timer: TimerState }) {
  return (
    <aside className="flex w-60 shrink-0 flex-col bg-sidebar">
      {/* Top strip is a drag handle for the window, like the title bar. */}
      <div data-tauri-drag-region className="h-11" />
      <div data-tauri-drag-region className="flex items-center gap-2 px-4 pb-4">
        <span className="flex h-6 w-6 items-center justify-center rounded-md bg-accent text-[13px] font-bold text-white">F</span>
        <span data-tauri-drag-region className="font-semibold">
          Focus
        </span>
      </div>
      <nav className="flex flex-col gap-px px-2">
        {PAGES.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            onClick={() => onNavigate(id)}
            className={`flex h-[30px] items-center gap-2.5 rounded-md px-2.5 text-left transition-colors ${
              page === id ? "bg-active font-medium text-fg" : "text-muted hover:bg-hover hover:text-fg"
            }`}
          >
            <Icon size={17} strokeWidth={1.75} />
            {label}
          </button>
        ))}
      </nav>
      <div className="mt-auto p-2">{timer && <RunningBadge state={timer} onClick={() => onNavigate("session")} />}</div>
    </aside>
  );
}

/** Small live status in the sidebar while a session runs. */
function RunningBadge({ state, onClick }: { state: NonNullable<TimerState>; onClick: () => void }) {
  const now = useNow(1000);
  const color = state.paused ? "var(--bar-gray)" : { focus: "var(--bar-red)", break: "var(--bar-green)", waiting: "#d9a03f" }[state.kind];
  const label = state.paused ? "Paused" : { focus: "Focus", break: "Break", waiting: "Break over" }[state.kind];
  return (
    <button onClick={onClick} className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left hover:bg-hover">
      <span className="h-2 w-2 rounded-full" style={{ background: color }} />
      <span className="flex-1 text-muted">{label}</span>
      <span className="font-mono text-[13px] tabular-nums">{formatClock(displaySeconds(state, now))}</span>
    </button>
  );
}

/** Replaces the Windows title bar: drag area + minimise / maximise / close. */
function TitleBar() {
  const win = getCurrentWindow();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    win.isMaximized().then(setMaximized);
    const unlisten = win.onResized(() => win.isMaximized().then(setMaximized));
    return () => {
      unlisten.then((f) => f());
    };
  }, []);

  const btn = "flex h-11 w-12 items-center justify-center text-muted transition-colors hover:bg-hover hover:text-fg";
  return (
    <div data-tauri-drag-region className="flex h-11 shrink-0 justify-end">
      <button className={btn} onClick={() => win.minimize()} aria-label="Minimise">
        <Minus size={16} strokeWidth={1.5} />
      </button>
      <button className={btn} onClick={() => win.toggleMaximize()} aria-label={maximized ? "Restore" : "Maximise"}>
        {maximized ? <Copy size={13} strokeWidth={1.5} className="-scale-x-100" /> : <Square size={12} strokeWidth={1.5} />}
      </button>
      {/* Close only hides the window; the app keeps running in the tray. */}
      <button
        className="flex h-11 w-12 items-center justify-center text-muted transition-colors hover:bg-[#e81123] hover:text-white"
        onClick={() => win.close()}
        aria-label="Close to tray"
      >
        <X size={17} strokeWidth={1.5} />
      </button>
    </div>
  );
}
