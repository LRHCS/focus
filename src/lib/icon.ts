/**
 * The app icon (a dial on an accent-coloured square) as an SVG string, drawn
 * for ONE exact pixel size. Small icons get whole-pixel line widths and fewer
 * details instead of being shrunk from a big drawing, which is what made the
 * old icon blurry.
 *
 * Used by the app (live icons in the accent colour) and by
 * scripts/make-icons.ts (the .ico / .png files baked into the installer).
 * No imports, so Node can run it directly.
 */

/** Text colour that's readable on `hex`: near-black on light accents, white on dark ones. */
export function inkFor(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.36 ? "#0b0f17" : "#ffffff";
}

/** Blend `hex` toward `to` by `t` (0–1). */
function mix(hex: string, to: string, t: number): string {
  const a = parseInt(hex.slice(1), 16);
  const b = parseInt(to.slice(1), 16);
  const ch = (n: number, s: number) => (n >> s) & 255;
  const out = [16, 8, 0].map((s) => Math.round(ch(a, s) + (ch(b, s) - ch(a, s)) * t));
  return "#" + out.map((v) => v.toString(16).padStart(2, "0")).join("");
}
const WHITE = "#ffffff";
const BLACK = "#000000";

/**
 * 3D tile: a darker "slab" peeking out at the bottom gives the tile thickness,
 * the face has a top-lit gradient and a bright rim, and the dial casts a small
 * hard shadow. Those details only from 32 px up; below that the icon stays flat
 * (with a light gradient) so 16–24 px taskbar/tray icons remain crisp.
 */
export function iconSvg(size: number, accent: string, ink = inkFor(accent), outline?: string): string {
  const n = size;
  const c = n / 2;
  const deep = n >= 32;
  // Line width: whole pixels, at least 2 so it survives 16 px.
  const w = Math.max(2, Math.round(n * 0.09));
  const r = Math.round(n * 0.29);
  const hand = Math.round(r * 0.62);
  const dot = Math.max(1, Math.round(w * 0.85));
  const corner = Math.round(n * 0.22);
  const o = Math.max(1, Math.round(n * 0.03)); // outline width (mono style)
  const slab = deep ? Math.max(2, Math.round(n * 0.05)) : 0; // visible tile thickness
  const faceH = n - slab;
  const cy = Math.round(faceH / 2) + (n >= 48 ? Math.round(n * 0.03) : 0); // room for the crown
  const lift = Math.max(1, Math.round(n * 0.025)); // dial shadow offset

  const defs =
    `<defs>` +
    `<linearGradient id="face" x1="0" y1="0" x2="0" y2="${faceH}" gradientUnits="userSpaceOnUse">` +
    `<stop offset="0" stop-color="${mix(accent, WHITE, deep ? 0.32 : 0.18)}"/>` +
    `<stop offset="0.55" stop-color="${accent}"/>` +
    `<stop offset="1" stop-color="${mix(accent, BLACK, 0.07)}"/></linearGradient>` +
    `<linearGradient id="rim" x1="0" y1="0" x2="0" y2="${faceH}" gradientUnits="userSpaceOnUse">` +
    `<stop offset="0" stop-color="${WHITE}" stop-opacity="0.75"/>` +
    `<stop offset="0.45" stop-color="${WHITE}" stop-opacity="0"/></linearGradient>` +
    // userSpaceOnUse: an objectBoundingBox gradient breaks on the zero-width hand line.
    `<linearGradient id="ink" x1="0" y1="${cy - r}" x2="0" y2="${cy + r}" gradientUnits="userSpaceOnUse">` +
    `<stop offset="0" stop-color="${mix(ink, accent, 0.12)}"/>` +
    `<stop offset="1" stop-color="${ink}"/></linearGradient>` +
    `</defs>`;

  const dial = (dy: number, color: string, opacity = 1) => {
    const y = cy + dy;
    const crown =
      n >= 48
        ? `<line x1="${c}" y1="${Math.round(n * 0.1) + dy}" x2="${c}" y2="${Math.round(y - r - w * 1.4)}" stroke="${color}" stroke-width="${w}" stroke-linecap="round"/>`
        : "";
    return (
      `<g opacity="${opacity}">` +
      `<circle cx="${c}" cy="${y}" r="${r}" fill="none" stroke="${color}" stroke-width="${w}"/>` +
      `<line x1="${c}" y1="${y}" x2="${c}" y2="${y - hand}" stroke="${color}" stroke-width="${w}" stroke-linecap="round"/>` +
      `<circle cx="${c}" cy="${y}" r="${dot}" fill="${color}"/>` +
      crown +
      `</g>`
    );
  };

  const edge = outline ? ` stroke="${outline}" stroke-opacity="0.35" stroke-width="${o}"` : "";
  const inset = outline ? o / 2 : 0;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n}" height="${n}" viewBox="0 0 ${n} ${n}">` +
    defs +
    // Slab (the tile's side, seen below the face), then the face on top.
    (deep ? `<rect x="${inset}" y="${inset}" width="${n - 2 * inset}" height="${n - 2 * inset}" rx="${corner}" fill="${mix(accent, BLACK, 0.3)}"${edge}/>` : "") +
    `<rect x="${inset}" y="${inset}" width="${n - 2 * inset}" height="${faceH - 2 * inset}" rx="${corner}" fill="url(#face)"${deep ? "" : edge}/>` +
    (deep ? `<rect x="${inset + 0.5}" y="${inset + 0.5}" width="${n - 2 * inset - 1}" height="${faceH - 2 * inset - 1}" rx="${corner - 0.5}" fill="none" stroke="url(#rim)" stroke-width="1"/>` : "") +
    (deep ? dial(lift, mix(accent, BLACK, 0.45), 0.35) : "") +
    dial(0, deep ? "url(#ink)" : ink) +
    `</svg>`
  );
}

export const DEFAULT_ACCENT = "#c6f432";

export type IconStyle = "accent" | "mono";

/** Icon in the chosen style: the accent colour, or monochrome (white tile, dark dial, thin outline). */
export function styledIconSvg(size: number, style: IconStyle, accent: string): string {
  return style === "mono" ? iconSvg(size, "#f7f7f5", "#191919", "#191919") : iconSvg(size, accent);
}
