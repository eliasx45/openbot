// Fork (docs/fork/FEATURES.md, WP-UNDO): the "Undo everything" acceptance checks (REPORT.md §6 row 8) on an
// invisible test copy with fake data: the built app (out/) with OPENBOT_TEST_INVISIBLE=1 on a copy of the perf
// smoke seed, 5,000 planner tasks, a fake Codex that makes several tool calls in one turn, a fake EventKit store
// (OPENBOT_FORK_EVENTKIT_FAKE: the Mac's real reminders are never read). Real keys and pointer over CDP; the macOS
// Edit menu through Electron's menu API in the main process (CDP keys never reach the native menu).
//
//   bun run build && bunx tsx scripts/fork/planner-undo-e2e.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { PlannerTask, PlannerTaskInput } from "@openbot/contracts/planner";

const OWN_ROOT = join(homedir(), "Library", "Caches", "openbot-planner-undo-e2e");
const SHARED_TEMPLATE = join(homedir(), "Library", "Caches", "openbot-perf-harness", "templates", "smoke-v1");
process.env.OPENBOT_PERF_ROOT = OWN_ROOT;

const { ACTIVE_USER_DATA, templateRoot } = await import("./perf/paths");
const { restoreTemplate } = await import("./perf/seed");
const { launchPerfApp, writeWindowState } = await import("./perf/launch");
const { dismissPromotions, dismissWhatsNew, waitForWorkspace } = await import("./perf/warmup");
const { startRecording } = await import("./perf/recording");

const OUT = resolve(import.meta.dirname, "../../.openbot-build/planner-undo-e2e");
const VIDEO_DIR = process.env.OPENBOT_UNDO_VIDEO_DIR ?? OUT;
const AGENT = "perf-agent-002";
const CALL_MARK = "UNDO-CALLS";
const work = join(OWN_ROOT, "work");
const fakeCodex = join(work, "codex");
const fakeLog = join(work, "codex.jsonl");
const FAKE_EVENTKIT = join(work, "fake-eventkit.json");

const report: {
  checks: { name: string; passed: boolean; detail?: string }[];
  measures: Record<string, number | string>;
  screenshots: string[];
  video?: string;
  passed: boolean;
  error?: string;
} = { checks: [], measures: {}, screenshots: [], passed: false };

function pass(name: string, condition: boolean, detail?: string) {
  report.checks.push({ name, passed: condition, ...(detail ? { detail } : {}) });
  process.stdout.write(`${condition ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}\n`);
  assert.ok(condition, detail ? `${name}: ${detail}` : name);
}

// A fake Codex: a message with <<CALLS[...]CALLS>> runs each call in order in ONE turn (one agent reply).
const FAKE_CODEX = `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const LOG = ${JSON.stringify(fakeLog)};
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let threads = 0;
let turns = 0;
const prefix = "p" + process.pid + "-";
const waiting = new Map();
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const log = (entry) => appendFileSync(LOG, JSON.stringify(entry) + "\\n");
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const finish = (threadId, turnId) => {
  const item = { type: "agentMessage", id: "message-" + turnId, text: "Done.", phase: "final_answer" };
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
};
const callNext = (turn) => {
  const next = turn.calls.shift();
  if (!next) return finish(turn.threadId, turn.turnId);
  const id = "tool-" + turn.turnId + "-" + turn.calls.length;
  const { __tool, __tag, ...args } = next;
  waiting.set(id, { ...turn, tag: __tag });
  write({
    id,
    method: "item/tool/call",
    params: {
      threadId: turn.threadId,
      turnId: turn.turnId,
      callId: "call-" + id,
      namespace: "openbot",
      tool: "tool_call",
      arguments: { name: "openbot." + __tool, arguments: args },
    },
  });
};
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-5.5", displayName: "GPT-5.5" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": return write({ id: message.id, result: { thread: { id: prefix + "thread-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = prefix + "turn-" + (++turns);
      const text = (params.input || []).map((item) => item.text || "").join("\\n");
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      const match = text.includes(${JSON.stringify(CALL_MARK)}) ? [...text.matchAll(/<<CALLS([\\s\\S]*?)CALLS>>/g)].at(-1) : null;
      if (!match) return setTimeout(() => finish(params.threadId, turnId), 20);
      return callNext({ threadId: params.threadId, turnId, calls: JSON.parse(match[1]) });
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
        log({ tag: turn.tag, turnId: turn.turnId, at: Date.now(), result: message.result ?? null, error: message.error ?? null });
        callNext(turn);
      }
    }
    newline = buffer.indexOf("\\n");
  }
});
process.stdin.on("end", () => process.exit(0));
`;

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

interface ToolLog {
  tag: string;
  turnId: string;
  at: number;
  result: { success: boolean; contentItems: { type: string; text: string }[] } | null;
  error: unknown;
}

function toolLogs(): ToolLog[] {
  if (!existsSync(fakeLog)) return [];
  return readFileSync(fakeLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function waitFor<T>(
  label: string,
  read: () => Promise<T | null | undefined | false> | T | null | undefined | false,
  timeoutMs = 20_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 40));
  }
}

const pad = (value: number) => String(value).padStart(2, "0");
const localDay = (offset: number) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

function seedEventKit(): void {
  const list = (id: string, title: string, isDefault: boolean) => ({
    id,
    title,
    color: "#1badf8",
    account: "iCloud",
    writable: true,
    isDefault,
  });
  writeFileSync(
    FAKE_EVENTKIT,
    `${JSON.stringify(
      {
        access: { event: "fullAccess", reminder: "fullAccess" },
        grant: "fullAccess",
        calendars: [list("home", "Home", true)],
        lists: [list("todo", "Reminders", true)],
        events: [],
        reminders: [
          {
            id: "r-dentist",
            calendarId: "todo",
            title: "Dentist",
            completed: false,
            priority: 0,
            due: { date: localDay(1) },
          },
        ],
      },
      null,
      2,
    )}\n`,
  );
}

if (!existsSync(join(templateRoot("smoke"), "perf-seed-manifest.json"))) {
  if (!existsSync(SHARED_TEMPLATE))
    throw new Error("No perf smoke seed. Run: bun scripts/fork/perf/seed.ts --scale=smoke");
  mkdirSync(join(OWN_ROOT, "templates"), { recursive: true });
  execFileSync("cp", ["-c", "-R", SHARED_TEMPLATE, templateRoot("smoke")]);
}
restoreTemplate("smoke");
writeWindowState(ACTIVE_USER_DATA);
rmSync(work, { recursive: true, force: true });
mkdirSync(join(work, "codex-home"), { recursive: true });
writeFileSync(fakeCodex, FAKE_CODEX, { mode: 0o755 });
writeFileSync(join(work, "package.json"), '{ "type": "commonjs" }\n');
writeFileSync(fakeLog, "");
seedEventKit();
mkdirSync(OUT, { recursive: true });
mkdirSync(VIDEO_DIR, { recursive: true });

const app = await launchPerfApp({
  authApiUrl: "http://127.0.0.1:9",
  logPath: join(OUT, "app.log"),
  environment: {
    OPENBOT_CODEX_PATH: fakeCodex,
    CODEX_HOME: join(work, "codex-home"),
    OPENBOT_FORK_EVENTKIT_FAKE: FAKE_EVENTKIT,
  },
});
const { page } = app;
page.setDefaultTimeout(20_000);
let shotIndex = 0;
const shot = async (name: string) => {
  const path = join(OUT, `${pad(++shotIndex)}-${name}.png`);
  await page.screenshot({ path });
  report.screenshots.push(path);
};
const pause = (ms: number) => page.waitForTimeout(ms);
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
        color: "#fff",
        font: "600 14px -apple-system, sans-serif",
        pointerEvents: "none",
      });
      document.body.append(element);
    }
    element.textContent = value;
  }, text);

let callIndex = 0;
/** One bot reply that makes all these tool calls (one agent turn). */
async function botTurn(calls: { tool: string; args: { [key: string]: Json } }[]): Promise<ToolLog[]> {
  const tags = calls.map(() => `call-${++callIndex}`);
  const payload = JSON.stringify(calls.map((call, index) => ({ __tool: call.tool, __tag: tags[index], ...call.args })));
  await page.evaluate(
    ({ agentId, text }) =>
      window.openbot.agent.sendMessage({ agentId, text, attachmentDraftIds: [] }, "local").then(() => true),
    { agentId: AGENT, text: `${CALL_MARK} please <<CALLS${payload}CALLS>>` },
  );
  const logs = await waitFor(
    "the bot's tool results",
    () => {
      const found = tags.flatMap((tag) => toolLogs().filter((log) => log.tag === tag));
      return found.length === tags.length ? found : null;
    },
    60_000,
  );
  for (const log of logs)
    if (!log.result?.success)
      throw new Error(
        `tool failed: ${log.result?.contentItems.map((item) => item.text).join("") ?? JSON.stringify(log.error)}`,
      );
  return logs;
}

const tasksById = (ids: readonly string[]): Promise<PlannerTask[]> =>
  page.evaluate(
    (list) => window.openbot.planner.listTasks({ ids: [...list], limit: 200 }).then((page) => page.tasks),
    ids,
  );
const statuses = async (ids: readonly string[]) => {
  const tasks = await tasksById(ids);
  return ids.map((id) => tasks.find((task) => task.id === id)?.status ?? "gone");
};
const toastText = () =>
  page.evaluate(() =>
    [...document.querySelectorAll("[data-sonner-toast]")].map((toast) => toast.textContent ?? "").join(" | "),
  );
const blur = () =>
  page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  });
const menuClick = (id: "undo" | "redo") =>
  app.inspector?.evaluate(
    `(() => { const { Menu, BrowserWindow } = require("electron"); const item = Menu.getApplicationMenu()?.getMenuItemById(${JSON.stringify(id)}); if (!item) return "missing"; item.click(undefined, BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().includes("index.html")) ?? BrowserWindow.getAllWindows()[0]); return item.label; })()`,
  );

const rail = page.getByRole("navigation", { name: "Pages" });
let recording: Awaited<ReturnType<typeof startRecording>> | null = null;

try {
  await waitForWorkspace(page);
  await page
    .getByRole("dialog", { name: /What.s new in OpenBot/u })
    .waitFor({ timeout: 15_000 })
    .catch(() => undefined);
  await dismissWhatsNew(page);
  await dismissPromotions(page);
  const windows = await app.inspector
    ?.evaluate(
      `(() => { const { BrowserWindow } = require("electron"); return BrowserWindow.getAllWindows().map((w) => ({ opacity: w.getOpacity(), focused: w.isFocused(), visible: w.isVisible() })); })()`,
    )
    .catch((error: unknown) => `not read: ${String(error)}`);
  report.measures.windows = JSON.stringify(windows);

  // Fake data: 5,000 tasks, then three tasks the bot owns and may complete, and two the user owns.
  const seedStarted = Date.now();
  const ids = await page.evaluate(
    async ({ count, agentId }) => {
      const ops = Array.from({ length: count }, (_, index) => ({
        kind: "create" as const,
        entity: "task" as const,
        item: { title: `Seeded task ${index + 1}`, ...(index % 3 === 0 ? { status: "todo" as const } : {}) },
      }));
      for (let start = 0; start < ops.length; start += 500)
        await window.openbot.planner.apply({ op: { kind: "batch", ops: ops.slice(start, start + 500) } });
      const created: string[] = [];
      const items: PlannerTaskInput[] = [
        ...["Buy milk", "Call Anna", "Send invoice"].map(
          (title): PlannerTaskInput => ({
            title,
            status: "todo",
            owner: { kind: "agent", agentId },
            autonomy: "owner_may_complete",
          }),
        ),
        { title: "Book flights", status: "todo" },
        { title: "Renew passport", status: "todo" },
      ];
      for (const item of items) {
        const result = await window.openbot.planner.apply({ op: { kind: "create", entity: "task", item } });
        if (result.status === "applied" && result.refs[0]) created.push(result.refs[0].id);
      }
      return created;
    },
    { count: 5_000, agentId: AGENT },
  );
  report.measures.seedMs = Date.now() - seedStarted;
  const botTasks = ids.slice(0, 3);
  const userTasks = ids.slice(3, 5);
  pass("Seeded 5,000 tasks plus 5 named ones", ids.length === 5);

  await page.evaluate(() => window.localStorage.setItem("openbot:fork-planner-preview", "on"));
  await page.reload();
  await waitForWorkspace(page);
  await dismissWhatsNew(page);
  await dismissPromotions(page);
  await rail.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menu", { name: "More" }).getByRole("menuitem", { name: "Tasks", exact: true }).click();
  await page.locator(".planner-list-row").first().waitFor({ timeout: 30_000 });
  recording = await startRecording(page, join(VIDEO_DIR, "planner-undo.mp4"), join(OUT, "frames"));
  await pause(400);

  // (1) A bot completes 3 tasks in one reply, and one ⌘Z reopens all 3.
  await caption("A bot completes 3 tasks in one reply (one agent turn)");
  const logs = await botTurn(botTasks.map((id) => ({ tool: "plan_complete_task", args: { id } })));
  pass("The three completions ran in one agent turn", new Set(logs.map((log) => log.turnId)).size === 1);
  await waitFor("3 tasks done", async () => (await statuses(botTasks)).every((status) => status === "done"));
  const botToast = await waitFor("the bot's undo toast", async () => {
    const text = await toastText();
    return text.includes("Completed 3 tasks") ? text : null;
  });
  pass(
    "The bot's turn shows “✓ Completed 3 tasks · Undo · Open”",
    /Undo/u.test(botToast) && /Open/u.test(botToast),
    botToast,
  );
  await pause(700);
  await shot("bot-completed-3");

  await caption("One ⌘Z reopens all 3");
  await page.locator(".page-header-title").first().click();
  await page.keyboard.press("Meta+z");
  await waitFor("3 tasks reopened", async () => (await statuses(botTasks)).every((status) => status === "todo"));
  pass("One ⌘Z reopened all 3 tasks", true, (await statuses(botTasks)).join(","));
  const undoneToast = await waitFor("the undone toast", async () => {
    const text = await toastText();
    return text.includes("Undone") ? text : null;
  });
  pass(
    "The toast says what was undone and offers Redo",
    /Completed 3 tasks/u.test(undoneToast) && /Redo/u.test(undoneToast),
    undoneToast,
  );
  await pause(700);
  await shot("cmd-z-reopened-3");

  // (4) Redo works.
  await caption("⇧⌘Z redoes it");
  await page.keyboard.press("Meta+Shift+z");
  await waitFor("3 tasks done again", async () => (await statuses(botTasks)).every((status) => status === "done"));
  pass("⇧⌘Z redid the bot's turn", true);
  await pause(600);
  await shot("redo");

  // (5) The native Edit menu's Undo and Redo (the menu API: CDP keys never reach the macOS menu).
  await caption("Edit › Undo in the macOS menu");
  const undoLabel = await menuClick("undo");
  await waitFor("menu undo", async () => (await statuses(botTasks)).every((status) => status === "todo"));
  pass("Edit › Undo (native menu) undid the step", true, String(undoLabel));
  await pause(500);
  await menuClick("redo");
  await waitFor("menu redo", async () => (await statuses(botTasks)).every((status) => status === "done"));
  pass("Edit › Redo (native menu) redid it", true);
  await menuClick("undo");
  await waitFor("menu undo again", async () => (await statuses(botTasks)).every((status) => status === "todo"));
  await pause(500);
  await shot("menu-undo");

  // (2) ⌘Z in a text field undoes typing first.
  await caption("⌘Z in a text field undoes the typing first");
  const capture = page.getByPlaceholder("Add a task to the Inbox…");
  await capture.click();
  await page.keyboard.type("Typing to undo");
  await pause(300);
  await page.keyboard.press("Meta+z");
  await pause(300);
  const afterKey = await capture.inputValue();
  pass("⌘Z in the field took the typing back", afterKey === "", JSON.stringify(afterKey));
  pass(
    "…and left the planner alone",
    (await statuses(botTasks)).every((status) => status === "todo"),
  );
  await shot("text-field-undo");
  await page.keyboard.type("Menu typing");
  await menuClick("undo");
  await pause(300);
  const afterMenu = await capture.inputValue();
  pass("Edit › Undo with the focus in the field undid the typing", afterMenu === "", JSON.stringify(afterMenu));
  pass(
    "…and left the planner alone too",
    (await statuses(botTasks)).every((status) => status === "todo"),
  );
  await blur();

  // An applied approval card is one undo step.
  await caption("Approval cards: two applied proposals from one reply are one step");
  await botTurn(userTasks.map((id) => ({ tool: "plan_complete_task", args: { id } })));
  const proposals = await waitFor("two proposals", async () => {
    const list = await page.evaluate(() => window.openbot.planner.proposals());
    return list.length >= 2 ? list : null;
  });
  for (const proposal of proposals.slice(0, 2))
    await page.evaluate((proposalId) => window.openbot.planner.decide({ proposalId, approve: true }), proposal.id);
  await waitFor("both approved", async () => (await statuses(userTasks)).every((status) => status === "done"));
  await pause(500);
  await page.keyboard.press("Meta+z");
  await waitFor("both reopened", async () => (await statuses(userTasks)).every((status) => status === "todo"));
  pass("One ⌘Z undid both applied proposals of the bot's reply", true);
  await pause(500);

  // (3) A synced change isn't undone, and the toast says why.
  await caption("Sync: a synced change is never undone, and the toast says why");
  await capture.click();
  await page.keyboard.type("Water plants");
  await page.keyboard.press("Enter");
  await waitFor("Water plants", async () =>
    page.evaluate(() =>
      window.openbot.planner.search({ text: "Water plants", entities: ["task"] }).then((hits) => hits.length > 0),
    ),
  );
  await blur();
  await page.evaluate(async () => {
    await window.openbot.plannerSync.configure({ source: "apple-reminders", enabled: true });
    await window.openbot.plannerSync.syncNow({ source: "apple-reminders" });
  });
  await waitFor("the synced reminder", async () =>
    page.evaluate(() =>
      window.openbot.planner.search({ text: "Dentist", entities: ["task"] }).then((hits) => hits.length > 0),
    ),
  );
  await pause(400);
  await page.locator(".page-header-title").first().click();
  await page.keyboard.press("Meta+z");
  const syncToast = await waitFor("the kept-sync toast", async () => {
    const text = await toastText();
    return text.includes("Apple Reminders") ? text : null;
  });
  const dentist = await page.evaluate(() => window.openbot.planner.search({ text: "Dentist", entities: ["task"] }));
  const water = await page.evaluate(() => window.openbot.planner.search({ text: "Water plants", entities: ["task"] }));
  pass("⌘Z undid your own change before the sync", water.length === 0);
  pass("The synced reminder stayed", dentist.length === 1);
  pass("The toast says the synced change stays and why", /never undone/u.test(syncToast), syncToast);
  await pause(700);
  await shot("sync-kept");

  // History popover: actors, a sync row that refuses, click to undo/redo; the Trash.
  await caption("History: who changed what; click a change to undo or redo it");
  await page.getByRole("button", { name: "History", exact: true }).click();
  const popover = page.locator(".undo-history-popover");
  await popover.waitFor();
  await pause(400);
  const rows = await popover.locator(".undo-row").allTextContents();
  pass(
    "History lists you, the bot and Apple Reminders",
    rows.some((row) => row.includes("Completed 3 tasks")) &&
      rows.some((row) => row.includes("Apple Reminders")) &&
      rows.some((row) => row.includes("You")),
    rows.slice(0, 6).join(" | "),
  );
  await shot("history");
  await popover.locator(".undo-row[data-actor='sync'] .undo-row-button").first().click();
  const refusal = await waitFor("the sync refusal", async () => {
    const text = await toastText();
    return text.includes("Synced changes aren't undone") ? text : null;
  });
  pass("Clicking a synced change refuses and says why", /Apple Reminders/u.test(refusal), refusal);
  await popover.locator(".undo-row", { hasText: "Completed 3 tasks" }).locator(".undo-row-button").click();
  await waitFor("redo from History", async () => (await statuses(botTasks)).every((status) => status === "done"));
  pass("Clicking the undone bot turn in History redid it", true);
  await pause(400);
  await shot("history-redo");

  // Trash restore.
  await caption("Trash: deleted tasks come back from History");
  await page.keyboard.press("Escape");
  const trashed = userTasks[1] ?? "";
  await page.evaluate(
    (id) => window.openbot.planner.apply({ op: { kind: "trash", entity: "task", ids: [id] } }),
    trashed,
  );
  const trashToast = await waitFor("the trash toast", async () => {
    const text = await toastText();
    return text.includes("to the Trash") ? text : null;
  });
  pass("Moving to the Trash shows an undo toast", /Renew passport/u.test(trashToast), trashToast);
  await page.getByRole("button", { name: "History", exact: true }).click();
  await popover.waitFor();
  await popover.getByRole("tab", { name: "Trash" }).click();
  await pause(300);
  await shot("trash");
  await popover.locator(".undo-row", { hasText: "Renew passport" }).getByRole("button", { name: "Restore" }).click();
  await waitFor(
    "restored",
    async () => (await statuses([trashed]))[0] === "todo" && (await tasksById([trashed]))[0]?.trashedAt === undefined,
  );
  pass("Restore in History › Trash brought the task back", true);
  await page.keyboard.press("Escape");
  await pause(400);

  // Collections: edit a price cell, ⌘Z restores it, and the bot's query_data sees the restored value.
  await caption("Collections: ⌘Z restores an edited price, and the bot reads it back");
  const key = await page.evaluate(async () => {
    const api = window.openbot.collections;
    await api.create({ name: "subs", template: "subscriptions" });
    const inserted = await api.insert({ table: "subs", values: { name: "Netflix", price: 29 } });
    return inserted.key;
  });
  await rail.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menu", { name: "More" }).getByRole("menuitem", { name: "Collections", exact: true }).click();
  await page.getByRole("button", { name: /^subs/u }).first().click();
  await pause(500);
  await page.evaluate(
    (rowKey) => window.openbot.collections.update({ table: "subs", key: rowKey ?? 0, column: "price", value: 35 }),
    key,
  );
  await pause(500);
  await shot("collections-edited");
  await page.locator(".page-header-title").first().click();
  await page.keyboard.press("Meta+z");
  await pause(600);
  const [read] = await botTurn([
    { tool: "query_data", args: { sql: "SELECT price FROM subs WHERE name = 'Netflix'" } },
  ]);
  const readText = read?.result?.contentItems.map((item) => item.text).join("") ?? "";
  pass(
    "⌘Z restored the price, and the bot's query_data sees 29",
    /29/u.test(readText) && !/35/u.test(readText),
    readText.slice(0, 200),
  );
  await shot("collections-undone");
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  await shot("failure").catch(() => undefined);
  process.exitCode = 1;
} finally {
  if (recording) {
    const stats = await recording.stop().catch(() => null);
    if (stats) report.video = `${join(VIDEO_DIR, "planner-undo.mp4")} (${stats.frames} frames, ${stats.seconds} s)`;
  }
  await app.stop();
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  rmSync(join(OWN_ROOT, "active"), { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
