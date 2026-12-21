// Live 3D view of the mountain being climbed (three.js). The terrain is made
// from noise in the mountain's rough shape (pyramid, volcano cone, table, or a
// massif), coloured by height and steepness: grass, rock, snow. A trail winds
// up to the summit; the climber sits at `fraction` of it.

import { useEffect, useRef } from "react";
import * as THREE from "three";
import type { Mountain } from "../lib/mountains";

const SIZE = 260; // terrain square, scene units
const PEAK = 80; // summit height, scene units (same for every mountain, so all fill the view)
const TRAIL_POINTS = 400;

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
function fbm(x: number, y: number) {
  let f = 0, amp = 0.5;
  for (let o = 0; o < 6; o++, x *= 2.03, y *= 2.03, amp *= 0.5) f += amp * valueNoise(x, y);
  return f;
}
/** Sharp crests: rocky ridges. */
function ridged(x: number, y: number) {
  let f = 0, amp = 0.5;
  for (let o = 0; o < 5; o++, x *= 2.1, y *= 2.1, amp *= 0.5) f += amp * (1 - Math.abs(valueNoise(x, y) * 2 - 1));
  return f;
}
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

/** Terrain height at (x, z) for a shape; `seed` varies the details per mountain. */
export function heightAt(shape: Mountain["shape"], seed: number, x: number, z: number): number {
  const d = Math.hypot(x, z);
  const nx = x + seed, nz = z - seed;
  const detail = fbm(nx * 0.02, nz * 0.02) * 10 + fbm(nx * 0.12, nz * 0.12) * 2.5;
  let h: number;
  switch (shape) {
    case "pyramid": {
      // A diamond-ish base (sharp faces and ridges), with a steep top.
      const rx = x * 0.92 - z * 0.38, rz = x * 0.38 + z * 0.92;
      const dd = 0.45 * Math.hypot(rx, rz) + 0.55 * (Math.abs(rx) + Math.abs(rz)) * 0.72;
      h = PEAK * 1.15 * Math.pow(clamp01(1 - dd / 95), 1.55);
      h += (ridged(nx * 0.045, nz * 0.045) - 0.45) * 16 * Math.min(1, h / 25 + 0.25);
      break;
    }
    case "cone": {
      // A volcano: even slopes, a flat rim and a crater.
      h = PEAK * 1.05 * Math.pow(clamp01(1 - d / 110), 1.2);
      const rim = PEAK * 0.95;
      if (h > rim) h = rim - (h - rim) * 1.6;
      h += (ridged(nx * 0.06, nz * 0.06) - 0.45) * 6 * clamp01(h / PEAK + 0.2);
      break;
    }
    case "table": {
      // A long flat top with cliffs, foothills in front.
      const dt = Math.hypot(x * 0.45, z * 1.3);
      const plateau = PEAK * 0.75 * clamp01((62 - dt) / 10);
      const foot = PEAK * 0.35 * clamp01(1 - d / 120);
      h = Math.max(plateau, foot) + (plateau > foot ? fbm(nx * 0.05, nz * 0.05) * 3 : 0);
      h += (ridged(nx * 0.05, nz * 0.05) - 0.45) * 5;
      break;
    }
    default: {
      // A massif: a main summit plus shoulders, lots of ridges.
      const bump = (cx: number, cz: number, r: number, k: number) => k * Math.pow(clamp01(1 - Math.hypot(x - cx, z - cz) / r), 1.4);
      h = PEAK * Math.max(bump(0, 0, 100, 1.05), bump(-40, 25, 70, 0.72), bump(35, 35, 65, 0.62), bump(30, -40, 60, 0.55));
      h += (ridged(nx * 0.04, nz * 0.04) - 0.45) * 20 * clamp01(h / PEAK + 0.15);
    }
  }
  return Math.max(0, h + detail);
}

/** The trail: a spiral from the foot of the mountain up to its highest point. */
function trail(shape: Mountain["shape"], seed: number): THREE.Vector3[] {
  // Find the summit (highest point near the middle).
  let top = new THREE.Vector3(0, -1, 0);
  for (let x = -30; x <= 30; x += 2)
    for (let z = -30; z <= 30; z += 2) {
      const y = heightAt(shape, seed, x, z);
      if (y > top.y) top = new THREE.Vector3(x, y, z);
    }
  const pts: THREE.Vector3[] = [];
  for (let k = 0; k <= TRAIL_POINTS; k++) {
    const t = k / TRAIL_POINTS, a = t * Math.PI * 3.2 + 0.6, r = 95 * (1 - t);
    const x = top.x * t + Math.cos(a) * r, z = top.z * t + Math.sin(a) * r;
    pts.push(new THREE.Vector3(x, heightAt(shape, seed, x, z) + 0.9, z));
  }
  return pts;
}

export default function Mountain3D({ mountain, fraction }: { mountain: Mountain; fraction: number }) {
  const box = useRef<HTMLDivElement>(null);
  // Set by the scene below, so a new fraction only moves the climber.
  const setFraction = useRef<(f: number) => void>(() => {});

  useEffect(() => {
    const el = box.current!;
    const seed = [...mountain.id].reduce((s, c) => s + c.charCodeAt(0), 0) % 97;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xa9c8e6);
    scene.fog = new THREE.Fog(0xa9c8e6, 180, 460);
    const camera = new THREE.PerspectiveCamera(40, 1, 1, 1000);
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    el.appendChild(renderer.domElement);

    // Terrain.
    const N = 200;
    const geo = new THREE.PlaneGeometry(SIZE, SIZE, N, N);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) pos.setY(i, heightAt(mountain.shape, seed, pos.getX(i), pos.getZ(i)));
    geo.computeVertexNormals();
    const normals = geo.attributes.normal;
    const volcanic = mountain.shape === "cone";
    const grass = new THREE.Color(mountain.id === "table" ? 0x5d6b3e : 0x4f6b3c);
    const rock = new THREE.Color(volcanic ? 0x6a5246 : 0x6e6862);
    const cliff = new THREE.Color(volcanic ? 0x463630 : 0x4a4643);
    const snow = new THREE.Color(0xf4f6f8);
    const colors: number[] = [];
    const c = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i), up = normals.getY(i), n = fbm(pos.getX(i) * 0.08, pos.getZ(i) * 0.08);
      c.copy(grass).lerp(rock, clamp01((y - 12 + n * 8) / 18));
      if (up < 0.72) c.lerp(cliff, 0.55); // steep → bare rock
      if (y > PEAK * mountain.snow + (n - 0.5) * 14 && up > 0.55) c.copy(snow).lerp(rock, Math.max(0, 0.8 - up) * 0.8);
      colors.push(c.r, c.g, c.b);
    }
    geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    const terrainMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
    scene.add(new THREE.Mesh(geo, terrainMat));

    const sun = new THREE.DirectionalLight(0xfff1dc, 1.4);
    sun.position.set(120, 140, 60);
    scene.add(sun, new THREE.HemisphereLight(0xcfe3f7, 0x3d3a33, 0.6));

    // Trail: faint whole route, bright part already climbed, climber, flag.
    const pts = trail(mountain.shape, seed);
    const routeGeo = new THREE.BufferGeometry().setFromPoints(pts);
    const routeMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.45 });
    const doneGeo = new THREE.BufferGeometry().setFromPoints(pts);
    const doneMat = new THREE.LineBasicMaterial({ color: 0xef9f27 });
    const climberGeo = new THREE.SphereGeometry(1.8, 16, 16);
    const climberMat = new THREE.MeshStandardMaterial({ color: 0xd85a30, emissive: 0x5a1a08 });
    const climber = new THREE.Mesh(climberGeo, climberMat);
    const flagGeo = new THREE.ConeGeometry(0.6, 6, 6);
    const flagMat = new THREE.MeshStandardMaterial({ color: 0xe24b4a });
    const flag = new THREE.Mesh(flagGeo, flagMat);
    flag.position.copy(pts[pts.length - 1]).add(new THREE.Vector3(0, 3, 0));
    scene.add(new THREE.Line(routeGeo, routeMat), new THREE.Line(doneGeo, doneMat), climber, flag);

    setFraction.current = (f) => {
      const k = Math.round(clamp01(f) * TRAIL_POINTS);
      doneGeo.setDrawRange(0, k + 1);
      climber.position.copy(pts[k]).add(new THREE.Vector3(0, 1.2, 0));
    };
    setFraction.current(fraction);

    const resize = () => {
      const w = el.clientWidth, h = el.clientHeight;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    resize();

    // Slowly circle the mountain. requestAnimationFrame pauses while the window is hidden.
    let frame = 0, angle = 0.8;
    const loop = () => {
      angle += 0.0015;
      camera.position.set(Math.cos(angle) * 215, 115, Math.sin(angle) * 215);
      camera.lookAt(0, 34, 0);
      renderer.render(scene, camera);
      frame = requestAnimationFrame(loop);
    };
    loop();

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      for (const x of [geo, terrainMat, routeGeo, routeMat, doneGeo, doneMat, climberGeo, climberMat, flagGeo, flagMat]) x.dispose();
      renderer.dispose();
      el.removeChild(renderer.domElement);
    };
    // A new scene only for a new mountain; progress goes through setFraction.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mountain.id]);

  useEffect(() => setFraction.current(fraction), [fraction]);

  return <div ref={box} className="h-full w-full" />;
}
