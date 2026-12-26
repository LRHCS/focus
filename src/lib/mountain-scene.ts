// The ground of a mountain scene (three.js): terrain, sky, light and the route.
// Used by the app (components/Mountain3D.tsx) and the landing page (website/).
// What it's made of is explained in Mountain3D.tsx.

import * as THREE from "three";
import META from "./terrain-meta.json";
import { clamp01, heightField, smoothstep } from "./terrain-paint";

type Meta = { nearKm: number; farKm: number; min: number; max: number; summit: [number, number]; start: [number, number] };
export const NEAR = 512; // near map size (pixels per side)
export const FAR = 256;
/** One scene unit is 100 m across; heights are stretched a little so slopes read at a distance. */
export const UNIT = 100;
export const EXAGGERATE = 1.5;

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
export function along(route: THREE.Vector3[], gained: number[], f: number): [THREE.Vector3, number] {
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

/** Build the ground of one mountain from its height maps and painted colours. */
export function buildTerrain(id: string, near: Int16Array, far: Int16Array, nearTex: THREE.Texture, farTex: THREE.Texture) {
  const meta = (META as unknown as Record<string, Meta>)[id]; // written by scripts/terrain.mjs
  const detail = heightField(near, NEAR), farH = heightField(far, FAR);
  const nearM = (meta.nearKm * 1000) / NEAR, farM = (meta.farKm * 1000) / FAR; // metres per map pixel
  // The detailed heights, easing into the coarse ones towards the border (about one coarse cell of overlap), so the two maps meet there.
  const nearH = (x: number, y: number) => {
    const own = smoothstep(8, 32, Math.min(x, y, NEAR - 1 - x, NEAR - 1 - y));
    if (own === 1) return detail(x, y);
    const toFar = (v: number) => ((v - (NEAR - 1) / 2) * nearM) / farM + (FAR - 1) / 2;
    return detail(x, y) * own + farH(toFar(x), toFar(y)) * (1 - own);
  };
  const toY = (h: number) => ((Math.max(0, h) - Math.max(0, meta.min)) / UNIT) * EXAGGERATE;
  const size = (meta.nearKm * 1000) / UNIT; // the near map's width in scene units
  // Map pixel → scene position, the summit at the middle of the maps.
  const nearXZ = (x: number, y: number) => [(x - (NEAR - 1) / 2) * (nearM / UNIT), (y - (NEAR - 1) / 2) * (nearM / UNIT)];

  const farHalf = (FAR * farM) / UNIT / 2;
  const scene = new THREE.Scene();
  const camFar = farHalf * 3;
  const sky = skyDome(camFar * 0.9);
  sky.renderOrder = -1;
  scene.add(sky);
  // Thick enough at the far edge of the land that the edge never shows.
  scene.fog = new THREE.Fog(HAZE, size * 1.5, farHalf + size * 0.8);
  const disposables: { dispose(): void }[] = [sky.geometry, sky.material];

  // The land around (coarse), with a hole where the detailed map lies: on cliffs the
  // two differ by 100 m and more, so it would show through. Triangles that reach
  // past the hole's edge stay, dipping under the detailed map, so there's no gap.
  const farMesh = terrainMesh(farH, FAR, farM / UNIT, toY, farTex);
  const fp = farMesh.geometry.attributes.position, inner = size / 2 - nearM / UNIT;
  const inside = (k: number) => Math.abs(fp.getX(k)) < inner && Math.abs(fp.getZ(k)) < inner;
  const tri = farMesh.geometry.index!.array, kept: number[] = [];
  for (let t = 0; t < tri.length; t += 3) if (!(inside(tri[t]) && inside(tri[t + 1]) && inside(tri[t + 2]))) kept.push(tri[t], tri[t + 1], tri[t + 2]);
  farMesh.geometry.setIndex(kept);
  const shore = toY(0) + 0.05; // the dip must not go below the sea
  for (let k = 0; k < fp.count; k++) if (inside(k)) fp.setY(k, Math.max(Math.min(fp.getY(k), shore), fp.getY(k) - size * 0.004));
  farMesh.receiveShadow = true;
  // The mountain (detailed).
  const nearMesh = terrainMesh(nearH, NEAR, nearM / UNIT, toY, nearTex);
  nearMesh.castShadow = nearMesh.receiveShadow = true;
  // Its outermost samples hang down like a skirt, closing the gap to the coarse map.
  const np = nearMesh.geometry.attributes.position;
  for (let k = 0; k < np.count; k++) {
    const i = k % NEAR, j = Math.floor(k / NEAR);
    if (i === 0 || j === 0 || i === NEAR - 1 || j === NEAR - 1) np.setY(k, np.getY(k) - size * 0.05);
  }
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
  const ambient = new THREE.HemisphereLight(0xc4dbf2, 0x6a6150, 1.45);
  scene.add(sun, ambient);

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

  return { scene, sky, sun, ambient, nearMesh, farMesh, meta, toY, nearH, farH, nearM, farM, size, top, camFar, lift, route, gained, disposables };
}
