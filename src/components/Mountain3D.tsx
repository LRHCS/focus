// Live 3D view of the mountain being climbed (three.js).
//
// The ground, sky and light are in lib/mountain-scene.ts.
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
import { along, buildTerrain, EXAGGERATE, FAR, NEAR, UNIT } from "../lib/mountain-scene";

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

/** Mini window: how far down the picture the climber sits. Its lower half is the timer. */
const FOLLOW_AT = 0.32;

/** Build the scene for one mountain; returns how to move the climber, render and clean up. */
function buildScene(mountain: Mountain, near: Int16Array, far: Int16Array, nearTex: THREE.Texture, farTex: THREE.Texture, accent: string) {
  const { scene, sky, meta, toY, nearH, farH, nearM, farM, size, top, camFar, lift, route, gained, disposables } =
    buildTerrain(mountain.id, near, far, nearTex, farTex);

  // The route, the part already climbed, the climber, and a flag on the summit.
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
