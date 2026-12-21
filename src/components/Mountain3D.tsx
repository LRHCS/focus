// Live 3D view of the mountain being climbed (three.js).
//
// - Size: drawn to scale from the real height (Everest towers, Table Mountain
//   is small); the camera is the same for every mountain.
// - Look: each mountain has its own shape and colours (LOOKS below): a steep
//   pyramid, a volcano, a table, a dome or a massif with its neighbour peaks.
//   Noise adds ridges and gullies; colour follows height and steepness
//   (meadow → scree → rock, cliffs dark, snow where it can stay).
// - Route: the cheapest way up the terrain (Dijkstra on a grid, steep steps
//   cost a lot), so it follows valleys and ridges instead of going straight up.
//   The climber sits at `fraction` of its length.

import { useEffect, useRef } from "react";
import * as THREE from "three";
import type { Mountain } from "../lib/mountains";

const HALF = 1000; // the terrain reaches this far from the summit, past the fog
const SEGMENTS = 420;
const WARP = 1.8; // > 1 packs the grid's points near the mountain, where detail matters
const EVEREST = 8849;
const MAX_PEAK = 100; // Everest's height in scene units

type Palette = { low: number; mid: number; rock: number; cliff: number; snow: number };
const PALETTES: Record<string, Palette> = {
  alpine: { low: 0x56733f, mid: 0x8a877d, rock: 0x6e6a65, cliff: 0x47443f, snow: 0xf3f6f9 },
  limestone: { low: 0x4c6a3a, mid: 0xa9a597, rock: 0x9b978d, cliff: 0x6f6b64, snow: 0xf3f6f9 },
  volcanic: { low: 0x4f6a3b, mid: 0x5a463d, rock: 0x4b3a33, cliff: 0x352a25, snow: 0xf3f6f9 },
  savanna: { low: 0x7b7a45, mid: 0x6d5a45, rock: 0x5b4b40, cliff: 0x3e332c, snow: 0xf3f6f9 },
  sandstone: { low: 0x66764a, mid: 0x7d805c, rock: 0x878068, cliff: 0x6c6459, snow: 0xf3f6f9 },
  arid: { low: 0x9a7f5c, mid: 0x8f6d4f, rock: 0x7d5c45, cliff: 0x5e4433, snow: 0xeef1f4 },
  arctic: { low: 0x6d7468, mid: 0x8c918f, rock: 0x5f6366, cliff: 0x43474a, snow: 0xf5f8fb },
  himalaya: { low: 0x7a7362, mid: 0x6f6a63, rock: 0x5c5752, cliff: 0x3d3a37, snow: 0xf5f8fb },
};

type Look = {
  shape: "pyramid" | "cone" | "table" | "dome" | "massif";
  palette: keyof typeof PALETTES;
  /** Snow line as a share of the summit height (above 1: none). */
  snow: number;
  /** Neighbour summits: [x, z, height], in units of the base radius / summit height. */
  peaks?: [number, number, number][];
  /** How steep the sides are (pyramids). */
  steep?: number;
  /** Crater radius (volcanoes). */
  crater?: number;
  /** A flat top, like Kilimanjaro's Kibo. */
  flat?: boolean;
  /** Height of the surrounding ranges, as a share of the summit. */
  range: number;
};

const LOOKS: Record<string, Look> = {
  table: { shape: "table", palette: "sandstone", snow: 2, range: 0.2, peaks: [[-1.15, 0.45, 0.62], [0.95, 0.5, 0.92]] }, // Lion's Head, Devil's Peak
  olympus: { shape: "massif", palette: "limestone", snow: 0.86, range: 0.35, peaks: [[-0.45, 0.3, 0.93], [0.4, 0.35, 0.9], [0.2, -0.5, 0.75]] },
  fuji: { shape: "cone", palette: "volcanic", snow: 0.8, range: 0.12, crater: 0.06 },
  matterhorn: { shape: "pyramid", palette: "alpine", snow: 0.45, range: 0.45, steep: 1.9 },
  montblanc: { shape: "dome", palette: "alpine", snow: 0.3, range: 0.5, peaks: [[0.5, 0.3, 0.82], [-0.45, 0.45, 0.78], [0.1, -0.6, 0.7]] },
  kilimanjaro: { shape: "cone", palette: "savanna", snow: 0.92, range: 0.08, crater: 0.16, flat: true, peaks: [[0.8, 0.3, 0.8]] }, // Mawenzi
  aconcagua: { shape: "massif", palette: "arid", snow: 0.6, range: 0.45, peaks: [[0.5, -0.2, 0.86], [-0.45, 0.35, 0.72]] },
  denali: { shape: "dome", palette: "arctic", snow: 0.1, range: 0.4, peaks: [[0.5, 0.3, 0.86], [-0.35, -0.5, 0.7]] },
  k2: { shape: "pyramid", palette: "himalaya", snow: 0.2, range: 0.55, steep: 2.1, peaks: [[-0.9, 0.6, 0.85]] }, // Broad Peak behind
  everest: { shape: "massif", palette: "himalaya", snow: 0.18, range: 0.55, peaks: [[0.45, -0.25, 0.97], [0.1, 0.5, 0.88]] }, // Lhotse, Nuptse
};

// --- noise -------------------------------------------------------------------
const fract = (x: number) => x - Math.floor(x);
const hash = (i: number, j: number) => fract(Math.sin(i * 127.1 + j * 311.7) * 43758.5453);
const smooth = (t: number) => t * t * (3 - 2 * t);
function valueNoise(x: number, y: number) {
  const i = Math.floor(x), j = Math.floor(y), u = smooth(x - i), v = smooth(y - j);
  const a = hash(i, j), b = hash(i + 1, j), c = hash(i, j + 1), d = hash(i + 1, j + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
/** Several octaves of noise: soft hills. */
function fbm(x: number, y: number, octaves = 6) {
  let f = 0, amp = 0.5;
  for (let o = 0; o < octaves; o++, x *= 2.03, y *= 2.03, amp *= 0.5) f += amp * valueNoise(x, y);
  return f;
}
/** Sharp crests: ridges and gullies. */
function ridged(x: number, y: number) {
  let f = 0, amp = 0.5;
  for (let o = 0; o < 6; o++, x *= 2.1, y *= 2.1, amp *= 0.5) f += amp * (1 - Math.abs(valueNoise(x, y) * 2 - 1)) ** 2;
  return f;
}
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const smoothstep = (a: number, b: number, x: number) => smooth(clamp01((x - a) / (b - a)));

/** Summit height in scene units: to scale, but small mountains stay visible. */
const peakHeight = (m: Mountain) => MAX_PEAK * (m.height / EVEREST) ** 0.8;

/** The terrain of one mountain: height at (x, z). */
function terrain(m: Mountain) {
  const look = LOOKS[m.id] ?? LOOKS.matterhorn;
  const P = peakHeight(m);
  const R = 60 + P * 0.75; // base radius: bigger mountains are also wider
  const seed = ([...m.id].reduce((s, c) => s + c.charCodeAt(0), 0) % 97) * 1.37;
  const cone = (d: number, k = 1.4) => Math.pow(clamp01(1 - d), k);

  return (x: number, z: number): number => {
    const u = x / R, v = z / R, d = Math.hypot(u, v);
    let h: number;
    switch (look.shape) {
      case "pyramid": {
        // Diamond base: four faces and four sharp ridges.
        const ru = u * 0.92 - v * 0.38, rv = u * 0.38 + v * 0.92;
        const dd = 0.4 * Math.hypot(ru, rv) + 0.6 * (Math.abs(ru) + Math.abs(rv)) * 0.74;
        h = cone(dd, look.steep);
        break;
      }
      case "cone": {
        h = look.flat ? Math.min(1, 1.6 * cone(d, 1.0)) : cone(d, 1.55);
        if (look.crater && d < look.crater) h -= 0.06 * (1 - d / look.crater);
        break;
      }
      case "table": {
        // A long flat top with cliffs on every side.
        const dt = Math.hypot(u * 0.6, v * 1.7);
        h = Math.max(smoothstep(0.78, 0.66, dt) * (0.97 + 0.03 * fbm(u * 4, v * 4)), 0.4 * cone(d * 0.85, 2));
        break;
      }
      case "dome":
        h = Math.pow(clamp01(1 - d * d), 1.6);
        break;
      default:
        h = cone(d, 1.5);
    }
    for (const [px, pz, ph] of look.peaks ?? []) h = Math.max(h, ph * cone(Math.hypot(u - px, v - pz) / 0.5, 1.6));
    // Ridges and gullies, strongest on the mountain itself.
    const rock = look.shape === "table" ? 0.05 : 0.26;
    h += rock * (ridged(u * 2.4 + seed, v * 2.4 - seed) - 0.33) * clamp01(h * 1.6);
    h += rock * 0.35 * (ridged(u * 7 - seed, v * 7 + seed) - 0.33) * clamp01(h * 2); // finer gullies
    // Surrounding ranges, rising away from the mountain.
    h = Math.max(h, look.range * ridged(u * 1.1 - seed, v * 1.1 + seed) * smoothstep(0.9, 1.9, d));
    return Math.max(0, h * P + fbm(x * 0.03 + seed, z * 0.03, 4) * 3);
  };
}

/**
 * The route: cheapest path from the foot of the mountain to the summit on a
 * grid, where a step costs its length × (1 + 30 × gradient²), so steep faces
 * are avoided and the path follows ridges and valleys.
 */
function findRoute(height: (x: number, z: number) => number, m: Mountain): THREE.Vector3[] {
  const P = peakHeight(m), R = 60 + P * 0.75;
  const N = 140, span = R * 2.8, step = span / N;
  const at = (i: number) => -span / 2 + i * step;
  const hgt = new Float32Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) hgt[j * N + i] = height(at(i), at(j));

  // Goal: the highest grid point near the middle. Start: the lowest of a few points
  // on a circle around the foot, on the camera's side.
  let goal = 0;
  for (let k = 0; k < N * N; k++) if (hgt[k] > hgt[goal]) goal = k;
  let start = -1;
  for (let a = 0.2; a < 1.6; a += 0.1) {
    const i = Math.round((Math.cos(a) * R * 1.15 + span / 2) / step), j = Math.round((Math.sin(a) * R * 1.15 + span / 2) / step);
    const k = j * N + i;
    if (start < 0 || hgt[k] < hgt[start]) start = k;
  }

  // Dijkstra with a binary heap.
  const dist = new Float32Array(N * N).fill(Infinity), prev = new Int32Array(N * N).fill(-1);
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
  dist[start] = 0;
  push(0, start);
  while (heap.length) {
    const [c, k] = pop();
    if (k === goal) break;
    if (c > dist[k]) continue;
    const i = k % N, j = (k - i) / N;
    for (let dj = -1; dj <= 1; dj++)
      for (let di = -1; di <= 1; di++) {
        const ni = i + di, nj = j + dj;
        if ((!di && !dj) || ni < 0 || nj < 0 || ni >= N || nj >= N) continue;
        const nk = nj * N + ni, len = step * Math.hypot(di, dj), grade = Math.abs(hgt[nk] - hgt[k]) / len;
        const nc = c + len * (1 + 30 * grade * grade);
        if (nc < dist[nk]) {
          dist[nk] = nc;
          prev[nk] = k;
          push(nc, nk);
        }
      }
  }
  let pts: THREE.Vector2[] = [];
  for (let k = goal; k >= 0; k = prev[k]) pts.push(new THREE.Vector2(at(k % N), at(Math.floor(k / N))));
  pts.reverse();
  // Round off the grid's corners (Chaikin), then put the points back on the ground.
  for (let pass = 0; pass < 3; pass++) {
    const out = [pts[0]];
    for (let n = 0; n < pts.length - 1; n++) out.push(pts[n].clone().lerp(pts[n + 1], 0.25), pts[n].clone().lerp(pts[n + 1], 0.75));
    out.push(pts[pts.length - 1]);
    pts = out;
  }
  return pts.map((p) => new THREE.Vector3(p.x, height(p.x, p.y) + 0.5, p.y));
}

/**
 * Point at `f` (0–1) of the climb, and the index up to which it's walked.
 * `gained` is the highest altitude reached so far at each point, so `f` means
 * altitude gained, like the metres shown on the page.
 */
function along(route: THREE.Vector3[], gained: number[], f: number): [THREE.Vector3, number] {
  const lengths = gained;
  const target = clamp01(f) * lengths[lengths.length - 1];
  let n = 1;
  while (n < lengths.length - 1 && lengths[n] < target) n++;
  const t = (target - lengths[n - 1]) / Math.max(1e-6, lengths[n] - lengths[n - 1]);
  return [route[n - 1].clone().lerp(route[n], clamp01(t)), n];
}

/** A soft sky: deep blue up high, pale at the horizon. */
function skyTexture() {
  const c = document.createElement("canvas");
  c.width = 2;
  c.height = 256;
  const g = c.getContext("2d")!;
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, "#5f8fc4");
  grad.addColorStop(0.6, "#a9c6e2");
  grad.addColorStop(1, "#dbe7f1");
  g.fillStyle = grad;
  g.fillRect(0, 0, 2, 256);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * `follow`: the camera stays close to the climber and slowly circles it (the
 * mini timer window); otherwise it circles the whole mountain.
 */
export default function Mountain3D({ mountain, fraction, follow = false }: { mountain: Mountain; fraction: number; follow?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  // Set by the scene below, so a new fraction only moves the climber.
  const setFraction = useRef<(f: number) => void>(() => {});

  useEffect(() => {
    const el = box.current!;
    const look = LOOKS[mountain.id] ?? LOOKS.matterhorn;
    const palette = PALETTES[look.palette];
    const P = peakHeight(mountain);
    const height = terrain(mountain);

    const scene = new THREE.Scene();
    const sky = skyTexture();
    scene.background = sky;
    scene.fog = new THREE.Fog(0xdbe7f1, 260, 900);
    const camera = new THREE.PerspectiveCamera(40, 1, 1, 2000);
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    el.appendChild(renderer.domElement);

    // Terrain, coloured by height and steepness.
    const geo = new THREE.PlaneGeometry(2, 2, SEGMENTS, SEGMENTS);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    const warp = (s: number) => Math.sign(s) * Math.abs(s) ** WARP * HALF;
    for (let i = 0; i < pos.count; i++) {
      const x = warp(pos.getX(i)), z = warp(pos.getZ(i));
      pos.setXYZ(i, x, height(x, z), z);
    }
    geo.computeVertexNormals();
    const normals = geo.attributes.normal;
    const [low, mid, rock, cliff, snow] = [palette.low, palette.mid, palette.rock, palette.cliff, palette.snow].map((h) => new THREE.Color(h));
    const ice = new THREE.Color(0xc9d9e8);
    const colors = new Float32Array(pos.count * 3);
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i), t = pos.getY(i) / P, up = normals.getY(i);
      const n = fbm(x * 0.06, z * 0.06, 4) - 0.5;
      c.copy(low).lerp(mid, smoothstep(0.12, 0.38, t + n * 0.15)).lerp(rock, smoothstep(0.35, 0.6, t + n * 0.15));
      c.lerp(cliff, smoothstep(0.85, 0.6, up) * 0.75); // steep: bare dark rock
      // Snow stays on flatter ground above the snow line, a little lower in gullies.
      const s = smoothstep(look.snow - 0.04, look.snow + 0.04, t + n * 0.12) * smoothstep(0.6, 0.82, up);
      // Flat snow lower down is glacier: a little blue-grey.
      c.lerp(snow, s).lerp(ice, s * smoothstep(0.9, 0.99, up) * smoothstep(look.snow + 0.35, look.snow, t) * 0.5);
      c.toArray(colors, i * 3);
    }
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    const terrainMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
    const ground = new THREE.Mesh(geo, terrainMat);
    ground.castShadow = ground.receiveShadow = true;
    scene.add(ground);

    // Low morning sun from the side, for long shadows; blue sky light from above.
    const sun = new THREE.DirectionalLight(0xfff0d8, 2.2);
    sun.position.set(220, 170, 90);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -260, right: 260, top: 260, bottom: -260, near: 10, far: 700 });
    sun.shadow.camera.updateProjectionMatrix();
    sun.shadow.bias = -0.0005;
    scene.add(sun, new THREE.HemisphereLight(0xbcd5ef, 0x4a4438, 0.7));

    // Route, the part already climbed, the climber, and a flag on the summit.
    const route = findRoute(height, mountain);
    // Altitude gained along the route (never going down), plus a little for
    // distance so flat stretches still move the climber.
    const gained = [0];
    let top = route[0].y;
    for (let n = 1; n < route.length; n++) {
      const up = Math.max(0, route[n].y - top);
      top = Math.max(top, route[n].y);
      gained.push(gained[n - 1] + up + 0.02 * route[n].distanceTo(route[n - 1]));
    }
    const routeGeo = new THREE.BufferGeometry().setFromPoints(route);
    const routeMat = new THREE.LineDashedMaterial({ color: 0xffffff, dashSize: 2, gapSize: 1.5, transparent: true, opacity: 0.7 });
    const routeLine = new THREE.Line(routeGeo, routeMat);
    routeLine.computeLineDistances();
    const doneMat = new THREE.MeshBasicMaterial({ color: 0xef9f27 });
    let done: THREE.Mesh | null = null;
    const climberGeo = new THREE.SphereGeometry(1.3, 16, 16);
    const climberMat = new THREE.MeshBasicMaterial({ color: 0xff6a2b });
    const climber = new THREE.Mesh(climberGeo, climberMat);
    const flagGeo = new THREE.ConeGeometry(0.7, 4, 6);
    const flagMat = new THREE.MeshStandardMaterial({ color: 0xe24b4a });
    const flag = new THREE.Mesh(flagGeo, flagMat);
    flag.position.copy(route[route.length - 1]).add(new THREE.Vector3(0, 2, 0));
    scene.add(routeLine, climber, flag);

    setFraction.current = (f) => {
      const [point, n] = along(route, gained, f);
      climber.position.copy(point).add(new THREE.Vector3(0, 0.8, 0));
      if (done) {
        scene.remove(done);
        done.geometry.dispose();
        done = null;
      }
      const walked = [...route.slice(0, n), point];
      if (walked.length >= 2) {
        done = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(walked), walked.length * 2, 0.3, 6), doneMat);
        scene.add(done);
      }
    };
    setFraction.current(fraction);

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

    // Slowly circle the mountain, ~30 frames a second (easier on the battery).
    // Same camera for every mountain, so their sizes compare.
    let frame = 0, angle = 0.75, last = 0;
    const loop = (t: number) => {
      frame = requestAnimationFrame(loop);
      if (t - last < 33) return;
      last = t;
      angle += follow ? 0.002 : 0.0012;
      if (follow) {
        const c = climber.position;
        camera.position.set(c.x + Math.cos(angle) * 85, c.y + 38, c.z + Math.sin(angle) * 85);
        camera.lookAt(c.x, c.y + 4, c.z);
      } else {
        camera.position.set(Math.cos(angle) * 300, 120, Math.sin(angle) * 300);
        camera.lookAt(0, 38, 0);
      }
      renderer.render(scene, camera);
    };
    frame = requestAnimationFrame(loop);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      done?.geometry.dispose();
      for (const x of [geo, terrainMat, routeGeo, routeMat, doneMat, climberGeo, climberMat, flagGeo, flagMat, sky]) x.dispose();
      renderer.dispose();
      el.removeChild(renderer.domElement);
    };
    // A new scene only for a new mountain; progress goes through setFraction.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mountain.id]);

  useEffect(() => setFraction.current(fraction), [fraction]);

  return <div ref={box} className="h-full w-full" />;
}
