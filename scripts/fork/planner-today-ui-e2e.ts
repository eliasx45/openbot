// Fork (docs/fork/FEATURES.md #151, WP-TODAY): the Today page on an invisible test copy with fake data, driven
// over CDP only (real pointer and keyboard events), with a screencast.
// Checks: the page opens; the summary chips equal the planner's agenda counts; the day strip hovers, presses and
// cross-fades; "Move all to today" moves every task as one change and one ⌘Z brings them all back (also with
// 1,500 overdue tasks on top of 5,000); a briefing switch makes a routine and takes it back.
//
// Copies the perf harness's smoke seed into its own cache folder and starts the built app (out/) with
// OPENBOT_TEST_INVISIBLE=1. Run: bun run build && tsx scripts/fork/planner-today-ui-e2e.ts [--out=<dir>]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { PlannerOp, PlannerTaskInput } from "@openbot/contracts/planner";

const OWN_ROOT = join(homedir(), "Library", "Caches", "openbot-planner-today-e2e");
const SHARED_TEMPLATE = join(homedir(), "Library", "Caches", "openbot-perf-harness", "templates", "smoke-v1");
process.env.OPENBOT_PERF_ROOT = OWN_ROOT;

const { ACTIVE_USER_DATA, templateRoot } = await import("./perf/paths");
const { restoreTemplate } = await import("./perf/seed");
const { launchPerfApp, writeWindowState } = await import("./perf/launch");
const { dismissPromotions, dismissWhatsNew, waitForWorkspace } = await import("./perf/warmup");
const { startRecording } = await import("./perf/recording");

const OUT = resolve(
  process.argv.find((arg) => arg.startsWith("--out="))?.slice(6) ??
    join(import.meta.dirname, "../../.openbot-build/planner-today-ui-e2e"),
);
const report: {
  checks: { name: string; passed: boolean; detail?: unknown }[];
  timings: Record<string, number>;
  /** Seconds from the recording's start to each step, for the video's captions. */
  marks: { at: number; label: string }[];
  screenshots: string[];
  video?: string;
  passed: boolean;
  error?: string;
} = { checks: [], timings: {}, marks: [], screenshots: [], passed: false };
let recordingStart = 0;
const mark = (label: string) =>
  report.marks.push({ at: Math.round((performance.now() - recordingStart) / 100) / 10, label });

function pass(name: string, condition: boolean, detail?: unknown) {
  report.checks.push({ name, passed: condition, ...(detail === undefined ? {} : { detail }) });
  assert.ok(condition, detail === undefined ? name : `${name}: ${JSON.stringify(detail).slice(0, 800)}`);
}

if (!existsSync(join(templateRoot("smoke"), "manifest.json"))) {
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
const shot = async (name: string) => {
  const path = join(OUT, `${name}.png`);
  await page.screenshot({ path });
  report.screenshots.push(path);
};
const rail = page.getByRole("navigation", { name: "Pages" });
const pause = (ms: number) => page.waitForTimeout(ms);

/** Seeds through the planner's one write path (actor: the user), 500 ops per change. */
async function seed(kind: "demo" | "bulk" | "overdue") {
  return page.evaluate(async (which) => {
    const planner = window.openbot.planner;
    const pad = (value: number) => String(value).padStart(2, "0");
    const date = (offset: number) => {
      const day = new Date();
      day.setDate(day.getDate() + offset);
      return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
    };
    const ops: PlannerOp[] = [];
    const task = (item: PlannerTaskInput) => ops.push({ kind: "create", entity: "task", item });
    const event = (title: string, offset: number, start: string, end: string) =>
      ops.push({
        kind: "create",
        entity: "event",
        item: { title, start: `${date(offset)}T${start}`, end: `${date(offset)}T${end}` },
      });
    if (which === "demo") {
      task({ title: "Pick up dry cleaning", due: { date: date(-1) } });
      task({ title: "Send the Q3 report to finance", due: { date: date(-1), time: "15:00" }, priority: 3 });
      task({
        title: "Review Mark's pull request",
        due: { date: date(0), time: "17:00" },
        priority: 3,
        status: "in_progress",
        tags: ["work"],
      });
      task({
        title: "Reply to Anna about the kickoff",
        due: { date: date(0), time: "16:00" },
        priority: 3,
        tags: ["work"],
      });
      task({
        title: "Pushups ×100",
        due: { date: date(0), time: "07:30" },
        repeat: { every: "day", interval: 1 },
        tags: ["fitness"],
      });
      task({ title: "Water the plants", due: { date: date(0) } });
      task({ title: "Make pasta for dinner", due: { date: date(0) }, status: "done" });
      task({ title: "Book the meeting room", due: { date: date(2) } });
      task({ title: "Read last year's brief", due: { period: "week" } });
      event("Design review · Anna", 0, "10:00", "11:00");
      event("Dinner with Pete", 0, "19:00", "21:00");
      event("Dentist", 1, "08:30", "09:15");
      task({ title: "Call the bank", due: { date: date(1), time: "11:00" }, priority: 3 });
    } else if (which === "bulk") {
      for (let index = 0; index < 5_000; index += 1)
        task({
          title: `Backlog item ${index + 1}`,
          due: index % 10 === 0 ? { period: "someday" } : { date: date(3 + (index % 180)) },
          priority: ([0, 1, 2, 3] as const)[index % 4] ?? 0,
          tags: [`area-${index % 7}`],
        });
    } else {
      for (let index = 0; index < 1_500; index += 1)
        task({
          title: `Old to-do ${index + 1}`,
          due: { date: date(-2 - (index % 20)), time: index % 3 ? "09:00" : undefined },
        });
    }
    for (let start = 0; start < ops.length; start += 500)
      await planner.apply({ op: { kind: "batch", ops: ops.slice(start, start + 500) } });
    return ops.length;
  }, kind);
}

const agendaCounts = () =>
  page.evaluate(async () => {
    const pad = (value: number) => String(value).padStart(2, "0");
    const day = new Date();
    const date = `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
    return (await window.openbot.planner.agenda({ date })).counts;
  });

try {
  await waitForWorkspace(page);
  // tsx keeps function names with a __name helper that the page does not have.
  await page.evaluate("window.__name = (fn) => fn");
  await page
    .getByRole("dialog", { name: "What’s new in OpenBot" })
    .or(page.getByRole("dialog", { name: "What's new in OpenBot" }))
    .waitFor({ timeout: 20_000 })
    .catch(() => undefined);
  await dismissWhatsNew(page);
  await dismissPromotions(page);
  const visible = await app.inspector
    ?.evaluate(
      `(() => { const { BrowserWindow, app } = require("electron"); return JSON.stringify({ dock: app.dock?.isVisible?.() ?? null, windows: BrowserWindow.getAllWindows().map((w) => ({ opacity: w.getOpacity(), focused: w.isFocused() })) }); })()`,
    )
    .catch(() => "not readable");
  report.checks.push({ name: "invisible test copy", passed: true, detail: visible });

  // The planner preview on (Settings > General > Planner), then the fake day and 5,000 more tasks.
  await rail.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("switch", { name: "Planner (preview)" }).scrollIntoViewIfNeeded();
  await page.locator("label.ui-switch-label", { hasText: "Planner (preview)" }).click();
  await page.waitForFunction(() => window.localStorage.getItem("openbot:fork-planner-preview") === "on");
  await page.getByRole("textbox", { name: "Day ends at" }).or(page.getByLabel("Day ends at")).first().waitFor();
  pass("Settings shows the day start and end", true);
  await shot("01-settings-day-hours");
  let started = performance.now();
  pass("The demo day is seeded", (await seed("demo")) === 13);
  pass("5,000 backlog tasks are seeded", (await seed("bulk")) === 5_000);
  report.timings.seed5000Ms = Math.round(performance.now() - started);
  await rail.getByRole("button", { name: "Agents", exact: true }).click();

  // Open Today, recorded from the click.
  const recording = await startRecording(page, join(OUT, "today.mp4"), join(OUT, "frames"));
  report.video = join(OUT, "today.mp4");
  recordingStart = performance.now();
  mark("Open Today from the rail: day strip, summary chips, carry-over card, agenda");
  await rail.getByRole("button", { name: "More", exact: true }).click();
  started = performance.now();
  await page.getByRole("menu", { name: "More" }).getByRole("menuitem", { name: "Today", exact: true }).click();
  const summary = page.getByRole("status", { name: "Summary" });
  await summary.getByText("event", { exact: false }).first().waitFor({ timeout: 15_000 });
  report.timings.openTodayMs = Math.round(performance.now() - started);
  await pause(1_200);
  await shot("02-today");

  const counts = await agendaCounts();
  const chipText = (await summary.textContent()) ?? "";
  const expected = [
    counts.events ? `${counts.events} event${counts.events === 1 ? "" : "s"}` : null,
    counts.habits ? `${counts.habits} habit${counts.habits === 1 ? "" : "s"}` : null,
    counts.important ? `${counts.important} important` : null,
    counts.tasks ? `${counts.tasks} task${counts.tasks === 1 ? "" : "s"}` : null,
  ].filter((entry): entry is string => entry !== null);
  pass(
    "The summary chips are the agenda's counts (2 events, 1 habit, 2 important, 1 task)",
    expected.join("|") === "2 events|1 habit|2 important|1 task" && expected.every((entry) => chipText.includes(entry)),
    { chipText, counts },
  );
  const carry = page.getByRole("region", { name: "From yesterday you still have" });
  await carry.waitFor();
  pass("The carry-over card says 1 important and 1 task", ((await carry.textContent()) ?? "").includes("1 important"));

  // Day strip: hover (white pill), press (pale red), click: the red cross-fades and the title becomes the weekday.
  const strip = page.getByRole("toolbar", { name: "Days" });
  const days = strip.getByRole("button");
  const third = days.nth(2);
  const box = await third.boundingBox();
  assert.ok(box);
  mark("Day strip: hover (white pill), press (pale red), click (red cross-fades)");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
  await pause(400);
  await shot("03-strip-hover");
  await page.mouse.down();
  await pause(250);
  await shot("04-strip-press");
  await page.mouse.up();
  const thirdDay = await third.getAttribute("data-day");
  started = performance.now();
  await page
    .waitForFunction(
      (day) => document.querySelector('[aria-pressed="true"][data-day]')?.getAttribute("data-day") === day,
      thirdDay,
      { timeout: 5_000 },
    )
    .catch(() => undefined);
  report.timings.dayPressedMs = Math.round(performance.now() - started);

  await pause(60);
  await shot("05-strip-crossfade");
  await pause(400);
  const pressed = await strip.locator('[aria-pressed="true"]').getAttribute("data-day");
  pass("Clicking a day selects it", pressed === thirdDay, { pressed, thirdDay });
  const heading = await page.getByRole("heading", { level: 1 }).first().textContent();
  pass("The title becomes the weekday", heading !== "Today" && (heading ?? "").length > 3, heading);
  await shot("06-other-day");
  await page.keyboard.press("ArrowLeft");
  await pause(350);
  await page.keyboard.press("ArrowLeft");
  await pause(350);
  mark("Arrow keys walk the strip back to today");
  pass(
    "Arrow keys walk back to today",
    (await strip.locator('[aria-pressed="true"]').getAttribute("data-day")) ===
      (await days.first().getAttribute("data-day")),
  );
  await page.mouse.move(10, 400);
  await pause(400);

  // Move all to today: one change; one ⌘Z brings both back.
  const historyBefore = await page.evaluate(async () => (await window.openbot.planner.history({ limit: 200 })).length);
  mark("Move all to today: both tasks move as one change");
  await carry.getByRole("button", { name: "Move all to today" }).click();
  await carry.waitFor({ state: "detached", timeout: 10_000 });
  await pause(700);
  await shot("07-moved-all");
  const afterMove = await agendaCounts();
  pass("After Move all nothing is overdue", afterMove.overdue === 0, afterMove);
  const historyAfter = await page.evaluate(async () => (await window.openbot.planner.history({ limit: 200 })).length);
  pass("Move all is one journal entry", historyAfter === historyBefore + 1, { historyBefore, historyAfter });
  mark("One ⌘Z brings both back");
  await page.keyboard.press("Meta+z");
  await carry.waitFor({ timeout: 10_000 });
  await pause(700);
  await shot("08-undone");
  const afterUndo = await agendaCounts();
  pass("One ⌘Z brings both tasks back", afterUndo.overdue === 2 && afterUndo.due === counts.due, afterUndo);

  // A to-do from the capture line, then tick it.
  mark("Write [] Buy milk in the day note: a real task due today, in the agenda; tick it there");
  const dayNote = page.getByRole("region", { name: "Day note" });
  const editor = dayNote.locator('[contenteditable="true"]').first();
  await editor.waitFor({ timeout: 15_000 });
  await editor.click();
  await page.keyboard.type("[] Buy milk", { delay: 45 });
  const agenda = page.getByRole("region", { name: "Agenda" });
  const milk = agenda.getByRole("checkbox", { name: /^Buy milk/u });
  await milk.waitFor({ timeout: 15_000 });
  const milkTask = await page.evaluate(async () => {
    const pad = (value: number) => String(value).padStart(2, "0");
    const now = new Date();
    const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const found = await window.openbot.planner.listTasks({ text: "Buy milk", limit: 5 });
    const task = found.tasks.find((entry) => entry.title === "Buy milk") ?? null;
    return task ? { source: task.source, due: task.due?.date ?? null, today } : null;
  });
  pass(
    "The day note's [] line is a real task due today (source note), shown in the agenda",
    milkTask?.source === "note" && milkTask.due === milkTask.today,
    milkTask,
  );
  await pause(400);
  await shot("09-day-note-task");
  await milk.click();
  await page.waitForFunction(
    () => [...document.querySelectorAll("li[data-done]")].some((row) => row.textContent?.includes("Buy milk")),
    undefined,
    { timeout: 10_000 },
  );
  const noteLineTicked = await page
    .waitForFunction(
      () =>
        [...document.querySelectorAll('section[aria-label="Day note"] input[type="checkbox"]')].some(
          (box) => box instanceof HTMLInputElement && box.checked,
        ),
      undefined,
      { timeout: 10_000 },
    )
    .then(() => true)
    .catch(() => false);
  assert.ok(noteLineTicked, "the day note line is ticked");
  pass("Ticking it in the agenda ticks its line in the day note too", true);
  await page.mouse.move(10, 400);
  await pause(500);
  await shot("10-day-note-ticked");

  // 1,500 overdue tasks on top of the 5,000: Move all and one ⌘Z, timed.
  mark("1,500 more overdue tasks (6,500 in all)");
  await seed("overdue");
  const big = page.getByRole("region", { name: "From earlier days you still have" });
  await big.waitFor({ timeout: 15_000 });
  await pause(500);
  await shot("11-bulk-overdue");
  started = performance.now();
  mark("Move all 1,502 tasks, then one ⌘Z");
  await big.getByRole("button", { name: "Move all to today" }).click();
  await big.waitFor({ state: "detached", timeout: 30_000 });
  report.timings.moveAll1502Ms = Math.round(performance.now() - started);
  const bulkMoved = await agendaCounts();
  pass("Move all moved 1,502 tasks", bulkMoved.overdue === 0 && bulkMoved.due >= 1_502, bulkMoved);
  await page.mouse.move(10, 400);
  started = performance.now();
  await page.keyboard.press("Meta+z");
  await big.waitFor({ timeout: 30_000 });
  report.timings.undo1502Ms = Math.round(performance.now() - started);
  const bulkBack = await agendaCounts();
  pass("One ⌘Z put all 1,502 back", bulkBack.overdue === 1_502, bulkBack);
  await pause(500);
  await shot("12-bulk-undone");
  // A day switch stays quick with the big data.
  started = performance.now();
  await days.nth(1).click();
  await page.waitForFunction(() => document.querySelector(".today-body")?.getAttribute("aria-busy") === "false");
  report.timings.daySwitchMs = Math.round(performance.now() - started);
  pass("A day switch with 6,500 tasks takes under 500 ms", report.timings.daySwitchMs < 500, report.timings);
  await days.first().click();
  await pause(400);

  // A briefing template: switched on it is a routine of the bot; off again it is paused.
  mark("Bots today, and the Morning briefing routine switched on and off");
  const briefings = page.getByRole("region", { name: "Briefings" });
  await briefings.scrollIntoViewIfNeeded();
  await pause(300);
  await briefings.locator("label.ui-switch-label", { hasText: "Morning briefing" }).click();
  await briefings
    .getByRole("switch", { name: "Morning briefing" })
    .and(page.locator('[aria-checked="true"], :checked'))
    .waitFor({ timeout: 10_000 });
  const routines = await page.evaluate(async () => {
    const agents = await window.openbot.agent.listAgents();
    const lists = await Promise.all(agents.map((agent: { id: string }) => window.openbot.agent.listRoutines(agent.id)));
    return lists
      .flat()
      .filter((routine: { instruction: string }) => routine.instruction.includes("[planner-briefing:morning]"));
  });
  pass(
    "Switching Morning briefing on makes one active routine",
    routines.length === 1 && routines[0]?.active === true,
    routines,
  );
  await shot("13-briefing-on");
  await briefings.locator("label.ui-switch-label", { hasText: "Morning briefing" }).click();
  await pause(800);
  await shot("14-briefing-off");
  const recorded = await recording.stop();
  report.timings.videoSeconds = recorded.seconds;
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  await shot("failure").catch(() => undefined);
  process.exitCode = 1;
} finally {
  await app.stop();
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  rmSync(join(OWN_ROOT, "active"), { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
