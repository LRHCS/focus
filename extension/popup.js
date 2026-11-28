// Toolbar popup: connection status, current phase, and a token field when
// the extension isn't paired (or the token is wrong).

import { checkConnection, getToken, setToken } from "./api.js";
import { domainOf } from "./domain.js";

const $ = (id) => document.getElementById(id);

const TEXT = {
  connected: ["Connected", ""],
  offline: ["Focus isn't running", "Start the app — the extension reconnects by itself within a few seconds."],
  "bad-token": ["Wrong token", "The app is running but rejected the token. Paste the one from Focus → Settings → Chrome extension."],
  "no-token": ["Not paired yet", "Paste the token from Focus → Settings → Chrome extension."],
};

const PHASE = { focus: "Focus · blocking on", break: "Break · nothing blocked", waiting: "Break over" };

async function render() {
  const token = await getToken();
  const state = await checkConnection(token);
  const [title, hint] = TEXT[state.status];
  $("status").textContent = title;
  $("hint").textContent = hint;
  $("dot").className = `dot ${state.status === "connected" ? "on" : state.status === "bad-token" ? "bad" : ""}`;

  $("details").hidden = state.status !== "connected";
  // Token entry whenever pairing is the problem (not when the app is just closed).
  $("form").hidden = !(state.status === "no-token" || state.status === "bad-token");

  if (state.status === "connected") {
    $("phase").textContent = state.phase ? (state.paused ? "Paused" : PHASE[state.phase]) : "No session";
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    $("domain").textContent = domainOf(tab?.url) ?? "—";
  }
}

$("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("error").textContent = "";
  const token = await setToken($("token").value);
  const state = await checkConnection(token);
  if (state.status === "bad-token") $("error").textContent = "That token was rejected. Copy it again from the app.";
  else if (state.status === "offline") $("error").textContent = "Saved. Focus isn't running right now — it'll connect when it starts.";
  chrome.runtime.sendMessage("report-now").catch(() => {});
  render();
});

chrome.runtime.sendMessage("report-now").catch(() => {});
render();
// Keep the status live while the popup is open.
setInterval(render, 2000);
