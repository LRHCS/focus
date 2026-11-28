// Shared by the background worker, popup, options and block page:
// where the app is, the stored token, and a connection check.

export const API = "http://127.0.0.1:47821";

export async function getToken() {
  const { token } = await chrome.storage.local.get("token");
  return token || null;
}

/** Store a pasted token (whitespace / quotes trimmed). */
export async function setToken(raw) {
  const token = raw.trim().replace(/^["']|["']$/g, "");
  await chrome.storage.local.set({ token });
  return token;
}

/**
 * Ask the app how things are.
 * @returns {Promise<{ status: "connected" | "bad-token" | "no-token" | "offline", phase?: string | null, paused?: boolean }>}
 */
export async function checkConnection(token) {
  if (!token) return { status: "no-token" };
  try {
    const res = await fetch(`${API}/state`, { headers: { Authorization: `Bearer ${token}` } });
    if (res.status === 401) return { status: "bad-token" };
    if (!res.ok) return { status: "offline" };
    const { phase, paused } = await res.json();
    return { status: "connected", phase, paused };
  } catch {
    return { status: "offline" }; // app not running (or still starting)
  }
}
