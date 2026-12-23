import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { ArrowLeft, BookOpen, Circle, ShieldAlert, Unlock } from "lucide-react";
import { FallNote } from "./components/Expedition";
import { Button, Kbd } from "./components/ui";
import { useAccent } from "./lib/theme";
import { useNow } from "./lib/timer";

/** Mirrors `blocker::Pending` in src-tauri/src/blocker.rs. */
type Pending = { kind: "app" | "site"; target: string; session_id: number; phase_id: number; shown_at: number };

const OVERRIDE_DELAY_MS = 5_000; // same as blocker::OVERRIDE_DELAY_MS

/** Full-screen, semi-transparent block screen shown over a blocked app. */
export default function OverlayApp() {
  useAccent();
  const [block, setBlock] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const now = useNow(200);

  // This window is see-through: drop the page background the other windows use.
  useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
  }, []);

  // Rust emits "block-changed" every time it shows this window for a new block.
  useEffect(() => {
    const load = () => invoke<Pending | null>("get_active_block").then(setBlock);
    load();
    const unlisten = listen("block-changed", () => {
      setError(null);
      load();
    });
    return () => {
      unlisten.then((f) => f());
    };
  }, []);

  const resolve = (outcome: "returned" | "overrode") =>
    invoke("resolve_block", { outcome })
      .then(() => setBlock(null))
      .catch((e) => setError(String(e)));

  // Not a distraction after all: allow it from now on (a rule, changeable in Rules).
  const tag = (category: "learning" | "neutral") =>
    invoke("tag_block", { category })
      .then(() => setBlock(null))
      .catch((e) => setError(String(e)));

  // Enter = back to work, unless a button has focus (it handles Enter itself;
  // otherwise Enter on a focused "Override" would trigger both).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) =>
      e.key === "Enter" && block && !(e.target instanceof HTMLButtonElement) && resolve("returned");
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [block]);

  if (!block) return <div className="h-screen" />;

  const waitMs = Math.max(0, block.shown_at + OVERRIDE_DELAY_MS - now);
  const seconds = Math.ceil(waitMs / 1000);

  return (
    <div className="flex h-screen items-center justify-center bg-[rgba(5,8,14,0.86)]">
      <div className="contours pointer-events-none absolute inset-0 opacity-60" />
      <div className="rise relative w-[520px]">
        <div className="flex items-center gap-2 font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-danger">
          <ShieldAlert size={14} />
          Blocked during focus
        </div>
        <h1 className="mt-4 text-[44px] font-semibold leading-[1.05] tracking-tight text-[#e6edf7]">
          This is a distraction.
          <br />
          <span className="text-[#8b97ab]">Back to work?</span>
        </h1>
        <p className="mt-5 text-[15px] text-[#8b97ab]">
          <code className="rounded-[3px] border border-line-strong bg-panel px-1.5 py-0.5 font-mono text-[14px] text-[#e6edf7]">{block.target}</code>{" "}
          isn't on your focus list. Breaks never block.
        </p>
        <FallNote since={block.shown_at} />

        <div className="mt-10 flex items-center gap-3">
          <Button variant="primary" size="lg" icon={ArrowLeft} onClick={() => resolve("returned")} autoFocus>
            Back to work <Kbd>Enter</Kbd>
          </Button>
          <Button size="lg" icon={Unlock} disabled={waitMs > 0} onClick={() => resolve("overrode")} className="relative overflow-hidden">
            {/* The bar drains while you wait — a moment to reconsider. */}
            {waitMs > 0 && (
              <span className="absolute inset-y-0 left-0 bg-hover" style={{ width: `${(waitMs / OVERRIDE_DELAY_MS) * 100}%` }} />
            )}
            <span className="relative">{waitMs > 0 ? `Override in ${seconds}s` : "Override for 5 min"}</span>
          </Button>
        </div>
        <div className="mt-8 flex items-center gap-2 border-t border-line pt-5 text-[13px] text-[#8b97ab]">
          <span className="mr-1">Not a distraction? Tag it as</span>
          <Button variant="ghost" icon={BookOpen} onClick={() => tag("learning")}>
            Learning
          </Button>
          <Button variant="ghost" icon={Circle} onClick={() => tag("neutral")}>
            Neutral
          </Button>
        </div>
        <p className="mt-1 text-[12px] text-[#566174]">It won't be blocked again. Change it any time on the Rules page.</p>
        {error && <p className="mt-4 text-[13px] text-danger">{error}</p>}
      </div>
    </div>
  );
}
