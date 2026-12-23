/**
 * Account background work while the app runs (renders nothing; the main
 * window only hides when closed, so this keeps going from the tray).
 * Finishes browser sign-ins, after a Notion sign-in offers to use the same
 * Notion access for tasks, and syncs with your other PCs (deviceSync.ts): as soon
 * as something changes here or there, and every minute in case that got lost.
 */
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { useConfirm } from "../../components/ui";
import { notion } from "../notion";
import { useAccount } from "./account";
import { useOAuthCallback } from "./api";
import { markSyncFailed, onRemoteChange, otherPcFocusUntil, publishFocus, syncClimb, syncNow } from "./deviceSync";
import { getSetting } from "../settings";
import type { TimerState } from "../timer";

const SYNC_EVERY_MS = 60_000;
/** How often a PC with "block on my other PCs" on looks at the others. */
const CHECK_OTHERS_MS = 20_000;
/** While focusing, say so again this often (else the others treat this PC as gone). */
const STILL_FOCUSING_MS = 60_000;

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
    sync();
    const timer = setInterval(sync, SYNC_EVERY_MS);
    const climb = () => syncClimb(user).catch((e) => console.error("climb sync failed", e));
    const stop = onRemoteChange(user, climb, sync);
    const unlisten = [listen("session-ended", sync), listen("climb-changed", climb)];
    return () => {
      clearInterval(timer);
      stop();
      unlisten.forEach((u) => u.then((f) => f()));
    };
  }, [user]);

  useFocusAcrossPcs(user);

  return null;
}

/**
 * Block on my other PCs: tell the others when this PC is in a focus block, and
 * if the option is on here, block distractions while another one is.
 */
function useFocusAcrossPcs(user: string | undefined) {
  useEffect(() => {
    if (!user) return;
    let sent: number | null | undefined; // focus_until last written
    let sentAt = 0;
    const publish = (s: TimerState) => {
      const until = s && s.kind === "focus" && !s.paused ? s.ends_at : null;
      const now = Date.now();
      if (until === sent && (until === null || now - sentAt < STILL_FOCUSING_MS)) return;
      sent = until;
      sentAt = now;
      publishFocus(user, until).catch((e) => console.error("couldn't share focus state", e));
    };
    invoke<TimerState>("get_timer_state").then(publish);
    const unlisten = listen<TimerState>("timer-state", (e) => publish(e.payload));

    const check = async () => {
      try {
        const on = await getSetting<boolean>("block_with_other_pcs");
        await invoke("set_other_pc_focus", { until: on ? await otherPcFocusUntil() : null });
      } catch (e) {
        console.error("couldn't check the other PCs", e); // keep the last answer; it ends by itself
      }
    };
    check();
    const timer = setInterval(check, CHECK_OTHERS_MS);
    return () => {
      clearInterval(timer);
      unlisten.then((f) => f());
      invoke("set_other_pc_focus", { until: null }); // signed out: stop blocking for them
    };
  }, [user]);
}
