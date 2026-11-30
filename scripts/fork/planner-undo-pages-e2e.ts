// Fork (docs/fork/FEATURES.md, WP-UNDO): one ⌘Z never undoes twice, on every planner page. On Tasks, Today,
// Calendar and Notes: two edits through the page, one ⌘Z reverts exactly the newer one (one new `undo:` change
// in the journal, the older edit untouched), ⇧⌘Z redoes it; then the same through the native Edit menu (the
// menu API in the main process: CDP keys never reach the macOS menu). Notes: the editor undoes its typing
// first, without touching the planner. Invisible test copy, CDP keys and pointer only.
//
//   bun run build && bunx tsx scripts/fork/planner-undo-pages-e2e.ts
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { PlannerChange } from "@openbot/contracts/planner";

const OWN_ROOT = join(homedir(), "Library", "Caches", "openbot-planner-undo-pages-e2e");
const SHARED_TEMPLATE = join(homedir(), "Library", "Caches", "openbot-perf-harness", "templates", "smoke-v1");
process.env.OPENBOT_PERF_ROOT = OWN_ROOT;

const { ACTIVE_USER_DATA, templateRoot } = await import("./perf/paths");
const { restoreTemplate } = await import("./perf/seed");
const { launchPerfApp, writeWindowState } = await import("./perf/launch");
const { dismissPromotions, dismissWhatsNew, waitForWorkspace } = await import("./perf/warmup");
const { startRecording } = await import("./perf/recording");

const OUT = resolve(import.meta.dirname, "../../.openbot-build/planner-undo-pages-e2e");
const report: { checks: { name: string; passed: boolean; detail?: string }[]; passed: boolean; error?: string } = {
  checks: [],
  passed: false,
};
function pass(name: string, condition: boolean, detail?: string) {
  report.checks.push({ name, passed: condition, ...(detail ? { detail } : {}) });
  process.stdout.write(`${condition ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}\n`);
  assert.ok(condition, detail ? `${name}: ${detail}` : name);
}

const pad = (value: number) => String(value).padStart(2, "0");
const localDay = (offset = 0) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};
const TODAY = localDay();

if (!existsSync(join(templateRoot("smoke"), "perf-seed-manifest.json"))) {
  if (!existsSync(SHARED_TEMPLATE))
    throw new Error("No perf smoke seed. Run: bun scripts/fork/perf/seed.ts --scale=smoke");
  mkdirSync(join(OWN_ROOT, "templates"), { recursive: true });
  execFileSync("cp", ["-c", "-R", SHARED_TEMPLATE, templateRoot("smoke")]);
}
restoreTemplate("smoke");
writeWindowState(ACTIVE_USER_DATA);
mkdirSync(OUT, { recursive: true });

const app = await launchPerfApp({ authApiUrl: "http://127.0.0.1:9", logPath: join(OUT, "app.log") });
const { page } = app;
page.setDefaultTimeout(20_000);
const rail = page.getByRole("navigation", { name: "Pages" });
let shots = 0;
const shot = (name: string) => page.screenshot({ path: join(OUT, `${pad(++shots)}-${name}.png`) });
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

async function until<T>(
  what: string,
  probe: () => Promise<T | null | undefined | false>,
  timeoutMs = 10_000,
): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for ${what}.`);
    await page.waitForTimeout(60);
  }
}

const journal = (): Promise<PlannerChange[]> => page.evaluate(() => window.openbot.planner.history({ limit: 200 }));
/** How many undo and redo changes the journal has: each ⌘Z or ⇧⌘Z must add exactly one. */
async function counts() {
  const changes = await journal();
  return {
    undo: changes.filter((change) => change.groupId.startsWith("undo:")).length,
    redo: changes.filter((change) => change.groupId.startsWith("redo:")).length,
  };
}
const menuClick = (id: "undo" | "redo") =>
  app.inspector?.evaluate(
    `(() => { const { Menu, BrowserWindow } = require("electron"); const item = Menu.getApplicationMenu()?.getMenuItemById(${JSON.stringify(id)}); if (!item) return "missing"; item.click(undefined, BrowserWindow.getAllWindows()[0]); return item.label; })()`,
  );
const focusPage = () => page.locator(".page-header-title, .today-title").first().click();

async function openPage(name: string) {
  await rail.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menu", { name: "More" }).getByRole("menuitem", { name, exact: true }).click();
}

/**
 * The check for one page: `older` and `newer` are two edits made through the page; `isNewerDone` and
 * `isOlderDone` read their effect back from the planner. One ⌘Z (and one Edit › Undo) must take back only the
 * newer edit with exactly one undo change; ⇧⌘Z (and Edit › Redo) brings it back with exactly one redo change.
 */
async function checkPage(
  label: string,
  newer: () => Promise<void>,
  isNewerDone: () => Promise<boolean>,
  isOlderDone: () => Promise<boolean>,
) {
  await newer();
  await until(`${label}: the newer edit`, isNewerDone);
  const before = await counts();
  await focusPage();
  await page.keyboard.press("Meta+z");
  await until(`${label}: ⌘Z`, async () => !(await isNewerDone()));
  await page.waitForTimeout(500);
  let after = await counts();
  pass(
    `${label}: one ⌘Z reverted exactly the newer edit`,
    after.undo === before.undo + 1 && (await isOlderDone()),
    JSON.stringify({ before, after }),
  );
  await page.keyboard.press("Meta+Shift+z");
  await until(`${label}: ⇧⌘Z`, isNewerDone);
  await page.waitForTimeout(500);
  const redone = await counts();
  pass(
    `${label}: ⇧⌘Z redid it once`,
    redone.redo === after.redo + 1 && redone.undo === after.undo,
    JSON.stringify(redone),
  );
  await shot(`${label.toLowerCase()}-keys`);
  after = redone;
  await menuClick("undo");
  await until(`${label}: Edit › Undo`, async () => !(await isNewerDone()));
  await page.waitForTimeout(500);
  const menuUndone = await counts();
  pass(
    `${label}: Edit › Undo reverted exactly the newer edit`,
    menuUndone.undo === after.undo + 1 && (await isOlderDone()),
    JSON.stringify(menuUndone),
  );
  await menuClick("redo");
  await until(`${label}: Edit › Redo`, isNewerDone);
  await page.waitForTimeout(500);
  const menuRedone = await counts();
  pass(
    `${label}: Edit › Redo redid it once`,
    menuRedone.redo === menuUndone.redo + 1 && menuRedone.undo === menuUndone.undo,
    JSON.stringify(menuRedone),
  );
}

const taskStatus = (title: string) =>
  page.evaluate(
    (text) =>
      window.openbot.planner
        .listTasks({ text, includeDone: true, limit: 5 })
        .then((result) => result.tasks.find((task) => task.title === text)?.status ?? "gone"),
    title,
  );
const eventStart = (title: string) =>
  page.evaluate(
    ({ text, from, to }) =>
      window.openbot.planner
        .listEvents({ from, to })
        .then((events) => events.find((event) => event.title === text)?.start ?? ""),
    { text: title, from: localDay(-7), to: localDay(7) },
  );

let recording: Awaited<ReturnType<typeof startRecording>> | null = null;
try {
  await waitForWorkspace(page);
  await page
    .getByRole("dialog", { name: /What.s new in OpenBot/u })
    .waitFor({ timeout: 15_000 })
    .catch(() => undefined);
  await dismissWhatsNew(page);
  await dismissPromotions(page);
  await page.evaluate(
    async ({ today }) => {
      const items = ["Tasks probe A", "Tasks probe B", "Today probe A", "Today probe B"].map((title) => ({
        kind: "create" as const,
        entity: "task" as const,
        item: { title, status: "todo" as const, due: { date: today } },
      }));
      await window.openbot.planner.apply({ op: { kind: "batch", ops: items } });
      for (const [title, hour] of [
        ["Calendar probe A", "09"],
        ["Calendar probe B", "11"],
      ] as const)
        await window.openbot.planner.apply({
          op: {
            kind: "create",
            entity: "event",
            item: { title, start: `${today}T${hour}:00`, end: `${today}T${hour}:30` },
          },
        });
      window.localStorage.setItem("openbot:fork-planner-preview", "on");
      window.localStorage.setItem("openbot:planner-calendar", JSON.stringify({ view: "week" }));
    },
    { today: TODAY },
  );
  await page.reload();
  await waitForWorkspace(page);
  await dismissWhatsNew(page);
  await dismissPromotions(page);
  recording = await startRecording(page, join(OUT, "planner-undo-pages.mp4"), join(OUT, "frames"));

  // Tasks: tick two tasks; ⌘Z reopens only the second.
  await caption("Tasks: tick two tasks; one ⌘Z reopens only the second, ⇧⌘Z ticks it again; then Edit › Undo / Redo");
  await openPage("Tasks");
  const tasksRow = (title: string) => page.locator(".planner-list-row", { hasText: title }).first();
  await tasksRow("Tasks probe A").waitFor();
  await tasksRow("Tasks probe A").getByRole("checkbox").click();
  await until("A done", async () => (await taskStatus("Tasks probe A")) === "done");
  await checkPage(
    "Tasks",
    async () => {
      await page.waitForTimeout(400);
      await tasksRow("Tasks probe B").getByRole("checkbox").click();
    },
    async () => (await taskStatus("Tasks probe B")) === "done",
    async () => (await taskStatus("Tasks probe A")) === "done",
  );

  // Today: the same with the agenda's checkboxes.
  await caption("Today: tick two tasks in the agenda; one ⌘Z reopens only the second; then the Edit menu");
  await openPage("Today");
  const agenda = page.getByRole("region", { name: "Agenda" });
  await agenda.getByRole("checkbox", { name: /^Today probe A/u }).click();
  await until("Today A done", async () => (await taskStatus("Today probe A")) === "done");
  await checkPage(
    "Today",
    async () => {
      await page.waitForTimeout(400);
      await agenda.getByRole("checkbox", { name: /^Today probe B/u }).click();
    },
    async () => (await taskStatus("Today probe B")) === "done",
    async () => (await taskStatus("Today probe A")) === "done",
  );

  // Calendar: drag two events to another day; one ⌘Z puts back only the second.
  await caption("Calendar: drag two events to another day; one ⌘Z moves back only the second; then the Edit menu");
  await openPage("Calendar");
  const target =
    (await page
      .locator(".cal-col")
      .evaluateAll(
        (columns, today) =>
          columns.map((column) => column.getAttribute("data-day")).find((day) => day && day !== today),
        TODAY,
      )) ?? "";
  const drop = async (title: string) => {
    const card = page.locator(".cal-card", { hasText: title }).first();
    await card.scrollIntoViewIfNeeded();
    const box = await card.boundingBox();
    const column = await page.locator(`.cal-col[data-day="${target}"]`).boundingBox();
    if (!box || !column) throw new Error(`no card or column for ${title}`);
    const from = { x: box.x + box.width / 2, y: box.y + Math.min(10, box.height / 2) };
    const to = { x: column.x + column.width / 2, y: from.y };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let step = 1; step <= 16; step++) {
      await page.mouse.move(from.x + ((to.x - from.x) * step) / 16, from.y);
      await page.waitForTimeout(16);
    }
    await page.mouse.up();
  };
  await drop("Calendar probe A");
  await until("A moved", async () => (await eventStart("Calendar probe A")).startsWith(target));
  await checkPage(
    "Calendar",
    async () => {
      await page.waitForTimeout(400);
      await drop("Calendar probe B");
    },
    async () => (await eventStart("Calendar probe B")).startsWith(target),
    async () => (await eventStart("Calendar probe A")).startsWith(target),
  );

  // Notes: typing is undone by the editor first, with no planner undo; then the planner's step, once.
  await caption("Notes: ⌘Z undoes the typing in the editor first, and never the planner too");
  await openPage("Notes");
  await page.getByRole("button", { name: "New note" }).click();
  await page.getByRole("textbox", { name: "Title" }).waitFor();
  await page.keyboard.type("Undo probe note", { delay: 20 });
  await page.keyboard.press("Enter");
  await page.keyboard.type("First line", { delay: 20 });
  await page.waitForTimeout(1_500);
  const prose = page.locator(".ProseMirror").last();
  const typed = async () => ((await prose.textContent()) ?? "").includes("and more");
  const before = await counts();
  await page.keyboard.type(" and more", { delay: 20 });
  await page.waitForTimeout(300);
  await page.keyboard.press("Meta+z");
  await until("the editor's undo", async () => !(await typed()));
  await page.waitForTimeout(800);
  const afterKey = await counts();
  pass("Notes: ⌘Z took back the typing in the editor", !(await typed()));
  pass(
    "Notes: …and did not undo a planner step too",
    afterKey.undo === before.undo,
    JSON.stringify({ before, afterKey }),
  );
  await page.keyboard.press("Meta+Shift+z");
  await until("the editor's redo", typed);
  pass("Notes: ⇧⌘Z redid the typing in the editor", await typed());
  await menuClick("undo");
  await until("the menu's editor undo", async () => !(await typed()));
  await page.waitForTimeout(800);
  const afterMenu = await counts();
  pass("Notes: Edit › Undo took back the typing in the editor", !(await typed()));
  pass("Notes: …and did not undo a planner step too", afterMenu.undo === before.undo, JSON.stringify(afterMenu));
  await menuClick("redo");
  await until("the menu's editor redo", typed);
  pass("Notes: Edit › Redo redid the typing", await typed());
  await shot("notes");
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  await shot("failure").catch(() => undefined);
  process.exitCode = 1;
} finally {
  await recording?.stop().catch(() => null);
  await app.stop();
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  rmSync(join(OWN_ROOT, "active"), { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
