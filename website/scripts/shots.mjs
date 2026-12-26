// Pictures for the page, taken with the installed Chrome:
//   node scripts/shots.mjs report    the app's session report (needs `npm run dev` in the app folder)
//   node scripts/shots.mjs stills    the stage without text, for visitors without the 3D (needs `npm run dev` here)
//   node scripts/shots.mjs og        the picture shown when the page is shared (needs `npm run dev` here)
//   node scripts/shots.mjs look DIR [WIDTHxHEIGHT]    every stage as visitors see it, to check it
import { mkdirSync } from "node:fs";
import puppeteer from "puppeteer-core";

const [what, dir, sizeArg] = process.argv.slice(2);
const [width, height] = (sizeArg ?? "1440x900").split("x").map(Number);
const browser = await puppeteer.launch({ executablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe", args: ["--lang=en-GB", "--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"] });
const page = await browser.newPage();
page.on("console", (m) => m.type() === "error" && console.log("console:", m.text()));
page.on("pageerror", (e) => console.log("page error:", String(e)));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

if (what === "report") {
  mkdirSync("public/shots", { recursive: true });
  await page.setViewport({ width: 1000, height: 706, deviceScaleFactor: 1.6 });
  await page.emulateMediaFeatures([{ name: "prefers-color-scheme", value: "dark" }]);
  await page.goto("http://localhost:1420/dev/report.html", { waitUntil: "networkidle0" });
  // From the score down: the text next to it is about the score, the stretches and the timeline.
  await page.evaluate(() => {
    const score = [...document.querySelectorAll("main > *")].find((e) => /focus score/i.test(e.textContent) && !/insights ·/i.test(e.textContent));
    window.scrollTo(0, score.getBoundingClientRect().top + scrollY - 28);
  });
  await page.screenshot({ path: "public/shots/report.webp", type: "webp", quality: 82 });
} else {
  const phone = width < 700;
  await page.setViewport({ ...(what === "og" ? { width: 1200, height: 630 } : { width, height }), deviceScaleFactor: 1, isMobile: phone, hasTouch: phone });
  await page.goto("http://localhost:1430/", { waitUntil: "load" });
  await page.waitForSelector("html[data-ready]", { timeout: 60_000 });
  await wait(3000);
  if (what === "stills") {
    mkdirSync("public/stills", { recursive: true });
    await page.addStyleTag({ content: "main .pane, .bar, .hud, .valley { visibility: hidden !important; } .valley::before { visibility: hidden !important; }" });
  }
  if (what === "og") {
    await page.addStyleTag({ content: ".hud { visibility: hidden; }" });
    await page.screenshot({ path: "public/og.jpg", type: "jpeg", quality: 84 });
    await browser.close();
    process.exit();
  }
  const tops = await page.evaluate(() => [...document.querySelectorAll("[data-shot]")].map((s) => [s.offsetTop, Math.max(0, s.offsetHeight - innerHeight)]));
  const go = async (y) => {
    await page.evaluate((y) => window.scrollTo(0, y), y);
    await wait(2300);
  };
  const out = what === "stills" ? "public/stills" : dir;
  mkdirSync(out, { recursive: true });
  for (const [k, [top, more]] of tops.entries()) {
    await go(top + more * 0.6);
    await page.screenshot({ path: `${out}/${k + 1}.${what === "stills" ? "webp" : "png"}`, type: what === "stills" ? "webp" : "png", ...(what === "stills" && { quality: 74 }) });
  }
  if (what === "look") {
    const end = await page.evaluate(() => document.querySelector(".valley").offsetTop);
    for (const [k, y] of [end - height * 0.5, end, end + height * 0.9, 1e6].entries()) {
      await go(y);
      await page.screenshot({ path: `${out}/v${k + 1}.png` });
    }
    console.log("sideways scroll:", await page.evaluate(() => document.documentElement.scrollWidth - innerWidth));
  }
}
await browser.close();
