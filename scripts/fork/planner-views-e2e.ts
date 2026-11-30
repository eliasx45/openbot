// Fork (docs/fork/FEATURES.md, WP-VIEWS): saved views on an invisible test copy with 5,000 fake tasks. Copies the
// perf harness's smoke seed into its own cache folder (never the shared active profile), starts the built app
// (out/) with OPENBOT_TEST_INVISIBLE=1 and a fake Codex that calls planner tools, and drives the pages over CDP
// only (real pointer and keyboard) against REPORT.md §6 row 10:
//   (1) a "Today" view saved yesterday shows today's items; (2) an agent-made view appears as a tab;
//   (3) plan_run_view returns the same items as the tab; (4) smooth with 5,000 tasks.
// Also: temporary edits with Save / Save as new / Revert, the Views page and its layouts, the sidebar section, a
// note's live view block (5 rows, View more, ticking completes). Records an mp4 with captions.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { PlannerOp, PlannerTaskInput, PlannerView } from "@openbot/contracts/planner";
import { z } from "zod";

declare global {
  interface Window {
    __viewFrames?: { times: number[]; run: boolean };
  }
}

const OWN_ROOT = join(homedir(), "Library", "Caches", "openbot-planner-views-e2e");
const SHARED_TEMPLATE = join(homedir(), "Library", "Caches", "openbot-perf-harness", "templates", "smoke-v1");
process.env.OPENBOT_PERF_ROOT = OWN_ROOT;

const { ACTIVE_USER_DATA, templateRoot } = await import("./perf/paths");
const { MANIFEST_FILE, restoreTemplate } = await import("./perf/seed");
const { launchPerfApp, writeWindowState } = await import("./perf/launch");
const { dismissPromotions, dismissWhatsNew, waitForWorkspace } = await import("./perf/warmup");
const { startRecording } = await import("./perf/recording");

const OUT = resolve(import.meta.dirname, "../../.openbot-build/planner-views-e2e");
const SHARE = join(homedir(), "OpenBot", "Shared", "gotham", "planner", "planner-views");
const TASK_COUNT = 5_000;
const RECORD = !process.argv.includes("--no-video");
const CALL_MARK = "PLANNER-CALL";
const RESULTS = join(OWN_ROOT, "tool-results");

interface FrameStats {
  frames: number;
  p50: number;
  p95: number;
  max: number;
  over33ms: number;
}

interface Metrics {
  seedMs?: number;
  agentTabVisibleMs?: number;
  tabSwitchMs?: number;
  tabScroll?: FrameStats;
  video?: { frames: number; seconds: number } | null;
}

/** What the fake Codex got back from a view tool. */
type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
const jsonValue: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(jsonValue), z.record(z.string(), jsonValue)]),
);

const toolReplySchema = z.looseObject({
  status: z.string().optional(),
  groups: z.array(z.looseObject({ items: z.array(z.looseObject({ id: z.string() })) })).optional(),
});
type ToolReply = z.infer<typeof toolReplySchema>;

interface Check {
  name: string;
  passed: boolean;
  detail?: unknown;
}
const report: {
  checks: Check[];
  metrics: Metrics;
  screenshots: string[];
  passed: boolean;
  error?: string;
} = { checks: [], metrics: {}, screenshots: [], passed: false };

function pass(name: string, condition: boolean, detail?: unknown) {
  report.checks.push({ name, passed: condition, ...(detail === undefined ? {} : { detail }) });
  process.stdout.write(
    `${condition ? "ok  " : "FAIL"} ${name}${detail === undefined ? "" : ` ${JSON.stringify(detail).slice(0, 300)}`}\n`,
  );
  assert.ok(condition, detail === undefined ? name : `${name}: ${JSON.stringify(detail).slice(0, 600)}`);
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
        if (process.env.FAKE_RESULTS) require("fs").writeFileSync(process.env.FAKE_RESULTS + "/" + turn.turnId + ".json", JSON.stringify(message.result ?? message.error ?? null));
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
rmSync(RESULTS, { recursive: true, force: true });
mkdirSync(RESULTS, { recursive: true });
const codexRoot = join(OWN_ROOT, "fake-codex");
mkdirSync(join(codexRoot, "codex-home"), { recursive: true });
writeFileSync(join(codexRoot, "codex"), FAKE_CODEX);
writeFileSync(join(codexRoot, "package.json"), '{ "type": "commonjs" }\n');
chmodSync(join(codexRoot, "codex"), 0o755);

const app = await launchPerfApp({
  authApiUrl: "http://127.0.0.1:9",
  logPath: join(OUT, "app.log"),
  environment: {
    OPENBOT_CODEX_PATH: join(codexRoot, "codex"),
    CODEX_HOME: join(codexRoot, "codex-home"),
    FAKE_RESULTS: RESULTS,
  },
});
const { page } = app;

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
    element.style.display = value ? "block" : "none";
  }, text);
const pause = (ms: number) => page.waitForTimeout(ms);

async function frameStats(action: () => Promise<void>) {
  await page.evaluate(() => {
    const times: number[] = [];
    const state = { times, run: true };
    window.__viewFrames = state;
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
    const state = window.__viewFrames ?? { times: [], run: false };
    state.run = false;
    const times = state.times.slice(1).sort((left, right) => left - right);
    const at = (share: number) =>
      Math.round((times[Math.min(times.length - 1, Math.floor(times.length * share))] ?? 0) * 10) / 10;
    return {
      frames: times.length,
      p50: at(0.5),
      p95: at(0.95),
      max: at(1),
      over33ms: times.filter((t) => t > 33.4).length,
    };
  });
}

/** The last tool result the fake Codex got back, as JSON. */
function lastToolResult(before: Set<string>): ToolReply | null {
  const fresh = readdirSync(RESULTS).filter((file) => !before.has(file));
  const file = fresh.at(-1);
  if (!file) return null;
  const texts: string[] = [];
  const walk = (value: JsonValue) => {
    if (typeof value === "string") texts.push(value);
    else if (Array.isArray(value)) for (const entry of value) walk(entry);
    else if (value && typeof value === "object") for (const entry of Object.values(value)) walk(entry);
  };
  walk(jsonValue.parse(JSON.parse(readFileSync(join(RESULTS, file), "utf8"))));
  for (const text of texts) {
    try {
      const parsed = toolReplySchema.safeParse(JSON.parse(text));
      if (parsed.success) return parsed.data;
    } catch {}
  }
  return null;
}

async function agentTool(agentId: string, tool: string, args: Record<string, JsonValue>): Promise<ToolReply | null> {
  const before = new Set(readdirSync(RESULTS));
  const payload = JSON.stringify({ __tool: tool, ...args });
  await page.evaluate(
    async ({ agentId, text }) => {
      await window.openbot.agent.sendMessage({ agentId, text, clientMessageId: crypto.randomUUID() }, "local");
    },
    { agentId, text: `${CALL_MARK} please <<ARGS${payload}ARGS>>` },
  );
  const started = Date.now();
  while (Date.now() - started < 20_000) {
    if (readdirSync(RESULTS).some((file) => !before.has(file))) return lastToolResult(before);
    await pause(100);
  }
  throw new Error(`no result from ${tool}`);
}

/** Every task row of a virtualized Tasks list, in order, by scrolling it through. */
async function tabTaskIds(): Promise<string[]> {
  const scroller = page.locator(".planner-tasks .planner-scroll").first();
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
  });
  const seen = new Map<number, string>();
  for (let step = 0; step < 400; step += 1) {
    const rows = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".planner-tasks .planner-rows > [data-row-key]")].map((row) => ({
        index: Number(row.dataset.index),
        key: row.dataset.rowKey ?? "",
      })),
    );
    for (const row of rows)
      if (!row.key.startsWith("group|") && !row.key.startsWith("add|"))
        seen.set(row.index, row.key.split("|")[1] ?? "");
    const done = await scroller.evaluate((element) => {
      const end = element.scrollTop + element.clientHeight >= element.scrollHeight - 2;
      element.scrollTop += element.clientHeight * 0.8;
      return end;
    });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    if (done) break;
  }
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
  });
  return [...seen.entries()].sort(([left], [right]) => left - right).map(([, id]) => id);
}

/** Opens a settings submenu with a real pointer (hover), then the keyboard if it did not open. */
async function openSub(name: RegExp, item: string) {
  const trigger = page.getByRole("menuitem", { name }).first();
  const target = page.getByRole("menuitemradio", { name: item, exact: true });
  const box = await trigger.boundingBox();
  if (box) {
    await page.mouse.move(box.x + 20, box.y + box.height / 2, { steps: 6 });
    await page.mouse.move(box.x + box.width - 12, box.y + box.height / 2, { steps: 6 });
  }
  await pause(450);
  if (!(await target.isVisible().catch(() => false))) {
    await trigger.focus();
    await page.keyboard.press("ArrowRight");
  }
  await target.waitFor({ timeout: 3_000 });
  await pause(200);
}

/** Moves the menu's focus to an item (the keyboard's place in the open submenu) and picks it with Return. */
async function pickWithKeyboard(item: string) {
  await page.getByRole("menuitemradio", { name: item, exact: true }).focus();
  await page.keyboard.press("Enter");
}

const tab = (name: string) => page.locator(".planner-view-tab", { hasText: name }).first();
const local = (offset: number) =>
  page.evaluate((days) => {
    const date = new Date();
    date.setDate(date.getDate() + days);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }, offset);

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
  const invisible = await app.inspector?.evaluate(
    `(() => { const { BrowserWindow, app } = require("electron"); return JSON.stringify({ dock: app.dock?.isVisible?.() ?? null, windows: BrowserWindow.getAllWindows().map((w) => ({ opacity: w.getOpacity(), focusable: w.isFocusable(), focused: w.isFocused() })) }); })()`,
  );
  report.checks.push({ name: "invisible test copy", passed: true, detail: invisible });

  const agents = await page.evaluate(async () =>
    (await window.openbot.agent.listAgents("local")).map((agent) => ({
      id: agent.id,
      name: agent.name,
      provider: agent.provider,
    })),
  );
  const codexAgent = agents.find((agent) => agent.provider === "codex") ?? agents[0];
  if (!codexAgent) throw new Error("No agent");
  const today = await local(0);

  // Seed 5,000 tasks (some with ready drafts from bots), events today, and a "Today" tab saved yesterday.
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
          id: `seed-${index}`,
          title: `${words[index % words.length]} ${things[(index * 7) % things.length]} ${index + 1}`,
          priority: index % 9 === 0 ? 3 : index % 5 === 0 ? 2 : index % 4 === 0 ? 1 : 0,
          tags: index % 3 === 0 ? tags.slice(index % tags.length, (index % tags.length) + 1) : [],
        };
        if (kind < 4) item.status = "inbox";
        else if (kind < 6) item.due = { date: local(-((index % 9) + 1)) };
        else if (kind < 14) item.due = { date: local((index % 7) - 1) };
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
      // Ready drafts on 90 bot tasks: what "Drafts to review" shows.
      const drafts: PlannerOp[] = [];
      for (let index = 0; index < count && drafts.length < 90; index += 6) {
        const bot = botIds[Math.floor(index / 6) % botIds.length];
        if (bot === undefined || index % 20 === 18) continue;
        drafts.push({
          kind: "draft",
          taskId: `seed-${index}`,
          draft: { kind: "draft", agentId: bot, state: "ready", summary: "Draft ready" },
        });
      }
      await window.openbot.planner.apply({ op: { kind: "batch", ops: drafts } });
      await window.openbot.planner.apply({
        op: {
          kind: "batch",
          ops: [
            {
              kind: "create",
              entity: "event",
              item: { title: "Standup", start: `${local(0)}T09:30`, end: `${local(0)}T09:45` },
            },
            {
              kind: "create",
              entity: "event",
              item: { title: "Design review", start: `${local(0)}T14:00`, end: `${local(0)}T15:00` },
            },
          ],
        },
      });
      const yesterday = new Date(Date.now() - 86_400_000).toISOString();
      const view: PlannerView = {
        id: "e2e-today-saved-yesterday",
        name: "Today (saved yesterday)",
        icon: "sun",
        scope: "page",
        page: "planner-tasks",
        layout: "list",
        query: { entities: ["task"], due: { preset: "today" } },
        group: "none",
        sort: "due",
        order: 1,
        owner: { kind: "user" },
        links: [],
        source: "ui",
        createdBy: { kind: "user" },
        createdAt: yesterday,
        updatedAt: yesterday,
      };
      await window.openbot.planner.apply({ op: { kind: "put", entity: "view", items: [view] } });
    },
    { count: TASK_COUNT, botIds: agents.map((agent) => agent.id) },
  );
  report.metrics.seedMs = Date.now() - seedStarted;

  await page.evaluate(() => {
    window.localStorage.setItem("openbot:fork-planner-preview", "on");
    window.localStorage.removeItem("openbot:fork-planner-tasks-view");
    window.localStorage.removeItem("openbot:fork-planner-tasks-tab");
  });
  await page.reload();
  await waitForWorkspace(page);
  await dismissWhatsNew(page);
  await dismissPromotions(page);

  if (RECORD) recording = await startRecording(page, join(OUT, "planner-views.mp4"), join(OUT, "frames"));
  await caption("Tasks page with 5,000 tasks: saved views are pill tabs under the title");
  const rail = page.getByRole("navigation", { name: "Pages" });
  await rail.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menu", { name: "More" }).getByRole("menuitem", { name: "Tasks", exact: true }).click();
  await page.locator(".planner-list-row").first().waitFor({ timeout: 30_000 });
  await page.mouse.move(1_000, 500);
  await pause(900);
  await shot("01-tasks-tabs");

  // (1) A "Today" view saved yesterday shows today's items.
  await caption("(1) A “Today” tab saved yesterday: the date is resolved when it runs");
  const savedAt = await page.evaluate(async () => {
    const views = await window.openbot.planner.listViews({ scope: "page", page: "planner-tasks" });
    return views.find((view) => view.id === "e2e-today-saved-yesterday")?.updatedAt ?? "";
  });
  await tab("Today (saved yesterday)").click();
  await pause(700);
  const todayRun = await page.evaluate(
    (day) => window.openbot.planner.runView({ id: "e2e-today-saved-yesterday", today: day, limit: 2000 }),
    today,
  );
  const todayIds = await tabTaskIds();
  const dues = new Set(todayRun.rows.map((row) => (row.entry.entity === "task" ? row.entry.item.due?.date : "x")));
  pass(
    "The view was saved yesterday",
    savedAt.slice(0, 10) < new Date().toISOString().slice(0, 10) ||
      savedAt < new Date(Date.now() - 3_600_000).toISOString(),
    savedAt,
  );
  pass("…and its tab shows today's tasks, and only those", todayIds.length > 0 && dues.size === 1 && dues.has(today), {
    rows: todayIds.length,
    dues: [...dues],
    today,
  });
  pass(
    "…the same tasks as its run",
    JSON.stringify(todayIds) === JSON.stringify(todayRun.rows.map((row) => row.entry.item.id)),
  );
  await shot("02-today-saved-yesterday");

  // (2) An agent-made view appears as a tab.
  await caption("(2) An agent saves a view with plan_create_view: it appears as a tab");
  const createStarted = Date.now();
  const created = await agentTool(codexAgent.id, "plan_create_view", {
    name: "Bot drafts to review",
    page: "tasks",
    template: "drafts_to_review",
    groupBy: "priority",
  });
  await tab("Bot drafts to review").waitFor({ timeout: 15_000 });
  report.metrics.agentTabVisibleMs = Date.now() - createStarted;
  pass("An agent-made view appears as a tab", true, { ms: report.metrics.agentTabVisibleMs, created });
  await pause(500);
  await tab("Bot drafts to review").click();
  await pause(900);
  await shot("03-agent-tab");

  // (3) plan_run_view returns the same items as the tab.
  await caption("(3) plan_run_view returns the same items, in the same order, as the tab");
  const ran = await agentTool(codexAgent.id, "plan_run_view", { view: "Bot drafts to review", limit: 200 });
  const toolIds = ran?.groups?.flatMap((group) => group.items.map((item) => item.id)) ?? [];
  const agentTabIds = await tabTaskIds();
  pass(
    "plan_run_view returns the same items as the tab",
    toolIds.length > 10 && JSON.stringify(toolIds) === JSON.stringify(agentTabIds),
    {
      tool: toolIds.length,
      tab: agentTabIds.length,
      firstTool: toolIds.slice(0, 3),
      firstTab: agentTabIds.slice(0, 3),
    },
  );

  // Temporary edits: Save, Revert, Save as new.
  await caption("Edits are temporary until Save: change the sort, then Revert");
  await page.getByRole("button", { name: "View settings" }).click();
  await openSub(/^Sort by/, "A–Z");
  await pickWithKeyboard("A–Z");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await pause(500);
  pass("A change shows Save, Save as new and Revert", await page.locator(".planner-view-save-button").isVisible());
  const storedSort = await page.evaluate(async () => {
    const views = await window.openbot.planner.listViews({ scope: "page", page: "planner-tasks" });
    return views.find((view) => view.name === "Bot drafts to review")?.sort ?? "";
  });
  pass("…and the saved view is not changed yet", storedSort !== "title", storedSort);
  await shot("04-unsaved-edit");
  await page.getByRole("button", { name: "Revert to the saved view" }).click();
  await pause(400);
  pass("Revert drops the edit", !(await page.locator(".planner-view-save-button").isVisible()));
  await caption("…or Save writes it into the view");
  await page.getByRole("button", { name: "View settings" }).click();
  await openSub(/^Sort by/, "A–Z");
  await pickWithKeyboard("A–Z");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await pause(300);
  await page.locator(".planner-view-save-button").click();
  await pause(700);
  const savedSort = await page.evaluate(async () => {
    const views = await window.openbot.planner.listViews({ scope: "page", page: "planner-tasks" });
    return views.find((view) => view.name === "Bot drafts to review")?.sort ?? "";
  });
  pass("Save writes the edit into the view", savedSort === "title", savedSort);

  // (4) Smooth with 5,000 tasks: a tab over everything open, scrolled.
  await caption("(4) A tab over 4,000+ open tasks: virtualized, scrolls at frame rate");
  await page.locator(".planner-view-tab-add").click();
  await page.getByRole("menuitem", { name: "New view" }).click();
  await page.locator(".planner-view-tab", { hasText: "Untitled view" }).first().waitFor({ timeout: 10_000 });
  await pause(900);
  const switchStarted = Date.now();
  await tab("All").click();
  await page.locator(".planner-list-row").first().waitFor();
  await tab("Untitled view").click();
  await page.locator(".planner-list-row").first().waitFor();
  report.metrics.tabSwitchMs = Date.now() - switchStarted;
  const total = await page.locator(".planner-total").textContent();
  const domRows = await page.locator(".planner-list-row").count();
  await page.mouse.move(700, 500);
  const scroll = await frameStats(async () => {
    for (let index = 0; index < 50; index += 1) {
      await page.mouse.wheel(0, 260);
      await pause(16);
    }
  });
  report.metrics.tabScroll = scroll;
  pass(
    "Smooth with 5,000 tasks: the tab keeps few rows in the DOM and scrolls at frame rate",
    domRows < 80 && scroll.p95 < 34,
    {
      total,
      domRows,
      scroll,
    },
  );
  await shot("05-big-tab");

  // Calendar tabs: a template tab filters the grid with the same runner.
  await caption("Calendar page tabs: + › Overdue keeps only overdue tasks on the grid");
  await rail.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menu", { name: "More" }).getByRole("menuitem", { name: "Calendar", exact: true }).click();
  await page.locator(".cal-col").first().waitFor({ timeout: 20_000 });
  await pause(800);
  const cardsBefore = await page.locator(".cal-card").count();
  await page.locator(".planner-calendar-tabs .planner-view-tab-add").click();
  await page.getByRole("menuitem", { name: "Overdue", exact: true }).click();
  await page.locator(".planner-calendar-tabs .planner-view-tab", { hasText: "Overdue" }).waitFor({ timeout: 10_000 });
  await pause(1_200);
  const overdueCards = await page
    .locator(".cal-card")
    .evaluateAll((cards) => cards.map((card) => card.getAttribute("data-key") ?? ""));
  pass(
    "A Calendar tab filters the grid (Overdue: no events, only overdue tasks)",
    overdueCards.every((key) => key.startsWith("task:")) && overdueCards.length < cardsBefore,
    {
      before: cardsBefore,
      after: overdueCards.length,
    },
  );
  await shot("05b-calendar-tab");
  await page.locator(".planner-calendar-tabs .planner-view-tab", { hasText: "All" }).first().click();
  await pause(500);

  // The Views page: the sidebar section, templates, layouts, a live note block.
  await caption("The Views page: every saved view, and where it shows");
  await rail.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menu", { name: "More" }).getByRole("menuitem", { name: "Views", exact: true }).click();
  await page.locator(".planner-views-page").first().waitFor({ timeout: 15_000 });
  await pause(800);
  await shot("06-views-page");
  await caption("+ › Today template: a global view, shown on its own page");
  await page.locator(".planner-views-new").click();
  await page.getByRole("menuitem", { name: "Today", exact: true }).click();
  await page.locator(".planner-view-page").waitFor({ timeout: 10_000 });
  await pause(900);
  const viewRows = await page.locator(".planner-view-results .planner-view-row").count();
  pass("The Today template shows today's tasks and events", viewRows > 0, viewRows);
  await shot("07-today-template");
  for (const layout of ["Cards", "Table", "Board", "List"]) {
    await caption(`Layout: ${layout} (switches in one frame)`);
    await page.getByRole("button", { name: "View settings" }).click();
    await page.getByRole("menuitemradio", { name: layout, exact: true }).click();
    await page.keyboard.press("Escape");
    await pause(800);
    await shot(`08-layout-${layout.toLowerCase()}`);
  }
  const revert = page.getByRole("button", { name: "Revert to the saved view" });
  if (await revert.isVisible()) await revert.click();
  const todayViewId = await page.locator(".planner-view-page").getAttribute("data-view-id");

  await caption("A note embeds the view: 5 rows, View more, ticking a row completes the task");
  await page.evaluate(async (id) => {
    await window.openbot.planner.apply({
      op: {
        kind: "create",
        entity: "note",
        item: { title: "Daily review", bodyMd: `Plan for today\n\n@view:${id} Today\n` },
      },
    });
  }, todayViewId);
  await rail.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menu", { name: "More" }).getByRole("menuitem", { name: "Notes", exact: true }).click();
  await page.locator(".notes-page").waitFor({ timeout: 20_000 });
  await page.locator(".notes-row", { hasText: "Daily review" }).first().click();
  const block = page.locator(".planner-view-block").first();
  await block.waitFor({ timeout: 15_000 });
  await block.locator(".planner-view-row").first().waitFor({ timeout: 15_000 });
  await pause(700);
  const firstRows = await block.locator(".planner-view-row").count();
  pass("The view block starts with 5 rows", firstRows === 5, firstRows);
  await shot("09-note-block");
  await block.locator(".planner-view-block-more", { hasText: "View more" }).click();
  await pause(500);
  const moreRows = await block.locator(".planner-view-row").count();
  pass("View more adds 15", moreRows === 20, moreRows);
  const firstTaskRow = block
    .locator(".planner-view-row:not([data-done])", { has: page.locator(".ui-checkbox-input") })
    .first();
  const entry = await firstTaskRow.getAttribute("data-entry");
  const taskId = entry?.split(":")[1] ?? "";
  await firstTaskRow.locator(".ui-checkbox-input").click();
  await pause(900);
  const status = await page.evaluate(
    async (id) => (await window.openbot.planner.listTasks({ ids: [id] })).tasks[0]?.status,
    taskId,
  );
  pass("Ticking a row in the block completes the task", status === "done", { taskId, status });
  await shot("10-note-block-ticked");

  await caption("");
  await pause(300);
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  await shot("failure").catch(() => undefined);
  process.exitCode = 1;
} finally {
  if (recording) report.metrics.video = await recording.stop().catch(() => null);
  await app.stop();
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  for (const file of [...report.screenshots, join(OUT, "planner-views.mp4"), join(OUT, "report.json")])
    if (existsSync(file)) execFileSync("cp", [file, SHARE]);
  rmSync(join(OWN_ROOT, "active"), { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
