import "lenis/dist/lenis.css";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import Lenis from "lenis";
import { climbStats, hoursMinutes, mountainById, MOUNTAINS } from "../../src/lib/mountains";
import type { View } from "./stage";

const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s)!;
const all = <T extends Element = HTMLElement>(s: string) => [...document.querySelectorAll<T>(s)];
const root = document.documentElement;
const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;

// ---------- download ----------
// The newest installer, straight from GitHub. Until that answers, or if it
// can't, the buttons lead to the releases page.
const onPhone = matchMedia("(pointer: coarse) and (hover: none)").matches;
if (onPhone) {
  // Focus only runs on Windows: from a phone, take the link along instead.
  for (const a of all<HTMLAnchorElement>("[data-download]")) {
    a.querySelector("[data-download-label]")?.replaceChildren("Send the link to your PC");
    a.querySelector("[data-download-short]")?.replaceChildren("Send to PC");
    a.addEventListener("click", async (e) => {
      e.preventDefault();
      const url = location.href.split("#")[0];
      try {
        if (navigator.share) await navigator.share({ title: "Focus for Windows", url });
        else {
          await navigator.clipboard.writeText(url);
          a.querySelector("span")!.textContent = "Link copied";
          $("#sent").textContent = "Link copied. Paste it into a message to yourself.";
        }
      } catch (err) {
        if ((err as Error).name !== "AbortError") $("#sent").textContent = `Open this on your PC: ${url}`;
      }
    });
  }
}
fetch("https://api.github.com/repos/LRHCS/focus/releases/latest")
  .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
  .then((release: { tag_name: string; assets: { name: string; size: number; browser_download_url: string }[] }) => {
    const msi = release.assets.find((x) => x.name.endsWith(".msi"));
    if (!msi?.browser_download_url.startsWith("https://github.com/LRHCS/focus/")) return;
    if (!onPhone) for (const a of all<HTMLAnchorElement>("[data-download]")) a.href = msi.browser_download_url;
    $("#version").textContent = `Free, for Windows 11. Version ${release.tag_name.replace(/^v/, "")}, ${Math.round(msi.size / 1e6)} MB`;
  })
  .catch(() => {});

// Signs as long as their climb.
all("#mountains li").forEach((li, k) => li.style.setProperty("--long", String(MOUNTAINS[k].hours / 40)));

// ---------- two PCs ----------
{
  const pcs = $("#pcs"), clocks = all<HTMLTimeElement>("#pcs time"), buttons = all<HTMLButtonElement>("#pcs button");
  let left = 18 * 60 + 57, paused = calm, visible = false;
  const show = () => {
    pcs.classList.toggle("is-paused", paused);
    for (const c of clocks) c.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
    for (const b of buttons) b.textContent = paused ? "Resume" : "Pause";
    for (const l of all("#pcs p b")) l.textContent = paused ? "Paused" : "Focus";
  };
  for (const b of buttons) b.addEventListener("click", () => ((paused = !paused), show()));
  new IntersectionObserver(([e]) => (visible = e.isIntersecting)).observe(pcs);
  setInterval(() => {
    if (paused || !visible) return;
    left = left > 0 ? left - 1 : 25 * 60;
    show();
  }, 1000);
  pcs.hidden = false;
  show();
}

// ---------- the climb ----------
type Shot = Omit<View, "lost"> & { until: number };
/** One per [data-shot] section. `until`: how far the climb gets while its text stands still. */
const SHOTS: Shot[] = [
  { climb: 0.02, until: 0.04, rope: 0, day: 0, angle: -42, rise: 5, distance: 0.7, whole: 0.92, x: 0.14, y: 0.07 },
  { climb: 0.09, until: 0.2, rope: 0, day: 0.16, angle: -58, rise: 24, distance: 0.34, whole: 0.25, x: -0.2, y: 0.02 },
  { climb: 0.32, until: 0.34, rope: 0, day: 0.3, angle: -28, rise: 27, distance: 0.2, whole: 0, x: 0.2, y: 0.06 },
  { climb: 0.357, until: 0.357, rope: 0, day: 0.52, angle: -8, rise: 14, distance: 0.4, whole: 0.35, x: 0.02, y: 0 },
  { climb: 0.74, until: 0.76, rope: 1, day: 0.72, angle: 14, rise: 15, distance: 0.26, whole: 0, x: -0.2, y: 0 },
  { climb: 1, until: 1, rope: 0, day: 1, angle: 172, rise: 9, distance: 0.3, whole: 0, x: 0.14, y: -0.16 },
];
const m = mountainById("matterhorn"), LOST = m.fall / (m.height - m.start);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const ease = (t: number) => t * t * (3 - 2 * t);

async function climb() {
  const canvas = $<HTMLCanvasElement>("#stage");
  const { createStage } = await import("./stage");
  const stage = await createStage(canvas, innerWidth < 800 || onPhone);

  gsap.registerPlugin(ScrollTrigger);
  const sections = all("[data-shot]");
  const state = { fall: 0, intro: 1 };
  let holds: [number, number][] = [];
  root.classList.add("is-3d");

  const measure = () => {
    holds = sections.map((s) => {
      const top = s.getBoundingClientRect().top + scrollY;
      return [top, Math.max(top, top + s.offsetHeight - innerHeight)];
    });
  };

  // ---------- height, bottom right ----------
  const metres = $("#metres"), hours = $("#hours"), done = $<SVGPathElement>("#done"), here = $("#here");
  const xy = stage.profile.map(([d, up]) => [d * 200, 56 - up * 52] as const);
  const area = (to: number) => `M0 56 ${xy.slice(0, to + 1).map(([x, y]) => `L${x.toFixed(1)} ${y.toFixed(1)}`).join(" ")} L${xy[to][0].toFixed(1)} 56 Z`;
  $("#ridge").setAttribute("d", area(xy.length - 1));
  let shown = "";
  const hud = (f: number) => {
    const s = climbStats(m, f * m.hours * 3_600_000), text = `${s.altitude.toLocaleString("en")} m`;
    if (text === shown) return;
    shown = metres.textContent = text;
    hours.textContent = `${hoursMinutes(f * m.hours * 3_600_000 + 1)} of ${m.hours} h`;
    const n = Math.max(1, stage.profile.findIndex((p) => p[2] >= f));
    done.setAttribute("d", area(n));
    here.style.left = `${xy[n][0] / 2}%`;
    here.style.bottom = `${((56 - xy[n][1]) / 56) * 3}rem`;
  };

  const valley = $(".valley");
  const update = () => {
    const y = scrollY;
    let k = 0;
    while (k < holds.length - 1 && y >= holds[k + 1][0]) k++;
    const [from, to] = holds[k], s = SHOTS[k], next = SHOTS[k + 1];
    const held = to > from ? Math.min(1, Math.max(0, (y - from) / (to - from))) : 1;
    let v: Omit<View, "lost">, keep = k > 2 ? 0 : 1;
    if (y > to && next) {
      const t = (y - to) / Math.max(1, holds[k + 1][0] - to), e = ease(t);
      v = { ...s, climb: mix(s.until, next.climb, e) };
      for (const key of ["rope", "day", "angle", "rise", "distance", "whole", "x", "y"] as const) v[key] = mix(s[key], next[key], e);
      v.angle += 5 * (1 - e);
      if (k === 2) keep = 1 - e; // climbing the lost metres again
    } else v = { ...s, climb: mix(s.climb, s.until, held), angle: s.angle + 5 * held };
    const lost = LOST * state.fall * keep;
    v.distance *= 1 + 0.35 * state.intro;
    v.rise -= 3 * state.intro;
    stage.apply({ ...v, climb: v.climb - lost, lost });
    hud(v.climb - lost);
    root.classList.toggle("past-hero", y > innerHeight * 0.6);
    root.classList.toggle("is-day", v.day > 0.62);
    root.classList.toggle("in-valley", valley.getBoundingClientRect().top < 90);
    root.classList.toggle("at-summit", y > holds[5][0] - innerHeight * 0.3);
  };

  const lenis = new Lenis({ lerp: 0.09, wheelMultiplier: 0.9, anchors: true });
  lenis.on("scroll", ScrollTrigger.update);
  const tick = (time: number) => {
    lenis.raf(time * 1000);
    if (!document.hidden) stage.draw();
  };
  gsap.ticker.add(tick);
  gsap.ticker.lagSmoothing(0);
  addEventListener("scroll", update, { passive: true });

  // The one moment that breaks the climb: the page opens, the climber drops.
  const wide = matchMedia("(min-width: 60rem) and (min-height: 43rem)").matches;
  gsap
    .timeline({ scrollTrigger: { trigger: wide ? "#fall" : "#block", start: wide ? "top -28%" : "top 75%", toggleActions: "play none none reverse" } })
    .fromTo("#block", { autoAlpha: 0, scale: 0.98 }, { autoAlpha: 1, scale: 1, duration: 0.25, ease: "power2.out" })
    .to(state, { fall: 1, duration: 1.15, ease: "power2.in", onUpdate: update }, 0.25);

  // Signs swing in on their post.
  for (const sign of all(".place, #mountains li"))
    gsap.from(sign, { rotationY: -78, transformPerspective: 900, duration: 0.9, ease: "power3.out", scrollTrigger: { trigger: sign, start: "top 88%" } });

  measure();
  update();
  if (scrollY < innerHeight * 0.5)
    gsap
      .timeline()
      .to(state, { intro: 0, duration: 2.6, ease: "power3.out", onUpdate: update }, 0)
      .from(".huge", { rotationY: -70, transformPerspective: 1400, duration: 1.3, ease: "power3.out" }, 0.1);
  else state.intro = 0;

  const resize = () => {
    stage.resize();
    measure();
    update();
  };
  let width = innerWidth;
  addEventListener("resize", () => {
    // Phones resize the window whenever the address bar hides; that's no reason to rebuild.
    if (onPhone && innerWidth === width) return;
    width = innerWidth;
    resize();
  });
  ScrollTrigger.addEventListener("refresh", () => (measure(), update()));
  document.fonts.ready.then(() => ScrollTrigger.refresh());
  if (matchMedia("(hover: hover)").matches)
    addEventListener("pointermove", (e) => stage.point(e.clientX / innerWidth - 0.5, e.clientY / innerHeight - 0.5), { passive: true });
  // The graphics card gave up: back to the still pictures.
  canvas.addEventListener("webglcontextlost", () => {
    gsap.ticker.remove(tick);
    lenis.destroy();
    root.classList.remove("is-3d");
  });
  root.dataset.ready = "";
}

const webgl = () => !!document.createElement("canvas").getContext("webgl2");
if (!calm && webgl()) climb().catch((e) => (console.error(e), root.classList.remove("is-3d")));
// Without the climb, the header still needs its colours.
else addEventListener("scroll", () => {
  root.classList.toggle("past-hero", scrollY > innerHeight * 0.6);
  root.classList.toggle("is-day", $("#summit").getBoundingClientRect().top < 60);
  root.classList.toggle("in-valley", $(".valley").getBoundingClientRect().top < 90);
}, { passive: true });
