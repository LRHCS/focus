// Builds the real terrain of each expedition mountain from public elevation
// data: Mapterhorn (https://mapterhorn.com, open data from Copernicus and
// national surveys), 512 px Terrarium WebP tiles where
// elevation = R*256 + G + B/256 - 32768 metres, read from its planet archive.
//
//   node scripts/terrain.mjs [cacheDir]
//
// For each mountain it writes two height maps (Int16, little-endian, metres,
// row by row from north to south, west to east) into src/assets/terrain/:
//   <id>-near.bin  512×512 over `nearKm` around the summit (the mountain itself)
//   <id>-far.bin   256×256 over `farKm` (the surrounding ranges and valleys)
//   <id>-near.webp, <id>-far.webp  the ground's colours (src/lib/terrain-paint.ts),
//                                  painted here so the app doesn't have to
// plus src/lib/terrain-meta.json (sizes, heights, summit and start position).
// It prints a check: the highest point found vs. the known summit height, and
// the height at the start point vs. the known start height.

import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { PMTiles } from "pmtiles";
import sharp from "sharp";
import { BIOMES, heightField, paint } from "../src/lib/terrain-paint.ts";

const ARCHIVE = new PMTiles("https://download.mapterhorn.com/planet.pmtiles");
const TILE = 512; // pixels per tile side
const MAX_Z = 12; // the planet archive's finest zoom

const CACHE = process.argv[2] ?? "terrain-cache";
const OUT = "src/assets/terrain";

// Summits and route starts (lat, lon). The script looks for the highest point
// within 1 km of the given summit, so small errors don't matter.
const MOUNTAINS = [
  { id: "table", height: 1085, start: 360, summit: [-33.9628, 18.4037], from: [-33.9580, 18.4120], nearKm: 9, farKm: 40 },
  { id: "olympus", height: 2918, start: 1100, summit: [40.0859, 22.3586], from: [40.0846, 22.4090], nearKm: 14, farKm: 60 },
  { id: "fuji", height: 3776, start: 2305, summit: [35.3606, 138.7274], from: [35.3955, 138.7330], nearKm: 20, farKm: 80 },
  { id: "matterhorn", height: 4478, start: 2583, summit: [45.9763, 7.6586], from: [45.9925, 7.7090], nearKm: 14, farKm: 60 },
  { id: "montblanc", height: 4806, start: 2372, summit: [45.8326, 6.8652], from: [45.8830, 6.8100], nearKm: 16, farKm: 64 },
  { id: "kilimanjaro", height: 5895, start: 1800, summit: [-3.0758, 37.3533], from: [-3.1720, 37.2420], nearKm: 36, farKm: 110 },
  { id: "aconcagua", height: 6961, start: 2950, summit: [-32.6532, -70.0109], from: [-32.8230, -69.9450], nearKm: 40, farKm: 110 },
  { id: "denali", height: 6190, start: 2200, summit: [63.0695, -151.0074], from: [62.9700, -151.1700], nearKm: 34, farKm: 110 },
  { id: "k2", height: 8611, start: 5150, summit: [35.8808, 76.5155], from: [35.8300, 76.5150], nearKm: 22, farKm: 90 },
  { id: "everest", height: 8849, start: 5364, summit: [27.9881, 86.9250], from: [28.0040, 86.8570], nearKm: 24, farKm: 90 },
];

// One promise per tile, so a tile is fetched once even when many samples ask at the same time.
const tiles = new Map();
function tile(z, x, y) {
  const key = `${z}/${x}/${y}`;
  if (!tiles.has(key)) tiles.set(key, load(z, x, y, key));
  return tiles.get(key);
}
async function load(z, x, y, key) {
  const file = join(CACHE, `${z}-${x}-${y}.webp`);
  let buf;
  if (existsSync(file)) buf = readFileSync(file);
  else {
    const t = await ARCHIVE.getZxy(z, x, y);
    if (!t) throw new Error(`${key}: no tile`);
    buf = Buffer.from(t.data);
    writeFileSync(file, buf);
  }
  const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
  return { data, channels: info.channels };
}

/** Elevation (m) at global pixel coordinates (px, py) of zoom z, bilinear. */
async function sample(z, px, py) {
  const at = async (gx, gy) => {
    const t = await tile(z, Math.floor(gx / TILE), Math.floor(gy / TILE));
    const i = ((gy % TILE) * TILE + (gx % TILE)) * t.channels;
    return t.data[i] * 256 + t.data[i + 1] + t.data[i + 2] / 256 - 32768;
  };
  const x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0;
  const [a, b, c, d] = await Promise.all([at(x0, y0), at(x0 + 1, y0), at(x0, y0 + 1), at(x0 + 1, y0 + 1)]);
  return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
}

const toPixel = (lat, lon, z) => {
  const n = 2 ** z * TILE, r = (lat * Math.PI) / 180;
  return [((lon + 180) / 360) * n, ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n];
};

/** An N×N height map of `km` around (lat, lon). */
async function heightMap(lat, lon, km, N) {
  const metresPerPx = (km * 1000) / N;
  // Zoom whose pixels are at least as fine as ours (512 px tiles).
  const z = Math.min(MAX_Z, Math.ceil(Math.log2((78271.52 * Math.cos((lat * Math.PI) / 180)) / metresPerPx)));
  const out = new Int16Array(N * N);
  for (let j = 0; j < N; j++) {
    const rowPromises = [];
    for (let i = 0; i < N; i++) {
      const east = (i - N / 2 + 0.5) * metresPerPx, north = (N / 2 - j - 0.5) * metresPerPx;
      const la = lat + north / 111_320, lo = lon + east / (111_320 * Math.cos((lat * Math.PI) / 180));
      const [px, py] = toPixel(la, lo, z);
      rowPromises.push(sample(z, px, py));
    }
    (await Promise.all(rowPromises)).forEach((h, i) => (out[j * N + i] = Math.round(h)));
  }
  return { data: out, z };
}

mkdirSync(CACHE, { recursive: true });
mkdirSync(OUT, { recursive: true });
const meta = {};
for (const m of MOUNTAINS) {
  // Recentre on the true summit: the highest point within 1 km.
  const probe = await heightMap(m.summit[0], m.summit[1], 2, 64);
  let best = 0;
  for (let k = 0; k < probe.data.length; k++) if (probe.data[k] > probe.data[best]) best = k;
  const lat = m.summit[0] + ((32 - Math.floor(best / 64) - 0.5) * (2000 / 64)) / 111_320;
  const lon = m.summit[1] + ((best % 64) - 32 + 0.5) * (2000 / 64) / (111_320 * Math.cos((m.summit[0] * Math.PI) / 180));

  const near = await heightMap(lat, lon, m.nearKm, 512);
  const far = await heightMap(lat, lon, m.farKm, 256);
  writeFileSync(join(OUT, `${m.id}-near.bin`), Buffer.from(near.data.buffer));
  writeFileSync(join(OUT, `${m.id}-far.bin`), Buffer.from(far.data.buffer));

  let max = -1e9, min = 1e9, top = 0;
  near.data.forEach((h, k) => {
    if (h > max) (max = h), (top = k);
    if (h < min) min = h;
  });
  // The trailhead. The given coordinates only set the direction: walk from the
  // summit towards them and stop where the ground first drops to the known
  // start height.
  const tx = top % 512, ty = Math.floor(top / 512);
  const east = (m.from[1] - lon) * 111_320 * Math.cos((lat * Math.PI) / 180), north = (m.from[0] - lat) * 111_320;
  const len = Math.hypot(east, north);
  let [si, sj] = [tx, ty];
  for (let t = 0; ; t += 0.5) {
    const i = Math.round(tx + (east / len) * t), j = Math.round(ty - (north / len) * t);
    if (i < 2 || j < 2 || i > 509 || j > 509) break;
    [si, sj] = [i, j];
    if (near.data[j * 512 + i] <= m.start) break;
  }
  let farMin = 1e9;
  far.data.forEach((h) => (farMin = Math.min(farMin, h)));
  meta[m.id] = { nearKm: m.nearKm, farKm: m.farKm, min: Math.min(min, farMin), max, summit: [top % 512, Math.floor(top / 512)], start: [si, sj] };

  // The colours: detailed for the mountain, coarser for the land around it.
  const seed = [...m.id].reduce((s, ch) => s + ch.charCodeAt(0), 0) % 50;
  const wander = (max - Math.max(0, meta[m.id].min)) * 0.04; // how far colour zones wander (m)
  for (const [which, data, n, km, size] of [["near", near.data, 512, m.nearKm, 2048], ["far", far.data, 256, m.farKm, 1024]]) {
    const pixels = paint(BIOMES[m.id], heightField(data, n), n, (km * 1000) / n, size, seed, wander);
    await sharp(pixels, { raw: { width: size, height: size, channels: 3 } }).webp({ quality: 82 }).toFile(join(OUT, `${m.id}-${which}.webp`));
  }
  const startH = near.data[sj * 512 + si];
  console.log(
    `${m.id.padEnd(12)} z${near.z}/${far.z}  summit ${max} m (known ${m.height}, ${max - m.height >= 0 ? "+" : ""}${max - m.height})  start ${startH} m (known ${m.start})  lowest ${Math.min(min, farMin)} m`,
  );
}
writeFileSync("src/lib/terrain-meta.json", JSON.stringify(meta, null, 2) + "\n");
console.log(`${tiles.size} tiles`);
