// Live 3D view of the mountain being climbed (three.js).
//
// - Terrain: the real ground, from elevation data (scripts/terrain.mjs makes
//   the height maps from Mapterhorn's open data). A detailed map of the
//   mountain sits on a wider, coarser one of the ranges and valleys around it.
// - Colours: what is really there at each height in that region (BIOMES in lib/terrain-paint.ts, painted ahead of time by the script):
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
import { useAccent } from "../lib/theme";
import META from "../lib/terrain-meta.json";
import { clamp01, heightField, smoothstep } from "../lib/terrain-paint";

type Meta = { nearKm: number; farKm: number; min: number; max: number; summit: [number, number]; start: [number, number] };
const NEAR = 512; // near map size (pixels per side)
const FAR = 256;
/** One scene unit is 100 m across; heights are stretched a little so slopes read at a distance. */
const UNIT = 100;
const EXAGGERATE = 1.5;

/** The height maps and painted ground colours (scripts/terrain.mjs), loaded when a mountain is shown. */
const FILES = import.meta.glob("../assets/terrain/*.{bin,webp}", { query: "?url", import: "default" }) as Record<string, () => Promise<string>>;
async function loadMap(id: string, which: "near" | "far") {
  const url = await FILES[`../assets/terrain/${id}-${which}.bin`]();
  return new Int16Array(await (await fetch(url)).arrayBuffer());
}
async function loadColours(id: string, which: "near" | "far") {
  const tex = await new THREE.TextureLoader().loadAsync(await FILES[`../assets/terrain/${id}-${which}.webp`]());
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

/** Mini window: how far down the picture the climber sits. Its lower half is the timer. */
const FOLLOW_AT = 0.32;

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
function buildScene(mountain: Mountain, near: Int16Array, far: Int16Array, nearTex: THREE.Texture, farTex: THREE.Texture, accent: string) {
  const meta = (META as unknown as Record<string, Meta>)[mountain.id]; // written by scripts/terrain.mjs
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
  // The route still to climb, the part walked and the climber: all in the user's accent colour.
  const routeMat = new THREE.LineDashedMaterial({ color: accent, dashSize: size * 0.008, gapSize: size * 0.006, transparent: true, opacity: 0.8 });
  const routeLine = new THREE.Line(routeGeo, routeMat);
  routeLine.computeLineDistances();
  const doneMat = new THREE.MeshBasicMaterial({ color: accent });
  const climberGeo = new THREE.SphereGeometry(size * 0.006, 16, 16);
  const climberMat = new THREE.MeshBasicMaterial({ color: accent });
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

  const setAccent = (hex: string) => {
    for (const m of [routeMat, doneMat, climberMat]) m.color.set(hex);
  };

  /**
   * The route's altitude profile: [share of the distance (0–1), metres,
   * progress (0–1)]. Progress is the measure that places the climber (see
   * `along`), so the point where it reaches `fraction` is where they are.
   */
  const lengths = [0];
  for (let n = 1; n < route.length; n++) lengths.push(lengths[n - 1] + route[n].distanceTo(route[n - 1]));
  const total = gained[gained.length - 1], length = lengths[lengths.length - 1];
  const profile = route.map(
    (p, n) => [lengths[n] / length, ((p.y - lift) / EXAGGERATE) * UNIT + Math.max(0, meta.min), gained[n] / total] as [number, number, number],
  );

  /**
   * Which side of the mountain the climber is on (radians around the summit):
   * the camera looks from there. On the summit itself, the side they came up.
   */
  const side = () => {
    const c = climber.position, s0 = route[0];
    return Math.hypot(c.x, c.z) > size * 0.03 ? Math.atan2(c.z, c.x) : Math.atan2(s0.z, s0.x);
  };

  /** Camera for the whole mountain or, `follow`, close behind the climber. Angle in radians. */
  const place = (camera: THREE.PerspectiveCamera, angle: number, follow: boolean, tilt: number) => {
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
      // On a circle around the mountain; `tilt` moves the camera up or down it.
      const d = size * 1.05, up = top * 0.45 + d * 0.42;
      const r = Math.hypot(d, up), rise = Math.atan2(up, d) + tilt;
      const x = Math.cos(angle) * Math.cos(rise) * r, z = Math.sin(angle) * Math.cos(rise) * r;
      // Tilted low, a neighbouring peak could be in the way: stay above the ground.
      const ground = toY(farH(x / (farM / UNIT) + (FAR - 1) / 2, z / (farM / UNIT) + (FAR - 1) / 2));
      camera.position.set(x, Math.max(top * 0.35 + Math.sin(rise) * r, ground + size * 0.06), z);
      camera.lookAt(0, top * 0.35, 0);
    }
    sky.position.copy(camera.position);
  };

  const dispose = () => {
    done?.geometry.dispose();
    for (const x of disposables) x.dispose();
  };
  return { scene, setFraction, setAccent, side, profile, place, far: camFar, dispose };
}

/**
 * The camera looks at the mountain from the side the climber is on and
 * glides along when they move. Drag to turn the mountain (the view then stays
 * put); double-click to go back to the climber. `follow`: close behind the climber (the mini
 * timer window), without turning. `onProfile` gets the route's altitude profile once built.
 */
export default function Mountain3D(props: {
  mountain: Mountain;
  fraction: number;
  follow?: boolean;
  onProfile?: (profile: [number, number, number][]) => void;
}) {
  const { mountain, fraction, follow = false } = props;
  const accent = useAccent();
  const box = useRef<HTMLDivElement>(null);
  // Set once the scene is built, so a new fraction or colour only changes those.
  const setFraction = useRef<(f: number) => void>(() => {});
  const setAccent = useRef<(hex: string) => void>(() => {});
  const now = useRef({ fraction, accent, onProfile: props.onProfile });
  now.current = { fraction, accent, onProfile: props.onProfile };

  useEffect(() => {
    const el = box.current!;
    let stopped = false;
    let cleanup = () => {};

    const id = mountain.id;
    Promise.all([loadMap(id, "near"), loadMap(id, "far"), loadColours(id, "near"), loadColours(id, "far")]).then(([near, far, nearTex, farTex]) => {
      if (stopped) {
        nearTex.dispose();
        farTex.dispose();
        return;
      }
      const t0 = performance.now();
      const built = buildScene(mountain, near, far, nearTex, farTex, now.current.accent);
      now.current.onProfile?.(built.profile);
      if (import.meta.env.DEV) console.log(`${mountain.id}: scene built in ${Math.round(performance.now() - t0)} ms`);
      const camera = new THREE.PerspectiveCamera(40, 1, 0.5, built.far);
      const renderer = new THREE.WebGLRenderer({ antialias: true });
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      el.appendChild(renderer.domElement);

      // Draw only when something changed: easier on the battery.
      let dirty = true;
      // Climbing shows at once; after a fall the climber slides down.
      let shown = now.current.fraction, goal = shown;
      setFraction.current = (f) => {
        goal = f;
        if (f < shown) return; // the loop below slides
        shown = f;
        built.setFraction(f);
        dirty = true;
      };
      setAccent.current = (hex) => {
        built.setAccent(hex);
        dirty = true;
      };
      built.setFraction(shown);

      const resize = () => {
        const w = el.clientWidth, h = el.clientHeight;
        if (!w || !h) return;
        renderer.setSize(w, h);
        camera.aspect = w / h;
        // Slide the picture up, so the climber in its middle shows above the timer.
        if (follow) camera.setViewOffset(w, h, 0, (0.5 - FOLLOW_AT) * h, w, h);
        camera.updateProjectionMatrix();
        dirty = true;
      };
      const observer = new ResizeObserver(resize);
      observer.observe(el);
      resize();

      // Glide to the climber's side (at most ~30 frames a second).
      let frame = 0, angle = built.side(), tilt = 0, last = 0;
      let turned = false; // by hand: stop following the climber's side

      const drag = (e: PointerEvent) => {
        if (!el.hasPointerCapture(e.pointerId)) return;
        turned = true;
        angle += e.movementX * 0.006;
        tilt = Math.min(0.5, Math.max(-0.25, tilt + e.movementY * 0.003));
        dirty = true;
      };
      const grab = (e: PointerEvent) => e.button === 0 && el.setPointerCapture(e.pointerId);
      const back = () => (turned = false);
      if (!follow) {
        el.addEventListener("pointerdown", grab);
        el.addEventListener("pointermove", drag);
        el.addEventListener("dblclick", back);
      }

      const loop = (t: number) => {
        frame = requestAnimationFrame(loop);
        if (t - last < 33) return;
        last = t;
        if (goal < shown) {
          shown = shown - goal < 1e-4 ? goal : shown + (goal - shown) * 0.08;
          built.setFraction(shown);
          dirty = true;
        }
        const target = built.side();
        const turn = Math.atan2(Math.sin(target - angle), Math.cos(target - angle)); // shortest way round
        if (!turned && (Math.abs(turn) > 1e-4 || Math.abs(tilt) > 1e-4)) {
          angle += turn * 0.06;
          tilt *= 0.94;
          dirty = true;
        }
        if (!dirty) return;
        dirty = false;
        built.place(camera, angle, follow, tilt);
        renderer.render(built.scene, camera);
      };
      frame = requestAnimationFrame(loop);

      cleanup = () => {
        cancelAnimationFrame(frame);
        observer.disconnect();
        el.removeEventListener("pointerdown", grab);
        el.removeEventListener("pointermove", drag);
        el.removeEventListener("dblclick", back);
        built.dispose();
        renderer.dispose();
        el.removeChild(renderer.domElement);
      };
    });

    return () => {
      stopped = true;
      setFraction.current = () => {};
      setAccent.current = () => {};
      cleanup();
    };
    // A new scene only for a new mountain; progress goes through setFraction.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mountain.id]);

  useEffect(() => setFraction.current(fraction), [fraction]);
  useEffect(() => setAccent.current(accent), [accent]);

  return <div ref={box} className={`h-full w-full ${follow ? "" : "cursor-grab touch-none active:cursor-grabbing"}`} />;
}
