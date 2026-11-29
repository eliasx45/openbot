// Fork (docs/fork/FEATURES.md, "Rail buttons move into the server menu"): records the feature in the test
// copy that serve.ts keeps open (CDP screencast only, the window stays invisible) and makes a labelled mp4
// of the rail and the server menu: three buttons dragged onto the server button, the menu, one dragged back
// onto the rail, a reorder inside the menu. Real pointer drags through CDP `Input.dispatchMouseEvent`.
//
//   OPENBOT_PERF_ROOT=~/Library/Caches/openbot-perf-rail-overflow bun scripts/fork/rail-overflow/record.ts <out.mp4>
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { chromium } from "playwright-core";
import { PERF_ROOT } from "../perf/paths";

const OUT = resolve(process.argv[2] ?? "/Users/elias/OpenBot/Shared/gotham/features/rail-overflow/rail-overflow.mp4");
const WORK = join(PERF_ROOT, "work", "rail-record");
rmSync(WORK, { recursive: true, force: true });
mkdirSync(WORK, { recursive: true });
mkdirSync(dirname(OUT), { recursive: true });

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

/** A hand-paced drag: a slight arc, eased, a short hold over the target. */
async function drag(from: { x: number; y: number }, to: { x: number; y: number }, steps = 40, holdMs = 280) {
  await mouse("mouseMoved", from.x, from.y, 0);
  await wait(250);
  await mouse("mousePressed", from.x, from.y, 1);
  for (let step = 1; step <= steps; step += 1) {
    const t = step / steps;
    const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    const arc = Math.sin(t * Math.PI) * 26;
    await mouse("mouseMoved", from.x + (to.x - from.x) * eased + arc, from.y + (to.y - from.y) * eased, 1);
    await wait(16);
  }
  await mouse("mouseMoved", to.x, to.y, 1);
  await wait(holdMs);
  await mouse("mouseReleased", to.x, to.y, 1);
}

async function clickAt(point: { x: number; y: number }) {
  await mouse("mouseMoved", point.x, point.y, 0);
  await wait(120);
  await mouse("mousePressed", point.x, point.y, 1);
  await mouse("mouseReleased", point.x, point.y, 1);
}

// A fresh rail, the pointer away from it.
await page.evaluate(() => localStorage.removeItem("openbot:rail-layout"));
await page.reload();
await page.waitForSelector("nav.window-rail [data-rail-item=settings]");
await wait(3_000);
await mouse("mouseMoved", 700, 420, 0);
await wait(500);

const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, scale: devicePixelRatio }));
const frames: { file: string; at: number }[] = [];
const marks: { label: string; at: number }[] = [];
const mark = (label: string) => marks.push({ label, at: Date.now() / 1000 });
cdp.on("Page.screencastFrame", (frame) => {
  const file = join(WORK, `frame-${String(frames.length).padStart(6, "0")}.jpg`);
  writeFileSync(file, Buffer.from(frame.data, "base64"));
  frames.push({ file, at: frame.metadata.timestamp ?? Date.now() / 1000 });
  void cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => undefined);
});
await cdp.send("Page.startScreencast", {
  format: "jpeg",
  quality: 92,
  maxWidth: Math.round(viewport.width * viewport.scale),
  maxHeight: Math.round(viewport.height * viewport.scale),
  everyNthFrame: 1,
});
const startedAt = Date.now() / 1000;
await wait(700);

const item = (id: string) => `nav.window-rail [data-rail-item="${id}"] .window-rail-button`;
const row = (id: string) => `.server-menu [data-rail-row="${id}"] [role=menuitem]`;
mark("1 · Drag rail buttons onto the server button");
for (const id of ["marketplace", "help", "settings"]) {
  await drag(await center(item(id)), await center(".window-rail-server"));
  await wait(700);
}
mark("2 · They are rows in the server menu now");
await clickAt(await center(".window-rail-server"));
await wait(900);
for (const id of ["marketplace", "help", "settings"]) {
  const point = await center(row(id));
  await mouse("mouseMoved", point.x, point.y, 0);
  await wait(350);
}
await wait(400);
mark("3 · Drag a row back onto the rail, anywhere");
const workflows = await center(item("workflows"));
const tasks = await center(item("tasks"));
await drag(await center(row("settings")), { x: workflows.x, y: (workflows.y + tasks.y) / 2 + 4 }, 44, 380);
await wait(1_000);
mark("4 · Reorder inside the menu");
await clickAt(await center(".window-rail-server"));
await wait(900);
const marketplace = await center(row("marketplace"));
await drag(await center(row("help")), { x: marketplace.x, y: marketplace.y - 8 }, 28, 350);
await wait(900);
await page.keyboard.press("Escape");
mark("5 · Reorder on the rail");
await wait(700);
await drag(await center(item("usage")), await center(item("workflows")), 30, 320);
await wait(1_100);
const stoppedAt = Date.now() / 1000;
await cdp.send("Page.stopScreencast");
await page.evaluate(() => localStorage.removeItem("openbot:rail-layout"));

// The label bars, drawn by the page's own canvas (no text filter in this ffmpeg, no PIL).
const cropCss = { width: 460, height: viewport.height };
const outWidth = Math.round(cropCss.width * viewport.scale);
const bar = 96;
const labels = [...new Set(marks.map((entry) => entry.label))];
for (const [index, label] of labels.entries()) {
  const data = await page.evaluate(
    ({ text, width, height }) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) return "";
      context.fillStyle = "#000";
      context.fillRect(0, 0, width, height);
      context.fillStyle = "#fff";
      let size = 40;
      context.font = `700 ${size}px -apple-system, "Helvetica Neue", Arial, sans-serif`;
      while (context.measureText(text).width > width - 48 && size > 18) {
        size -= 2;
        context.font = `700 ${size}px -apple-system, "Helvetica Neue", Arial, sans-serif`;
      }
      context.textBaseline = "middle";
      context.fillText(text, 24, height / 2);
      return canvas.toDataURL("image/png").split(",")[1] ?? "";
    },
    { text: label, width: outWidth, height: bar },
  );
  writeFileSync(join(WORK, `label-${index}.png`), Buffer.from(data, "base64"));
}

// Every frame keeps its own duration, so the video plays in real time.
const lines: string[] = [];
for (const [index, frame] of frames.entries()) {
  const next = frames[index + 1]?.at ?? stoppedAt;
  const begin = index === 0 ? Math.min(frame.at, startedAt) : frame.at;
  lines.push(`file '${frame.file}'`, `duration ${Math.max(0.001, next - begin).toFixed(4)}`);
}
const last = frames.at(-1);
if (last) lines.push(`file '${last.file}'`);
writeFileSync(join(WORK, "frames.txt"), `${lines.join("\n")}\n`);
const first = frames[0]?.at ?? startedAt;
const width = Math.round(viewport.width * viewport.scale);
const height = Math.round(viewport.height * viewport.scale);
const inputs = ["-f", "concat", "-safe", "0", "-i", join(WORK, "frames.txt")];
for (const index of labels.keys()) inputs.push("-loop", "1", "-i", join(WORK, `label-${index}.png`));
const windows = labels.map((label, index) => {
  const from = Math.max(0, (marks.find((entry) => entry.label === label)?.at ?? first) - first);
  const nextLabel = labels[index + 1];
  const to = nextLabel ? (marks.find((entry) => entry.label === nextLabel)?.at ?? stoppedAt) - first : 1e6;
  return { from, to };
});
let chain = `[0:v]fps=60,scale=${width}:${height}:flags=lanczos,crop=${outWidth}:${height}:0:0,pad=${outWidth}:${height + bar}:0:${bar}:black[v0]`;
labels.forEach((_, index) => {
  const window = windows[index];
  chain += `;[v${index}][${index + 1}:v]overlay=0:0:shortest=1:enable='between(t,${window?.from.toFixed(3)},${window?.to.toFixed(3)})'[v${index + 1}]`;
});
execFileSync(
  "ffmpeg",
  [
    "-y",
    "-loglevel",
    "error",
    ...inputs,
    "-filter_complex",
    chain,
    "-map",
    `[v${labels.length}]`,
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-crf",
    "18",
    "-preset",
    "medium",
    "-movflags",
    "+faststart",
    OUT,
  ],
  { stdio: "inherit" },
);
process.stdout.write(
  `${OUT}: ${frames.length} frames over ${(stoppedAt - startedAt).toFixed(1)} s; labels ${windows.map((window) => window.from.toFixed(1)).join(", ")} s\n`,
);
rmSync(WORK, { recursive: true, force: true });
await browser.close();
