// The ground's colours for the expedition mountains: what grows or lies at
// each height in each region. Pure maths, no browser APIs, so the terrain
// script (scripts/terrain.mjs, run with Node) can paint the images ahead of
// time and the app only loads them.

export type Biome = {
  /** Ground colour by altitude (m), blended between stops. */
  zones: [number, number][];
  /** Ground colour on the north side instead (Everest: the dry Tibetan plateau). */
  north?: [number, number][];
  rock: number;
  cliff: number;
  /** Snow stays on ground flat enough above this altitude (m). */
  snow: number;
  /** Flat ground from here up to the snow line is glacier; `debris` = covered in rubble. */
  glacier?: number;
  debris?: number;
  /** Altitudes with forest: the canopy gets a speckled texture. */
  forest?: [number, number];
  /** Flat ground below this altitude is town or city. */
  town?: number;
};

export const BIOMES: Record<string, Biome> = {
  // Cape Town on the flats, fynbos on the slopes, grey sandstone cliffs, the Atlantic.
  table: {
    zones: [[0, 0xd8cfae], [8, 0x9c9a8c], [120, 0x858c63], [500, 0x7e8662], [1000, 0x8f8f74]],
    rock: 0x9a9182, cliff: 0x746b5f, snow: 99999, town: 110, forest: [150, 450],
  },
  // Olive groves and farmland by the Aegean, black pine and beech forest, bare limestone above ~2,500 m.
  olympus: {
    zones: [[0, 0xb7ae84], [250, 0x8f9a5e], [700, 0x3f5b2f], [1700, 0x3a5530], [2300, 0x667249], [2550, 0xa4a08e]],
    rock: 0xaaa699, cliff: 0x807c73, snow: 2780, forest: [650, 2350],
  },
  // Towns and fields, dense forest (Aokigahara) to ~2,400 m, then bare red-black volcanic scree.
  fuji: {
    zones: [[0, 0x84926a], [600, 0x5c7444], [1000, 0x34502c], [2200, 0x3d5634], [2450, 0x6c5a48], [2800, 0x5c4338], [3400, 0x4c3c35]],
    rock: 0x4d3c34, cliff: 0x342923, snow: 3500, forest: [900, 2400], town: 700,
  },
  // Green valleys, larch and pine to ~2,200 m, alpine meadow, grey scree, the Gorner glacier.
  matterhorn: {
    zones: [[400, 0x6e8a4b], [1100, 0x3e5a32], [2100, 0x5f7a45], [2450, 0x7f8463], [2750, 0x8d8b83]],
    rock: 0x7d7871, cliff: 0x625d57, snow: 3150, glacier: 2500, forest: [1000, 2150],
  },
  // The Chamonix valley, spruce forest, meadows, and glaciers reaching far down.
  montblanc: {
    zones: [[400, 0x6e8a4b], [1000, 0x3c5831], [1950, 0x5d7845], [2350, 0x82856a], [2700, 0x8c8a83]],
    rock: 0x7f7b73, cliff: 0x625e58, snow: 2950, glacier: 1900, forest: [950, 2000],
  },
  // Dry savanna, farms, rainforest belt, heath and moorland, alpine desert, glacier remnants on Kibo.
  kilimanjaro: {
    zones: [[600, 0xb5a874], [1100, 0x8d9a5a], [1750, 0x2f4e2a], [2800, 0x3a5530], [3000, 0x65703f], [3800, 0x7f7a55], [4200, 0x8c7f6a], [4900, 0x6f6259]],
    rock: 0x6b5a4d, cliff: 0x52453b, snow: 5650, forest: [1800, 2850],
  },
  // Arid Andes: ochre valleys, red and purple rock, snow only high up.
  aconcagua: {
    zones: [[700, 0xa98f6a], [2000, 0x9d7c59], [3200, 0x8e6b50], [4500, 0x7b5e4b]],
    rock: 0x7f5e47, cliff: 0x5f4535, snow: 5500, glacier: 4600,
  },
  // Spruce taiga and tundra in the lowlands, then huge glaciers; everything high is white.
  denali: {
    zones: [[100, 0x56693a], [500, 0x46592f], [850, 0x7b7b53], [1300, 0x8a8677]],
    rock: 0x6c7073, cliff: 0x55595c, snow: 1900, glacier: 900, forest: [100, 750],
  },
  // Karakoram: bare, dry valleys and rubble-covered glaciers (Baltoro, Godwin-Austen).
  k2: {
    zones: [[3000, 0x8b7d6a], [4000, 0x7f7668], [4800, 0x77716b]],
    rock: 0x736b62, cliff: 0x5a524b, snow: 5500, glacier: 4200, debris: 0x857f76,
  },
  // Nepal to the south: forest, rhododendron and shrubs, brown tundra, the debris-covered
  // Khumbu glacier. Tibet to the north: a dry, ochre plateau.
  everest: {
    zones: [[900, 0x3d5a2e], [3000, 0x44603a], [3900, 0x6a7046], [4500, 0x8a7f62], [5000, 0x8a8378]],
    north: [[3500, 0xa58d67], [4600, 0x9b876c], [5200, 0x8f8579]],
    rock: 0x736b62, cliff: 0x5a524b, snow: 5750, glacier: 4900, debris: 0x877f74, forest: [900, 3900],
  },
};

// --- noise, for natural variation -------------------------------------------
const fract = (x: number) => x - Math.floor(x);
const hash = (i: number, j: number) => fract(Math.sin(i * 127.1 + j * 311.7) * 43758.5453);
export const smooth = (t: number) => t * t * (3 - 2 * t);
function valueNoise(x: number, y: number) {
  const i = Math.floor(x), j = Math.floor(y), u = smooth(x - i), v = smooth(y - j);
  const a = hash(i, j), b = hash(i + 1, j), c = hash(i, j + 1), d = hash(i + 1, j + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x: number, y: number, octaves = 4) {
  let f = 0, amp = 0.5;
  for (let o = 0; o < octaves; o++, x *= 2.03, y *= 2.03, amp *= 0.5) f += amp * valueNoise(x, y);
  return f;
}
export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const smoothstep = (a: number, b: number, x: number) => smooth(clamp01((x - a) / (b - a)));

/** A height map with bilinear lookups, in map pixels. */
export function heightField(data: Int16Array, n: number) {
  const at = (i: number, j: number) => data[Math.min(n - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))];
  return (x: number, y: number) => {
    const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
    return (at(i, j) * (1 - fx) + at(i + 1, j) * fx) * (1 - fy) + (at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx) * fy;
  };
}

// --- colours as [r, g, b], 0–1 ----------------------------------------------
type RGB = [number, number, number];
const rgb = (hex: number): RGB => [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
/** Move `c` towards `d` by `t` (in place). */
function mix(c: RGB, d: RGB, t: number) {
  c[0] += (d[0] - c[0]) * t;
  c[1] += (d[1] - c[1]) * t;
  c[2] += (d[2] - c[2]) * t;
}
function scale(c: RGB, k: number) {
  c[0] *= k;
  c[1] *= k;
  c[2] *= k;
}

/** Colour between altitude stops, written into `out`. */
function zoneColour(zones: [number, number][], h: number, out: RGB) {
  let k = 0;
  while (k < zones.length && h > zones[k][0]) k++;
  if (k === 0 || k === zones.length) {
    out.splice(0, 3, ...rgb(zones[Math.min(k, zones.length - 1)][1]));
    return;
  }
  const t = (h - zones[k - 1][0]) / (zones[k][0] - zones[k - 1][0]);
  out.splice(0, 3, ...rgb(zones[k - 1][1]));
  mix(out, rgb(zones[k][1]), smooth(t));
}

/**
 * Paint a height map: `size`² RGB pixels over the map's `n`² samples,
 * `metres` per map pixel. The light comes from the 3D mesh; this is only the
 * ground's colour. `wander` (m) lets the altitude zones wander a little.
 */
export function paint(b: Biome, height: (x: number, y: number) => number, n: number, metres: number, size: number, seed: number, wander: number) {
  const out = new Uint8Array(size * size * 3);
  const c: RGB = [0, 0, 0], north: RGB = [0, 0, 0];
  const [rock, cliff, snow, ice, water, town] = [b.rock, b.cliff, 0xf4f7fa, 0xd3e0ea, 0x3b6a8a, 0xa29d93].map(rgb);
  const debris = b.debris ? rgb(b.debris) : null;
  const k = (n - 1) / (size - 1);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const x = px * k, y = py * k, h = height(x, y);
      // Steepness: rise over run, from the neighbouring samples.
      const gx = (height(x + 1, y) - height(x - 1, y)) / (2 * metres), gy = (height(x, y + 1) - height(x, y - 1)) / (2 * metres);
      const slope = Math.hypot(gx, gy);
      const wx = (x / n) * 40 + seed, wy = (y / n) * 40;
      const noise = fbm(wx, wy) - 0.5, fine = valueNoise(wx * 9, wy * 9) - 0.5;
      const hn = h + noise * wander;

      if (h <= 0.5) {
        c.splice(0, 3, ...water);
        scale(c, 0.92 + fine * 0.1);
      } else {
        zoneColour(b.zones, hn, c);
        if (b.north) {
          zoneColour(b.north, hn, north);
          mix(c, north, smoothstep(0.5, 0.3, y / n) * 0.9);
        }
        if (b.town && h < b.town && slope < 0.08) mix(c, town, smoothstep(0.45, 0.6, fbm(wx * 3, wy * 3)) * 0.85);
        if (b.forest && hn > b.forest[0] && hn < b.forest[1]) scale(c, 0.82 + 0.3 * valueNoise(wx * 30, wy * 30)); // canopy
        mix(c, rock, smoothstep(0.6, 1.0, slope) * 0.85); // steep: bare rock
        mix(c, cliff, smoothstep(1.0, 1.7, slope) * 0.55);
        // Glacier: flat ground between the glacier line and the snow line.
        if (b.glacier && hn > b.glacier && hn < b.snow + 300 && slope < 0.3 && !(b.north && y / n < 0.42)) {
          const flat = smoothstep(0.3, 0.15, slope);
          const rubble = debris && hn < b.snow - 300;
          mix(c, rubble ? debris : ice, flat * 0.9);
          if (rubble) mix(c, ice, flat * smoothstep(0.66, 0.8, fbm(wx * 6, wy * 2)) * 0.45); // clean ice between the rubble
        }
        // Snow: holds on flatter ground, more of it higher up.
        const hold = 0.8 + 0.5 * smoothstep(b.snow, b.snow + 1500, h);
        mix(c, snow, smoothstep(b.snow - 100, b.snow + 150, hn) * smoothstep(hold + 0.35, hold - 0.35, slope));
        scale(c, 0.94 + fine * 0.14);
      }
      const o = (py * size + px) * 3;
      out[o] = Math.min(255, c[0] * 255);
      out[o + 1] = Math.min(255, c[1] * 255);
      out[o + 2] = Math.min(255, c[2] * 255);
    }
  }
  return out;
}
