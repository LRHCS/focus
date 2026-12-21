// Live 3D view of the mountain being climbed (three.js).
//
// - Terrain: the real ground, from elevation data (scripts/terrain.mjs makes
//   the height maps from Mapterhorn's open data). A detailed map of the
//   mountain sits on a wider, coarser one of the ranges and valleys around it.
// - Colours: what is really there at each height in that region (BIOMES):
//   Cape Town and fynbos under Table Mountain, the rainforest belt and
//   moorland on Kilimanjaro, debris-covered glaciers below Everest, the dry
//   Tibetan plateau to its north, and so on. Steep rock stays bare; snow lies
//   where it's flat enough above the snow line. Sea level is water.
// - Route: the cheapest way from the real trailhead to the summit (Dijkstra
//   on the height map, steep steps cost a lot). The climber sits at `fraction`
//   of the altitude to gain.

import { useEffect, useRef } from "react";
import * as THREE from "three";
import type { Mountain } from "../lib/mountains";
import META from "../lib/terrain-meta.json";

type Meta = { nearKm: number; farKm: number; min: number; max: number; summit: [number, number]; start: [number, number] };
const NEAR = 512; // near map size (pixels per side)
const FAR = 256;
/** One scene unit is 100 m across; heights are stretched a little so slopes read at a distance. */
const UNIT = 100;
const EXAGGERATE = 1.5;

/** The height map files, loaded when a mountain is shown. */
const FILES = import.meta.glob("../assets/terrain/*.bin", { query: "?url", import: "default" }) as Record<string, () => Promise<string>>;
async function loadMap(id: string, which: "near" | "far") {
  const url = await FILES[`../assets/terrain/${id}-${which}.bin`]();
  return new Int16Array(await (await fetch(url)).arrayBuffer());
}

// --- what the ground looks like ----------------------------------------------

type Biome = {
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

const BIOMES: Record<string, Biome> = {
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
const smooth = (t: number) => t * t * (3 - 2 * t);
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
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smoothstep = (a: number, b: number, x: number) => smooth(clamp01((x - a) / (b - a)));

/** A height map with bilinear lookups, in map pixels. */
function heightField(data: Int16Array, n: number) {
  const at = (i: number, j: number) => data[Math.min(n - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))];
  return (x: number, y: number) => {
    const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
    return (at(i, j) * (1 - fx) + at(i + 1, j) * fx) * (1 - fy) + (at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx) * fy;
  };
}

/** Colour between altitude stops. */
function zoneColour(zones: [number, number][], h: number, out: THREE.Color, tmp: THREE.Color) {
  if (h <= zones[0][0]) return out.setHex(zones[0][1]);
  for (let k = 1; k < zones.length; k++) {
    if (h <= zones[k][0]) {
      const t = (h - zones[k - 1][0]) / (zones[k][0] - zones[k - 1][0]);
      return out.setHex(zones[k - 1][1]).lerp(tmp.setHex(zones[k][1]), smooth(t));
    }
  }
  return out.setHex(zones[zones.length - 1][1]);
}

/**
 * Paint a height map: `size`² pixels over the map's `n`² samples, `metres`
 * per map pixel. The light comes from the mesh; this is the ground's colour.
 */
function paint(b: Biome, height: (x: number, y: number) => number, n: number, metres: number, size: number, seed: number, wander: number) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const g = canvas.getContext("2d")!;
  const img = g.createImageData(size, size);
  const c = new THREE.Color(), tmp = new THREE.Color(), north = new THREE.Color();
  const [rock, cliff, snow, ice, water] = [b.rock, b.cliff, 0xf4f7fa, 0xd3e0ea, 0x3b6a8a].map((h) => new THREE.Color(h));
  const debris = b.debris ? new THREE.Color(b.debris) : null;
  const town = new THREE.Color(0xa29d93);
  const k = (n - 1) / (size - 1);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const x = px * k, y = py * k, h = height(x, y);
      // Steepness: rise over run, from the neighbouring samples.
      const gx = (height(x + 1, y) - height(x - 1, y)) / (2 * metres), gy = (height(x, y + 1) - height(x, y - 1)) / (2 * metres);
      const slope = Math.hypot(gx, gy);
      const wx = (x / n) * 40 + seed, wy = (y / n) * 40;
      const noise = fbm(wx, wy) - 0.5, fine = valueNoise(wx * 9, wy * 9) - 0.5;
      const hn = h + noise * wander; // altitude zones wander a little

      if (h <= 0.5) {
        c.copy(water).multiplyScalar(0.92 + fine * 0.1);
      } else {
        zoneColour(b.zones, hn, c, tmp);
        if (b.north) c.lerp(zoneColour(b.north, hn, north, tmp), smoothstep(0.5, 0.3, y / n) * 0.9);
        if (b.town && h < b.town && slope < 0.08) c.lerp(town, smoothstep(0.45, 0.6, fbm(wx * 3, wy * 3)) * 0.85);
        if (b.forest && hn > b.forest[0] && hn < b.forest[1]) c.multiplyScalar(0.82 + 0.3 * valueNoise(wx * 30, wy * 30)); // canopy
        c.lerp(rock, smoothstep(0.6, 1.0, slope) * 0.85); // steep: bare rock
        c.lerp(cliff, smoothstep(1.0, 1.7, slope) * 0.55);
        // Glacier: flat ground between the glacier line and the snow line.
        if (b.glacier && hn > b.glacier && hn < b.snow + 300 && slope < 0.3 && !(b.north && y / n < 0.42)) {
          const flat = smoothstep(0.3, 0.15, slope);
          c.lerp(debris && hn < b.snow - 300 ? debris : ice, flat * 0.9);
          if (debris && hn < b.snow - 300) c.lerp(ice, flat * smoothstep(0.66, 0.8, fbm(wx * 6, wy * 2)) * 0.45); // clean ice between the rubble
        }
        // Snow: holds on flatter ground, more of it higher up.
        const hold = 0.8 + 0.5 * smoothstep(b.snow, b.snow + 1500, h);
        const high = smoothstep(b.snow - 100, b.snow + 150, hn);
        c.lerp(snow, high * smoothstep(hold + 0.35, hold - 0.35, slope));
        c.multiplyScalar(0.94 + fine * 0.14);
      }
      const o = (py * size + px) * 4;
      img.data[o] = Math.min(255, c.r * 255);
      img.data[o + 1] = Math.min(255, c.g * 255);
      img.data[o + 2] = Math.min(255, c.b * 255);
      img.data[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** A terrain mesh: one vertex per map sample, `cell` scene units apart. */
function terrainMesh(height: (x: number, y: number) => number, n: number, cell: number, toY: (h: number) => number, map: THREE.Texture) {
  const geo = new THREE.PlaneGeometry((n - 1) * cell, (n - 1) * cell, n - 1, n - 1);
  geo.rotateX(-Math.PI / 2); // row 0 is north (−z), like the map
  const pos = geo.attributes.position;
  for (let k = 0; k < pos.count; k++) pos.setY(k, toY(height(k % n, Math.floor(k / n))));
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ map, roughness: 0.95, metalness: 0 });
  return new THREE.Mesh(geo, mat);
}

/**
 * The route: cheapest path from `start` to `goal` (map pixels) on a coarser
 * grid, where a step costs its length × (1 + 30 × gradient²), so steep faces
 * are avoided and the path follows ridges and valleys.
 */
function findRoute(height: (x: number, y: number) => number, metres: number, start: [number, number], goal: [number, number]): THREE.Vector2[] {
  const S = 3; // map pixels per grid step
  const N = Math.floor((NEAR - 1) / S) + 1;
  const hgt = new Float32Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) hgt[j * N + i] = height(i * S, j * S);
  const node = ([x, y]: [number, number]) => Math.round(y / S) * N + Math.round(x / S);
  const from = node(start), to = node(goal);

  // Dijkstra with a binary heap.
  const dist = new Float64Array(N * N).fill(Infinity) /* 64-bit: must equal the costs on the heap exactly */, prev = new Int32Array(N * N).fill(-1);
  const heap: [number, number][] = [];
  const push = (c: number, k: number) => {
    heap.push([c, k]);
    for (let n = heap.length - 1; n > 0; ) {
      const p = (n - 1) >> 1;
      if (heap[p][0] <= heap[n][0]) break;
      [heap[p], heap[n]] = [heap[n], heap[p]];
      n = p;
    }
  };
  const pop = () => {
    const top = heap[0], last = heap.pop()!;
    if (heap.length) {
      heap[0] = last;
      for (let n = 0; ; ) {
        const l = 2 * n + 1, r = l + 1;
        let s = n;
        if (l < heap.length && heap[l][0] < heap[s][0]) s = l;
        if (r < heap.length && heap[r][0] < heap[s][0]) s = r;
        if (s === n) break;
        [heap[s], heap[n]] = [heap[n], heap[s]];
        n = s;
      }
    }
    return top;
  };
  dist[from] = 0;
  push(0, from);
  while (heap.length) {
    const [c, k] = pop();
    if (k === to) break;
    if (c > dist[k]) continue;
    const i = k % N, j = (k - i) / N;
    for (let dj = -1; dj <= 1; dj++)
      for (let di = -1; di <= 1; di++) {
        const ni = i + di, nj = j + dj;
        if ((!di && !dj) || ni < 0 || nj < 0 || ni >= N || nj >= N) continue;
        const nk = nj * N + ni, len = S * metres * Math.hypot(di, dj), grade = Math.abs(hgt[nk] - hgt[k]) / len;
        const nc = c + len * (1 + 30 * grade * grade);
        if (nc < dist[nk]) {
          dist[nk] = nc;
          prev[nk] = k;
          push(nc, nk);
        }
      }
  }
  let pts: THREE.Vector2[] = [];
  for (let k = to; k >= 0; k = prev[k]) pts.push(new THREE.Vector2((k % N) * S, Math.floor(k / N) * S));
  pts.reverse();
  // Round off the grid's corners (Chaikin).
  for (let pass = 0; pass < 3; pass++) {
    const out = [pts[0]];
    for (let n = 0; n < pts.length - 1; n++) out.push(pts[n].clone().lerp(pts[n + 1], 0.25), pts[n].clone().lerp(pts[n + 1], 0.75));
    out.push(pts[pts.length - 1]);
    pts = out;
  }
  return pts;
}

/**
 * Point at `f` (0–1) of the climb, and the index up to which it's walked.
 * `gained` is the altitude gained up to each point, so `f` means altitude
 * gained, like the metres shown on the page.
 */
function along(route: THREE.Vector3[], gained: number[], f: number): [THREE.Vector3, number] {
  const target = clamp01(f) * gained[gained.length - 1];
  let n = 1;
  while (n < gained.length - 1 && gained[n] < target) n++;
  const t = (target - gained[n - 1]) / Math.max(1e-6, gained[n] - gained[n - 1]);
  return [route[n - 1].clone().lerp(route[n], clamp01(t)), n];
}

const HAZE = 0xdbe7f1; // the fog's colour, and the sky's at the horizon

/**
 * The sky: a dome around the camera, hazy at the horizon in every direction
 * and deep blue straight up, so fogged land meets it without an edge.
 */
function skyDome(radius: number) {
  const geo = new THREE.SphereGeometry(radius, 32, 16);
  const pos = geo.attributes.position, colors = new Float32Array(pos.count * 3);
  const haze = new THREE.Color(HAZE), mid = new THREE.Color(0xa9c6e2), zenith = new THREE.Color(0x5f8fc4), c = new THREE.Color();
  for (let k = 0; k < pos.count; k++) {
    const up = pos.getY(k) / radius; // −1 … 1
    c.copy(haze).lerp(mid, smoothstep(0.0, 0.08, up)).lerp(zenith, smoothstep(0.08, 0.5, up));
    c.toArray(colors, k * 3);
  }
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const mat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false });
  return new THREE.Mesh(geo, mat);
}

/** Build the scene for one mountain; returns how to move the climber, render and clean up. */
function buildScene(mountain: Mountain, near: Int16Array, far: Int16Array) {
  const meta = (META as unknown as Record<string, Meta>)[mountain.id]; // written by scripts/terrain.mjs
  const biome = BIOMES[mountain.id] ?? BIOMES.matterhorn;
  const nearH = heightField(near, NEAR), farH = heightField(far, FAR);
  const nearM = (meta.nearKm * 1000) / NEAR, farM = (meta.farKm * 1000) / FAR; // metres per map pixel
  const toY = (h: number) => ((Math.max(0, h) - Math.max(0, meta.min)) / UNIT) * EXAGGERATE;
  const size = (meta.nearKm * 1000) / UNIT; // the near map's width in scene units
  // Map pixel → scene position, the summit at the middle of the maps.
  const nearXZ = (x: number, y: number) => [(x - (NEAR - 1) / 2) * (nearM / UNIT), (y - (NEAR - 1) / 2) * (nearM / UNIT)];
  const seed = [...mountain.id].reduce((s, ch) => s + ch.charCodeAt(0), 0) % 50;

  const farHalf = (FAR * farM) / UNIT / 2;
  const wander = (meta.max - Math.max(0, meta.min)) * 0.04; // how far colour zones wander, in metres
  const scene = new THREE.Scene();
  const camFar = farHalf * 3;
  const sky = skyDome(camFar * 0.9);
  sky.renderOrder = -1;
  scene.add(sky);
  // Thick enough at the far edge of the land that the edge never shows.
  scene.fog = new THREE.Fog(HAZE, size * 1.5, farHalf + size * 0.8);
  const disposables: { dispose(): void }[] = [sky.geometry, sky.material];

  // The land around (coarse), lowered a touch under the detailed map so it never shows through.
  const farTex = paint(biome, farH, FAR, farM, 512, seed, wander);
  const farMesh = terrainMesh(farH, FAR, farM / UNIT, toY, farTex);
  const fp = farMesh.geometry.attributes.position, inner = size / 2 - nearM / UNIT;
  for (let k = 0; k < fp.count; k++) if (Math.abs(fp.getX(k)) < inner && Math.abs(fp.getZ(k)) < inner) fp.setY(k, fp.getY(k) - size * 0.01);
  farMesh.receiveShadow = true;
  // The mountain (detailed).
  const nearTex = paint(biome, nearH, NEAR, nearM, 1024, seed, wander);
  const nearMesh = terrainMesh(nearH, NEAR, nearM / UNIT, toY, nearTex);
  nearMesh.castShadow = nearMesh.receiveShadow = true;
  scene.add(farMesh, nearMesh);
  for (const m of [farMesh, nearMesh]) disposables.push(m.geometry, m.material as THREE.Material);
  disposables.push(farTex, nearTex);
  // The sea, where the map reaches sea level.
  if (meta.min <= 1) {
    const seaGeo = new THREE.PlaneGeometry(FAR * (farM / UNIT) * 1.5, FAR * (farM / UNIT) * 1.5);
    seaGeo.rotateX(-Math.PI / 2);
    const seaMat = new THREE.MeshStandardMaterial({ color: 0x3b6a8a, roughness: 0.35, metalness: 0.1 });
    const sea = new THREE.Mesh(seaGeo, seaMat);
    sea.position.y = toY(0) + 0.02;
    sea.receiveShadow = true;
    scene.add(sea);
    disposables.push(seaGeo, seaMat);
  }

  // Low morning sun from the side, for long shadows; blue sky light from above.
  const top = toY(meta.max);
  const sun = new THREE.DirectionalLight(0xfff0d8, 3.1);
  sun.position.set(size * 0.9, top + size * 0.6, size * 0.35);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -size * 0.6, right: size * 0.6, top: size * 0.6, bottom: -size * 0.6, near: 1, far: size * 4 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = size * 0.0008;
  scene.add(sun, new THREE.HemisphereLight(0xc4dbf2, 0x6a6150, 1.45));

  // Route, the part already climbed, the climber, and a flag on the summit.
  const lift = size * 0.002; // just above the ground
  const route = findRoute(nearH, nearM, meta.start, meta.summit).map((p) => {
    const [x, z] = nearXZ(p.x, p.y);
    return new THREE.Vector3(x, toY(nearH(p.x, p.y)) + lift, z);
  });
  // Altitude gained along the route (never going down), plus a little for
  // distance so flat stretches still move the climber.
  const gained = [0];
  let high = route[0].y;
  for (let n = 1; n < route.length; n++) {
    const up = Math.max(0, route[n].y - high);
    high = Math.max(high, route[n].y);
    gained.push(gained[n - 1] + up + 0.02 * route[n].distanceTo(route[n - 1]));
  }
  const routeGeo = new THREE.BufferGeometry().setFromPoints(route);
  const routeMat = new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: size * 0.008, gapSize: size * 0.006, transparent: true, opacity: 0.75 });
  const routeLine = new THREE.Line(routeGeo, routeMat);
  routeLine.computeLineDistances();
  const doneMat = new THREE.MeshBasicMaterial({ color: 0xef9f27 });
  const climberGeo = new THREE.SphereGeometry(size * 0.006, 16, 16);
  const climberMat = new THREE.MeshBasicMaterial({ color: 0xff6a2b });
  const climber = new THREE.Mesh(climberGeo, climberMat);
  const flagGeo = new THREE.ConeGeometry(size * 0.003, size * 0.016, 6);
  const flagMat = new THREE.MeshStandardMaterial({ color: 0xe24b4a });
  const flag = new THREE.Mesh(flagGeo, flagMat);
  flag.position.copy(route[route.length - 1]).add(new THREE.Vector3(0, size * 0.008, 0));
  scene.add(routeLine, climber, flag);
  disposables.push(routeGeo, routeMat, doneMat, climberGeo, climberMat, flagGeo, flagMat);

  let done: THREE.Mesh | null = null;
  const setFraction = (f: number) => {
    const [point, n] = along(route, gained, f);
    climber.position.copy(point).add(new THREE.Vector3(0, size * 0.004, 0));
    if (done) {
      scene.remove(done);
      done.geometry.dispose();
      done = null;
    }
    const walked = [...route.slice(0, n), point];
    if (walked.length >= 2) {
      done = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(walked), walked.length * 2, size * 0.0013, 6), doneMat);
      scene.add(done);
    }
  };

  /** Camera for the whole mountain or, `follow`, close behind the climber. Angle in radians. */
  const place = (camera: THREE.PerspectiveCamera, angle: number, follow: boolean) => {
    if (follow) {
      const c = climber.position, d = size * 0.33;
      const x = c.x + Math.cos(angle) * d, z = c.z + Math.sin(angle) * d;
      // Stay above every ridge between the camera and the climber, so they're never hidden.
      let y = c.y + d * 0.45;
      for (let t = 0.15; t <= 1; t += 0.05) {
        const gx = c.x + (x - c.x) * t, gz = c.z + (z - c.z) * t;
        const ground = toY(nearH(gx / (nearM / UNIT) + (NEAR - 1) / 2, gz / (nearM / UNIT) + (NEAR - 1) / 2));
        y = Math.max(y, c.y + (ground + size * 0.02 - c.y) / t); // the line of sight clears this point
      }
      camera.position.set(x, y, z);
      camera.lookAt(c.x, c.y + size * 0.01, c.z);
    } else {
      const d = size * 1.05;
      camera.position.set(Math.cos(angle) * d, top * 0.8 + d * 0.42, Math.sin(angle) * d);
      camera.lookAt(0, top * 0.35, 0);
    }
    sky.position.copy(camera.position);
  };

  const dispose = () => {
    done?.geometry.dispose();
    for (const x of disposables) x.dispose();
  };
  return { scene, setFraction, place, far: camFar, dispose };
}

/**
 * `follow`: the camera stays close to the climber and slowly circles it (the
 * mini timer window); otherwise it circles the whole mountain.
 */
export default function Mountain3D({ mountain, fraction, follow = false }: { mountain: Mountain; fraction: number; follow?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  // Set once the scene is built, so a new fraction only moves the climber.
  const setFraction = useRef<(f: number) => void>(() => {});
  const fractionNow = useRef(fraction);
  fractionNow.current = fraction;

  useEffect(() => {
    const el = box.current!;
    let stopped = false;
    let cleanup = () => {};

    Promise.all([loadMap(mountain.id, "near"), loadMap(mountain.id, "far")]).then(([near, far]) => {
      if (stopped) return;
      const t0 = performance.now();
      const built = buildScene(mountain, near, far);
      if (import.meta.env.DEV) console.log(`${mountain.id}: scene built in ${Math.round(performance.now() - t0)} ms`);
      const camera = new THREE.PerspectiveCamera(40, 1, 0.5, built.far);
      const renderer = new THREE.WebGLRenderer({ antialias: true });
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      el.appendChild(renderer.domElement);

      setFraction.current = built.setFraction;
      built.setFraction(fractionNow.current);

      const resize = () => {
        const w = el.clientWidth, h = el.clientHeight;
        if (!w || !h) return;
        renderer.setSize(w, h);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      };
      const observer = new ResizeObserver(resize);
      observer.observe(el);
      resize();

      // Slowly circle, ~30 frames a second (easier on the battery).
      let frame = 0, angle = 0.75, last = 0;
      const loop = (t: number) => {
        frame = requestAnimationFrame(loop);
        if (t - last < 33) return;
        last = t;
        angle += follow ? 0.002 : 0.0012;
        built.place(camera, angle, follow);
        renderer.render(built.scene, camera);
      };
      frame = requestAnimationFrame(loop);

      cleanup = () => {
        cancelAnimationFrame(frame);
        observer.disconnect();
        built.dispose();
        renderer.dispose();
        el.removeChild(renderer.domElement);
      };
    });

    return () => {
      stopped = true;
      setFraction.current = () => {};
      cleanup();
    };
    // A new scene only for a new mountain; progress goes through setFraction.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mountain.id]);

  useEffect(() => setFraction.current(fraction), [fraction]);

  return <div ref={box} className="h-full w-full" />;
}
