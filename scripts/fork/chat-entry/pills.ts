/**
 * Fork (docs/fork/FEATURES.md #144): the subagent pill line at many widths, zooms and screen scales, with
 * 1 to 15 running subagents and short or long titles. Screenshots of the dock and one line of numbers per
 * case: how many pills show, how many lines the row takes, and whether it is as wide as the composer.
 *
 *   bunx tsx scripts/fork/chat-entry/pills.ts --out <folder> [--send] [--motion]
 */
import { execFileSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { CDPSession } from "playwright-core";
import { connectChatEntryApp, openAgent, sendTo, setWindowSize, setZoom, startScreencast } from "./connect";
import { PILL_AGENTS } from "./seed";

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { values } = parseArgs({
  options: {
    out: { type: "string" },
    send: { type: "boolean" },
    motion: { type: "boolean" },
    quick: { type: "boolean" },
  },
});
const out = resolve(values.out ?? join(PROJECT_ROOT, ".openbot-build", "chat-entry", "pills"));
await mkdir(out, { recursive: true });

const CASES = [
  { agentId: PILL_AGENTS[0], count: 1, titles: "short" },
  { agentId: PILL_AGENTS[1], count: 3, titles: "short" },
  { agentId: PILL_AGENTS[2], count: 5, titles: "short" },
  { agentId: PILL_AGENTS[3], count: 8, titles: "short" },
  { agentId: PILL_AGENTS[4], count: 15, titles: "short" },
  { agentId: PILL_AGENTS[5], count: 3, titles: "long" },
  { agentId: PILL_AGENTS[6], count: 8, titles: "long" },
] as const;
const WIDTHS = values.quick ? [1440] : [900, 1440, 3440];
const ZOOMS = values.quick ? [1] : [0.8, 1, 1.25, 1.5];

const METRICS = `(() => {
  const row = document.querySelector(".live-work-pills");
  const composer = document.querySelector(".composer-wrap .composer");
  const dock = document.querySelector(".live-work-dock");
  if (!row) return null;
  const pills = [...row.querySelectorAll(".live-work-subagent-pill:not([data-overflow]):not(.live-work-pill-leaving)")];
  const tops = new Set(pills.map((pill) => Math.round(pill.getBoundingClientRect().top)));
  const more = row.querySelector(".live-work-more-pill:not([data-overflow])");
  const rowRect = row.getBoundingClientRect();
  const last = [...row.children].filter((child) => !child.hasAttribute("data-overflow") && !child.classList.contains("live-work-pill-leaving")).at(-1);
  const composerRect = composer?.getBoundingClientRect();
  return {
    shown: pills.length,
    more: more ? more.textContent.trim() : null,
    lines: tops.size,
    rowHeight: Math.round(rowRect.height),
    rowLeft: Math.round(rowRect.left),
    rowWidth: Math.round(rowRect.width),
    composerLeft: composerRect ? Math.round(composerRect.left) : null,
    composerWidth: composerRect ? Math.round(composerRect.width) : null,
    dockWidth: dock ? Math.round(dock.getBoundingClientRect().width) : null,
    freeRight: last ? Math.round(rowRect.right - last.getBoundingClientRect().right) : null,
    clipped: pills.some((pill) => pill.getBoundingClientRect().right > rowRect.right + 1),
  };
})()`;

const app = await connectChatEntryApp(join(PROJECT_ROOT, ".openbot-build", "chat-entry", "state.json"));
const { page } = app;
let session: CDPSession | undefined;
const emulate = async (width: number, deviceScaleFactor = 1) => {
  session ??= await page.context().newCDPSession(page);
  await session.send("Emulation.setDeviceMetricsOverride", { width, height: 1000, deviceScaleFactor, mobile: false });
  await page.waitForTimeout(350);
};
await setWindowSize(app, 1600, 1000);
if (values.send) {
  for (const { agentId, count, titles } of CASES)
    await sendTo(page, agentId, `Split the work. subagents:${count} titles:${titles}`);
  await page.waitForTimeout(15_000);
}
const lines: string[] = [];
for (const { agentId, count, titles } of CASES) {
  await openAgent(page, agentId);
  await page.waitForTimeout(800);
  for (const zoom of ZOOMS) {
    await setZoom(app, zoom);
    for (const width of WIDTHS) {
      await emulate(width);
      const metrics = await page.evaluate(METRICS);
      const name = `${count}-${titles}-w${width}-z${Math.round(zoom * 100)}`;
      const box = await page.locator(".composer-wrap").first().boundingBox();
      const dock = await page.locator(".live-work-dock").first().boundingBox();
      if (box && dock)
        await page.screenshot({
          path: join(out, `${name}.png`),
          clip: {
            x: 0,
            y: Math.max(0, dock.y - 12),
            width: page.viewportSize()?.width ?? width,
            height: box.y + box.height - dock.y + 24,
          },
        });
      const line = `${name}: ${JSON.stringify(metrics)}`;
      lines.push(line);
      process.stdout.write(`${line}\n`);
    }
  }
}
await setZoom(app, 1);

if (values.motion) {
  // A live resize drag and a moving screen scale, recorded frame by frame.
  await openAgent(page, CASES[4].agentId);
  await emulate(3440);
  const cast = await startScreencast(page);
  for (let step = 0; step <= 60; step += 1) await emulate(Math.round(3440 - (step / 60) * (3440 - 900)));
  for (let step = 0; step <= 30; step += 1) await emulate(Math.round(900 + (step / 30) * (1900 - 900)));
  for (const scale of [1, 2, 1.5, 1.25, 1]) {
    await emulate(1900, scale);
    lines.push(`dpr ${scale}: ${JSON.stringify(await page.evaluate(METRICS))}`);
  }
  const frames = await cast.stop();
  const folder = join(out, "resize-frames");
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });
  const list: string[] = [];
  for (const [index, frame] of frames.entries()) {
    const file = `frame-${String(index).padStart(4, "0")}.jpg`;
    await writeFile(join(folder, file), frame.data);
    const next = frames[index + 1];
    list.push(`file '${file}'`, `duration ${(next ? Math.max(0.001, next.at - frame.at) : 0.5).toFixed(4)}`);
  }
  await writeFile(join(folder, "list.txt"), `${list.join("\n")}\n`);
  execFileSync("ffmpeg", [
    "-y",
    "-loglevel",
    "error",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    join(folder, "list.txt"),
    "-vf",
    "fps=30,scale=1920:-2",
    "-pix_fmt",
    "yuv420p",
    join(out, "resize-drag.mp4"),
  ]);

  // Pills that finish fade out and the others slide; new ones fade in.
  await openAgent(page, CASES[2].agentId);
  await emulate(1900);
  await sendTo(page, PILL_AGENTS[7], "Split the work. subagents:6 finish:2");
  await openAgent(page, PILL_AGENTS[7]);
  const motion = await startScreencast(page);
  await page.waitForTimeout(16_000);
  const motionFrames = await motion.stop();
  const motionFolder = join(out, "motion-frames");
  await rm(motionFolder, { recursive: true, force: true });
  await mkdir(motionFolder, { recursive: true });
  const motionList: string[] = [];
  for (const [index, frame] of motionFrames.entries()) {
    const file = `frame-${String(index).padStart(4, "0")}.jpg`;
    await writeFile(join(motionFolder, file), frame.data);
    const next = motionFrames[index + 1];
    motionList.push(`file '${file}'`, `duration ${(next ? Math.max(0.001, next.at - frame.at) : 0.5).toFixed(4)}`);
  }
  await writeFile(join(motionFolder, "list.txt"), `${motionList.join("\n")}\n`);
  execFileSync("ffmpeg", [
    "-y",
    "-loglevel",
    "error",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    join(motionFolder, "list.txt"),
    "-vf",
    "fps=60,crop=iw:240:0:ih-240",
    "-pix_fmt",
    "yuv420p",
    join(out, "pills-in-out.mp4"),
  ]);
}
await session?.send("Emulation.clearDeviceMetricsOverride").catch(() => undefined);
await writeFile(join(out, "metrics.txt"), `${lines.join("\n")}\n`);
await app.close();
