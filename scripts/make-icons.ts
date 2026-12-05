/**
 * Writes the icon files baked into the app / installer, each size rendered on
 * its own from src/lib/icon.ts (crisp, no downscaling).
 *
 *   npm run icons
 *
 * The installed .exe shows the default style (mono); the running app
 * recolours its window / taskbar / tray icon to the style and accent you pick.
 */
import { Resvg } from "@resvg/resvg-js";
import { writeFileSync } from "node:fs";
import { DEFAULT_ACCENT, DEFAULT_ICON_STYLE, styledIconSvg } from "../src/lib/icon.ts";

const dir = new URL("../src-tauri/icons/", import.meta.url);
const svg = (size: number) => styledIconSvg(size, DEFAULT_ICON_STYLE, DEFAULT_ACCENT);
const png = (size: number) => new Resvg(svg(size)).render().asPng();

// PNGs referenced by tauri.conf.json (+ the big one for the installer/store tiles).
const files: [string, number][] = [
  ["32x32.png", 32],
  ["64x64.png", 64],
  ["128x128.png", 128],
  ["128x128@2x.png", 256],
  ["icon.png", 512],
];
for (const [name, size] of files) writeFileSync(new URL(name, dir), png(size));

// .ico with every size Windows asks for (taskbar, Explorer, Alt+Tab at 100–200 % scaling).
// ICO = 6-byte header, a 16-byte entry per image, then the PNG data.
const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const images = sizes.map(png);
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type: icon
header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
sizes.forEach((size, i) => {
  const e = 6 + 16 * i;
  header.writeUInt8(size === 256 ? 0 : size, e); // 0 means 256
  header.writeUInt8(size === 256 ? 0 : size, e + 1);
  header.writeUInt8(0, e + 2); // no palette
  header.writeUInt8(0, e + 3);
  header.writeUInt16LE(1, e + 4); // colour planes
  header.writeUInt16LE(32, e + 6); // bits per pixel
  header.writeUInt32LE(images[i].length, e + 8);
  header.writeUInt32LE(offset, e + 12);
  offset += images[i].length;
});
writeFileSync(new URL("icon.ico", dir), Buffer.concat([header, ...images]));
writeFileSync(new URL("../../app-icon.svg", dir), svg(1024));
console.log(`icons written: ${files.map((f) => f[0]).join(", ")}, icon.ico (${sizes.join("/")} px)`);
