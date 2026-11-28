/**
 * Focus Social: publishes your own data while you're signed in (renders nothing).
 * - Daily stats of the last 14 days: on sign-in, when a session ends, every 10 min.
 * - Live status: on every timer change, and every minute while a session runs
 *   (friends treat a status older than 3 min as offline).
 * Failures (offline) are retried by the next run; nothing is queued.
 */
import { useEffect, useRef } from "react";
import { addDays, bundles, dailySeries, dayKey, dayRange } from "../aggregate";
import { getRange } from "../session";
import { useScoreSettings } from "../settings";
import { useTimerState } from "../timer";
import { invoke } from "@tauri-apps/api/core";
import { useConfirm } from "../../components/ui";
import { notion } from "../notion";
import { configured, social, useOAuthCallback, useSession } from "./api";
import { liveFromTimer, PROFILE_CREATED, statsFromSeries } from "./model";

const STATS_EVERY_MS = 10 * 60_000;
const LIVE_EVERY_MS = 60_000;
const DAYS = 14;

/** `onOpenNotion`: show Settings → Notion (to pick the task database). */
export default function SocialSync({ onOpenNotion }: { onOpenNotion: () => void }) {
  const session = useSession();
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
  const state = useTimerState();
  const { config, dayStartHour } = useScoreSettings();
  const me = configured ? session?.user.id : undefined;
  const ready = useRef(false); // has a profile (stats rows need one)
  const wasRunning = useRef(false);

  const pushStats = async () => {
    if (!me || !ready.current) return;
    const today = dayKey(Date.now(), dayStartHour);
    const first = addDays(today, -(DAYS - 1));
    const r = await getRange(dayRange(first, dayStartHour)[0], dayRange(today, dayStartHour)[1]);
    await social.pushStats(me, statsFromSeries(dailySeries(bundles(r), first, DAYS, dayStartHour, config)));
  };
  const pushLive = () => (me && ready.current ? social.pushLive(me, liveFromTimer(state)) : Promise.resolve(null));
  const quietly = (p: Promise<unknown>) => p.catch((e) => console.warn("social sync:", e));

  // Signed in → check the profile exists, then publish once; then every 10 min.
  useEffect(() => {
    if (!me) return;
    let stop = false;
    const start = async () => {
      ready.current = Boolean(await social.myProfile(me));
      if (!stop && ready.current) await Promise.all([pushStats(), pushLive()]);
    };
    quietly(start());
    const id = setInterval(() => quietly(ready.current ? pushStats() : start()), STATS_EVERY_MS);
    // The Friends page fires this right after you pick a username.
    const onProfile = () => quietly(start());
    window.addEventListener(PROFILE_CREATED, onProfile);
    return () => {
      stop = true;
      clearInterval(id);
      window.removeEventListener(PROFILE_CREATED, onProfile);
    };
  }, [me, dayStartHour, config]);

  // Live status follows the timer; a finished session also refreshes the stats.
  useEffect(() => {
    if (!me) return;
    quietly(pushLive());
    if (wasRunning.current && !state) quietly(pushStats());
    wasRunning.current = Boolean(state);
    if (!state) return;
    const id = setInterval(() => quietly(pushLive()), LIVE_EVERY_MS);
    return () => clearInterval(id);
  }, [me, state?.kind, state?.paused, state?.ends_at, state?.task_label, state === null]);

  return null;
}
