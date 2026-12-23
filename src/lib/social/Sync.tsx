/**
 * Account background work while the app runs (renders nothing; the main
 * window only hides when closed, so this keeps going from the tray).
 * Finishes browser sign-ins, after a Notion sign-in offers to use the same
 * Notion access for tasks, and syncs with your other PCs (deviceSync.ts, and
 * liveSession.ts for the running session): as soon as something changes here or
 * there, and every minute in case that got lost.
 */
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { useConfirm } from "../../components/ui";
import { notion } from "../notion";
import { useAccount } from "./account";
import { useOAuthCallback } from "./api";
import { markSyncFailed, onRemoteChange, syncClimb, syncNow } from "./deviceSync";
import { shareSession } from "./liveSession";

const SYNC_EVERY_MS = 60_000;

/** `onOpenNotion`: show Settings → Notion (to pick the task database). */
export default function SocialSync({ onOpenNotion }: { onOpenNotion: () => void }) {
  const confirm = useConfirm();

  // After "Sign in with Notion": offer to use the same Notion access for tasks.
  useOAuthCallback(async (token, forTasks) => {
    if (await notion.connected()) return; // tasks already connected; keep that
    // Started from Settings → Notion: you already said yes there.
    const ok = forTasks || await confirm({
      title: "Sync your Notion tasks too?",
      message: "Focus can use this Notion sign-in to show tasks from the database you shared on Notion's screen, and tick them off. Next you pick the database.",
      confirmLabel: "Set up tasks",
      danger: false,
    });
    if (!ok) return;
    try {
      await invoke("notion_connect", { secret: token });
      emit("notion-connected");
      onOpenNotion();
    } catch (e) {
      await confirm({ title: "Couldn't connect Notion tasks", message: String(e), confirmLabel: "OK", danger: false });
    }
  });

  // Only the account this PC's data belongs to syncs (sync.rs claim_account).
  const signedIn = useAccount().session?.user.id;
  const [user, setUser] = useState<string>();
  useEffect(() => {
    setUser(undefined);
    if (!signedIn) return;
    invoke<boolean>("sync_claim_account", { user: signedIn }).then((mine) => {
      if (mine) setUser(signedIn);
      else markSyncFailed("This PC's data already syncs with another Focus account. Sign in with that one to sync here.");
    });
  }, [signedIn]);

  useEffect(() => {
    if (!user) return;
    const sync = () => syncNow(user).catch((e) => console.error("sync failed", e));
    const live = shareSession(user, sync);
    const all = () => {
      sync();
      live.check();
    };
    all();
    const timer = setInterval(all, SYNC_EVERY_MS);
    const climb = () => syncClimb(user).catch((e) => console.error("climb sync failed", e));
    const stop = onRemoteChange(user, { climb, live: live.pushed, all });
    const unlisten = [
      listen("session-ended", sync),
      listen("climb-changed", climb),
      listen("timer-state", live.changed),
      listen("sharing-changed", live.changed),
    ];
    return () => {
      clearInterval(timer);
      stop();
      live.stop();
      unlisten.forEach((u) => u.then((f) => f()));
    };
  }, [user]);

  return null;
}
