import { invoke } from "@tauri-apps/api/core";
import { iconSvg } from "./icon";

type Rgba = { rgba: number[]; width: number; height: number };

/** Draw the icon at exactly `size` px and return its raw RGBA pixels. */
async function render(size: number, accent: string): Promise<Rgba> {
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(iconSvg(size, accent))}`;
  await img.decode();
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(img, 0, 0, size, size);
  return { rgba: Array.from(ctx.getImageData(0, 0, size, size).data), width: size, height: size };
}

/**
 * Recolour the running app's icons to the accent. Rendered at the sizes
 * Windows actually displays (taskbar 24 px, tray 16 px, times the display
 * scaling), so nothing gets scaled and blurred.
 */
export async function updateAppIcon(accent: string) {
  const scale = window.devicePixelRatio || 1;
  const [windowIcon, trayIcon] = await Promise.all([render(Math.round(24 * scale), accent), render(Math.round(16 * scale), accent)]);
  await invoke("set_app_icon", { window: windowIcon, tray: trayIcon });
}
