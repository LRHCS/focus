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

/** Relative luminance of `hex` (0 = black, 1 = white). */
function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Text colour that's readable on `hex`: near-black on light accents, white on dark ones. */
export function inkFor(hex: string): string {
  return luminance(hex) > 0.36 ? "#0b0f17" : "#ffffff";
}

const LINE = "#191919";

/** Blend `hex` toward `to` by `t` (0–1). */
function mix(hex: string, to: string, t: number): string {
  const a = parseInt(hex.slice(1), 16);
  const z = parseInt(to.slice(1), 16);
  const ch = (n: number, s: number) => (n >> s) & 255;
  return "#" + [16, 8, 0].map((s) => Math.round(ch(a, s) + (ch(z, s) - ch(a, s)) * t).toString(16).padStart(2, "0")).join("");
}

/**
 * A Notion-style line-art block: the front face (accent, or white in mono) and
 * the block's top and left sides, shaded a little darker, all drawn with a dark
 * outline, so it reads as a small 3D cube. The dial sits on the front face.
 * Measurements are whole pixels for the exact `size`, so 16 px stays sharp.
 */
export function iconSvg(size: number, face: string, glyph = luminance(face) > 0.15 ? LINE : "#ffffff"): string {
  const n = size;
  const m = n >= 32 ? Math.round(n * 0.04) : 0; // transparent margin
  const b = Math.max(1, Math.round(n * 0.045)); // outline width
  const d = Math.max(2, Math.round(n * 0.12)); // depth of the visible sides
  const h = b / 2; // strokes are centred on edges: keep them inside the canvas
  const lo = m + h;
  const hi = n - m - h;
  const pts = (p: number[][]) => p.map((q) => q.join(",")).join(" ");
  const top = pts([[lo, lo], [hi - d, lo], [hi, lo + d], [lo + d, lo + d]]);
  const left = pts([[lo, lo], [lo + d, lo + d], [lo + d, hi], [lo, hi - d]]);
  const edge = `stroke="${LINE}" stroke-width="${b}" stroke-linejoin="round"`;
  // The dial, centred on the front face.
  const side = hi - (lo + d);
  const cx = lo + d + side / 2;
  const w = Math.max(2, Math.round(side * 0.11));
  const r = Math.round(side * 0.29);
  const hand = Math.round(r * 0.62);
  const dot = Math.max(1, Math.round(w * 0.85));
  const crown = n >= 48;
  const cy = cx + (crown ? Math.round(side * 0.04) : 0);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n}" height="${n}" viewBox="0 0 ${n} ${n}">` +
    `<polygon points="${top}" fill="${mix(face, LINE, 0.12)}" ${edge}/>` +
    `<polygon points="${left}" fill="${mix(face, LINE, 0.28)}" ${edge}/>` +
    `<rect x="${lo + d}" y="${lo + d}" width="${side}" height="${side}" rx="${Math.round(b / 2)}" fill="${face}" ${edge}/>` +
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${glyph}" stroke-width="${w}"/>` +
    `<line x1="${cx}" y1="${cy}" x2="${cx}" y2="${cy - hand}" stroke="${glyph}" stroke-width="${w}" stroke-linecap="round"/>` +
    `<circle cx="${cx}" cy="${cy}" r="${dot}" fill="${glyph}"/>` +
    (crown
      ? `<line x1="${cx}" y1="${Math.round(lo + d + side * 0.09)}" x2="${cx}" y2="${Math.round(cy - r - w * 1.4)}" stroke="${glyph}" stroke-width="${w}" stroke-linecap="round"/>`
      : "") +
    `</svg>`
  );
}

export const DEFAULT_ACCENT = "#c6f432";

export type IconStyle = "accent" | "mono";

/** Icon in the chosen style: an accent-coloured face, or white like Notion's. */
export function styledIconSvg(size: number, style: IconStyle, accent: string): string {
  return iconSvg(size, style === "mono" ? "#ffffff" : accent);
}
