// Fork (docs/fork/FEATURES.md "Habits and Analytics", WP-HABITS): Habits and Analytics on an invisible test copy
// with fake data. Copies the perf harness's smoke seed into its own cache folder (never the shared active profile),
// starts the built app (out/) with OPENBOT_TEST_INVISIBLE=1, seeds 5,000 tasks and 50 habits with two years of
// history through the planner IPC, and drives the pages with a real CDP pointer and keyboard against REPORT.md
// §6 row 11:
//   (1) a habit done on its day rolls to its next day across days off (the Friday → Monday case is the same
//       rule; the unit tests check it on a fixed Friday) and the streak goes up; ⌘Z takes it back;
//   (2) back-filling a missed day in the history strip fixes the streak;
//   (3) Analytics shows the store's numbers (the fixture match is in the unit tests);
//   (4) 50 habits with two years of history stay smooth (page open, scroll, tick).
// Also: a task becomes a habit from the Tasks page (⋯ › Repeat as habit…) and back (Stop habit).
// A CDP screencast is saved as frames for the video.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { PlannerHabitEntry, PlannerOp } from "@openbot/contracts/planner";

declare global {
  interface Window {
    __habFrames?: number[];
    __habLong?: number[];
    __habStop?: boolean;
  }
}

const OWN_ROOT = join(homedir(), "Library", "Caches", "openbot-planner-habits-e2e");
const SHARED_TEMPLATE = join(homedir(), "Library", "Caches", "openbot-perf-harness", "templates", "smoke-v1");
process.env.OPENBOT_PERF_ROOT = OWN_ROOT;

const { ACTIVE_USER_DATA, templateRoot } = await import("./perf/paths");
const { restoreTemplate } = await import("./perf/seed");
const { launchPerfApp, writeWindowState } = await import("./perf/launch");
const { dismissPromotions, dismissWhatsNew, waitForWorkspace } = await import("./perf/warmup");

const OUT = resolve(
  process.env.PLANNER_HABITS_OUT ?? join(import.meta.dirname, "../../.openbot-build/planner-habits-e2e"),
);
const FRAMES = join(OUT, "frames");

interface Check {
  name: string;
  passed: boolean;
  detail?: string;
}
const report: {
  checks: Check[];
  timings: Record<string, number | number[] | string>;
  screenshots: string[];
  passed: boolean;
  error?: string;
} = { checks: [], timings: {}, screenshots: [], passed: false };

function pass(name: string, condition: boolean, detail?: string) {
  report.checks.push({ name, passed: condition, ...(detail ? { detail } : {}) });
  process.stdout.write(`${condition ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}\n`);
  assert.ok(condition, detail ? `${name}: ${detail}` : name);
}

if (!existsSync(join(templateRoot("smoke"), "manifest.json"))) {
  if (!existsSync(SHARED_TEMPLATE))
    throw new Error("No perf smoke seed. Run: bun scripts/fork/perf/seed.ts --scale=smoke");
  mkdirSync(join(OWN_ROOT, "templates"), { recursive: true });
  execFileSync("cp", ["-c", "-R", SHARED_TEMPLATE, templateRoot("smoke")]);
}
restoreTemplate("smoke");
writeWindowState(ACTIVE_USER_DATA);
rmSync(FRAMES, { recursive: true, force: true });
mkdirSync(FRAMES, { recursive: true });

const app = await launchPerfApp({ authApiUrl: "http://127.0.0.1:9", logPath: join(OUT, "app.log") });
const { page } = app;
page.on("console", (message) => {
  if (message.type() === "error") process.stdout.write(`console: ${message.text().slice(0, 300)}\n`);
});
page.on("pageerror", (error) => process.stdout.write(`pageerror: ${error.message.slice(0, 300)}\n`));
let shots = 0;
const shot = async (name: string) => {
  const path = join(OUT, `${String(++shots).padStart(2, "0")}-${name}.png`);
  await page.screenshot({ path });
  report.screenshots.push(path);
};

/* ---------------------------------------------------------------- screencast */

let frameIndex = 0;
const cdp = await page.context().newCDPSession(page);
const frameLog: { file: string; at: number; label: string }[] = [];
let label = "";
let stepClock = 0;
/** One video frame from a CDP screenshot, 1/12 s long (the invisible window's screencast drops frames). */
async function stepFrame(count = 1) {
  for (let index = 0; index < count; index++) {
    const data = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 82 });
    const file = join(FRAMES, `f${String(frameIndex++).padStart(5, "0")}.jpg`);
    writeFileSync(file, Buffer.from(data.data, "base64"));
    stepClock += 1 / 12;
    frameLog.push({ file, at: stepClock, label });
  }
}

/** A visible pointer for the video (the capture has no cursor): a dot that follows the CDP mouse. */
async function showPointer() {
  await page.evaluate(() => {
    if (document.getElementById("e2e-pointer")) return;
    const dot = document.createElement("div");
    dot.id = "e2e-pointer";
    dot.style.cssText =
      "position:fixed;left:0;top:0;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;border:2px solid var(--openbot-text-primary);background:var(--openbot-accent-soft);z-index:2147483647;pointer-events:none;transform:translate(-50px,-50px)";
    document.body.append(dot);
    const at = (event: PointerEvent) => {
      dot.style.transform = `translate(${event.clientX}px, ${event.clientY}px) scale(${event.buttons ? 0.75 : 1})`;
    };
    window.addEventListener("pointermove", at, true);
    window.addEventListener("pointerdown", at, true);
    window.addEventListener("pointerup", at, true);
  });
}

/** Moves the pointer to a point (frames on the way), then clicks it with frames after. */
async function clickAt(x: number, y: number, after = 6) {
  await moveTo(x, y);
  await page.mouse.down();
  await stepFrame();
  await page.mouse.up();
  for (let index = 0; index < after; index++) {
    await page.waitForTimeout(25);
    await stepFrame();
  }
}

/** Moves the pointer in steps to a point, capturing a frame at each step. */
async function moveTo(x: number, y: number) {
  const steps = 8;
  const from = await page.evaluate(() => {
    const dot = document.getElementById("e2e-pointer");
    const match = dot?.style.transform.match(/translate\(([-\d.]+)px, ([-\d.]+)px\)/u);
    return match ? { x: Number(match[1]), y: Number(match[2]) } : { x: 200, y: 200 };
  });
  for (let index = 1; index <= steps; index++) {
    const t = index / steps;
    await page.mouse.move(from.x + (x - from.x) * t, from.y + (y - from.y) * t);
    await stepFrame();
  }
}

async function clickLocator(locator: ReturnType<typeof page.locator>, after = 6) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) throw new Error("nothing to click");
  await clickAt(box.x + box.width / 2, box.y + box.height / 2, after);
}

/* ---------------------------------------------------------------- helpers */

async function localToday(): Promise<string> {
  return page.evaluate(() => {
    const now = new Date();
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  });
}

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function weekday(day: string): number {
  return new Date(`${day}T12:00:00Z`).getUTCDay();
}

async function habit(id: string) {
  const list = await page.evaluate((wanted) => window.openbot.planner.habits({ ids: [wanted] }), id);
  const found = list.habits[0];
  if (!found) throw new Error(`no habit ${id}`);
  return found;
}

async function settle() {
  await page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
  await page.waitForTimeout(200);
}

async function until<T>(what: string, probe: () => Promise<T | null | false>, timeoutMs = 8_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await page.waitForTimeout(80);
  }
}

async function frameMonitor<T>(run: () => Promise<T>): Promise<{ result: T; frames: number[]; longTasks: number[] }> {
  await page.evaluate(() => {
    const target = window;
    target.__habFrames = [];
    target.__habLong = [];
    target.__habStop = false;
    let last = performance.now();
    const tick = (now: number) => {
      target.__habFrames?.push(now - last);
      last = now;
      if (!target.__habStop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) target.__habLong?.push(entry.duration);
    }).observe({ type: "longtask", buffered: false });
  });
  const result = await run();
  const data = await page.evaluate(() => {
    const target = window;
    target.__habStop = true;
    return { frames: (target.__habFrames ?? []).slice(1), longTasks: target.__habLong ?? [] };
  });
  return { result, ...data };
}

const percentile = (values: number[], fraction: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return Number((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? 0).toFixed(1));
};

const row = (id: string) => page.locator(`.habit-row[data-id="${id}"]`).first();

async function openPage(name: "Habits" | "Analytics" | "Tasks") {
  const rail = page.getByRole("navigation", { name: "Pages" });
  const more = rail.getByRole("button", { name: "More", exact: true });
  const item = page.getByRole("menu", { name: "More" }).getByRole("menuitem", { name, exact: true });
  // The rail's menu can miss a click while the window settles: try again.
  for (let attempt = 0; attempt < 3; attempt++) {
    await clickLocator(more, 3);
    if (
      await item.waitFor({ timeout: 4_000 }).then(
        () => true,
        () => false,
      )
    )
      break;
    await page.keyboard.press("Escape");
  }
  await item.waitFor({ timeout: 4_000 });
  const box = await item.boundingBox();
  if (!box) throw new Error(`no ${name} item`);
  await moveTo(box.x + box.width / 2, box.y + box.height / 2);
  // Timed from the click itself (no frame captures in between).
  const started = Date.now();
  await page.mouse.down();
  await page.mouse.up();
  return started;
}

/* ---------------------------------------------------------------- run */

try {
  await waitForWorkspace(page);
  await page
    .getByRole("dialog", { name: "What’s new in OpenBot" })
    .or(page.getByRole("dialog", { name: "What's new in OpenBot" }))
    .waitFor({ timeout: 20_000 })
    .catch(() => undefined);
  await dismissWhatsNew(page);
  await dismissPromotions(page);
  const visible = await app.inspector
    ?.evaluate(
      `(() => { const { BrowserWindow, app } = require("electron"); return JSON.stringify({ dock: app.dock?.isVisible?.() ?? null, windows: BrowserWindow.getAllWindows().map((w) => ({ opacity: w.getOpacity(), focusable: w.isFocusable(), focused: w.isFocused() })) }); })()`,
    )
    .catch((error: unknown) => `unreadable: ${String(error).slice(0, 120)}`);
  report.timings.invisible = String(visible);

  // Seed: 5,000 tasks, and 50 habits started two years ago with their history (every 7th due day missed).
  const today = await localToday();
  const start = addDays(today, -730);
  const offA = (weekday(today) + 1) % 7;
  const offB = (weekday(today) + 2) % 7;
  const rollDays = [0, 1, 2, 3, 4, 5, 6].filter((day) => day !== offA && day !== offB);
  const seeded = await page.evaluate(
    async ({ today, start, rollDays }) => {
      const api = window.openbot.planner;
      const shift = (day: string, days: number) => {
        const date = new Date(`${day}T12:00:00Z`);
        date.setUTCDate(date.getUTCDate() + days);
        return date.toISOString().slice(0, 10);
      };
      const ops: PlannerOp[] = [];
      for (let index = 0; index < 5_000; index++) {
        const day = shift(today, (index % 90) - 45);
        ops.push({
          kind: "create",
          entity: "task",
          item: {
            title: `Task ${index + 1}`,
            ...(index % 4 === 3 ? { status: "inbox" as const } : { due: { date: day }, status: "todo" as const }),
            tags: [index % 3 === 0 ? "work" : "home"],
          },
        });
      }
      const titles = ["Stretch", "Read 20 pages", "Pushups ×100", "Water the plants", "Journal", "Walk", "Meditate"];
      for (let index = 0; index < 50; index++) {
        const weekdays = index % 3 === 1 ? [1, 2, 3, 4, 5] : index % 3 === 2 ? [1, 3, 5] : undefined;
        ops.push({
          kind: "create",
          entity: "task",
          item: {
            id: `e2e-habit-${index}`,
            title: `${titles[index % titles.length]} ${index + 1}`,
            status: "todo",
            due: { date: today },
            repeat: weekdays
              ? { every: "week", interval: 1, weekdays, start }
              : { every: "day", interval: 1, start, ...(index === 0 ? { habit: { target: 1000 } } : {}) },
            tags: [index % 2 === 0 ? "Health" : "Home"],
          },
        });
      }
      // The acceptance habit: its next two days are days off (like a weekday habit on a Friday).
      ops.push({
        kind: "create",
        entity: "task",
        item: {
          id: "e2e-roll",
          title: "Weekday stretch",
          status: "todo",
          order: -1_000,
          due: { date: today },
          repeat: { every: "week", interval: 1, weekdays: rollDays, start: shift(today, -21) },
          tags: ["Health"],
        },
      });
      const started = performance.now();
      for (let index = 0; index < ops.length; index += 250)
        await api.apply({ op: { kind: "batch", ops: ops.slice(index, index + 250) }, groupId: `seed:${index}` });
      // History: two years per habit (each 7th day missed), written as raw history rows.
      let rows = 0;
      for (let index = 0; index < 50; index++) {
        const entries: PlannerHabitEntry[] = [];
        for (let day = 0; day < 730; day++) {
          if ((day + index) % 7 === 3) continue;
          const date = shift(start, day);
          entries.push({ date, at: `${date}T07:30:00.000Z` });
        }
        for (let offset = 0; offset < entries.length; offset += 500) {
          await api.apply({
            op: { kind: "habit_log", id: `e2e-habit-${index}`, set: entries.slice(offset, offset + 500), unset: [] },
            groupId: `seed:log:${index}:${offset}`,
          });
        }
        rows += entries.length;
      }
      // The roll habit: done every due day of the last three weeks except the one 3 due days ago.
      const rollEntries: PlannerHabitEntry[] = [];
      for (let day = -21; day < 0; day++) {
        const date = shift(today, day);
        const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
        if (rollDays.includes(weekday)) rollEntries.push({ date, at: `${date}T07:30:00.000Z` });
      }
      const missed = rollEntries.splice(-3, 1)[0]?.date ?? "";
      await api.apply({
        op: { kind: "habit_log", id: "e2e-roll", set: rollEntries, unset: [] },
        groupId: "seed:log:roll",
      });
      return { ops: ops.length, rows, missed, ms: Math.round(performance.now() - started) };
    },
    { today, start, rollDays },
  );
  report.timings.seed = `${seeded.ops} creates and ${seeded.rows} history rows in ${seeded.ms} ms`;
  const ipcStarted = Date.now();
  const all = await page.evaluate(() => window.openbot.planner.habits({}));
  report.timings.habitsIpcMs = Date.now() - ipcStarted;
  pass("51 habits with 2 years of history are in the store", all.habits.length === 51, `${seeded.rows} rows`);

  // Planner (preview) on.
  await page.evaluate(() => {
    window.localStorage.setItem("openbot:fork-planner-preview", "on");
    window.localStorage.setItem("openbot:planner-habits-group", "date");
  });
  await page.reload();
  await waitForWorkspace(page);
  await dismissWhatsNew(page);
  await dismissPromotions(page);
  await showPointer();

  // (4) The Habits page opens fast with 50 habits × 2 years.
  label = "Habits: 51 habits, 2 years of history each, 5,000 tasks";
  const openStarted = await openPage("Habits");
  await row("e2e-roll").waitFor({ timeout: 20_000 });
  report.timings.habitsOpenMs = Date.now() - openStarted;
  await settle();
  await stepFrame(10);
  await shot("habits");
  pass("The Habits page opens from the rail with its rows", (await page.locator(".habit-row").count()) > 5);
  pass(
    "…in under a second with 2 years of history",
    Number(report.timings.habitsOpenMs) < 1_000,
    `${report.timings.habitsOpenMs} ms`,
  );
  const summary = (await page.locator(".habits-summary").textContent()) ?? "";
  pass("The header says how many are due and done today", /\d+ due today · \d+ done today/u.test(summary), summary);

  // Scrolling the list keeps frames smooth.
  const scroller = page.locator(".habits-scroll");
  const scrollBox = await scroller.boundingBox();
  if (!scrollBox) throw new Error("no scroller");
  await page.mouse.move(scrollBox.x + scrollBox.width / 2, scrollBox.y + scrollBox.height / 2);
  const scrolled = await frameMonitor(async () => {
    for (let index = 0; index < 30; index++) {
      await page.mouse.wheel(0, index < 15 ? 120 : -120);
      await page.waitForTimeout(16);
    }
  });
  report.timings.scrollFrames = `${scrolled.frames.length} frames, p50 ${percentile(scrolled.frames, 0.5)} ms, p95 ${percentile(scrolled.frames, 0.95)} ms`;
  pass(
    "Scrolling 51 habit rows keeps p95 frames under 34 ms",
    percentile(scrolled.frames, 0.95) < 34,
    String(report.timings.scrollFrames),
  );
  await scroller.evaluate((element) => {
    element.scrollTop = 0;
  });

  // (1) The roll habit: ticked today it moves past its two days off, and the streak goes up.
  label = "Tick a habit whose next two days are off: it moves on 3 days, the streak goes up";
  const before = await habit("e2e-roll");
  const rollRow = row("e2e-roll");
  await rollRow.scrollIntoViewIfNeeded();
  await stepFrame(4);
  const tickFrames = await frameMonitor(async () => {
    await clickLocator(rollRow.locator("input[type='checkbox']"), 10);
  });
  const after = await until("the habit to move on", async () => {
    const current = await habit("e2e-roll");
    return current.task.due?.date !== today ? current : null;
  });
  await settle();
  await stepFrame(6);
  await shot("ticked");
  pass(
    "A habit done on its day moves to its next day across the days off",
    after.task.due?.date === addDays(today, 3),
    `${today} → ${after.task.due?.date}`,
  );
  pass(
    "…and its streak goes up",
    after.stats.streak === before.stats.streak + 1,
    `${before.stats.streak} → ${after.stats.streak}`,
  );
  pass("It shows as done today", after.stats.state === "done" && after.stats.doneToday);
  report.timings.tickFrames = `p95 ${percentile(tickFrames.frames, 0.95)} ms, long tasks ${tickFrames.longTasks.map(Math.round).join(",") || "none"}`;
  label = "⌘Z takes the tick back";
  await page.keyboard.press("Meta+z");
  const undone = await until("the tick to be undone", async () => {
    const current = await habit("e2e-roll");
    return current.task.due?.date === today ? current : null;
  });
  await settle();
  await stepFrame(8);
  pass("⌘Z takes the tick back (due today again, streak as before)", undone.stats.streak === before.stats.streak);

  // (2) Back-fill: the missed day in the history strip fixes the streak.
  label = "Open the habit, pick the missed day in its history, tick it: the streak is fixed";
  await clickLocator(rollRow.locator(".habit-row-title"), 8);
  await page.locator(".habit-detail").waitFor({ timeout: 10_000 });
  await settle();
  await stepFrame(6);
  await shot("detail");
  const missedDay = page.locator(".habit-strip-day[data-state='missed']").last();
  await missedDay.waitFor({ timeout: 10_000 });
  const streakBefore = (await habit("e2e-roll")).stats.streak;
  await clickLocator(missedDay, 6);
  pass("Clicking a missed day selects it", (await missedDay.getAttribute("aria-pressed")) === "true");
  await clickLocator(page.locator(".habit-detail-head input[type='checkbox']"), 10);
  const filled = await until("the back-fill", async () => {
    const current = await habit("e2e-roll");
    return current.stats.streak > streakBefore ? current : null;
  });
  await settle();
  await stepFrame(10);
  await shot("backfilled");
  pass(
    "Back-filling the missed day fixes the streak",
    filled.stats.streak > streakBefore,
    `${streakBefore} → ${filled.stats.streak} (missed ${seeded.missed})`,
  );
  const history = await page.evaluate(([id, day]) => window.openbot.planner.habitHistory({ id, from: day, to: day }), [
    "e2e-roll",
    seeded.missed,
  ] as const);
  pass("…and the day is in its history", history.entries.length === 1);

  // The repeat editor: from the flame.
  label = "The flame opens the repeat editor (grows from the flame)";
  await clickLocator(rollRow.locator(".habit-streak"), 10);
  await page.locator(".habit-editor").waitFor({ timeout: 10_000 });
  await stepFrame(6);
  await shot("editor");
  pass("The flame opens the repeat editor", (await page.locator(".habit-editor").count()) === 1);
  await page.keyboard.press("Escape");
  await settle();
  await page.keyboard.press("Escape");

  // A task becomes a habit from the Tasks page, and back.
  label = "Tasks › ⋯ › Repeat as habit… › Start habit";
  const plainId = await page.evaluate(async () => {
    const result = await window.openbot.planner.apply({
      op: {
        kind: "create",
        entity: "task",
        item: { title: "Water the ferns", status: "inbox", order: -10_000 },
      },
    });
    return result.status === "applied" ? (result.refs[0]?.id ?? "") : "";
  });
  await openPage("Tasks");
  await page.getByRole("textbox", { name: "New task" }).first().waitFor({ timeout: 15_000 });
  const ferns = page.locator(".planner-task-title", { hasText: "Water the ferns" }).first();
  await ferns.waitFor({ timeout: 15_000 });
  await settle();
  const fernsBox = await ferns.boundingBox();
  if (!fernsBox) throw new Error("no ferns row");
  await page.mouse.move(fernsBox.x + 240, fernsBox.y + fernsBox.height / 2, { steps: 6 });
  await stepFrame(3);
  const search = page.getByRole("button", { name: "Actions for Water the ferns" }).first();
  await search.waitFor({ timeout: 15_000 });
  await clickLocator(search, 4);
  await clickLocator(page.getByRole("menuitem", { name: "Repeat as habit…" }), 8);
  await page.locator(".habit-editor").waitFor({ timeout: 10_000 });
  await clickLocator(page.locator(".habit-editor").getByRole("button", { name: "Start habit" }), 8);
  const started = await until("the task to become a habit", async () => {
    const list = await page.evaluate((id) => window.openbot.planner.habits({ ids: [id] }), plainId);
    return list.habits[0] ?? null;
  });
  pass("Repeat as habit… makes the task a habit", started.task.repeat?.every === "day", started.stats.rule);
  await shot("tasks-repeat");
  label = "Habits › the new habit › Stop habit (a plain task again)";
  await openPage("Habits");
  const fernsRow = row(plainId);
  await fernsRow.waitFor({ timeout: 15_000 });
  await clickLocator(fernsRow.locator(".habit-row-title"), 8);
  await page.locator(".habit-detail").waitFor({ timeout: 10_000 });
  await settle();
  await stepFrame(4);
  await clickLocator(page.locator(".habit-detail").getByRole("button", { name: "Stop habit" }), 10);
  await until("the habit to stop", async () => {
    const list = await page.evaluate((id) => window.openbot.planner.habits({ ids: [id] }), plainId);
    return list.habits.length === 0;
  });
  const plain = await page.evaluate((id) => window.openbot.planner.listTasks({ ids: [id] }), plainId);
  pass(
    "Stop habit makes it a plain task again",
    plain.tasks[0]?.repeat === undefined && plain.tasks[0]?.status === "todo",
    `due ${plain.tasks[0]?.due?.date}`,
  );

  // (3) Analytics shows the store's numbers.
  label = "Analytics: month tiles with Δ%, daily activity, highlights, bots";
  const statsStarted = Date.now();
  const expected = await page.evaluate(() => window.openbot.planner.stats({}));
  report.timings.statsIpcMs = Date.now() - statsStarted;
  const analyticsStarted = await openPage("Analytics");
  await page.locator(".analytics-tile").first().waitFor({ timeout: 15_000 });
  report.timings.analyticsOpenMs = Date.now() - analyticsStarted;
  await settle();
  await stepFrame(10);
  await shot("analytics");
  const shown = await page.locator(".analytics-tile-value").allTextContents();
  const habitRate = expected.tiles.find((tile) => tile.key === "habitRate")?.value ?? null;
  const created = expected.tiles.find((tile) => tile.key === "tasksCreated")?.value ?? 0;
  pass("Analytics shows six month tiles", shown.length === 6, shown.join(" | "));
  pass(
    "…with the store's tasks created and habit rate",
    shown[0]?.replace(/\D/gu, "") === String(created) && shown[5] === `${habitRate}%`,
    `${shown[0]} / ${shown[5]} vs ${created} / ${habitRate}%`,
  );
  pass(
    "…daily activity for every day of the month",
    (await page.locator(".analytics-bar").count()) === expected.days.length,
  );
  await page.locator(".analytics-scroll").evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await settle();
  await stepFrame(10);
  await shot("analytics-bottom");
  label = "Analytics: the month before";
  await clickLocator(page.getByRole("button", { name: "Previous month" }), 10);
  await settle();
  await stepFrame(6);
  pass("The month switch shows the month before", (await page.locator(".analytics-month").textContent()) !== "");

  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  await shot("failure").catch(() => undefined);
  process.exitCode = 1;
} finally {
  await app.stop();
  writeFileSync(join(OUT, "frames.json"), `${JSON.stringify(frameLog, null, 1)}\n`);
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  rmSync(join(OWN_ROOT, "active"), { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
