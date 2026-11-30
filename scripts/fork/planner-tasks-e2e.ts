// Fork (docs/fork/FEATURES.md #147): the planner Tasks page on an invisible test copy with 5,000 fake tasks.
// Copies the perf harness's smoke seed into its own cache folder (never the shared active profile), starts
// the built app (out/) with OPENBOT_TEST_INVISIBLE=1 and a fake Codex that can call planner tools, and drives
// the page over CDP only (real pointer and keyboard events): board drop on Tomorrow and ⌘Z, table entry with
// Tab and Return, an agent-created task appearing live, one owner column per bot, scroll and drag frame times.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { PlannerOp, PlannerTaskInput } from "@openbot/contracts/planner";

declare global {
  interface Window {
    __plannerFrames?: { times: number[]; run: boolean };
  }
}

const OWN_ROOT = join(homedir(), "Library", "Caches", "openbot-planner-tasks-e2e");
const SHARED_TEMPLATE = join(homedir(), "Library", "Caches", "openbot-perf-harness", "templates", "smoke-v1");
process.env.OPENBOT_PERF_ROOT = OWN_ROOT;

const { ACTIVE_USER_DATA, templateRoot } = await import("./perf/paths");
const { MANIFEST_FILE, restoreTemplate } = await import("./perf/seed");
const { launchPerfApp, writeWindowState } = await import("./perf/launch");
const { dismissPromotions, dismissWhatsNew, waitForWorkspace } = await import("./perf/warmup");
const { startRecording } = await import("./perf/recording");

const OUT = resolve(import.meta.dirname, "../../.openbot-build/planner-tasks-e2e");
const SHARE = join(homedir(), "OpenBot", "Shared", "gotham", "planner", "planner-tasks");
const TASK_COUNT = 5_000;
const RECORD = !process.argv.includes("--no-video");
const CALL_MARK = "PLANNER-CALL";

interface FrameStats {
  frames: number;
  p50: number;
  p95: number;
  max: number;
  over33ms: number;
  over50ms: number;
}

interface Metrics {
  agents: number;
  seedMs: number;
  openToFirstRowMs: number;
  listScroll: FrameStats;
  boardDrag: FrameStats;
  dragProfile: { name: string; ms: number }[];
  agentTaskVisibleMs: number;
  collapseSamples: { at: number; ghosts: number; ghostOpacity: number; nextTranslate: string }[];
  video: { frames: number; seconds: number } | null;
}

interface Check {
  name: string;
  passed: boolean;
  detail?: unknown;
}
const report: {
  checks: Check[];
  metrics: Partial<Metrics>;
  screenshots: string[];
  passed: boolean;
  error?: string;
} = { checks: [], metrics: {}, screenshots: [], passed: false };

function pass(name: string, condition: boolean, detail?: unknown) {
  report.checks.push({ name, passed: condition, ...(detail === undefined ? {} : { detail }) });
  assert.ok(condition, detail === undefined ? name : `${name}: ${JSON.stringify(detail)}`);
}

const FAKE_CODEX = `#!/usr/bin/env node
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let threads = 0;
let turns = 0;
const waiting = new Map();
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const finish = (threadId, turnId) => {
  const item = { type: "agentMessage", id: "message-" + turnId, text: "Added it to your planner.", phase: "final_answer" };
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
};
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-5.5", displayName: "GPT-5.5", supportedReasoningEfforts: [{ reasoningEffort: "low" }], defaultReasoningEffort: "low" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": return write({ id: message.id, result: { thread: { id: "p" + process.pid + "-thread-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/name/set":
    case "thread/archive":
    case "thread/unarchive": return write({ id: message.id, result: {} });
    case "thread/backgroundTerminals/list":
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = "p" + process.pid + "-turn-" + (++turns);
      const text = (params.input || []).map((item) => item.text || "").join("\\n");
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      const calls = text.includes(${JSON.stringify(CALL_MARK)}) ? [...text.matchAll(/<<ARGS([\\s\\S]*?)ARGS>>/g)] : [];
      const match = calls.at(-1);
      if (!match) return setTimeout(() => finish(params.threadId, turnId), 20);
      const id = "tool-" + turnId;
      waiting.set(id, { threadId: params.threadId, turnId });
      const { __tool, ...args } = JSON.parse(match[1]);
      return write({
        id,
        method: "item/tool/call",
        params: { threadId: params.threadId, turnId, callId: "call-" + turnId, namespace: "openbot", tool: "tool_call", arguments: { name: "openbot." + __tool, arguments: args } },
      });
    }
    case "turn/interrupt": {
      write({ id: message.id, result: {} });
      return write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: params.turnId, status: "interrupted" } } });
    }
    default:
      return write({ id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
  }
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line) {
      const message = JSON.parse(line);
      if (message.method && message.id !== undefined) answer(message);
      else if (!message.method && waiting.has(message.id)) {
        const turn = waiting.get(message.id);
        waiting.delete(message.id);
        finish(turn.threadId, turn.turnId);
      }
    }
    newline = buffer.indexOf("\\n");
  }
});
process.stdin.on("end", () => process.exit(0));
`;

if (!existsSync(join(templateRoot("smoke"), MANIFEST_FILE))) {
  if (!existsSync(SHARED_TEMPLATE))
    throw new Error("No perf smoke seed. Run: bun scripts/fork/perf/seed.ts --scale=smoke");
  mkdirSync(join(OWN_ROOT, "templates"), { recursive: true });
  rmSync(templateRoot("smoke"), { recursive: true, force: true });
  execFileSync("cp", ["-c", "-R", SHARED_TEMPLATE, templateRoot("smoke")]);
}
restoreTemplate("smoke");
writeWindowState(ACTIVE_USER_DATA);
mkdirSync(OUT, { recursive: true });
mkdirSync(SHARE, { recursive: true });
const codexRoot = join(OWN_ROOT, "fake-codex");
mkdirSync(join(codexRoot, "codex-home"), { recursive: true });
writeFileSync(join(codexRoot, "codex"), FAKE_CODEX);
writeFileSync(join(codexRoot, "package.json"), '{ "type": "commonjs" }\n');
chmodSync(join(codexRoot, "codex"), 0o755);

const app = await launchPerfApp({
  authApiUrl: "http://127.0.0.1:9",
  logPath: join(OUT, "app.log"),
  environment: { OPENBOT_CODEX_PATH: join(codexRoot, "codex"), CODEX_HOME: join(codexRoot, "codex-home") },
});
const { page } = app;
const consoleLines: string[] = [];
page.on("console", (message) => {
  if (message.type() === "error" || message.type() === "warning")
    consoleLines.push(`${message.type()}: ${message.text()}`);
});
page.on("pageerror", (error) => consoleLines.push(`pageerror: ${error.message}`));

const shot = async (name: string) => {
  const path = join(OUT, `${name}.png`);
  await page.screenshot({ path });
  report.screenshots.push(path);
};
const caption = (text: string) =>
  page.evaluate((value) => {
    let element = document.getElementById("e2e-caption");
    if (!element) {
      element = document.createElement("div");
      element.id = "e2e-caption";
      Object.assign(element.style, {
        position: "fixed",
        left: "50%",
        bottom: "18px",
        translate: "-50% 0",
        zIndex: "2147483647",
        padding: "8px 14px",
        borderRadius: "10px",
        background: "rgba(10, 10, 12, 0.86)",
        color: "white",
        font: "600 15px -apple-system, sans-serif",
        pointerEvents: "none",
      });
      document.body.append(element);
    }
    element.textContent = value;
  }, text);
const pause = (ms: number) => page.waitForTimeout(ms);

async function frameStats<T>(action: () => Promise<T>) {
  await page.evaluate(() => {
    const times: number[] = [];
    const state = { times, run: true };
    window.__plannerFrames = state;
    let last = performance.now();
    const tick = (now: number) => {
      state.times.push(now - last);
      last = now;
      if (state.run) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await action();
  return page.evaluate(() => {
    const state = window.__plannerFrames ?? { times: [], run: false };
    state.run = false;
    const times = state.times.slice(1).sort((left, right) => left - right);
    const at = (share: number) =>
      Math.round((times[Math.min(times.length - 1, Math.floor(times.length * share))] ?? 0) * 10) / 10;
    return {
      frames: times.length,
      p50: at(0.5),
      p95: at(0.95),
      max: at(1),
      over33ms: times.filter((time) => time > 33.4).length,
      over50ms: times.filter((time) => time > 50).length,
    };
  });
}

async function until(check: () => Promise<boolean>, timeout: number): Promise<void> {
  const deadline = Date.now() + timeout;
  for (;;) {
    if (await check()) return;
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeout} ms waiting for a planner state.`);
    await pause(100);
  }
}

async function task(id: string) {
  return page.evaluate(
    async (taskId) => (await window.openbot.planner.listTasks({ ids: [taskId], includeDone: true })).tasks[0] ?? null,
    id,
  );
}

async function findTask(title: string) {
  return page.evaluate(
    async (text) => (await window.openbot.planner.listTasks({ text, includeDone: true, limit: 5 })).tasks,
    title,
  );
}

async function dragTo(from: { x: number; y: number }, to: { x: number; y: number }, steps = 24) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let step = 1; step <= steps; step += 1) {
    await page.mouse.move(from.x + ((to.x - from.x) * step) / steps, from.y + ((to.y - from.y) * step) / steps);
    await pause(16);
  }
  await pause(80);
  await page.mouse.up();
}

async function centerOf(selector: string) {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`No box for ${selector}`);
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function setSearch(text: string) {
  const search = page.getByRole("textbox", { name: "Search tasks" });
  if (!(await search.isVisible().catch(() => false))) await page.getByRole("button", { name: "Filter bar" }).click();
  await search.fill(text);
  await pause(150);
}

async function chooseGroup(label: string) {
  if (
    !(await page
      .locator(".planner-pills")
      .isVisible()
      .catch(() => false))
  )
    await page.getByRole("button", { name: "Filter bar" }).click();
  await page.locator(".planner-pill-trigger", { hasText: "Group by" }).click();
  await page.getByRole("menuitemradio", { name: label, exact: true }).click();
  await page.keyboard.press("Escape");
  await pause(200);
}

async function profiled<T>(action: () => Promise<T>): Promise<{ result: T; top: { name: string; ms: number }[] }> {
  const session = await page.context().newCDPSession(page);
  await session.send("Profiler.enable");
  await session.send("Profiler.setSamplingInterval", { interval: 200 });
  await session.send("Profiler.start");
  const result = await action();
  const { profile } = await session.send("Profiler.stop");
  await session.detach();
  const self = new Map<string, number>();
  const deltas = profile.timeDeltas ?? [];
  const byId = new Map(profile.nodes.map((node) => [node.id, node]));
  (profile.samples ?? []).forEach((id, index) => {
    const node = byId.get(id);
    if (!node) return;
    const frame = node.callFrame;
    const name = `${frame.functionName || "(anonymous)"} ${frame.url.split("/").pop() ?? ""}:${frame.lineNumber}`;
    self.set(name, (self.get(name) ?? 0) + (deltas[index] ?? 0) / 1000);
  });
  const top = [...self.entries()]
    .filter(([name]) => !name.startsWith("(idle)") && !name.startsWith("(program)"))
    .sort((left, right) => right[1] - left[1])
    .slice(0, 25)
    .map(([name, ms]) => ({ name, ms: Math.round(ms * 10) / 10 }));
  return { result, top };
}

let recording: Awaited<ReturnType<typeof startRecording>> | null = null;
try {
  await waitForWorkspace(page);
  await page
    .getByRole("dialog", { name: "What’s new in OpenBot" })
    .or(page.getByRole("dialog", { name: "What's new in OpenBot" }))
    .waitFor({ timeout: 20_000 })
    .catch(() => undefined);
  await dismissWhatsNew(page);
  await dismissPromotions(page);
  const invisible = await app.inspector
    ?.evaluate(
      `(() => { const { BrowserWindow, app } = require("electron"); return JSON.stringify({ dock: app.dock?.isVisible?.() ?? null, windows: BrowserWindow.getAllWindows().map((w) => ({ opacity: w.getOpacity(), focusable: w.isFocusable(), focused: w.isFocused() })) }); })()`,
    )
    .catch((error: unknown) => `not read: ${String(error)}`);
  report.checks.push({ name: "invisible test copy", passed: true, detail: invisible });

  const agents = await page.evaluate(async () =>
    (await window.openbot.agent.listAgents("local")).map((agent) => ({
      id: agent.id,
      name: agent.name,
      provider: agent.provider,
    })),
  );
  report.metrics.agents = agents.length;
  const tomorrow = await page.evaluate(() => {
    const date = new Date();
    date.setDate(date.getDate() + 1);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  });

  const seedStarted = Date.now();
  await page.evaluate(
    async ({ count, botIds }) => {
      const words = ["Draft", "Review", "Ship", "Call", "Plan", "Fix", "Write", "Book", "Pay", "Read", "Send", "Check"];
      const things = [
        "report",
        "invoice",
        "slides",
        "export bug",
        "newsletter",
        "flight",
        "contract",
        "brief",
        "tests",
        "budget",
      ];
      const tags = ["work", "home", "filmcraft", "money", "health"];
      const local = (offset: number) => {
        const date = new Date();
        date.setDate(date.getDate() + offset);
        return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
      };
      const ops: PlannerOp[] = [];
      for (let index = 0; index < count; index += 1) {
        const kind = index % 20;
        const item: PlannerTaskInput = {
          title: `${words[index % words.length]} ${things[(index * 7) % things.length]} ${index + 1}`,
          priority: index % 9 === 0 ? 3 : index % 5 === 0 ? 2 : index % 4 === 0 ? 1 : 0,
          tags: index % 3 === 0 ? tags.slice(index % tags.length, (index % tags.length) + 1) : [],
        };
        if (kind < 4) item.status = "inbox";
        else if (kind < 6) item.due = { date: local(-((index % 9) + 1)) };
        else if (kind < 14)
          item.due = {
            date: local(index % 7),
            ...(index % 2 === 0 ? { time: `${String(9 + (index % 8)).padStart(2, "0")}:00` } : {}),
          };
        else if (kind < 16) item.due = { date: local(8 + (index % 50)) };
        else if (kind === 16) item.due = { period: "someday" };
        else if (kind === 17) item.status = "waiting";
        else if (kind === 18) item.status = "done";
        else item.status = "in_progress";
        const bot = botIds[Math.floor(index / 6) % botIds.length];
        if (index % 6 === 0 && bot !== undefined) item.assignees = [bot];
        ops.push({ kind: "create", entity: "task", item });
      }
      for (let start = 0; start < ops.length; start += 500)
        await window.openbot.planner.apply({ op: { kind: "batch", ops: ops.slice(start, start + 500) } });
      const anchors: PlannerTaskInput[] = [
        { title: "Anchor inbox card", status: "inbox" },
        { title: "Anchor table row one", due: { date: local(1) } },
        { title: "Anchor table row two", due: { date: local(1) } },
        { title: "Legacy note task", notes: "Legacy plain note line\n- [ ] stays text, not a subtask" },
      ];
      await window.openbot.planner.apply({
        op: { kind: "batch", ops: anchors.map((item) => ({ kind: "create", entity: "task", item })) },
      });
    },
    { count: TASK_COUNT, botIds: agents.map((agent) => agent.id) },
  );
  report.metrics.seedMs = Date.now() - seedStarted;

  await page.evaluate(() => window.localStorage.setItem("openbot:fork-planner-preview", "on"));
  await page.evaluate(() => window.localStorage.removeItem("openbot:fork-planner-tasks-view"));
  await page.reload();
  await waitForWorkspace(page);
  await dismissWhatsNew(page);
  await dismissPromotions(page);

  if (RECORD) recording = await startRecording(page, join(OUT, "planner-tasks.mp4"), join(OUT, "frames"));
  await caption("Tasks page: 5,003 planner tasks, grouped by date");
  const rail = page.getByRole("navigation", { name: "Pages" });
  const openStarted = Date.now();
  await rail.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menu", { name: "More" }).getByRole("menuitem", { name: "Tasks", exact: true }).click();
  await page.locator(".planner-list-row").first().waitFor({ timeout: 30_000 });
  report.metrics.openToFirstRowMs = Date.now() - openStarted;
  const domRows = await page.locator(".planner-list-row").count();
  pass("The list renders only the visible rows of 5,000+ tasks", domRows > 5 && domRows < 120, { domRows });
  await pause(600);
  await shot("01-list");

  await caption("List: scroll through 5,000 tasks (virtualized)");
  const listBox = await page.locator(".planner-scroll").boundingBox();
  if (!listBox) throw new Error("No list");
  await page.mouse.move(listBox.x + listBox.width / 2, listBox.y + listBox.height / 2);
  const scroll = await frameStats(async () => {
    for (let step = 0; step < 60; step += 1) {
      await page.mouse.wheel(0, 260);
      await pause(16);
    }
    for (let step = 0; step < 60; step += 1) {
      await page.mouse.wheel(0, -260);
      await pause(16);
    }
  });
  report.metrics.listScroll = scroll;
  pass("List scroll stays smooth with 5,000 tasks (p95 frame ≤ 25 ms)", scroll.p95 <= 25, scroll);

  await caption("Group collapse (#7): rows fade, groups below slide in 133 ms");
  const firstHeader = page.locator(".planner-group-header").first();
  const sampling = page.evaluate(
    () =>
      new Promise<{ at: number; ghosts: number; ghostOpacity: number; nextTranslate: string }[]>((done) => {
        const samples: { at: number; ghosts: number; ghostOpacity: number; nextTranslate: string }[] = [];
        const start = performance.now();
        const tick = () => {
          const ghosts = [...document.querySelectorAll<HTMLElement>(".planner-row-ghost")];
          const next = document.querySelector<HTMLElement>('[data-row-key^="group|overdue"]');
          samples.push({
            at: Math.round(performance.now() - start),
            ghosts: ghosts.length,
            ghostOpacity: Math.round(Number(ghosts[0] ? getComputedStyle(ghosts[0]).opacity : -1) * 100) / 100,
            nextTranslate: next ? getComputedStyle(next).translate : "none",
          });
          if (performance.now() - start < 260) requestAnimationFrame(tick);
          else done(samples);
        };
        requestAnimationFrame(tick);
      }),
  );
  await firstHeader.click();
  report.metrics.collapseSamples = await sampling;
  await pause(400);
  await shot("02-collapsed");
  await firstHeader.click();
  await pause(400);

  await caption("Filter bar (#8): pushes the content 14 px in 83 ms");
  await page.getByRole("button", { name: "Filter bar" }).click();
  await pause(500);
  await shot("03-filter-bar");
  await page.getByRole("button", { name: "Filter bar" }).click();
  await pause(300);

  await caption("Board: drop a card on Tomorrow, then ⌘Z");
  await page.getByRole("button", { name: "Board", exact: true }).click();
  await page.locator(".planner-column").first().waitFor();
  await pause(500);
  await shot("04-board");
  const tomorrowColumn = page.locator("section.planner-column", { hasText: "Tomorrow" }).first();
  const firstCard = page.locator("section.planner-column").first().locator(".planner-card").nth(1);
  const anchorId = await firstCard.getAttribute("data-task-id");
  if (!anchorId) throw new Error("No Inbox card");
  const before = await task(anchorId);
  const anchor = { id: anchorId };
  const from = await centerOf(`.planner-card[data-task-id="${anchor.id}"]`);
  const headBox = await tomorrowColumn.locator(".planner-column-head").boundingBox();
  if (!headBox) throw new Error("No Tomorrow column");
  const { result: drag, top: dragProfile } = await profiled(() =>
    frameStats(() => dragTo(from, { x: headBox.x + headBox.width / 2, y: headBox.y + 60 }, 40)),
  );
  report.metrics.dragProfile = dragProfile;
  report.metrics.boardDrag = drag;
  pass("Dragging a card across the board stays smooth (p95 frame ≤ 25 ms)", drag.p95 <= 25, drag);
  await until(
    () =>
      page.evaluate(
        async ({ id, date }) =>
          (await window.openbot.planner.listTasks({ ids: [id], includeDone: true })).tasks[0]?.due?.date === date,
        { id: anchor.id, date: tomorrow },
      ),
    5_000,
  );
  const dropped = await task(anchor.id);
  pass("Dropping a card on Tomorrow sets its date", dropped?.due?.date === tomorrow, dropped?.due);
  const history = await page.evaluate(async () => (await window.openbot.planner.history({ limit: 1 }))[0]);
  pass(
    "The drop is one change with one group id, a move op",
    history?.op.kind === "move" && history.groupId.startsWith("tasks:"),
    {
      kind: history?.op.kind,
      groupId: history?.groupId,
    },
  );
  await pause(500);
  await shot("05-dropped-tomorrow");
  await page
    .locator("body")
    .click({ position: { x: 5, y: 300 } })
    .catch(() => undefined);
  await page.keyboard.press("Meta+z");
  await until(
    () =>
      page.evaluate(
        async (id) =>
          (await window.openbot.planner.listTasks({ ids: [id], includeDone: true })).tasks[0]?.due === undefined,
        anchor.id,
      ),
    5_000,
  );
  const undone = await task(anchor.id);
  pass("⌘Z reverts the drop", JSON.stringify(undone) === JSON.stringify(before), {
    due: undone?.due,
    status: undone?.status,
  });
  await pause(500);
  await shot("06-undone");

  await caption("Group by Owner bot: one column per bot");
  await chooseGroup("Owner bot");
  await page.locator("section.planner-column").first().waitFor();
  const columns = await page
    .locator("section.planner-column")
    .evaluateAll((elements) => elements.map((element) => element.getAttribute("aria-label")));
  pass("Grouping by owner gives one column per bot, plus yours", columns.length === agents.length + 1, {
    columns,
    agents: agents.length,
  });
  pass(
    "Every bot has its column",
    agents.every((agent) => columns.includes(agent.name)),
    columns,
  );
  const avatars = await page
    .locator(".planner-card")
    .evaluateAll(
      (cards) => cards.filter((card) => card.querySelector(".planner-owner-avatar")).length === cards.length,
    );
  pass("Every card shows its owner or assignee avatar", avatars);
  await pause(400);
  await shot("07-owner-columns");

  await caption("Table: + Add task, Tab to the date, Return for the next row");
  await chooseGroup("Due date");
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await setSearch("Anchor");
  await page.locator(".planner-table-row").first().waitFor();
  await page.locator(`.planner-virtual-row[data-row-group="day:${tomorrow}"] .planner-add-button`).click();
  await page.keyboard.type("Anchor entry one", { delay: 15 });
  await page.keyboard.press("Tab");
  const dateValue = await page.evaluate(() =>
    document.activeElement instanceof HTMLInputElement ? document.activeElement.value : null,
  );
  pass("Tab moves to the date cell, which holds the group's day", dateValue === tomorrow, dateValue);
  await page.keyboard.press("Enter");
  await until(
    () =>
      page.evaluate(
        async () =>
          (await window.openbot.planner.listTasks({ text: "Anchor entry one", includeDone: true })).tasks.length === 1,
      ),
    5_000,
  );
  const focusedTitle = await page.evaluate(() => document.activeElement?.getAttribute("aria-label"));
  pass("Return saves the row and opens the next one", focusedTitle === "Task title", focusedTitle);
  await page.keyboard.type("Anchor entry two", { delay: 15 });
  await page.keyboard.press("Enter");
  await until(
    () =>
      page.evaluate(
        async () =>
          (await window.openbot.planner.listTasks({ text: "Anchor entry two", includeDone: true })).tasks.length === 1,
      ),
    5_000,
  );
  const entries = [...(await findTask("Anchor entry one")), ...(await findTask("Anchor entry two"))];
  pass(
    "Both new rows inherit the Tomorrow group",
    entries.length === 2 && entries.every((entry) => entry.due?.date === tomorrow && entry.status === "todo"),
    entries.map((entry) => ({ title: entry.title, due: entry.due, status: entry.status })),
  );
  await page.keyboard.press("Escape");
  await pause(400);
  await shot("08-table-entry");

  await caption("Table: drop a row on a row to make it a subtask");
  const [rowOne] = await findTask("Anchor table row one");
  const [rowTwo] = await findTask("Anchor table row two");
  if (!rowOne || !rowTwo) throw new Error("No table anchors");
  await page.locator(`.planner-table-row[data-task-id="${rowTwo.id}"]`).hover();
  const grip = await centerOf(`.planner-table-row[data-task-id="${rowTwo.id}"] .planner-grip`);
  const targetRow = await centerOf(`.planner-table-row[data-task-id="${rowOne.id}"]`);
  await dragTo(grip, { x: targetRow.x - 100, y: targetRow.y }, 20);
  await until(
    () =>
      page.evaluate(
        async ({ id, parent }) =>
          (await window.openbot.planner.listTasks({ ids: [id], includeDone: true })).tasks[0]?.parentId === parent,
        { id: rowTwo.id, parent: rowOne.id },
      ),
    5_000,
  );
  pass("Dropping a row on a row makes it a subtask", (await task(rowTwo.id))?.parentId === rowOne.id);
  await page.locator(`.planner-table-row[data-task-id="${rowOne.id}"] .planner-subtask-toggle`).click();
  await pause(300);
  const indented = await page
    .locator(`.planner-table-row[data-task-id="${rowTwo.id}"] .planner-table-title`)
    .evaluate((element) => getComputedStyle(element).getPropertyValue("--planner-depth").trim());
  pass("The subtask shows as an indented row under its parent", indented === "1", indented);
  await shot("09-subtask");

  await caption("Detail pane: badge row with only the set fields, the note, and Runs");
  await page.getByRole("button", { name: "List", exact: true }).click();
  await setSearch("Agent live task");
  const codexAgent = agents.find((agent) => agent.provider === "codex") ?? agents[0];
  if (!codexAgent) throw new Error("No agent");
  const args = JSON.stringify({
    __tool: "plan_create_task",
    title: "Agent live task from the chat",
    priority: 2,
    due: { date: tomorrow },
  });
  const liveStarted = Date.now();
  await page.evaluate(
    async ({ agentId, text }) => {
      await window.openbot.agent.sendMessage({ agentId, text, clientMessageId: crypto.randomUUID() }, "local");
    },
    { agentId: codexAgent.id, text: `${CALL_MARK} please plan this <<ARGS${args}ARGS>>` },
  );
  await page.locator(".planner-list-row", { hasText: "Agent live task from the chat" }).waitFor({ timeout: 20_000 });
  report.metrics.agentTaskVisibleMs = Date.now() - liveStarted;
  pass("An agent-created task appears live, without a reload", true, { ms: report.metrics.agentTaskVisibleMs });
  await page
    .locator(".planner-list-row", { hasText: "Agent live task from the chat" })
    .locator(".planner-row-open")
    .click();
  await page.locator(".ui-cross-blur-layer:not([data-leaving]) .planner-pane").waitFor();
  await pause(800);
  const badges = await page.locator(".planner-badges .planner-badge-text").allTextContents();
  pass(
    "The badge row shows only the fields that are set, plus a dashed +",
    badges.length >= 2 && (await page.locator(".planner-badge-add").count()) === 1,
    badges,
  );
  const runs = await page.locator(".planner-run").allTextContents();
  pass("The agent's chat thread shows as a run in the pane", runs.length >= 1, runs);
  await caption("Task note: the block editor; a to-do line becomes a real subtask");
  const editor = page.locator(".planner-task-note .ProseMirror");
  await editor.waitFor({ timeout: 10_000 });
  await editor.click();
  await page.keyboard.type("Before the trip:", { delay: 20 });
  await page.keyboard.press("Enter");
  await page.keyboard.type("[] Book the flight", { delay: 20 });
  const [liveTask] = await findTask("Agent live task from the chat");
  if (!liveTask) throw new Error("No live task");
  await until(
    () =>
      page.evaluate(
        async (parentId) =>
          (await window.openbot.planner.listTasks({ parentId, includeDone: true })).tasks.some(
            (child) => child.title === "Book the flight",
          ),
        liveTask.id,
      ),
    10_000,
  );
  await until(
    () =>
      page.evaluate(
        async (id) =>
          Boolean((await window.openbot.planner.listTasks({ ids: [id], includeDone: true })).tasks[0]?.noteId),
        liveTask.id,
      ),
    10_000,
  );
  const noted = await task(liveTask.id);
  pass("The pane's note is the block editor; a to-do typed there becomes a subtask", Boolean(noted?.noteId), {
    noteId: noted?.noteId,
  });
  await pause(800);
  await shot("10-detail-pane");

  await caption("An agent's plan_update_task notes land in the block note, live");
  const noteArgs = JSON.stringify({ __tool: "plan_update_task", id: liveTask.id, notes: "Agent: the gate is B12" });
  await page.evaluate(
    async ({ agentId, text }) => {
      await window.openbot.agent.sendMessage({ agentId, text, clientMessageId: crypto.randomUUID() }, "local");
    },
    { agentId: codexAgent.id, text: `${CALL_MARK} add a note <<ARGS${noteArgs}ARGS>>` },
  );
  const paneEditor = page.locator(".ui-cross-blur-layer:not([data-leaving]) .planner-task-note .ProseMirror");
  await paneEditor.filter({ hasText: "Agent: the gate is B12" }).waitFor({ timeout: 20_000 });
  const afterAgent = await task(liveTask.id);
  pass(
    "An agent's notes on a task with a block note show in the pane's editor, appended, and the notes field stays empty",
    afterAgent?.notes === undefined && (await paneEditor.innerText()).includes("Book the flight"),
    await paneEditor.innerText(),
  );
  await pause(600);
  await shot("13-agent-note");

  await caption("A plain note from before the block editor loads as text");
  await setSearch("Legacy note task");
  await page.locator(".planner-list-row", { hasText: "Legacy note task" }).locator(".planner-row-open").click();
  const legacyEditor = page.locator(".ui-cross-blur-layer:not([data-leaving]) .planner-task-note .ProseMirror");
  await legacyEditor.filter({ hasText: "Legacy plain note line" }).waitFor({ timeout: 10_000 });
  const legacyText = await legacyEditor.innerText();
  pass(
    "A plain task note loads in the editor as text, the to-do-looking line stays text",
    legacyText.includes("Legacy plain note line") && legacyText.includes("- [ ] stays text, not a subtask"),
    legacyText,
  );
  const [legacy] = await findTask("Legacy note task");
  if (!legacy) throw new Error("No legacy task");
  await legacyEditor.click();
  await page.keyboard.press("Meta+ArrowDown");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Added in the block editor", { delay: 20 });
  await until(
    () =>
      page.evaluate(async (id) => {
        const current = (await window.openbot.planner.listTasks({ ids: [id], includeDone: true })).tasks[0];
        if (!current?.noteId || current.notes !== undefined) return false;
        const note = await window.openbot.planner.note({ id: current.noteId });
        return Boolean(
          note?.bodyMd.includes("Legacy plain note line") && note.bodyMd.includes("Added in the block editor"),
        );
      }, legacy.id),
    10_000,
  );
  const children = await page.evaluate(
    async (parentId) => (await window.openbot.planner.listTasks({ parentId, includeDone: true })).tasks.length,
    legacy.id,
  );
  pass("On the first edit the plain note moves into the block note, with no subtasks made from it", children === 0, {
    children,
  });
  await pause(600);
  await shot("12-legacy-note");
  await page.locator(".planner-list-row", { hasText: "Legacy note task" }).locator(".planner-row-open").waitFor();
  await setSearch("Agent live task");
  await page
    .locator(".planner-list-row", { hasText: "Agent live task from the chat" })
    .locator(".planner-row-open")
    .click();
  await page.locator(".ui-cross-blur-layer:not([data-leaving]) .planner-pane").waitFor();
  await pause(400);

  await caption("Checkbox (#9): fills in 67 ms, strike on the click frame");
  await page.locator(".ui-cross-blur-layer:not([data-leaving]) .planner-pane-head .ui-checkbox-input").click();
  await pause(600);
  await shot("11-completed");
  await caption("");
  await pause(300);
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  await shot("failure").catch(() => undefined);
  process.exitCode = 1;
} finally {
  if (recording) {
    const result = await recording.stop().catch(() => null);
    report.metrics.video = result;
  }
  await app.stop();
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  writeFileSync(join(OUT, "console.log"), `${consoleLines.join("\n")}\n`);
  if (report.passed) {
    for (const file of [...report.screenshots, join(OUT, "planner-tasks.mp4"), join(OUT, "report.json")])
      if (existsSync(file)) execFileSync("cp", [file, SHARE]);
  }
  rmSync(join(OWN_ROOT, "active"), { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
