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

export function iconSvg(size: number, accent: string, ink = inkFor(accent), outline?: string): string {
  const n = size;
  const c = n / 2;
  // Line width: whole pixels, at least 2 so it survives 16 px.
  const w = Math.max(2, Math.round(n * 0.09));
  const r = Math.round(n * 0.29);
  const hand = Math.round(r * 0.62);
  const dot = Math.max(1, Math.round(w * 0.85));
  const corner = Math.round(n * 0.22);
  const o = Math.max(1, Math.round(n * 0.045)); // outline width (mono style)
  // The little "crown" tick above the dial only from 48 px up (it's noise when smaller).
  const crown =
    n >= 48
      ? `<line x1="${c}" y1="${Math.round(n * 0.1)}" x2="${c}" y2="${Math.round(c - r - w * 1.4)}" stroke="${ink}" stroke-width="${w}" stroke-linecap="round"/>`
      : "";
  const cy = n >= 48 ? c + Math.round(n * 0.03) : c; // room for the crown
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n}" height="${n}" viewBox="0 0 ${n} ${n}">` +
    (outline
      ? // Thin frame so a white tile still reads on light backgrounds (Notion-style).
        `<rect x="${o / 2}" y="${o / 2}" width="${n - o}" height="${n - o}" rx="${corner - o / 2}" fill="${accent}" stroke="${outline}" stroke-width="${o}"/>`
      : `<rect width="${n}" height="${n}" rx="${corner}" fill="${accent}"/>`) +
    `<circle cx="${c}" cy="${cy}" r="${r}" fill="none" stroke="${ink}" stroke-width="${w}"/>` +
    `<line x1="${c}" y1="${cy}" x2="${c}" y2="${cy - hand}" stroke="${ink}" stroke-width="${w}" stroke-linecap="round"/>` +
    `<circle cx="${c}" cy="${cy}" r="${dot}" fill="${ink}"/>` +
    crown +
    `</svg>`
  );
}

export const DEFAULT_ACCENT = "#c6f432";

export type IconStyle = "accent" | "mono";

/** Icon in the chosen style: the accent colour, or monochrome (white tile, dark dial, thin outline). */
export function styledIconSvg(size: number, style: IconStyle, accent: string): string {
  return style === "mono" ? iconSvg(size, "#ffffff", "#191919", "#191919") : iconSvg(size, accent);
}
