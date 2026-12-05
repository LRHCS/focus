/**
 * Focus Social: background work while the main window is open (renders nothing).
 * Finishes browser sign-ins, and after a Notion sign-in offers to use the same
 * Notion access for tasks.
 */
import { invoke } from "@tauri-apps/api/core";
import { useConfirm } from "../../components/ui";
import { notion } from "../notion";
import { useOAuthCallback } from "./api";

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

  return null;
}
