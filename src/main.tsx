import React from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import MainApp from "./MainApp";
import MiniApp from "./MiniApp";
import OverlayApp from "./OverlayApp";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/500.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource-variable/jetbrains-mono";
import "./index.css";

// All windows load the same index.html; the window label decides what to render.
const label = getCurrentWindow().label;
const App = label === "mini" ? MiniApp : label === "overlay" ? OverlayApp : MainApp;

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
