import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { createOpenBotLogger } from "@openbot/logging";
import { type CDPSession, chromium, type Page } from "playwright-core";

const logger = createOpenBotLogger("streaming-smooth-e2e");

function option(name: string): string | undefined {
  return process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
}

const storybook = option("storybook")?.replace(/\/$/u, "");
const label = option("label") ?? "run";
const speeds = (option("speeds") ?? "250,1250").split(",").map(Number);
const runs = Number(option("runs") ?? "3");
const cpu = Number(option("cpu") ?? "1");
const videoDir = option("video");
const out = resolve(option("out") ?? ".openbot-build/streaming-smooth");
const STORY = `fork-streaming-bench--${option("story") ?? "long-reply"}`;
const VIEWPORT = { width: 1440, height: 900 };

declare global {
  var openbotStreamingBench: {
    ready: Promise<string>;
    idle: () => Promise<void>;
    stream: (options: { charsPerSecond: number; background?: number }) => Promise<{ chars: number; ms: number }>;
  };
  var streamingProbe: { stop: () => ProbeResult };
}

interface ProbeResult {
  ms: number;
  frames: number;
  droppedFrames: number;
  longTasks: number;
  longTaskMs: number;
  longAnimationFrames: number;
  loafBlockingMs: number;
  mutationRecords: number;
  nodesAdded: number;
  nodesRemoved: number;
  worstFrameMs: number;
}

function installProbe(): void {
  const frameMs = 1000 / 60;
  const state = {
    frames: 0,
    dropped: 0,
    worst: 0,
    longTasks: 0,
    longTaskMs: 0,
    loafs: 0,
    loafBlocking: 0,
    records: 0,
    added: 0,
    removed: 0,
  };
  const started = performance.now();
  let last = started;
  let running = true;
  const frame = (now: number) => {
    if (!running) return;
    const delta = now - last;
    last = now;
    state.frames += 1;
    state.worst = Math.max(state.worst, delta);
    if (delta > frameMs * 1.5) state.dropped += Math.round(delta / frameMs) - 1;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  const tasks = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      state.longTasks += 1;
      state.longTaskMs += entry.duration;
    }
  });
  tasks.observe({ type: "longtask" });
  const loaf = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      state.loafs += 1;
      const blocking = "blockingDuration" in entry ? entry.blockingDuration : 0;
      state.loafBlocking += typeof blocking === "number" ? blocking : 0;
    }
  });
  try {
    loaf.observe({ type: "long-animation-frame" });
  } catch {}
  const subtreeSize = (node: Node) => (node instanceof Element ? node.getElementsByTagName("*").length + 1 : 1);
  const mutations = new MutationObserver((records) => {
    state.records += records.length;
    for (const record of records) {
      for (const node of record.addedNodes) state.added += subtreeSize(node);
      for (const node of record.removedNodes) state.removed += subtreeSize(node);
    }
  });
  mutations.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  globalThis.streamingProbe = {
    stop: () => {
      running = false;
      tasks.disconnect();
      loaf.disconnect();
      mutations.disconnect();
      return {
        ms: performance.now() - started,
        frames: state.frames,
        droppedFrames: state.dropped,
        longTasks: state.longTasks,
        longTaskMs: state.longTaskMs,
        longAnimationFrames: state.loafs,
        loafBlockingMs: state.loafBlocking,
        mutationRecords: state.records,
        nodesAdded: state.added,
        nodesRemoved: state.removed,
        worstFrameMs: state.worst,
      };
    },
  };
}

async function cdpMetrics(session: CDPSession): Promise<Record<string, number>> {
  const { metrics } = await session.send("Performance.getMetrics");
  return Object.fromEntries(metrics.map((metric) => [metric.name, metric.value]));
}

async function openStory(page: Page, url: string): Promise<void> {
  await page.goto(`${url}/iframe.html?id=${STORY}&viewMode=story`, { waitUntil: "commit", timeout: 180_000 });
  await page.waitForFunction("globalThis.openbotStreamingBench !== undefined", undefined, { timeout: 120_000 });
  await page.evaluate("globalThis.openbotStreamingBench.ready");
  await page.waitForSelector(".message-markdown", { timeout: 60_000 });
  await page.evaluate("globalThis.openbotStreamingBench.idle()");
  await page.waitForTimeout(1_500);
}

type Metrics = Record<string, number>;

interface SpeedReport {
  median: Metrics;
  samples: Metrics[];
}

async function measure(page: Page, session: CDPSession, charsPerSecond: number): Promise<Metrics> {
  await page.evaluate(installProbe);
  const before = await cdpMetrics(session);
  const streamed = await page.evaluate(
    (speed) => globalThis.openbotStreamingBench.stream({ charsPerSecond: speed, background: 3 }),
    charsPerSecond,
  );
  await page.waitForTimeout(1_500);
  const probe = await page.evaluate(() => globalThis.streamingProbe.stop());
  const after = await cdpMetrics(session);
  const seconds = probe.ms / 1000;
  const delta = (name: string) => (after[name] ?? 0) - (before[name] ?? 0);
  return {
    charsPerSecond,
    chars: streamed.chars,
    seconds: round(seconds),
    longTasksPerSecond: round(probe.longTasks / seconds),
    longTaskMsPerSecond: round(probe.longTaskMs / seconds),
    longAnimationFramesPerSecond: round(probe.longAnimationFrames / seconds),
    loafBlockingMsPerSecond: round(probe.loafBlockingMs / seconds),
    fps: round(probe.frames / seconds),
    droppedFrames: probe.droppedFrames,
    droppedFramesPerSecond: round(probe.droppedFrames / seconds),
    worstFrameMs: round(probe.worstFrameMs),
    mutationRecordsPerSecond: round(probe.mutationRecords / seconds),
    nodesAddedPerSecond: round(probe.nodesAdded / seconds),
    nodesRemovedPerSecond: round(probe.nodesRemoved / seconds),
    layoutsPerSecond: round(delta("LayoutCount") / seconds),
    layoutMsPerSecond: round((delta("LayoutDuration") * 1000) / seconds),
    styleRecalcsPerSecond: round(delta("RecalcStyleCount") / seconds),
    styleMsPerSecond: round((delta("RecalcStyleDuration") * 1000) / seconds),
    scriptMsPerSecond: round((delta("ScriptDuration") * 1000) / seconds),
    taskMsPerSecond: round((delta("TaskDuration") * 1000) / seconds),
  };
}

function traceScreenshots(file: string): { data: string; timestamp: number }[] {
  const parsed = JSON.parse(readFileSync(file, "utf8")) satisfies unknown;
  const events = Array.isArray(parsed)
    ? parsed
    : isDynamicRecord(parsed) && Array.isArray(parsed.traceEvents)
      ? parsed.traceEvents
      : [];
  const frames: { data: string; timestamp: number }[] = [];
  for (const event of events) {
    if (!isDynamicRecord(event) || event.name !== "Screenshot" || !isDynamicRecord(event.args)) continue;
    const snapshot = event.args.snapshot;
    if (typeof snapshot === "string" && typeof event.ts === "number")
      frames.push({ data: snapshot, timestamp: event.ts / 1_000_000 });
  }
  return frames.sort((a, b) => a.timestamp - b.timestamp);
}

function encodeFrames(frames: { data: string; timestamp: number }[], directory: string, file: string): void {
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(directory, { recursive: true });
  const lines = ["ffconcat version 1.0"];
  frames.forEach((frame, index) => {
    const name = `${String(index).padStart(5, "0")}.jpg`;
    writeFileSync(resolve(directory, name), Buffer.from(frame.data, "base64"));
    const next = frames[index + 1];
    lines.push(`file ${name}`, `duration ${next ? Math.max(0.001, next.timestamp - frame.timestamp) : 0.5}`);
  });
  const last = frames.at(-1);
  if (last) lines.push(`file ${String(frames.length - 1).padStart(5, "0")}.jpg`);
  writeFileSync(resolve(directory, "frames.txt"), `${lines.join("\n")}\n`);
  execFileSync("ffmpeg", [
    "-y",
    "-loglevel",
    "error",
    "-f",
    "concat",
    "-i",
    resolve(directory, "frames.txt"),
    "-vf",
    "fps=60,scale=1440:-2,format=yuv420p",
    "-c:v",
    "libx264",
    "-crf",
    "20",
    file,
  ]);
  rmSync(directory, { recursive: true, force: true });
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

interface Target {
  label: string;
  url: string;
}

function targets(): Target[] {
  const list = option("targets");
  if (!list) {
    assert.ok(storybook, "Pass --storybook=<url> or --targets=<label>=<url>,<label>=<url>.");
    return [{ label, url: storybook }];
  }
  return list.split(",").map((entry) => {
    const [name, url] = entry.split("=");
    assert.ok(name && url, `Bad target: ${entry}`);
    return { label: name, url: url.replace(/\/$/u, "") };
  });
}

async function main(): Promise<void> {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const all = targets();
  const samples = new Map<string, Metrics[]>();
  try {
    for (let run = 0; run < runs; run++) {
      for (const speed of speeds) {
        for (const target of all) {
          const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 2 });
          const page = await context.newPage();
          const session = await context.newCDPSession(page);
          await session.send("Performance.enable");
          if (cpu > 1) await session.send("Emulation.setCPUThrottlingRate", { rate: cpu });
          await openStory(page, target.url);
          const sample = await measure(page, session, speed);
          await context.close();
          const key = `${target.label}\u0000${speed}`;
          samples.set(key, [...(samples.get(key) ?? []), sample]);
          logger.info(`${target.label} ${speed} cps run ${run + 1}: ${JSON.stringify(sample)}`);
        }
      }
    }
    if (videoDir) {
      for (const target of all) {
        const directory = resolve(videoDir, target.label);
        mkdirSync(directory, { recursive: true });
        for (const speed of speeds) {
          const context = await browser.newContext({ viewport: VIEWPORT });
          const page = await context.newPage();
          await openStory(page, target.url);
          const trace = resolve(directory, `${speed}cps-trace.json`);
          await browser.startTracing(page, {
            path: trace,
            screenshots: true,
            categories: ["disabled-by-default-devtools.screenshot"],
          });
          await page.evaluate(
            (value) => globalThis.openbotStreamingBench.stream({ charsPerSecond: value, background: 3 }),
            speed,
          );
          await page.waitForTimeout(1_500);
          await browser.stopTracing();
          const frames = traceScreenshots(trace);
          rmSync(trace, { force: true });
          await context.close();
          const file = resolve(directory, `${speed}cps.mp4`);
          encodeFrames(frames, resolve(directory, `${speed}cps-frames`), file);
          logger.info(`video ${target.label} ${speed} cps: ${file} (${frames.length} frames)`);
        }
      }
    }
  } finally {
    await browser.close();
  }
  for (const target of all) {
    const report: {
      label: string;
      story: string;
      cpu: number;
      runs: number;
      createdAt: string;
      speeds: Record<string, SpeedReport>;
    } = {
      label: target.label,
      story: STORY,
      cpu,
      runs,
      createdAt: new Date().toISOString(),
      speeds: {},
    };
    for (const speed of speeds) {
      const list = samples.get(`${target.label}\u0000${speed}`) ?? [];
      const keys = Object.keys(list[0] ?? {});
      report.speeds[`${speed}cps`] = {
        median: Object.fromEntries(keys.map((key) => [key, round(median(list.map((sample) => sample[key] ?? 0)))])),
        samples: list,
      };
    }
    const directory = resolve(out, target.label);
    mkdirSync(directory, { recursive: true });
    writeFileSync(resolve(directory, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    logger.info(`report: ${resolve(directory, "report.json")}`);
  }
}

await main();
