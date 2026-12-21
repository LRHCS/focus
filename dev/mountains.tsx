// Dev-only page (not part of the app build): look at each mountain's 3D view.
// Open /dev/mountains.html?m=everest&f=0.5 (add &follow for the mini window's close-up, &accent=%23ff7a59 for another accent) with the Vite dev server (npm run dev).
import { useState } from "react";
import { createRoot } from "react-dom/client";
import "../src/index.css";
import Mountain3D from "../src/components/Mountain3D";
import { mountainById, MOUNTAINS } from "../src/lib/mountains";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";

// Stand in for the app's backend: settings are unset (default accent), unless ?accent=hex.
mockWindows("main");
mockIPC((cmd, args) => {
  const key = (args as { key?: string } | undefined)?.key;
  if (cmd === "get_setting" && key === "accent_color") return new URLSearchParams(location.search).get("accent");
  if (cmd === "plugin:event|listen") return 1;
  return null;
}, { shouldMockEvents: true });

function Preview() {
  const q = new URLSearchParams(location.search);
  const [id, setId] = useState(q.get("m") ?? "matterhorn");
  const [f, setF] = useState(Number(q.get("f") ?? 0.4));
  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column" }}>
      <div style={{ display: "flex", gap: 6, padding: 8, flexWrap: "wrap", alignItems: "center" }}>
        {MOUNTAINS.map((m) => (
          <button key={m.id} onClick={() => setId(m.id)} style={{ fontWeight: m.id === id ? 700 : 400 }}>
            {m.name}
          </button>
        ))}
        <input type="range" min={0} max={1} step={0.01} value={f} onChange={(e) => setF(Number(e.target.value))} />
        <span>{Math.round(f * 100)} %</span>
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <Mountain3D mountain={mountainById(id)} fraction={f} follow={q.has("follow")} />
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Preview />);
