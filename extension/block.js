// Block page: "Back to work" leaves the site, "Override" (after 5 s) opens it
// for 5 minutes. Both choices are reported to the app, which logs them.
// "Learning" / "Neutral" tag the site in the app so it's never blocked again.

import { API, getToken } from "./api.js";

const OVERRIDE_DELAY_MS = 5_000;

const params = new URLSearchParams(location.search);
const domain = params.get("domain") ?? "";
const original = params.get("url") ?? "";
const shownAt = Date.now();

document.getElementById("domain").textContent = domain;
// "Up to": the climber never falls below the start of the climb.
const fall = Number(params.get("fall"));
if (fall > 0) {
  const line = document.getElementById("fall");
  line.textContent = `Your climber slips up to ${fall} m down the mountain.`;
  line.hidden = false;
}
const overrideBtn = document.getElementById("override");
const label = document.getElementById("override-label");
const drain = document.getElementById("drain");
const error = document.getElementById("error");

// Countdown: the bar drains, then Override unlocks.
const tick = setInterval(() => {
  const left = Math.max(0, shownAt + OVERRIDE_DELAY_MS - Date.now());
  drain.style.width = `${(left / OVERRIDE_DELAY_MS) * 100}%`;
  if (left > 0) {
    label.textContent = `Override in ${Math.ceil(left / 1000)}s`;
  } else {
    clearInterval(tick);
    overrideBtn.disabled = false;
    label.textContent = "Override for 5 min";
  }
}, 200);

async function report(outcome) {
  const token = await getToken();
  const res = await fetch(`${API}/block`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ domain, outcome }),
  });
  if (!res.ok && res.status !== 409) throw new Error(await res.text());
}

document.getElementById("back").addEventListener("click", async () => {
  try {
    await report("returned");
  } catch {
    /* app unreachable: leave anyway */
  }
  // History is […, previous page, blocked site, this page]: skip back past the
  // blocked site, or close the tab if there is nothing before it.
  if (history.length > 2) {
    history.go(-2);
  } else {
    const tab = await chrome.tabs.getCurrent();
    chrome.tabs.remove(tab.id);
  }
});

for (const [id, category] of [["tag-learning", "learning"], ["tag-neutral", "neutral"]]) {
  document.getElementById(id).addEventListener("click", async () => {
    try {
      await report(category);
      location.replace(original);
    } catch (e) {
      error.textContent = `Couldn't reach the Focus app: ${e.message}`;
    }
  });
}

overrideBtn.addEventListener("click", async () => {
  try {
    await report("overrode");
    location.replace(original);
  } catch (e) {
    error.textContent = `Couldn't reach the Focus app: ${e.message}`;
  }
});
