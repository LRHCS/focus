/**
 * Accent colour: one setting ("accent_color", "#rrggbb") that every window
 * applies as CSS variables. Changing it in Settings broadcasts
 * "accent-changed" so the mini timer and the block overlay update at once.
 */
import { useEffect, useState } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import { DEFAULT_ACCENT, DEFAULT_ICON_STYLE, inkFor, type IconStyle } from "./icon";
import { getSetting } from "./settings";

export const ACCENT_PRESETS: { name: string; hex: string }[] = [
  { name: "Lime", hex: DEFAULT_ACCENT },
  { name: "Cyan", hex: "#22d3ee" },
  { name: "Amber", hex: "#fbbf24" },
  { name: "Coral", hex: "#ff7a59" },
  { name: "Pink", hex: "#f472b6" },
  { name: "Violet", hex: "#a78bfa" },
  { name: "Mint", hex: "#34d399" },
];

export const isHex = (s: string) => /^#[0-9a-fA-F]{6}$/.test(s);

/** Set the CSS variables the stylesheet derives all accent shades from. */
export function applyAccent(hex: string) {
  const root = document.documentElement.style;
  root.setProperty("--accent-base", hex);
  root.setProperty("--accent-ink-base", inkFor(hex));
}

/** Load the saved accent, apply it, and follow changes from other windows. */
export function useAccent(): string {
  const [accent, setAccent] = useState(DEFAULT_ACCENT);
  useEffect(() => {
    const use = (hex: string | null) => {
      const value = hex && isHex(hex) ? hex : DEFAULT_ACCENT;
      applyAccent(value);
      setAccent(value);
    };
    getSetting<string>("accent_color").then(use);
    const unlisten = listen<string>("accent-changed", (e) => use(e.payload));
    return () => {
      unlisten.then((f) => f());
    };
  }, []);
  return accent;
}

/** Tell every window (including this one) about a new accent. */
export const broadcastAccent = (hex: string) => emit("accent-changed", hex);

/** App icon style ("icon_style"): accent-coloured or monochrome (default). Follows changes from other windows. */
export function useIconStyle(): IconStyle {
  const [style, setStyle] = useState<IconStyle>(DEFAULT_ICON_STYLE);
  useEffect(() => {
    getSetting<IconStyle>("icon_style").then((v) => v && setStyle(v));
    const unlisten = listen<IconStyle>("icon-style-changed", (e) => setStyle(e.payload));
    return () => {
      unlisten.then((f) => f());
    };
  }, []);
  return style;
}

export const broadcastIconStyle = (style: IconStyle) => emit("icon-style-changed", style);

/**
 * Light / dark ("theme" setting): "system" follows Windows. Rust applies it to
 * every window (and the page colours follow), so this only stores the choice.
 */
export type ThemeChoice = "system" | "light" | "dark";
export const THEMES: ThemeChoice[] = ["system", "light", "dark"];
