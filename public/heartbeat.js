// Web worker: tells the sync connection when to send its sign of life. Windows
// slows down timers in a hidden window (Focus in the tray), a worker's keep
// going. Same as the worker built into @supabase/realtime-js, but as a file,
// since the app's security policy (CSP) allows no scripts made at runtime.
let timer;
addEventListener("message", (e) => {
  if (e.data.event !== "start") return;
  clearInterval(timer);
  timer = setInterval(() => postMessage({ event: "keepAlive" }), e.data.interval);
});
