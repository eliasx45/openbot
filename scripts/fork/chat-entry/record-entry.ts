/**
 * Fork (docs/fork/FEATURES.md #143): opens five busy chats while a fake agent streams in each, and records
 * every frame of the first seconds: a screencast, the layout shifts, and where each visible row is.
 *
 *   bunx tsx scripts/fork/chat-entry/record-entry.ts --out <folder> [--state <file>] [--no-send]
 */
import { execFileSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  agentName,
  agentRow,
  connectChatEntryApp,
  markRead,
  openAgent,
  type ScreencastFrame,
  sendTo,
  setWindowSize,
  startScreencast,
} from "./connect";
import { BUSY_AGENTS } from "./seed";

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const { values } = parseArgs({
  options: {
    out: { type: "string" },
    state: { type: "string" },
    "no-send": { type: "boolean" },
    width: { type: "string" },
    height: { type: "string" },
    "record-ms": { type: "string" },
    agents: { type: "string" },
  },
});
const out = resolve(values.out ?? join(PROJECT_ROOT, ".openbot-build", "chat-entry", "run"));
const RECORD_MS = Number(values["record-ms"] ?? "3000");

const PROBE = `(() => {
  const state = { shifts: [], frames: [], start: performance.now(), stop: false };
  const describe = (node) => {
    if (!(node instanceof Element)) return String(node && node.nodeName);
    const classes = typeof node.className === "string" ? node.className.trim().split(/\\s+/u).slice(0, 3).join(".") : "";
    return node.tagName.toLowerCase() + (classes ? "." + classes : "");
  };
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      state.shifts.push({
        t: Math.round(entry.startTime - state.start),
        value: entry.value,
        recent: entry.hadRecentInput,
        sources: (entry.sources || []).slice(0, 5).map((source) => ({
          node: describe(source.node),
          dy: Math.round(source.currentRect.y - source.previousRect.y),
          dh: Math.round(source.currentRect.height - source.previousRect.height),
        })),
      });
    }
  });
  observer.observe({ type: "layout-shift", buffered: false });
  state.longTasks = [];
  const longTasks = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) state.longTasks.push({ t: Math.round(entry.startTime - state.start), ms: Math.round(entry.duration) });
  });
  longTasks.observe({ type: "longtask", buffered: false });
  const sample = () => {
    if (state.stop) return;
    const scroller = document.querySelector('main[aria-label="Conversation"] .conversation-scroll');
    const rows = {};
    if (scroller) {
      const view = scroller.getBoundingClientRect();
      for (const element of scroller.querySelectorAll(".virtual-chat-row")) {
        const id = element.querySelector("[data-chat-search-message]")?.getAttribute("data-chat-search-message")
          ?? element.querySelector("[data-message-id]")?.getAttribute("data-message-id")
          ?? "row:" + element.getAttribute("data-index");
        const rect = element.getBoundingClientRect();
        if (rect.bottom < view.top || rect.top > view.bottom || rect.height === 0) continue;
        rows[id] = Math.round(rect.top);
      }
    }
    const dock = document.querySelector(".live-work-dock");
    const live = document.querySelector(".conversation-live");
    const list = document.querySelector(".virtual-chat-list");
    const all = scroller ? [...scroller.querySelectorAll(".virtual-chat-row")].map((element) => {
      const rect = element.getBoundingClientRect();
      return [Number(element.getAttribute("data-index")), Math.round(rect.top), Math.round(rect.height)];
    }) : [];
    state.frames.push({
      t: Math.round(performance.now() - state.start),
      scrollTop: scroller ? Math.round(scroller.scrollTop) : null,
      scrollHeight: scroller ? scroller.scrollHeight : null,
      clientHeight: scroller ? scroller.clientHeight : null,
      rows,
      dock: dock ? Math.round(dock.getBoundingClientRect().height) : null,
      pills: document.querySelectorAll(".live-work-subagent-pill:not([data-overflow])").length,
      all,
      header: (document.querySelector('main[aria-label="Conversation"] header')?.textContent ?? "").slice(0, 24),
      hidden: Boolean(scroller?.hasAttribute("data-opening")),
      pushing: Boolean(list?.hasAttribute("data-pushing")),
      empty: Boolean(scroller?.querySelector(".agent-chat-empty, .conversation-history-status")),
      live: live ? [Math.round(live.getBoundingClientRect().top), Math.round(live.getBoundingClientRect().height)] : null,
      list: list ? [Math.round(list.getBoundingClientRect().top), Math.round(list.getBoundingClientRect().height), list.classList.contains("virtual-chat-list-static")] : null,
    });
    requestAnimationFrame(afterPaint);
  };
  // Read each frame after it is drawn (after its resize observers), not in requestAnimationFrame before them.
  const channel = new MessageChannel();
  channel.port1.onmessage = sample;
  const afterPaint = () => channel.port2.postMessage(0);
  requestAnimationFrame(afterPaint);
  window.__chatEntryProbe = () => {
    state.stop = true;
    observer.disconnect();
    longTasks.disconnect();
    return state;
  };
  return true;
})()`;

interface ProbeFrame {
  t: number;
  scrollTop: number | null;
  scrollHeight: number | null;
  clientHeight: number | null;
  rows: Record<string, number>;
  dock: number | null;
  pills: number;
  hidden?: boolean;
}
interface ProbeState {
  longTasks: { t: number; ms: number }[];
  shifts: { t: number; value: number; recent: boolean; sources: { node: string; dy: number; dh: number }[] }[];
  frames: ProbeFrame[];
}

function analyse(agentId: string, state: ProbeState) {
  const isNew = (frame: ProbeFrame) =>
    !frame.hidden && Object.keys(frame.rows).some((id) => id.startsWith(`${agentId}-`));
  const first = state.frames.findIndex(isNew);
  const frames = first < 0 ? [] : state.frames.slice(first);
  let moves = 0;
  let bigJumps = 0;
  let travel = 0;
  let teleports = 0;
  let heightChanges = 0;
  let dockChanges = 0;
  let pillChanges = 0;
  const jumpLog: { t: number; dy: number }[] = [];
  for (let index = 1; index < frames.length; index += 1) {
    const before = frames[index - 1];
    const after = frames[index];
    if (!before || !after) continue;
    const common = Object.keys(after.rows).filter((id) => id in before.rows);
    if (common.length === 0 && Object.keys(before.rows).length > 0) {
      teleports += 1;
      jumpLog.push({ t: after.t, dy: Number.NaN });
      continue;
    }
    const shifts = common.map((id) => (after.rows[id] ?? 0) - (before.rows[id] ?? 0)).sort((a, b) => a - b);
    const dy = shifts[Math.floor(shifts.length / 2)] ?? 0;
    if (Math.abs(dy) >= 2) {
      moves += 1;
      travel += Math.abs(dy);
      jumpLog.push({ t: after.t, dy });
    }
    if (Math.abs(dy) >= 40) bigJumps += 1;
    if (after.scrollHeight !== before.scrollHeight) heightChanges += 1;
    if (after.dock !== before.dock) dockChanges += 1;
    if (after.pills !== before.pills) pillChanges += 1;
  }
  const shifts = state.shifts.filter(
    (shift) => !shift.recent && first >= 0 && shift.t >= (state.frames[first]?.t ?? 0),
  );
  return {
    agentId,
    firstContentMs: first < 0 ? null : (state.frames[first]?.t ?? null),
    frames: frames.length,
    layoutShifts: shifts.length,
    cls: Number(shifts.reduce((sum, shift) => sum + shift.value, 0).toFixed(4)),
    moves,
    bigJumps,
    teleports,
    travelPx: Math.round(travel),
    scrollHeightChanges: heightChanges,
    dockHeightChanges: dockChanges,
    pillCountChanges: pillChanges,
    jumpLog: jumpLog.slice(0, 40),
    shiftSources: shifts.slice(0, 20),
  };
}

async function writeVideo(frames: ScreencastFrame[], directory: string, name: string): Promise<string | null> {
  if (frames.length === 0) return null;
  const folder = join(directory, `${name}-frames`);
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });
  const lines: string[] = [];
  for (const [index, frame] of frames.entries()) {
    const file = `frame-${String(index).padStart(4, "0")}.jpg`;
    await writeFile(join(folder, file), frame.data);
    const next = frames[index + 1];
    const duration = next ? Math.max(0.001, next.at - frame.at) : 0.5;
    lines.push(`file '${file}'`, `duration ${duration.toFixed(4)}`);
  }
  lines.push(`file 'frame-${String(frames.length - 1).padStart(4, "0")}.jpg'`);
  await writeFile(join(folder, "list.txt"), `${lines.join("\n")}\n`);
  const video = join(directory, `${name}.mp4`);
  execFileSync(
    "ffmpeg",
    [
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
      "fps=60,scale=trunc(iw/2)*2:trunc(ih/2)*2",
      "-pix_fmt",
      "yuv420p",
      video,
    ],
    { stdio: "inherit" },
  );
  return video;
}

const app = await connectChatEntryApp(values.state ?? join(PROJECT_ROOT, ".openbot-build", "chat-entry", "state.json"));
const { page } = app;
await mkdir(out, { recursive: true });
await setWindowSize(app, Number(values.width ?? "1600"), Number(values.height ?? "1000"));
await openAgent(page, "chief");
if (!values["no-send"]) {
  for (const agentId of BUSY_AGENTS) await markRead(page, agentId, `${agentId}-139`);
  for (const agentId of BUSY_AGENTS) await sendTo(page, agentId, "Keep working on the render path. subagents:3");
  await page.waitForTimeout(8_000);
}
const results = [];
const recorder = await startScreencast(page);
await page.waitForTimeout(300);
const allFrames: { agentId: string; frames: ScreencastFrame[] }[] = [];
await recorder.stop();
const recorded = values.agents ? values.agents.split(",") : [...BUSY_AGENTS];
for (const agentId of recorded) {
  await openAgent(page, "chief");
  await page.waitForTimeout(1_500);
  const row = agentRow(page, await agentName(page, agentId));
  await page.evaluate(PROBE);
  const cast = await startScreencast(page);
  await page.waitForTimeout(100);
  await row.click({ force: true, timeout: 60_000 });
  await page.waitForTimeout(RECORD_MS);
  const state = await page.evaluate<ProbeState>("window.__chatEntryProbe()");
  const frames = await cast.stop();
  allFrames.push({ agentId, frames });
  const result = { ...analyse(agentId, state), longTasks: state.longTasks };
  results.push(result);
  await writeFile(join(out, `${agentId}-probe.json`), `${JSON.stringify(state)}\n`);
  await writeVideo(frames, out, agentId);
  process.stdout.write(
    `${agentId}: first ${result.firstContentMs} ms, CLS ${result.cls} (${result.layoutShifts} shifts), moves ${result.moves}, big jumps ${result.bigJumps}, teleports ${result.teleports}, travel ${result.travelPx} px, height changes ${result.scrollHeightChanges}\n`,
  );
}
const totals = {
  cls: Number(results.reduce((sum, result) => sum + result.cls, 0).toFixed(4)),
  layoutShifts: results.reduce((sum, result) => sum + result.layoutShifts, 0),
  moves: results.reduce((sum, result) => sum + result.moves, 0),
  bigJumps: results.reduce((sum, result) => sum + result.bigJumps, 0),
  teleports: results.reduce((sum, result) => sum + result.teleports, 0),
  travelPx: results.reduce((sum, result) => sum + result.travelPx, 0),
};
await writeFile(join(out, "results.json"), `${JSON.stringify({ totals, results }, null, 2)}\n`);
process.stdout.write(`totals: ${JSON.stringify(totals)}\n`);
await app.close();
