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
 * A Notion-style block that is itself a stopwatch: the front face (accent, or
 * white in mono) with a dark outline and a dial, the top side in the face
 * colour, the left side solid black, and the stopwatch button standing on top
 * of the block. Measurements are whole pixels for the exact `size`, so 16 px
 * stays sharp.
 */
export function iconSvg(size: number, face: string, glyph = luminance(face) > 0.15 ? LINE : "#ffffff"): string {
  const n = size;
  const m = n >= 32 ? Math.round(n * 0.04) : 0; // transparent margin
  const b = Math.max(1, Math.round(n * 0.045)); // outline width
  const d = Math.max(2, Math.round(n * 0.12)); // depth of the visible sides
  const h = b / 2; // strokes are centred on edges: keep them inside the canvas
  // Button on top: a stem and a wider cap, above the block.
  const capH = Math.max(2, Math.round(n * 0.07));
  const stemH = Math.max(1, Math.round(n * 0.06));
  const capW = Math.max(4, Math.round(n * 0.24));
  const stemW = Math.max(2, Math.round(n * 0.09));
  const block = n - 2 * m - capH - stemH; // block size (square)
  const ox = Math.round((n - block) / 2);
  const oy = n - m - block;
  const [lx, hx, ly, hy] = [ox + h, ox + block - h, oy + h, oy + block - h];
  const pts = (p: number[][]) => p.map((q) => q.join(",")).join(" ");
  const top = pts([[lx, ly], [hx - d, ly], [hx, ly + d], [lx + d, ly + d]]);
  const left = pts([[lx, ly], [lx + d, ly + d], [lx + d, hy], [lx, hy - d]]);
  const edge = `stroke="${LINE}" stroke-width="${b}" stroke-linejoin="round"`;
  // Button centred on the top side.
  const bx = (lx + hx) / 2;
  const by = ly + d / 2; // middle of the top side
  const capY = m + h;
  // Dial centred on the front face.
  const side = hx - (lx + d);
  const cx = lx + d + side / 2;
  const cy = ly + d + side / 2;
  const w = Math.max(2, Math.round(side * 0.11));
  const r = Math.round(side * 0.3);
  const hand = Math.round(r * 0.62);
  const dot = Math.max(1, Math.round(w * 0.85));
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n}" height="${n}" viewBox="0 0 ${n} ${n}">` +
    `<polygon points="${top}" fill="${face}" ${edge}/>` +
    `<polygon points="${left}" fill="${LINE}" ${edge}/>` +
    `<rect x="${lx + d}" y="${ly + d}" width="${side}" height="${hy - ly - d}" rx="${Math.round(b / 2)}" fill="${face}" ${edge}/>` +
    `<rect x="${bx - stemW / 2}" y="${capY + capH / 2}" width="${stemW}" height="${by - capY - capH / 2}" fill="${LINE}"/>` +
    `<rect x="${bx - capW / 2}" y="${capY}" width="${capW}" height="${capH}" rx="${Math.min(capH / 2, b)}" fill="${n >= 32 ? face : LINE}" ${edge}/>` +
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${glyph}" stroke-width="${w}"/>` +
    `<line x1="${cx}" y1="${cy}" x2="${cx}" y2="${cy - hand}" stroke="${glyph}" stroke-width="${w}" stroke-linecap="round"/>` +
    `<circle cx="${cx}" cy="${cy}" r="${dot}" fill="${glyph}"/>` +
    `</svg>`
  );
}

export const DEFAULT_ACCENT = "#c6f432";

export type IconStyle = "accent" | "mono";
/** Until you pick one in Settings: the calm white tile. */
export const DEFAULT_ICON_STYLE: IconStyle = "mono";

/** Icon in the chosen style: an accent-coloured face, or white like Notion's. */
export function styledIconSvg(size: number, style: IconStyle, accent: string): string {
  return iconSvg(size, style === "mono" ? "#ffffff" : accent);
}
