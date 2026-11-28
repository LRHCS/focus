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

/**
 * A Notion-style block: the front face (accent, or white in mono) with a dark
 * outline, its top side in the face colour and its left side in solid black,
 * so it reads as a small 3D cube. A stopwatch (dial with its button on top)
 * sits on the front face.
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
  // Stopwatch button on top of the ring: a short stem and a wider cap.
  const stem = Math.max(1, Math.round(w * 0.7));
  const capW = Math.max(3, Math.round(w * 2.4));
  const capH = Math.max(1, Math.round(w * 0.9));
  const cy = Math.round(cx + (stem + capH) / 2); // centre stopwatch + button on the face
  const ringTop = cy - r - w / 2;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n}" height="${n}" viewBox="0 0 ${n} ${n}">` +
    `<polygon points="${top}" fill="${face}" ${edge}/>` +
    `<polygon points="${left}" fill="${LINE}" ${edge}/>` +
    `<rect x="${lo + d}" y="${lo + d}" width="${side}" height="${side}" rx="${Math.round(b / 2)}" fill="${face}" ${edge}/>` +
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${glyph}" stroke-width="${w}"/>` +
    `<line x1="${cx}" y1="${cy}" x2="${cx}" y2="${cy - hand}" stroke="${glyph}" stroke-width="${w}" stroke-linecap="round"/>` +
    `<circle cx="${cx}" cy="${cy}" r="${dot}" fill="${glyph}"/>` +
    `<rect x="${cx - w / 2}" y="${ringTop - stem}" width="${w}" height="${stem + w / 2}" fill="${glyph}"/>` +
    `<rect x="${cx - capW / 2}" y="${ringTop - stem - capH}" width="${capW}" height="${capH}" rx="${capH / 3}" fill="${glyph}"/>` +
    `</svg>`
  );
}

export const DEFAULT_ACCENT = "#c6f432";

export type IconStyle = "accent" | "mono";

/** Icon in the chosen style: an accent-coloured face, or white like Notion's. */
export function styledIconSvg(size: number, style: IconStyle, accent: string): string {
  return iconSvg(size, style === "mono" ? "#ffffff" : accent);
}
