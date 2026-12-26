// The 3D stage behind the page: the app's Matterhorn, lit from night to sunrise.
// `apply` puts the camera, the light and the climber where the scroll says;
// a frame is only drawn after a change.

import * as THREE from "three";
import { along, buildTerrain, NEAR, UNIT } from "../../src/lib/mountain-scene";
import nearBin from "../../src/assets/terrain/matterhorn-near.bin?url";
import farBin from "../../src/assets/terrain/matterhorn-far.bin?url";
import nearWebp from "../../src/assets/terrain/matterhorn-near.webp?url";
import farWebp from "../../src/assets/terrain/matterhorn-far.webp?url";

export type View = {
  /** Climber: share of the climb (0–1), after any fall. */
  climb: number;
  /** Share of the climb lost in the fall, drawn in red above the climber. */
  lost: number;
  /** The second climber on the rope: 0 = not there, 1 = there. */
  rope: number;
  /** 0 = night, 1 = the sun is up. */
  day: number;
  /** Camera: angle around the target and above it (degrees), distance (shares of the map's width). */
  angle: number;
  rise: number;
  distance: number;
  /** What it looks at: 0 = the climber, 1 = the whole mountain. */
  whole: number;
  /** Where the target sits: shares of the screen right of and above the middle. */
  x: number;
  y: number;
};

type Light = { zenith: string; middle: string; horizon: string; glow: string; key: string; keyPower: number; fill: string; ground: string; fillPower: number; stars: number; mist: number };
/** The light at each `day`. The key light is the moon up to 0.5, the sun after. */
const LIGHT: [number, Light][] = [
  [0, { zenith: "#040914", middle: "#0a1730", horizon: "#1a3052", glow: "#1a3052", key: "#a9c4f5", keyPower: 1.5, fill: "#4d6fa8", ground: "#0b1322", fillPower: 0.55, stars: 1, mist: 0.3 }],
  [0.3, { zenith: "#07112a", middle: "#12264d", horizon: "#33507f", glow: "#58587f", key: "#a9c4f5", keyPower: 1.0, fill: "#5676b4", ground: "#10192c", fillPower: 0.75, stars: 0.7, mist: 0.45 }],
  [0.5, { zenith: "#122349", middle: "#2c4578", horizon: "#8a83a6", glow: "#e39a7c", key: "#ff8f6b", keyPower: 0, fill: "#7f93c9", ground: "#1c2338", fillPower: 1.05, stars: 0.25, mist: 0.6 }],
  [0.75, { zenith: "#23417a", middle: "#5b76ac", horizon: "#d9a7a5", glow: "#ffb37a", key: "#ffa377", keyPower: 3.6, fill: "#8fa5d8", ground: "#33354a", fillPower: 1.1, stars: 0, mist: 0.75 }],
  [1, { zenith: "#5d8fcb", middle: "#a9c9e8", horizon: "#efdcd8", glow: "#ffdcb4", key: "#ffc98c", keyPower: 4.2, fill: "#b4cbee", ground: "#5a5560", fillPower: 1.35, stars: 0, mist: 0.9 }],
];

const rad = THREE.MathUtils.degToRad;
const dir = (angle: number, rise: number) => new THREE.Vector3(Math.cos(rad(angle)) * Math.cos(rad(rise)), Math.sin(rad(rise)), Math.sin(rad(angle)) * Math.cos(rad(rise)));
const MOON = dir(68, 34); // 0° is east, 90° south
const SUN_ANGLE = 6;

const NOISE = /* glsl */ `
  float hash(vec3 p) { p = fract(p * 0.3183099 + .1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float noise(vec3 x) {
    vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x), mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
               mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x), mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
  }`;

export async function createStage(canvas: HTMLCanvasElement, light: boolean) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: !light, powerPreference: "high-performance" });
  const load = async (url: string) => new Int16Array(await (await fetch(url)).arrayBuffer());
  const texture = async (url: string) => {
    const t = await new THREE.TextureLoader().loadAsync(url);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = light ? 2 : 8;
    return t;
  };
  const [near, far, nearTex, farTex] = await Promise.all([load(nearBin), load(farBin), texture(nearWebp), texture(farWebp)]);
  const { scene, sky, sun, ambient, nearMesh, farMesh, toY, nearH, nearM, size, top, camFar, route, gained } = buildTerrain("matterhorn", near, far, nearTex, farTex);

  renderer.setPixelRatio(Math.min(light ? 1.5 : 2, devicePixelRatio));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = !light;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false; // only when the light has moved

  // ---------- sky and air ----------
  const air = {
    uZenith: { value: new THREE.Color() }, uMiddle: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() }, uGlow: { value: new THREE.Color() },
    uSun: { value: new THREE.Vector3() }, uStars: { value: 1 }, uDay: { value: 0 }, uMist: { value: 0 }, uMistTop: { value: toY(2150) },
    /** Sunlight reaches the summit first and comes down: the height it has reached. */
    uSunline: { value: -1e3 },
    uLamp: { value: new THREE.Vector3() }, uLampPower: { value: 1 }, uEye: { value: new THREE.Vector3() },
  };
  (sky.material as THREE.Material).dispose();
  (sky as THREE.Mesh).material = new THREE.ShaderMaterial({
    uniforms: air, side: THREE.BackSide, depthWrite: false,
    vertexShader: `varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `
      uniform vec3 uZenith, uMiddle, uHorizon, uGlow, uSun; uniform float uStars, uDay; varying vec3 vDir;
      ${NOISE}
      void main() {
        vec3 d = normalize(vDir);
        float toSun = max(dot(normalize(vec3(d.x, 0.0, d.z)), normalize(vec3(uSun.x, 0.0, uSun.z))), 0.0);
        vec3 low = mix(uHorizon, uGlow, pow(toSun, 3.0));
        vec3 c = mix(low, uMiddle, smoothstep(0.0, 0.22, d.y));
        c = mix(c, uZenith, smoothstep(0.16, 0.75, d.y));
        float s = max(dot(d, uSun), 0.0), up = smoothstep(0.55, 0.95, uDay);
        c += uGlow * (pow(s, 24.0) * 0.35 + pow(s, 300.0) * 0.8) * up;
        c += vec3(1.0, 0.93, 0.8) * smoothstep(0.99985, 0.99992, s) * 6.0 * up;
        vec3 cell = floor(d * 190.0);
        float star = hash(cell), core = 1.0 - smoothstep(0.0, 0.42, length(fract(d * 190.0) - 0.5));
        c += vec3(0.85, 0.92, 1.0) * step(0.9965, star) * core * (0.35 + 1.6 * fract(star * 7919.0)) * uStars * smoothstep(0.02, 0.3, d.y);
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });

  // The ground: the app's material plus rock grain close up, the headlamp, the
  // sunrise line, and air that takes the sky's colour and lies in the valleys.
  for (const mesh of [nearMesh, farMesh]) {
    const m = mesh.material as THREE.MeshStandardMaterial;
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, air);
      s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vW;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvW = (modelMatrix * vec4(transformed, 1.0)).xyz;");
      s.fragmentShader = s.fragmentShader
        .replace("#include <common>", `#include <common>
          varying vec3 vW; uniform vec3 uSun, uHorizon, uGlow, uLamp, uEye; uniform float uSunline, uMist, uMistTop, uLampPower;
          ${NOISE}
          float grain(vec3 p) { return noise(p * 0.9) * 0.55 + noise(p * 2.3) * 0.3 + noise(p * 5.5) * 0.15; }`)
        .replace("#include <map_fragment>", `#include <map_fragment>
          float away = distance(vW, uEye);
          float close = 1.0 - smoothstep(14.0, 75.0, away);
          float g = grain(vW * vec3(1.0, 1.6, 1.0));
          diffuseColor.rgb *= 1.0 + (g - 0.5) * 0.5 * close;`)
        .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
          vec3 px = dFdx(-vViewPosition), py = dFdy(-vViewPosition);
          float bx = dFdx(g), by = dFdy(g);
          vec3 r1 = cross(py, normal), r2 = cross(normal, px); float det = dot(px, r1);
          normal = normalize(abs(det) * normal - sign(det) * (bx * r1 + by * r2) * 0.3 * close);`)
        .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
          reflectedLight.directDiffuse *= smoothstep(uSunline - 5.0, uSunline + 5.0, vW.y + (g - 0.5) * 3.0);
          vec3 toLamp = uLamp - vW; float ld = length(toLamp);
          vec3 lampN = inverseTransformDirection(normal, viewMatrix);
          reflectedLight.directDiffuse += diffuseColor.rgb * vec3(1.0, 0.72, 0.34) * uLampPower * (0.3 + max(dot(lampN, toLamp / ld), 0.0)) * 3.2 / (0.5 + ld * ld * 0.5);`)
        .replace("#include <fog_fragment>", `
          vec3 look = normalize(vW - uEye);
          float toSun = max(dot(normalize(look.xz), normalize(uSun.xz)), 0.0);
          vec3 airColour = mix(uHorizon, uGlow, pow(toSun, 3.0));
          float haze = 1.0 - exp(-pow(away / 330.0, 1.6));
          float low = smoothstep(uMistTop + 4.0, uMistTop - 9.0, vW.y + (noise(vW * 0.09) - 0.5) * 11.0);
          float mist = low * uMist * smoothstep(18.0, 90.0, away);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, airColour, clamp(max(haze, mist), 0.0, 1.0));`)
        // Air first, then tone mapping, so ground and sky meet in the same colour.
        .replace("#include <tonemapping_fragment>", "").replace("#include <colorspace_fragment>", "")
        .replace("#include <premultiplied_alpha_fragment>", "#include <tonemapping_fragment>\n#include <colorspace_fragment>");
    };
    if (light) mesh.castShadow = mesh.receiveShadow = false;
  }
  sun.shadow.mapSize.set(2048, 2048);

  // ---------- route, climbers ----------
  /** The route as a tube whose segment n runs from route point n to n+1, so a part of it is a draw range. */
  class Route extends THREE.Curve<THREE.Vector3> {
    getPoint(t: number, out = new THREE.Vector3()) {
      const k = Math.min(route.length - 1.0001, t * (route.length - 1)), n = Math.floor(k);
      return out.copy(route[n]).lerp(route[n + 1], k - n);
    }
    getPointAt(t: number, out?: THREE.Vector3) { return this.getPoint(t, out); }
    getTangentAt(t: number, out?: THREE.Vector3) { return this.getTangent(t, out); }
  }
  const SIDES = 5, line = new Route();
  const tube = (radius: number, colour: string, opacity = 1) => {
    const mesh = new THREE.Mesh(new THREE.TubeGeometry(line, route.length - 1, size * radius, SIDES), new THREE.MeshBasicMaterial({ color: colour, toneMapped: false, transparent: opacity < 1, opacity }));
    scene.add(mesh);
    return mesh;
  };
  const ahead = tube(0.0005, "#ffffff", 0.35);
  const walked = tube(0.0011, "#ffc20e");
  const slid = tube(0.0012, "#ff4a3d");
  const part = (mesh: THREE.Mesh, from: number, to: number) => mesh.geometry.setDrawRange(from * SIDES * 6, Math.max(0, to - from) * SIDES * 6);

  const halo = document.createElement("canvas");
  halo.width = halo.height = 128;
  const g = halo.getContext("2d")!, r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [at, c] of [[0, "rgba(255,255,255,1)"], [0.08, "rgba(255,240,200,1)"], [0.16, "rgba(255,205,90,.55)"], [0.4, "rgba(255,190,60,.12)"], [1, "rgba(255,190,60,0)"]] as const) r.addColorStop(at, c);
  g.fillStyle = r;
  g.fillRect(0, 0, 128, 128);
  const haloMap = new THREE.CanvasTexture(halo);
  const lamp = () => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: haloMap, blending: THREE.AdditiveBlending, depthWrite: false, depthTest: false, toneMapped: false, transparent: true, sizeAttenuation: false }));
    const body = new THREE.Mesh(new THREE.SphereGeometry(size * 0.0028, 14, 14), new THREE.MeshBasicMaterial({ color: "#ffc20e", toneMapped: false }));
    s.scale.setScalar(0.16);
    scene.add(s, body);
    return { s, body, put: (p: THREE.Vector3) => (s.position.copy(p), body.position.copy(p)) };
  };
  const first = lamp(), second = lamp();
  const ropeLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints(Array.from({ length: 24 }, () => new THREE.Vector3())), new THREE.LineBasicMaterial({ color: "#ff5a45", toneMapped: false, transparent: true }));
  ropeLine.frustumCulled = false;
  scene.add(ropeLine);

  // ---------- camera ----------
  const camera = new THREE.PerspectiveCamera(36, 1, 0.3, camFar);
  const ground = (x: number, z: number) => {
    const c = nearM / UNIT, i = x / c + (NEAR - 1) / 2, j = z / c + (NEAR - 1) / 2;
    return i < 1 || j < 1 || i > NEAR - 2 || j > NEAR - 2 ? 0 : toY(nearH(i, j));
  };
  const middle = new THREE.Vector3(0, top * 0.62, 0), target = new THREE.Vector3(), seen = new THREE.Vector3(9, 9, 9);
  const a = new THREE.Color(), b = new THREE.Color();
  const lampAt = (f: number) => {
    const [p, n] = along(route, gained, f);
    p.y += size * 0.0035;
    return [p, n] as const;
  };

  let dirty = true, w = 1, h = 1;
  const pointer = { x: 0, y: 0 };
  let view: View | null = null;

  const lightAt = (day: number) => {
    let k = 1;
    while (k < LIGHT.length - 1 && LIGHT[k][0] < day) k++;
    const [d0, l0] = LIGHT[k - 1], [d1, l1] = LIGHT[k], t = THREE.MathUtils.clamp((day - d0) / (d1 - d0), 0, 1);
    const colour = (key: "zenith" | "middle" | "horizon" | "glow" | "key" | "fill" | "ground", out: THREE.Color) => out.copy(a.set(l0[key]).lerp(b.set(l1[key]), t));
    const number = (key: "keyPower" | "fillPower" | "stars" | "mist") => l0[key] + (l1[key] - l0[key]) * t;
    colour("zenith", air.uZenith.value); colour("middle", air.uMiddle.value); colour("horizon", air.uHorizon.value); colour("glow", air.uGlow.value);
    colour("key", sun.color); colour("fill", ambient.color); colour("ground", ambient.groundColor);
    sun.intensity = number("keyPower"); ambient.intensity = number("fillPower");
    air.uStars.value = number("stars"); air.uMist.value = number("mist"); air.uDay.value = day;
    const up = THREE.MathUtils.clamp((day - 0.5) / 0.5, 0, 1);
    air.uSun.value.copy(dir(SUN_ANGLE, -3 + up * 9.5));
    const from = day < 0.5 ? MOON : dir(SUN_ANGLE, 5 + up * 9);
    air.uSunline.value = day < 0.5 ? -1e3 : top + 6 - Math.pow(up, 0.8) * (top + 30);
    air.uLampPower.value = 1 - 0.85 * THREE.MathUtils.smoothstep(day, 0.45, 0.95);
    if (from.distanceTo(seen) > 0.004) {
      seen.copy(from);
      sun.position.copy(from).multiplyScalar(size * 1.4);
      sun.position.y += top * 0.4;
      renderer.shadowMap.needsUpdate = true;
    }
  };

  const draw = () => {
    if (!dirty || !view) return;
    dirty = false;
    const v = view;
    lightAt(v.day);
    const [p, n] = lampAt(v.climb), [, lostTo] = lampAt(v.climb + v.lost);
    first.put(p);
    air.uLamp.value.copy(p).y += size * 0.004;
    part(walked, 0, n - 1); part(slid, n - 1, v.lost > 1e-4 ? lostTo : n - 1); part(ahead, n - 1, route.length - 1);
    const [q] = lampAt(v.climb - 0.035);
    second.put(q);
    second.s.visible = second.body.visible = ropeLine.visible = v.rope > 0.01;
    const glow = 0.35 + 0.65 * air.uLampPower.value;
    first.s.material.opacity = glow;
    second.s.material.opacity = v.rope * glow;
    ropeLine.material.opacity = v.rope;
    if (v.rope > 0.01) {
      const pos = ropeLine.geometry.attributes.position;
      for (let k = 0; k < 24; k++) {
        const [o] = lampAt(v.climb - 0.035 * (k / 23));
        pos.setXYZ(k, o.x, o.y + size * 0.0012, o.z);
      }
      pos.needsUpdate = true;
    }

    const narrow = w / h < 0.85;
    target.copy(p).lerp(middle, v.whole);
    const angle = rad(v.angle + pointer.x * 2.2), rise = rad(v.rise + pointer.y * 1.2), d = v.distance * size * (narrow ? 1.35 : 1);
    camera.position.set(target.x + Math.cos(angle) * Math.cos(rise) * d, target.y + Math.sin(rise) * d, target.z + Math.sin(angle) * Math.cos(rise) * d);
    // Never in the ground.
    camera.position.y = Math.max(camera.position.y, ground(camera.position.x, camera.position.z) + size * 0.018);
    camera.lookAt(target);
    camera.setViewOffset(w, h, -(narrow ? 0 : v.x) * w, (narrow ? 0.24 : v.y) * h, w, h);
    air.uEye.value.copy(camera.position);
    sky.position.copy(camera.position);
    renderer.render(scene, camera);
  };

  const resize = () => {
    w = canvas.clientWidth; h = canvas.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    dirty = true;
  };
  scene.fog = null; // the ground's own air (above) replaces it
  resize();

  const walk = [0];
  for (let k = 1; k < route.length; k++) walk.push(walk[k - 1] + route[k].distanceTo(route[k - 1]));

  return {
    draw,
    resize,
    apply(next: View) { view = next; dirty = true; },
    point(x: number, y: number) { pointer.x = x; pointer.y = y; dirty = true; },
    /** The route's height profile: [distance, height, share of the climb], each 0–1. */
    profile: route.map((p, k) => [walk[k] / walk[walk.length - 1], (p.y - route[0].y) / (route[route.length - 1].y - route[0].y), gained[k] / gained[gained.length - 1]] as const),
  };
}
