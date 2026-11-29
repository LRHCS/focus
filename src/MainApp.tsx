import { lazy, Suspense, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { BarChart3, CalendarDays, Lightbulb, Copy, Minus, PanelLeftClose, PanelLeftOpen, Settings, ShieldCheck, Square, Timer, Users, X, type LucideIcon } from "lucide-react";
import { ConfirmProvider, Kbd } from "./components/ui";
import { updateAppIcon } from "./lib/appIcon";
import { useAccent, useIconStyle } from "./lib/theme";
import { syncPending } from "./lib/tasks";
import { styledIconSvg } from "./lib/icon";
import { displaySeconds, formatClock, PHASE_COLOR, PHASE_LABEL, useNow, useTimerState, type TimerState } from "./lib/timer";
import SessionPage from "./pages/SessionPage";
import SessionReport from "./pages/SessionReport";
import RulesPage from "./pages/RulesPage";
import TodayPage from "./pages/TodayPage";
import HistoryPage from "./pages/HistoryPage";
import InsightsPage from "./pages/InsightsPage";
import SettingsPage from "./pages/SettingsPage";

/** True in the Focus Social build (`--mode social`). Vite replaces it with a
 *  constant, so in the offline build the social code below is dropped entirely. */
const SOCIAL = import.meta.env.VITE_SOCIAL === "1";
const FriendsPage = SOCIAL ? lazy(() => import("./pages/FriendsPage")) : null;
const SocialGate = SOCIAL ? lazy(() => import("./lib/social/Gate")) : null;

type Page = "session" | "today" | "history" | "insights" | "friends" | "rules" | "settings";
const PAGES: { id: Page; label: string; icon: LucideIcon }[] = [
  { id: "session", label: "Session", icon: Timer },
  { id: "today", label: "Today", icon: CalendarDays },
  { id: "history", label: "History", icon: BarChart3 },
  { id: "insights", label: "Insights", icon: Lightbulb },
  ...(SOCIAL ? [{ id: "friends" as const, label: "Friends", icon: Users }] : []),
  { id: "rules", label: "Rules", icon: ShieldCheck },
  { id: "settings", label: "Settings", icon: Settings },
];

/** Remembered per PC; storage can be unavailable, so every access is guarded. */
function useCollapsed(): [boolean, (v: boolean) => void] {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem("sidebar-collapsed") === "1";
    } catch {
      return false;
    }
  });
  const set = (v: boolean) => {
    setCollapsed(v);
    try {
      localStorage.setItem("sidebar-collapsed", v ? "1" : "0");
    } catch {
      /* not critical */
    }
  };
  return [collapsed, set];
}

/** Dashboard window: sidebar + custom title bar + the current page. */
export default function MainApp() {
  const [page, setPage] = useState<Page>("session");
  const [reportId, setReportId] = useState<number | null>(null);
  const [collapsed, setCollapsed] = useCollapsed();
  const state = useTimerState();
  const accent = useAccent();
  const iconStyle = useIconStyle();

  // Tasks ticked off while Notion was unreachable: save them once it's back.
  useEffect(() => {
    const sync = () => syncPending().catch(() => {});
    sync();
    const id = setInterval(sync, 60_000);
    return () => clearInterval(id);
  }, []);

  // Window / taskbar / tray / pinned icon follow the icon style and accent.
  useEffect(() => {
    updateAppIcon(iconStyle, accent).catch((e) => console.error("icon update failed", e));
  }, [iconStyle, accent]);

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

  // Ctrl+B toggles the sidebar, Ctrl+1… open the pages.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey || e.shiftKey) return;
      const n = Number(e.key);
      if (e.key.toLowerCase() === "b") {
        e.preventDefault();
        setCollapsed(!collapsed);
      } else if (n >= 1 && n <= PAGES.length) {
        e.preventDefault();
        go(PAGES[n - 1].id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [collapsed]);

  const go = (p: Page) => {
    setPage(p);
    setReportId(null);
  };
  // After "Sign in with Notion" + "Set up tasks": Settings opens on its Notion tab.
  const openNotionSettings = () => {
    try {
      localStorage.setItem("settings-tab", "notion");
    } catch {
      /* falls back to the last tab */
    }
    go("settings");
  };

  const layout = (
    <div className="flex h-full">
      <Sidebar
        page={reportId === null ? page : null}
        onNavigate={go}
        timer={state}
        collapsed={collapsed}
        onToggle={() => setCollapsed(!collapsed)}
      />
      <div className="relative flex min-w-0 flex-1 flex-col">
        <div className="lab-grid pointer-events-none absolute inset-0" />
        <TitleBar />
        {/* `key` remounts the scroll area on navigation, so every page starts at the top. */}
        <main key={`${page}-${reportId}`} className="relative flex-1 overflow-y-auto">
          <div className="rise mx-auto max-w-[820px] px-12 pb-24 pt-4">
            {reportId !== null ? (
              <SessionReport id={reportId} onClose={() => setReportId(null)} />
            ) : page === "session" ? (
              <SessionPage state={state} />
            ) : page === "today" ? (
              <TodayPage onOpenReport={setReportId} onStart={() => go("session")} />
            ) : page === "history" ? (
              <HistoryPage onOpenReport={setReportId} onStart={() => go("session")} />
            ) : page === "insights" ? (
              <InsightsPage onStart={() => go("session")} />
            ) : page === "friends" && FriendsPage ? (
              <Suspense fallback={null}>
                <FriendsPage />
              </Suspense>
            ) : page === "rules" ? (
              <RulesPage />
            ) : (
              <SettingsPage />
            )}
          </div>
        </main>
      </div>
    </div>
  );

  return (
    <ConfirmProvider>
      {/* Focus Social: the login screen covers the window until you're signed in. */}
      {SocialGate ? (
        <Suspense fallback={null}>
          <SocialGate titleBar={<TitleBar />} onOpenNotion={openNotionSettings}>
            {layout}
          </SocialGate>
        </Suspense>
      ) : (
        layout
      )}
    </ConfirmProvider>
  );
}

/** The app's mark: the app icon drawn at 2x so the cube detail shows (accent or mono). */
function Logo() {
  const accent = useAccent();
  const style = useIconStyle();
  return <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(styledIconSvg(44, style, accent))}`} width={22} height={22} alt="" />;
}

function Sidebar(props: {
  page: Page | null;
  onNavigate: (p: Page) => void;
  timer: TimerState;
  collapsed: boolean;
  onToggle: () => void;
}) {
  const { collapsed } = props;
  return (
    <aside
      className={`relative z-10 flex shrink-0 flex-col border-r border-line bg-rail transition-[width] duration-200 ease-out ${
        collapsed ? "w-[60px]" : "w-[216px]"
      }`}
    >
      {/* The top strip doubles as a window drag handle. */}
      <div data-tauri-drag-region className={`flex h-14 items-center gap-2.5 ${collapsed ? "justify-center" : "px-4"}`}>
        <Logo />
        {!collapsed && (
          <span data-tauri-drag-region className="font-mono text-[13px] font-semibold tracking-[0.2em]">
            FOCUS
          </span>
        )}
      </div>

      {!collapsed && <div className="label px-4 pb-2 pt-3 text-faint">Navigate</div>}
      <nav className={`flex flex-col gap-0.5 ${collapsed ? "items-center px-2 pt-3" : "px-2"}`}>
        {PAGES.map(({ id, label, icon: Icon }, i) => {
          const on = props.page === id;
          return (
            <button
              key={id}
              onClick={() => props.onNavigate(id)}
              title={`${label} (Ctrl+${i + 1})`}
              aria-current={on ? "page" : undefined}
              className={`relative flex h-9 items-center rounded-[3px] transition-colors ${
                collapsed ? "w-10 justify-center" : "gap-3 px-3"
              } ${on ? "bg-active text-fg" : "text-muted hover:bg-hover hover:text-fg"}`}
            >
              {on && <span className="absolute left-0 top-2 bottom-2 w-[2px] rounded-full bg-accent" />}
              <Icon size={17} strokeWidth={1.75} className={on ? "text-accent" : ""} />
              {!collapsed && <span className="text-[13.5px]">{label}</span>}
            </button>
          );
        })}
      </nav>

      <div className={`mt-auto flex flex-col gap-1 pb-3 ${collapsed ? "items-center px-2" : "px-2"}`}>
        {props.timer && <RunningBadge state={props.timer} collapsed={collapsed} onClick={() => props.onNavigate("session")} />}
        <button
          onClick={props.onToggle}
          title={collapsed ? "Expand sidebar (Ctrl+B)" : "Collapse sidebar (Ctrl+B)"}
          className={`flex h-9 items-center rounded-[3px] text-faint transition-colors hover:bg-hover hover:text-fg ${
            collapsed ? "w-10 justify-center" : "gap-3 px-3"
          }`}
        >
          {collapsed ? <PanelLeftOpen size={17} strokeWidth={1.75} /> : <PanelLeftClose size={17} strokeWidth={1.75} />}
          {!collapsed && (
            <>
              <span className="flex-1 text-left text-[13px]">Collapse</span>
              <Kbd>Ctrl B</Kbd>
            </>
          )}
        </button>
      </div>
    </aside>
  );
}

/** Live timer in the sidebar while a session runs. */
function RunningBadge({ state, collapsed, onClick }: { state: NonNullable<TimerState>; collapsed: boolean; onClick: () => void }) {
  const now = useNow(1000);
  const color = state.paused ? "var(--ph-paused)" : PHASE_COLOR[state.kind];
  const clock = formatClock(displaySeconds(state, now));
  if (collapsed)
    return (
      <button onClick={onClick} title={`${PHASE_LABEL[state.kind]} · ${clock}`} className="flex h-10 w-10 flex-col items-center justify-center rounded-[3px] hover:bg-hover">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full" style={{ background: color }} />
        <span className="mt-1 font-mono text-[9.5px] tabular-nums text-muted">{clock}</span>
      </button>
    );
  return (
    <button onClick={onClick} className="mb-1 rounded-[3px] border border-line bg-panel px-3 py-2.5 text-left hover:border-line-strong">
      <div className="flex items-center gap-2">
        <span className="h-1.5 w-1.5 animate-pulse rounded-full" style={{ background: color }} />
        <span className="label" style={{ color }}>
          {state.paused ? "Paused" : PHASE_LABEL[state.kind]}
        </span>
      </div>
      <div className="mt-1 font-mono text-[20px] font-medium tabular-nums">{clock}</div>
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

  const btn = "flex h-10 w-11 items-center justify-center text-faint transition-colors hover:bg-hover hover:text-fg";
  return (
    <div data-tauri-drag-region className="relative z-10 flex h-10 shrink-0 justify-end">
      <button className={btn} onClick={() => win.minimize()} aria-label="Minimise">
        <Minus size={15} strokeWidth={1.5} />
      </button>
      <button className={btn} onClick={() => win.toggleMaximize()} aria-label={maximized ? "Restore" : "Maximise"}>
        {maximized ? <Copy size={12} strokeWidth={1.5} className="-scale-x-100" /> : <Square size={11} strokeWidth={1.5} />}
      </button>
      {/* Close only hides the window; the app keeps running in the tray. */}
      <button
        className="flex h-10 w-11 items-center justify-center text-faint transition-colors hover:bg-[#e81123] hover:text-white"
        onClick={() => win.close()}
        aria-label="Close to tray"
      >
        <X size={16} strokeWidth={1.5} />
      </button>
    </div>
  );
}
