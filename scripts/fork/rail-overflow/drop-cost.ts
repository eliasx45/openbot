// Fork (docs/fork/FEATURES.md, "Rail buttons move into the server menu"): the length of every frame right
// after a drop, for a cancelled drag, a reorder on the rail, three drops on the server button and a drag
// out of the server menu, in the test copy that serve.ts keeps open. Real pointer drags through CDP.
//
//   OPENBOT_PERF_ROOT=~/Library/Caches/openbot-perf-rail-overflow bun scripts/fork/rail-overflow/drop-cost.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { PERF_ROOT } from "../perf/paths";

declare global {
  interface Window {
    __railFrameGaps?: number[];
  }
}

const state = JSON.parse(readFileSync(join(PERF_ROOT, "rail-overflow.json"), "utf8"));
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${state.cdp}`);
const found = browser
  .contexts()
  .flatMap((context) => context.pages())
  .find(
    (candidate) => candidate.url().startsWith("openbot-app://app/index.html") && !candidate.url().includes("surface="),
  );
if (!found) throw new Error("no app window");
const page = found;
const cdp = await page.context().newCDPSession(page);
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function center(selector: string): Promise<{ x: number; y: number }> {
  const box = await page.evaluate((query) => {
    const rect = document.querySelector(query)?.getBoundingClientRect();
    return rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 } : null;
  }, selector);
  if (!box) throw new Error(`no ${selector}`);
  return box;
}

const mouse = (type: "mouseMoved" | "mousePressed" | "mouseReleased", x: number, y: number, buttons: number) =>
  cdp.send("Input.dispatchMouseEvent", {
    type,
    x,
    y,
    button: buttons || type !== "mouseMoved" ? "left" : "none",
    buttons,
    clickCount: type === "mouseMoved" ? 0 : 1,
    pointerType: "mouse",
  });

/** Records the length of every frame from now on. */
async function watchFrames(): Promise<void> {
  await page.evaluate(() => {
    const gaps: number[] = [];
    window.__railFrameGaps = gaps;
    let last = performance.now();
    const tick = (now: number) => {
      if (window.__railFrameGaps !== gaps) return;
      gaps.push(now - last);
      last = now;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

const takeGaps = () => page.evaluate(() => (window.__railFrameGaps ?? []).splice(0).map(Math.round));

async function drag(label: string, from: { x: number; y: number }, to: { x: number; y: number }) {
  await mouse("mouseMoved", from.x, from.y, 0);
  await wait(300);
  await takeGaps();
  await mouse("mousePressed", from.x, from.y, 1);
  for (let step = 1; step <= 16; step += 1) {
    await mouse("mouseMoved", from.x + (to.x - from.x) * (step / 16), from.y + (to.y - from.y) * (step / 16), 1);
    await wait(16);
  }
  await wait(200);
  const during = await takeGaps();
  await mouse("mouseReleased", to.x, to.y, 1);
  await wait(500);
  const after = (await takeGaps()).slice(0, 12);
  // The first frames hold the press: the button's tooltip closes there, as on any click.
  process.stdout.write(
    `${label}: press ${Math.max(...during.slice(0, 3))} ms, longest drag frame ${Math.max(...during.slice(3))} ms; frames after the drop ${after.join(" ")}\n`,
  );
}

const item = (id: string) => `nav.window-rail [data-rail-item="${id}"] .window-rail-button`;
await page.evaluate(() => localStorage.removeItem("openbot:rail-layout"));
await page.reload();
await page.waitForSelector("nav.window-rail [data-rail-item=settings]");
await wait(3_000);
await watchFrames();
await drag("cancel (dropped on the chat)", await center(item("tasks")), { x: 700, y: 400 });
await drag("reorder on the rail", await center(item("tasks")), await center(item("library")));
for (const id of ["marketplace", "help", "settings"])
  await drag(`${id} onto the server button`, await center(item(id)), await center(".window-rail-server"));
const server = await center(".window-rail-server");
await mouse("mouseMoved", server.x, server.y, 0);
await mouse("mousePressed", server.x, server.y, 1);
await mouse("mouseReleased", server.x, server.y, 1);
await wait(600);
await drag(
  "out of the server menu onto the rail",
  await center('.server-menu [data-rail-row="settings"] [role=menuitem]'),
  await center(item("workflows")),
);
await page.evaluate(() => localStorage.removeItem("openbot:rail-layout"));
await browser.close();
