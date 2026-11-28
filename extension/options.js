const input = document.getElementById("token");
const status = document.getElementById("status");

chrome.storage.local.get("token").then(({ token }) => {
  input.value = token ?? "";
  if (token) test(token);
});

document.getElementById("save").addEventListener("click", async () => {
  const token = input.value.trim();
  await chrome.storage.local.set({ token });
  test(token);
});

async function test(token) {
  status.textContent = "Testing…";
  try {
    const res = await fetch("http://127.0.0.1:47821/state", {
      headers: { Authorization: `Bearer ${token}` },
    });
    status.textContent =
      res.status === 200
        ? "✓ Connected to the Focus app."
        : res.status === 401
          ? "✗ The app is running, but the token is wrong."
          : `✗ Unexpected answer (${res.status}).`;
  } catch {
    status.textContent = "✗ Can't reach the Focus app. Is it running?";
  }
}
