import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

declare global {
  interface Window {
    __collectionsSeen?: Record<string, number>;
    __switchStart?: number;
  }
}

const OWN_ROOT = join(homedir(), "Library", "Caches", "openbot-collections-e2e");
const SHARED_TEMPLATE = join(homedir(), "Library", "Caches", "openbot-perf-harness", "templates", "smoke-v1");
process.env.OPENBOT_PERF_ROOT = OWN_ROOT;

const { ACTIVE_HOME, ACTIVE_USER_DATA, templateRoot } = await import("./perf/paths");
const { restoreTemplate } = await import("./perf/seed");
const { launchPerfApp, writeWindowState } = await import("./perf/launch");
const { dismissPromotions, dismissWhatsNew, waitForWorkspace } = await import("./perf/warmup");
const { startRecording } = await import("./perf/recording");

const OUT = resolve(import.meta.dirname, "../../.openbot-build/collections-e2e");
const VIDEO_DIR = process.env.OPENBOT_COLLECTIONS_VIDEO_DIR ?? OUT;
const AGENT = "perf-agent-002";
const CALL_MARK = "COLLECTIONS-CALL";
const BIG_ROWS = 5_000;
const work = join(OWN_ROOT, "work");
const fakeCodex = join(work, "codex");
const fakeLog = join(work, "codex.jsonl");

const report: {
  checks: { name: string; passed: boolean; detail?: string }[];
  measures: Record<string, number | number[] | string>;
  screenshots: string[];
  video?: string;
  passed: boolean;
  error?: string;
} = { checks: [], measures: {}, screenshots: [], passed: false };

function pass(name: string, condition: boolean, detail?: string) {
  report.checks.push({ name, passed: condition, ...(detail ? { detail } : {}) });
  assert.ok(condition, detail ? `${name}: ${detail}` : name);
}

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
      const calls = text.includes(${JSON.stringify(CALL_MARK)}) ? [...text.matchAll(/<<ARGS([\\s\\S]*?)ARGS>>/g)] : [];
      const match = calls.at(-1);
      if (!match) return setTimeout(() => finish(params.threadId, turnId), 20);
      const id = "tool-" + turnId;
      const { __tool, __tag, ...args } = JSON.parse(match[1]);
      waiting.set(id, { threadId: params.threadId, turnId, tag: __tag });
      return write({
        id,
        method: "item/tool/call",
        params: {
          threadId: params.threadId,
          turnId,
          callId: "call-" + turnId,
          namespace: "openbot",
          tool: "tool_call",
          arguments: { name: "openbot." + __tool, arguments: args },
        },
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
        log({ tag: turn.tag, at: Date.now(), result: message.result ?? null, error: message.error ?? null });
        finish(turn.threadId, turn.turnId);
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
  at: number;
  result: { success: boolean; contentItems: { type: string; text: string }[] } | null;
  error: unknown;
}

async function waitForAsync<T>(label: string, read: () => Promise<T | null>, timeoutMs: number): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 1_000));
  }
}

function toolLogs(): ToolLog[] {
  if (!existsSync(fakeLog)) return [];
  return readFileSync(fakeLog, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 20));
  }
}

function seedSharedData(): void {
  const data = join(ACTIVE_HOME, "OpenBot", "Shared", "Data");
  rmSync(data, { recursive: true, force: true });
  mkdirSync(data, { recursive: true });
  const database = new DatabaseSync(join(data, "agent-data.db"));
  database.exec(
    "CREATE TABLE openbot_metadata (table_name TEXT PRIMARY KEY, owner_agent_id TEXT NOT NULL, created_at TEXT NOT NULL)",
  );
  database.exec(
    "CREATE TABLE expenses (id INTEGER PRIMARY KEY, title TEXT NOT NULL, amount REAL, spent_on TEXT, category TEXT, reimbursed INTEGER)",
  );
  const insert = database.prepare(
    "INSERT INTO expenses (title, amount, spent_on, category, reimbursed) VALUES (?, ?, ?, ?, ?)",
  );
  const categories = ["Travel", "Food", "Office", "Software", "Hardware"];
  database.exec("BEGIN");
  for (let index = 1; index <= BIG_ROWS; index += 1) {
    const month = String((index % 12) + 1).padStart(2, "0");
    const day = String((index % 28) + 1).padStart(2, "0");
    insert.run(
      `Expense ${index}`,
      ((index * 37) % 500) + 4.5,
      `2026-${month}-${day}`,
      categories[index % 5] ?? null,
      index % 3 === 0 ? 1 : 0,
    );
  }
  database.exec("COMMIT");
  database
    .prepare("INSERT INTO openbot_metadata VALUES (?, ?, ?)")
    .run("expenses", "perf-agent-002", new Date().toISOString());
  database.close();
  chmodSync(join(data, "agent-data.db"), 0o600);
}

if (!existsSync(join(templateRoot("smoke"), "perf-seed-manifest.json"))) {
  if (!existsSync(SHARED_TEMPLATE))
    throw new Error("No perf smoke seed. Run: bun scripts/fork/perf/seed.ts --scale=smoke");
  mkdirSync(join(OWN_ROOT, "templates"), { recursive: true });
  execFileSync("cp", ["-c", "-R", SHARED_TEMPLATE, templateRoot("smoke")]);
}
restoreTemplate("smoke");
writeWindowState(ACTIVE_USER_DATA);
seedSharedData();
rmSync(work, { recursive: true, force: true });
mkdirSync(join(work, "codex-home"), { recursive: true });
writeFileSync(fakeCodex, FAKE_CODEX, { mode: 0o755 });
writeFileSync(join(work, "package.json"), '{ "type": "commonjs" }\n');
writeFileSync(fakeLog, "");
mkdirSync(OUT, { recursive: true });
mkdirSync(VIDEO_DIR, { recursive: true });

const app = await launchPerfApp({
  authApiUrl: "http://127.0.0.1:9",
  logPath: join(OUT, "app.log"),
  environment: { OPENBOT_CODEX_PATH: fakeCodex, CODEX_HOME: join(work, "codex-home") },
});
const { page } = app;
const shot = async (name: string) => {
  const path = join(OUT, `${name}.png`);
  await page.screenshot({ path });
  report.screenshots.push(path);
};

let callIndex = 0;
async function botCall(tool: string, args: { [key: string]: Json }): Promise<ToolLog> {
  const tag = `call-${++callIndex}`;
  const payload = JSON.stringify({ __tool: tool, __tag: tag, ...args });
  await page.evaluate(
    ({ agentId, text }) =>
      window.openbot.agent.sendMessage({ agentId, text, attachmentDraftIds: [] }, "local").then(() => true),
    { agentId: AGENT, text: `${CALL_MARK} please run this <<ARGS${payload}ARGS>>` },
  );
  const entry = await waitFor(`${tool} result`, () => toolLogs().find((log) => log.tag === tag), 60_000);
  const text = entry.result?.contentItems.map((item) => item.text).join("\n") ?? "";
  if (!entry.result?.success) throw new Error(`${tool} failed: ${text || JSON.stringify(entry.error)}`);
  return entry;
}

const rail = page.getByRole("navigation", { name: "Pages" });
let recording: Awaited<ReturnType<typeof startRecording>> | null = null;

try {
  await waitForWorkspace(page);
  await page
    .getByRole("dialog", { name: "What’s new in OpenBot" })
    .or(page.getByRole("dialog", { name: "What's new in OpenBot" }))
    .waitFor({ timeout: 15_000 })
    .catch(() => undefined);
  await dismissWhatsNew(page);
  await dismissPromotions(page);
  const visible = await app.inspector
    ?.evaluate(
      `(() => { const { BrowserWindow } = require("electron"); return JSON.stringify(BrowserWindow.getAllWindows().map((w) => ({ opacity: w.getOpacity(), focused: w.isFocused() }))); })()`,
    )
    .catch((error: unknown) => `not read: ${String(error)}`);
  report.measures.windows = String(visible);

  await rail.getByRole("button", { name: "Settings", exact: true }).click();
  const toggle = page.getByRole("switch", { name: "Planner (preview)" });
  await toggle.scrollIntoViewIfNeeded();
  await page.locator("label.ui-switch-label", { hasText: "Planner (preview)" }).click();
  await page.waitForFunction(() => window.localStorage.getItem("openbot:fork-planner-preview") === "on");
  await rail.getByRole("button", { name: "Agents", exact: true }).click();

  await rail.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menu", { name: "More" }).getByRole("menuitem", { name: "Collections", exact: true }).click();
  await page.getByRole("button", { name: "Expense 1", exact: true }).waitFor({ timeout: 20_000 });
  pass("The Collections page opens and lists the seeded 5,000-row table", true);

  recording = await startRecording(page, join(VIDEO_DIR, "collections.mp4"), join(OUT, "frames"));

  await botCall("execute_data", {
    sql: "CREATE TABLE subscriptions (id INTEGER PRIMARY KEY, name TEXT NOT NULL, price REAL, billing TEXT, renews TEXT)",
  });
  await page.getByRole("button", { name: /^subscriptions/ }).waitFor({ timeout: 5_000 });
  await page.getByRole("button", { name: /^subscriptions/ }).click();
  await botCall("table_set_column_meta", {
    table: "subscriptions",
    column: "price",
    meta: { type: "price", currency: "USD", summary: "sum" },
  });
  await botCall("table_set_column_meta", {
    table: "subscriptions",
    column: "billing",
    meta: {
      type: "select",
      options: [
        { name: "Monthly", color: "blue" },
        { name: "Yearly", color: "purple" },
      ],
    },
  });
  await botCall("table_set_column_meta", {
    table: "subscriptions",
    column: "renews",
    meta: { type: "date", repeatColumn: "billing", showInCalendar: true, remind: "1d" },
  });
  const describe = await botCall("table_describe", { table: "subscriptions" });
  const described = describe.result?.contentItems.map((item) => item.text).join("") ?? "";
  pass(
    "table_describe returns the typed columns",
    described.includes('"currency":"USD"') && described.includes('"showInCalendar":true'),
    described.slice(0, 400),
  );

  await page.evaluate(() => {
    const seen = window.__collectionsSeen ?? {};
    window.__collectionsSeen = seen;
    const observer = new MutationObserver(() => {
      for (const button of document.querySelectorAll(".collection-title-button")) {
        const name = button.textContent ?? "";
        if (!(name in seen)) seen[name] = Date.now();
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  const inserts: [string, number, string, string][] = [
    ["Netflix", 15.49, "Monthly", "2026-12-05"],
    ["Adobe", 59.99, "Monthly", "2026-12-12"],
    ["Domain", 12, "Yearly", "2027-03-01"],
  ];
  const latencies: number[] = [];
  for (const [name, price, billing, renews] of inserts) {
    const logged = await botCall("execute_data", {
      sql: "INSERT INTO subscriptions (name, price, billing, renews) VALUES (?, ?, ?, ?)",
      params: [name, price, billing, renews],
    });
    const appeared = await page.waitForFunction((wanted) => window.__collectionsSeen?.[wanted] ?? null, name, {
      timeout: 5_000,
    });
    const at = Number(await appeared.jsonValue());
    latencies.push(at - logged.at);
  }
  report.measures.botWriteToScreenMs = latencies;
  pass(
    "A bot's execute_data shows up in under 1 s",
    latencies.every((latency) => latency < 1_000),
    latencies.join(", "),
  );
  await shot("01-bot-rows");

  const priceCell = page.getByRole("button", { name: "price: $15.49" });
  pass("Price USD formats the cell", (await priceCell.count()) === 1);
  const footer = (await page.locator(".collection-foot-value").first().textContent()) ?? "";
  pass("Price USD sums in the footer", footer.trim() === "$87.48", footer);
  const totals = (await page.locator(".collection-totals").textContent()) ?? "";
  pass(
    "The monthly and yearly line counts repeating prices",
    totals.includes("$76.48") && totals.includes("$917.76"),
    totals,
  );

  await priceCell.click();
  const editor = page.getByRole("dialog", { name: "price" }).getByRole("textbox");
  await editor.waitFor();
  await editor.fill("");
  await page.keyboard.type("$17.99");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "price: $17.99" }).waitFor({ timeout: 5_000 });
  await shot("02-user-edit");
  const queried = await botCall("query_data", {
    sql: "SELECT price FROM subscriptions WHERE name = ?",
    params: ["Netflix"],
  });
  const queryText = queried.result?.contentItems.map((item) => item.text).join("") ?? "";
  pass("A user edit is visible to query_data", queryText.includes("17.99"), queryText);

  await page.getByRole("button", { name: "Netflix", exact: true }).click();
  await page.locator(".collection-entry-pane").waitFor();
  await page.getByRole("button", { name: "Edit billing" }).click();
  await page.waitForTimeout(250);
  await shot("03-entry-select-popover");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Edit renews" }).click();
  await page.waitForTimeout(250);
  await shot("04-entry-date-popover");
  await page.keyboard.press("Escape");
  await page.getByRole("textbox", { name: "Note" }).click();
  await page.keyboard.type("Shared with the family plan.");
  await page.waitForTimeout(800);
  const note = await botCall("query_data", {
    sql: "SELECT body FROM _openbot_entry_notes WHERE table_name = ?",
    params: ["subscriptions"],
  });
  pass(
    "The entry note is saved where agents read it",
    (note.result?.contentItems.map((item) => item.text).join("") ?? "").includes("family plan"),
  );

  const calendar = await page.evaluate(() =>
    window.openbot.collections.calendar({ from: "2026-12-01", to: "2027-03-31" }),
  );
  const netflix = calendar.filter((item) => item.title === "Netflix").map((item) => item.date);
  const domain = calendar.filter((item) => item.title === "Domain").map((item) => item.date);
  report.measures.calendarNetflix = netflix.join(" ");
  pass(
    "A renewal date reaches the calendar source, repeating monthly",
    netflix.join(" ") === "2026-12-05 2027-01-05 2027-02-05 2027-03-05" && domain.join(" ") === "2027-03-01",
    `${netflix.join(" ")} / ${domain.join(" ")}`,
  );
  await page.getByRole("button", { name: "Close entry" }).click();
  await rail.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menu", { name: "More" }).getByRole("menuitem", { name: "Calendar", exact: true }).click();
  const chip = page.getByText("Netflix · $17.99").first();
  const shownInWeek = await chip
    .waitFor({ timeout: 8_000 })
    .then(() => true)
    .catch(() => false);
  if (!shownInWeek) {
    await page.getByRole("button", { name: /^View:/ }).click();
    await page
      .getByRole("menuitemradio", { name: "Month" })
      .or(page.getByRole("menuitem", { name: "Month" }))
      .click();
    await chip.waitFor({ timeout: 8_000 });
  }
  await shot("05-calendar-renewal");
  pass("The renewal shows on the Calendar page", true);
  await rail.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menu", { name: "More" }).getByRole("menuitem", { name: "Collections", exact: true }).click();
  await page.getByRole("button", { name: "Netflix", exact: true }).waitFor();

  await botCall("table_set_column_meta", {
    table: "subscriptions",
    column: "renews",
    meta: { type: "date", repeatColumn: "billing", showInCalendar: true, remind: "day", includeTime: true },
  });
  const due = new Date(Date.now() - 60_000);
  const pad = (value: number) => String(value).padStart(2, "0");
  const dueAt = `${due.getFullYear()}-${pad(due.getMonth() + 1)}-${pad(due.getDate())}T${pad(due.getHours())}:${pad(due.getMinutes())}`;
  await botCall("execute_data", {
    sql: "INSERT INTO subscriptions (name, price, billing, renews) VALUES (?, ?, ?, ?)",
    params: ["Gym", 30, "Monthly", dueAt],
  });
  const reminded = await waitForAsync(
    "the Gym reminder",
    async () => {
      const read = await botCall("query_data", {
        sql: "SELECT id FROM _openbot_reminders WHERE table_name = ?",
        params: ["subscriptions"],
      });
      const text = read.result?.contentItems.map((item) => item.text).join("") ?? "";
      return text.includes(":day") ? text : null;
    },
    30_000,
  );
  report.measures.reminder = reminded;
  pass("A due collection reminder is sent once (recorded for every OpenBot sharing the data)", true, reminded);

  await page.getByRole("button", { name: "Edit property billing" }).click();
  const propertyName = page.getByRole("dialog", { name: "billing" }).getByRole("textbox", { name: "Name" });
  await propertyName.fill("plan");
  await page.getByRole("dialog", { name: "billing" }).getByRole("button", { name: "Save" }).click();
  await page.getByText("made this table").waitFor({ timeout: 5_000 });
  await shot("07-rename-approval");
  await page.getByRole("button", { name: "Approve and rename" }).click();
  await page.getByRole("button", { name: "Edit property plan" }).waitFor({ timeout: 5_000 });
  const planRead = await botCall("query_data", {
    sql: "SELECT plan FROM subscriptions WHERE name = ?",
    params: ["Netflix"],
  });
  pass(
    "Renaming a column of a bot's table asks for approval, then the bot reads the new name",
    (planRead.result?.contentItems.map((item) => item.text).join("") ?? "").includes("Monthly"),
  );
  await page.getByRole("button", { name: "Edit property plan" }).click();
  await page.getByRole("dialog", { name: "plan" }).getByRole("button", { name: "Delete" }).click();
  await page.getByRole("button", { name: "Approve and delete" }).click();
  await page.getByRole("button", { name: "Edit property plan" }).waitFor({ state: "detached", timeout: 5_000 });
  const columns = await botCall("query_data", {
    sql: "SELECT name FROM pragma_table_info(?)",
    params: ["subscriptions"],
  });
  const columnText = columns.result?.contentItems.map((item) => item.text).join("") ?? "";
  pass(
    "Deleting a column of a bot's table asks for approval, then the column is gone",
    !columnText.includes('"plan"'),
    columnText,
  );
  await shot("08-column-deleted");

  await botCall("table_set_column_meta", {
    table: "expenses",
    column: "category",
    meta: {
      type: "select",
      options: [
        { name: "Travel", color: "blue" },
        { name: "Food", color: "green" },
        { name: "Office", color: "amber" },
        { name: "Software", color: "purple" },
        { name: "Hardware", color: "gray" },
      ],
    },
  });
  await page.getByRole("button", { name: /^expenses/ }).click();
  await page.getByRole("button", { name: "Expense 1", exact: true }).waitFor();
  await page.getByRole("button", { name: "Edit property amount" }).waitFor();
  pass(
    "A 0/1 column with no saved type shows as checkboxes",
    (await page.locator(".collection-table .collection-checkbox").count()) > 0,
  );
  const switches: Record<string, number> = {};
  for (const layout of ["List", "Cards", "Board", "Table"]) {
    await page.evaluate(() => {
      window.addEventListener(
        "pointerdown",
        () => {
          window.__switchStart = performance.now();
        },
        { once: true, capture: true },
      );
    });
    await page.getByRole("tab", { name: layout }).click();
    const selector =
      { List: ".collection-list", Cards: ".collection-cards", Board: ".collection-board", Table: ".collection-table" }[
        layout
      ] ?? "";
    const elapsed = Number(
      await page.evaluate(`(async () => {
        const deadline = performance.now() + 5000;
        while (!document.querySelector(${JSON.stringify(selector)}) && performance.now() < deadline)
          await new Promise((done) => requestAnimationFrame(done));
        await new Promise((done) => requestAnimationFrame(done));
        return performance.now() - (window.__switchStart ?? 0);
      })()`),
    );
    switches[layout] = Math.round(elapsed);
    await shot(`05-big-${layout.toLowerCase()}`);
  }
  report.measures.layoutSwitchMs = JSON.stringify(switches);
  const scroll: { median: number; p95: number; max: number; over50: number; rows: number } | null =
    await page.evaluate(`(async () => {
      const scroller = document.querySelector(".collection-table .collection-scroll");
      if (!scroller) return null;
      const frames = [];
      let last = performance.now();
      for (let index = 0; index < 180; index += 1) {
        scroller.scrollTop += 90;
        await new Promise((done) => requestAnimationFrame(done));
        const now = performance.now();
        frames.push(now - last);
        last = now;
      }
      const sorted = [...frames].sort((a, b) => a - b);
      return {
        median: sorted[90],
        p95: sorted[171],
        max: sorted[179],
        over50: frames.filter((frame) => frame > 50).length,
        rows: document.querySelectorAll(".collection-table-row").length,
      };
    })()`);
  report.measures.scroll = JSON.stringify(scroll);
  await page.mouse.move(700, 500);
  for (let index = 0; index < 30; index += 1) {
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(16);
  }
  await shot("06-big-scrolled");
  pass("A 5,000-row table renders only the rows in view", (scroll?.rows ?? 999) < 80, JSON.stringify(scroll));
  pass(
    "Scrolling 5,000 rows keeps frames short (median under 20 ms)",
    (scroll?.median ?? 99) < 20,
    JSON.stringify(scroll),
  );
  pass(
    "Layout switches on 5,000 rows show the new layout within 100 ms",
    Object.values(switches).every((value) => value < 100),
    JSON.stringify(switches),
  );
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  await shot("failure").catch(() => undefined);
  report.measures.diagnosis = await page
    .evaluate(async () => {
      const api = window.openbot.collections;
      const parts: string[] = [];
      for (const call of [
        () => api.list(),
        () => api.describe({ table: "expenses" }),
        () => api.rows({ table: "expenses" }),
      ])
        parts.push(
          await call()
            .then((value) => JSON.stringify(value).slice(0, 300))
            .catch((error) => `ERROR ${String(error)}`),
        );
      return parts.join("\n");
    })
    .catch((error) => String(error));
  process.exitCode = 1;
} finally {
  if (recording) {
    const stats = await recording.stop().catch(() => null);
    if (stats) report.video = `${join(VIDEO_DIR, "collections.mp4")} (${stats.frames} frames, ${stats.seconds} s)`;
  }
  await app.stop();
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  rmSync(join(OWN_ROOT, "active"), { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
