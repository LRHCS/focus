import { checkConnection, getToken, setToken } from "./api.js";

const input = document.getElementById("token");
const status = document.getElementById("status");

getToken().then((token) => {
  input.value = token ?? "";
  if (token) test(token);
});

document.getElementById("save").addEventListener("click", async () => {
  test(await setToken(input.value));
});

async function test(token) {
  status.textContent = "Testing…";
  const { status: s } = await checkConnection(token);
  status.textContent = {
    connected: "✓ Connected to the Focus app.",
    "bad-token": "✗ The app is running, but the token is wrong.",
    offline: "✗ Can't reach the Focus app. Is it running? (Saved — it'll connect when it starts.)",
    "no-token": "Paste a token first.",
  }[s];
}
