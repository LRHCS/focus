import React from "react";
import ReactDOM from "react-dom/client";
import { getCurrentWindow } from "@tauri-apps/api/window";
import MainApp from "./MainApp";
import MiniApp from "./MiniApp";
import "./index.css";

// All windows load the same index.html; the window label decides what to render.
const App = getCurrentWindow().label === "mini" ? MiniApp : MainApp;

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
