import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Minus, Square, X } from "lucide-react";

/** Replaces the Windows title bar: drag area + minimise / maximise / close. */
export function TitleBar() {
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
