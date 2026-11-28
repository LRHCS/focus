import { invoke } from "@tauri-apps/api/core";
import { styledIconSvg, type IconStyle } from "./icon";

type Rgba = { rgba: number[]; width: number; height: number };

/** Draw the icon at exactly `size` px and return its raw RGBA pixels. */
async function render(size: number, style: IconStyle, accent: string): Promise<Rgba> {
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(styledIconSvg(size, style, accent))}`;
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
export async function updateAppIcon(style: IconStyle, accent: string) {
  const scale = window.devicePixelRatio || 1;
  const [windowIcon, trayIcon] = await Promise.all([render(Math.round(24 * scale), style, accent), render(Math.round(16 * scale), style, accent)]);
  // Pinned taskbar buttons read an .ico file: every size Windows picks from at 100–200 % scaling.
  const ico = await Promise.all([16, 20, 24, 32, 40, 48, 64, 256].map((s) => render(s, style, accent)));
  await invoke("set_app_icon", { window: windowIcon, tray: trayIcon, ico });
}
