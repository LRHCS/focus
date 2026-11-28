// Service worker: tells the Focus app which site you're on, and shows the
// block page when the app says the site is blocked (focus phase, not allowed).
//
// Sends a report whenever the active tab, its URL/title, the focused window or
// audio playback changes, plus every 30 s as a heartbeat. If the app isn't
// running or the token is wrong, it does nothing else (fails open) and shows a
// grey "off" badge.

import { domainOf } from "./domain.js";

const API = "http://127.0.0.1:47821";

async function getToken() {
  const { token } = await chrome.storage.local.get("token");
  return token || null;
}

async function setConnected(ok) {
  await chrome.action.setBadgeText({ text: ok ? "" : "off" });
  if (!ok) await chrome.action.setBadgeBackgroundColor({ color: "#6b7280" });
}

async function report() {
  const token = await getToken();
  if (!token) return setConnected(false);

  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const audibleTabs = await chrome.tabs.query({ audible: true });
  const body = {
    domain: domainOf(tab?.url),
    title: tab?.title ?? "",
    audible: audibleTabs.length > 0,
  };
  try {
    const res = await fetch(`${API}/tab`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    await setConnected(res.ok);
    if (res.ok && tab?.id !== undefined) {
      const { block } = await res.json();
      if (block) await showBlockPage(tab, body.domain);
    }
  } catch {
    await setConnected(false); // app not running
  }
}

/** Replace the tab with the extension's block page (keeps the URL for "Override"). */
async function showBlockPage(tab, domain) {
  const page = new URL(chrome.runtime.getURL("block.html"));
  page.searchParams.set("domain", domain);
  page.searchParams.set("url", tab.url);
  await chrome.tabs.update(tab.id, { url: page.toString() });
}

chrome.tabs.onActivated.addListener(report);
chrome.tabs.onUpdated.addListener((_tabId, change) => {
  if (change.url || change.title || change.audible !== undefined) report();
});
chrome.windows.onFocusChanged.addListener(report);
chrome.storage.onChanged.addListener((changes) => {
  if (changes.token) report();
});

// Heartbeat. 30 s is the shortest interval Chrome allows for alarms.
chrome.alarms.create("heartbeat", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "heartbeat") report();
});

report();
