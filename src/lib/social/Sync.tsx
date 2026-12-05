/**
 * Focus Social: background work while the app runs (renders nothing; the main
 * window only hides when closed, so this keeps going from the tray).
 * Finishes browser sign-ins, after a Notion sign-in offers to use the same
 * Notion access for tasks, and syncs with your other PCs (deviceSync.ts) every minute
 * and right after a session ends.
 */
import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useConfirm } from "../../components/ui";
import { notion } from "../notion";
import { useAccount } from "./account";
import { useOAuthCallback } from "./api";
import { syncNow } from "./deviceSync";

const SYNC_EVERY_MS = 60_000;

/** `onOpenNotion`: show Settings → Notion (to pick the task database). */
export default function SocialSync({ onOpenNotion }: { onOpenNotion: () => void }) {
  const confirm = useConfirm();

  // After "Sign in with Notion": offer to use the same Notion access for tasks.
  useOAuthCallback(async (token) => {
    if (await notion.connected()) return; // tasks already connected; keep that
    const ok = await confirm({
      title: "Sync your Notion tasks too?",
      message: "Focus can use this Notion sign-in to show tasks from the database you shared on Notion's screen, and tick them off. Next you pick the database.",
      confirmLabel: "Set up tasks",
      danger: false,
    });
    if (!ok) return;
    try {
      await invoke("notion_connect", { secret: token });
      onOpenNotion();
    } catch (e) {
      await confirm({ title: "Couldn't connect Notion tasks", message: String(e), confirmLabel: "OK", danger: false });
    }
  });

  const user = useAccount().session?.user.id;
  useEffect(() => {
    if (!user) return;
    const sync = () => syncNow(user).catch((e) => console.error("sync failed", e));
    sync();
    const timer = setInterval(sync, SYNC_EVERY_MS);
    const unlisten = listen("session-ended", sync);
    return () => {
      clearInterval(timer);
      unlisten.then((f) => f());
    };
  }, [user]);

  return null;
}
