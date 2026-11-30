// Fork (docs/fork/FEATURES.md, WP-CALENDAR): the planner Calendar on an invisible test copy with fake data.
// Copies the perf harness's smoke seed into its own cache folder (never the shared active profile), starts the
// built app (out/) with OPENBOT_TEST_INVISIBLE=1, seeds 2,000 events and 5,000 tasks through the planner IPC,
// and drives the page with a real CDP pointer and keyboard against REPORT.md §6 row 9:
//   (1) dragging keeps the length and ⌘Z reverts it; (2) a 90-minute task is 1.5 h tall and checkable;
//   (3) the Schedule page still opens; (4) a month of 2,000 events stays smooth (view switches and a drag).
// A CDP screencast of the drags and view switches is saved as frames for the video.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { PlannerOp } from "@openbot/contracts/planner";

declare global {
  interface Window {
    __calSwitch?: number;
    __calFrames?: number[];
    __calLong?: number[];
    __calStop?: boolean;
  }
}

const OWN_ROOT = join(homedir(), "Library", "Caches", "openbot-planner-calendar-e2e");
const SHARED_TEMPLATE = join(homedir(), "Library", "Caches", "openbot-perf-harness", "templates", "smoke-v1");
process.env.OPENBOT_PERF_ROOT = OWN_ROOT;

const { ACTIVE_USER_DATA, templateRoot } = await import("./perf/paths");
const { restoreTemplate } = await import("./perf/seed");
const { launchPerfApp, writeWindowState } = await import("./perf/launch");
const { dismissPromotions, dismissWhatsNew, waitForWorkspace } = await import("./perf/warmup");

const OUT = resolve(
  process.env.PLANNER_CALENDAR_OUT ?? join(import.meta.dirname, "../../.openbot-build/planner-calendar-e2e"),
);
const FRAMES = join(OUT, "frames");
const HOUR_PX = 48;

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

// A fake EventKit store (WP-SYNC's test seam): two Apple calendars with events in the fixture week, so the
// funnel's per-calendar switches, the colours and the read-only lock can be checked without the Mac's calendars.
const FAKE = join(OUT, "eventkit-fake.json");
const pad2 = (value: number) => String(value).padStart(2, "0");
const localDayOffset = (offset: number) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
};
const fakeEvent = (id: string, calendarId: string, offset: number, title: string, hour: number) => {
  const day = localDayOffset(offset);
  return {
    id,
    key: `${id}|${day}T${pad2(hour)}:00`,
    calendarId,
    title,
    start: `${day}T${pad2(hour)}:00`,
    end: `${day}T${pad2(hour + 1)}:00`,
    allDay: false,
    attendees: [],
    recurring: false,
  };
};
writeFileSync(
  FAKE,
  `${JSON.stringify(
    {
      access: { event: "fullAccess", reminder: "fullAccess" },
      grant: "fullAccess",
      calendars: [
        { id: "home", title: "Home", color: "#1badf8", account: "iCloud", writable: true, isDefault: true },
        { id: "work", title: "Work", color: "#ff2968", account: "iCloud", writable: true, isDefault: false },
      ],
      lists: [],
      events: [
        fakeEvent("ek-dentist", "home", 57, "Dentist (Apple)", 16),
        fakeEvent("ek-board", "work", 58, "Board meeting (Apple)", 16),
      ],
      reminders: [],
    },
    null,
    2,
  )}\n`,
);

const app = await launchPerfApp({
  authApiUrl: "http://127.0.0.1:9",
  logPath: join(OUT, "app.log"),
  environment: { OPENBOT_FORK_EVENTKIT_FAKE: FAKE },
});
const { page } = app;
const shot = async (name: string) => {
  const path = join(OUT, `${name}.png`);
  await page.screenshot({ path });
  report.screenshots.push(path);
};

/* ---------------------------------------------------------------- screencast */

let frameIndex = 0;
let recording = false;
const cdp = await page.context().newCDPSession(page);
const frameLog: { file: string; at: number; label: string }[] = [];
let label = "";
cdp.on("Page.screencastFrame", (frame: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
  void cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => undefined);
  if (!recording) return;
  const file = join(FRAMES, `f${String(frameIndex++).padStart(5, "0")}.jpg`);
  writeFileSync(file, Buffer.from(frame.data, "base64"));
  frameLog.push({ file, at: frame.metadata.timestamp ?? Date.now() / 1000, label });
});
let stepClock = 0;
/** One video frame from a CDP screenshot, 1/12 s long. */
async function stepFrame() {
  const shotData = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality: 80 });
  const file = join(FRAMES, `f${String(frameIndex++).padStart(5, "0")}.jpg`);
  writeFileSync(file, Buffer.from(shotData.data, "base64"));
  stepClock += 1 / 12;
  frameLog.push({ file, at: 1e9 + stepClock, label });
}

/** A visible pointer for the video (the screencast has no cursor): a dot that follows the CDP mouse. */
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

async function record(name: string, run: () => Promise<void>) {
  await showPointer();
  label = name;
  recording = true;
  await cdp.send("Page.startScreencast", {
    format: "jpeg",
    quality: 80,
    maxWidth: 1440,
    maxHeight: 900,
    everyNthFrame: 1,
  });
  try {
    await run();
    await page.waitForTimeout(400);
  } finally {
    recording = false;
    await cdp.send("Page.stopScreencast").catch(() => undefined);
  }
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

async function readEvent(id: string): Promise<{ start: string; end: string; allDay: boolean }> {
  const day = await localToday();
  const range = await page.evaluate(([from, to]) => window.openbot.planner.calendar({ from, to }), [
    addDays(day, -60),
    addDays(day, 120),
  ] as const);
  const event = range.events.find((candidate) => candidate.id === id);
  if (!event) throw new Error(`event ${id} is gone`);
  return { start: event.start, end: event.end, allDay: event.allDay };
}

interface TaskRead {
  status: string;
  due?: { date?: string | undefined; time?: string | undefined; period?: string | undefined } | undefined;
  durationMin?: number | undefined;
}
async function readTask(id: string): Promise<TaskRead> {
  const day = await localToday();
  const range = await page.evaluate(([from, to]) => window.openbot.planner.calendar({ from, to }), [
    addDays(day, -60),
    addDays(day, 120),
  ] as const);
  const dated = range.tasks.find((task) => task.id === id);
  if (dated) return dated;
  const inbox = await page.evaluate(() => window.openbot.planner.listTasks({ noDue: true, limit: 200 }));
  const found = inbox.tasks.find((task) => task.id === id);
  if (!found) throw new Error(`task ${id} is gone`);
  return found;
}

async function settle() {
  await page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
  await page.waitForTimeout(250);
}

async function until<T>(what: string, probe: () => Promise<T | null | false>, timeoutMs = 8_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await page.waitForTimeout(100);
  }
}

const card = (key: string) => page.locator(`.cal-card[data-key="${key}"]`).first();

/** A real pointer drag: press, move in steps (≥4 px first so it is a drag, not a click), release. */
async function drag(from: { x: number; y: number }, to: { x: number; y: number }, steps = 24) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let index = 1; index <= steps; index++) {
    const t = index / steps;
    await page.mouse.move(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t);
    await page.waitForTimeout(recording ? 40 : 12);
  }
  await page.mouse.up();
}

async function columnBox(day: string) {
  const box = await page.locator(`.cal-col[data-day="${day}"]`).boundingBox();
  if (!box) throw new Error(`no column for ${day}`);
  return box;
}

async function press(keys: string) {
  await page.keyboard.press(keys);
  await page.waitForTimeout(150);
}

async function viewSwitchMs(key: string): Promise<number> {
  await page.evaluate(() => {
    const target = window;
    target.__calSwitch = 0;
    document.addEventListener(
      "keydown",
      (event) => {
        const start = event.timeStamp;
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            target.__calSwitch = performance.now() - start;
          }),
        );
      },
      { once: true, capture: true },
    );
  });
  await page.keyboard.press(key);
  return until("the view switch", () => page.evaluate(() => window.__calSwitch || null));
}

async function frameMonitor<T>(run: () => Promise<T>): Promise<{ result: T; frames: number[]; longTasks: number[] }> {
  await page.evaluate(() => {
    const target = window;
    target.__calFrames = [];
    target.__calLong = [];
    target.__calStop = false;
    let last = performance.now();
    const tick = (now: number) => {
      target.__calFrames?.push(now - last);
      last = now;
      if (!target.__calStop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) target.__calLong?.push(entry.duration);
    }).observe({ type: "longtask", buffered: false });
  });
  const result = await run();
  const data = await page.evaluate(() => {
    const target = window;
    target.__calStop = true;
    return { frames: (target.__calFrames ?? []).slice(1), longTasks: target.__calLong ?? [] };
  });
  return { result, ...data };
}

const percentile = (values: number[], fraction: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return Number((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? 0).toFixed(1));
};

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

  // Seed: a quiet fixture week eight weeks out, and a busy current month (2,000 events, 5,000 tasks).
  const today = await localToday();
  const fixtureDay = addDays(today, 56);
  const monthDays = 30;
  const seeded = await page.evaluate(
    async ({ today, fixtureDay, monthDays }) => {
      const api = window.openbot.planner;
      const pad = (value: number) => String(value).padStart(2, "0");
      const shift = (day: string, days: number) => {
        const date = new Date(`${day}T12:00:00Z`);
        date.setUTCDate(date.getUTCDate() + days);
        return date.toISOString().slice(0, 10);
      };
      let seed = 11;
      const random = () => {
        seed = (seed * 16_807) % 2_147_483_647;
        return seed / 2_147_483_647;
      };
      const ops: PlannerOp[] = [];
      // "A month" of 2,000 events: the 30 days around today, so the busy week is full.
      const monthStart = shift(today, -14);
      const titles = [
        "Standup",
        "Client call",
        "Focus",
        "Review",
        "Lunch",
        "Interview",
        "Planning",
        "Gym",
        "1:1",
        "Workshop",
      ];
      for (let index = 0; index < 2_000; index++) {
        const day = shift(monthStart, Math.floor(random() * monthDays));
        const minute = 7 * 60 + Math.floor(random() * 50) * 15;
        const length = [15, 30, 45, 60, 90, 120][Math.floor(random() * 6)] ?? 60;
        const end = minute + length;
        ops.push({
          kind: "create",
          entity: "event",
          item: {
            title: `${titles[index % titles.length]} ${index + 1}`,
            start: `${day}T${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`,
            end: `${day}T${pad(Math.floor(end / 60))}:${pad(end % 60)}`,
          },
        });
      }
      for (let index = 0; index < 5_000; index++) {
        const kind = index % 5;
        const day = shift(today, Math.floor(random() * 90) - 45);
        const minute = 8 * 60 + Math.floor(random() * 40) * 15;
        const due =
          kind === 0 || kind === 1
            ? { date: day, time: `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}` }
            : kind === 2
              ? { date: day }
              : undefined;
        ops.push({
          kind: "create",
          entity: "task",
          item: {
            title: `Task ${index + 1}`,
            ...(due ? { due, status: "todo" } : { status: "inbox" }),
            ...(kind === 0 ? { durationMin: 30 + (index % 4) * 30 } : {}),
            tags: [index % 3 === 0 ? "work" : "home"],
          },
        });
      }
      ops.push(
        {
          kind: "create",
          entity: "event",
          item: {
            id: "e2e-review",
            title: "Quarterly review",
            start: `${fixtureDay}T10:00`,
            end: `${fixtureDay}T11:30`,
          },
        },
        {
          kind: "create",
          entity: "task",
          item: {
            id: "e2e-focus",
            title: "Focus block 90",
            due: { date: fixtureDay, time: "13:00" },
            durationMin: 90,
            status: "todo",
          },
        },
        {
          kind: "create",
          entity: "task",
          item: { id: "e2e-plumber", title: "Call the plumber", status: "inbox", order: -1000, durationMin: 30 },
        },
        {
          kind: "create",
          entity: "task",
          item: { id: "e2e-plan", title: "Plan the sprint", due: { date: fixtureDay }, status: "todo" },
        },
        {
          kind: "create",
          entity: "event",
          item: {
            id: "e2e-daily",
            title: "Daily check-in",
            start: `${fixtureDay}T08:00`,
            end: `${fixtureDay}T08:30`,
            repeat: { every: "day", interval: 1 },
          },
        },
      );
      const started = performance.now();
      for (let index = 0; index < ops.length; index += 250)
        await api.apply({
          op: { kind: "batch", ops: ops.slice(index, index + 250) },
          groupId: `seed:${index}`,
        });
      return { ops: ops.length, ms: Math.round(performance.now() - started) };
    },
    { today, fixtureDay, monthDays },
  );
  report.timings.seed = `${seeded.ops} creates in ${seeded.ms} ms`;
  const busy = await page.evaluate(([from, to]) => window.openbot.planner.calendar({ from, to }), [
    addDays(today, -14),
    addDays(today, monthDays - 15),
  ] as const);
  pass(
    "The busy month holds 2,000 events",
    busy.events.length === 2_000,
    `${busy.events.length} events, ${busy.tasks.length} tasks`,
  );

  // Planner (preview) on, start in the Week view.
  await page.evaluate(() => {
    window.localStorage.setItem("openbot:fork-planner-preview", "on");
    window.localStorage.setItem(
      "openbot:planner-calendar",
      JSON.stringify({ view: "week", daysCount: 3, filter: { hidden: [], tags: [], showDone: true }, inboxOpen: true }),
    );
  });
  await page.reload();
  await waitForWorkspace(page);
  await dismissWhatsNew(page);
  await dismissPromotions(page);
  const rail = page.getByRole("navigation", { name: "Pages" });
  await rail.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menu", { name: "More" }).getByRole("menuitem", { name: "Calendar", exact: true }).click();
  await page.locator(".cal-col").first().waitFor({ timeout: 20_000 });
  await settle();
  pass("Calendar opens from the rail and shows the week grid", (await page.locator(".cal-col").count()) === 7);
  await shot("01-week-busy");

  // Go to the quiet fixture week: eight weeks ahead, past the seeded tasks.
  const next = page.getByRole("button", { name: "Next week" });
  for (let index = 0; index < 8; index++) await next.click();
  await card("event:e2e-review").waitFor({ timeout: 10_000 });
  await settle();
  await shot("02-fixture-week");

  // (2) A 90-minute task is 1.5 h tall and checkable.
  const focus = card("task:e2e-focus");
  const focusBox = await focus.boundingBox();
  pass(
    "A 90-minute task is 1.5 hours tall",
    Math.abs((focusBox?.height ?? 0) - 1.5 * HOUR_PX) < 0.5,
    `${focusBox?.height} px, an hour is ${HOUR_PX} px`,
  );
  const checkbox = focus.getByRole("checkbox");
  await record("Check a task off on the calendar", async () => {
    const box = await checkbox.boundingBox();
    if (!box) throw new Error("no checkbox");
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await until("the task to be done", async () => (await readTask("e2e-focus")).status === "done");
  });
  pass("Its checkbox completes it", (await readTask("e2e-focus")).status === "done");
  pass("…and strikes it through", (await focus.getAttribute("data-done")) === "");
  await press("Meta+z");
  await until("the task to reopen", async () => (await readTask("e2e-focus")).status === "todo");
  pass("⌘Z reopens it", true);

  // (1) Dragging keeps the length; ⌘Z reverts it; ⇧⌘Z redoes it.
  const original = await readEvent("e2e-review");
  const target = addDays(fixtureDay, 2);
  await record("Drag an event to another day: the length stays; ⌘Z reverts", async () => {
    const box = await card("event:e2e-review").locator(".cal-card-body").boundingBox();
    const column = await columnBox(target);
    if (!box) throw new Error("no card");
    const grabY = box.y + 10;
    const minuteAtGrab = 10 * 60 + ((grabY - box.y) / HOUR_PX) * 60;
    const hoursTop = box.y - (10 * 60 * HOUR_PX) / 60;
    const targetY = hoursTop + ((15 * 60 + (minuteAtGrab - 10 * 60)) / 60) * HOUR_PX;
    await drag({ x: box.x + box.width / 2, y: grabY }, { x: column.x + column.width / 2, y: targetY });
    await until("the moved event", async () => (await readEvent("e2e-review")).start.startsWith(target));
    await settle();
    await shot("03-dragged");
    await press("Meta+z");
    await until("the undone event", async () => (await readEvent("e2e-review")).start === original.start);
    await settle();
  });
  const movedLength = await (async () => {
    await press("Shift+Meta+z");
    const redone = await until("the redone event", async () => {
      const event = await readEvent("e2e-review");
      return event.start.startsWith(target) ? event : null;
    });
    return { redone, minutes: (Date.parse(`${redone.end}:00Z`) - Date.parse(`${redone.start}:00Z`)) / 60_000 };
  })();
  pass(
    "Dragging moved the event to the target day and time",
    movedLength.redone.start === `${target}T15:00`,
    movedLength.redone.start,
  );
  pass("…and kept its length (90 minutes)", movedLength.minutes === 90, `${movedLength.minutes} minutes`);
  await press("Meta+z");
  const reverted = await until("the reverted event", async () => {
    const event = await readEvent("e2e-review");
    return event.start === original.start ? event : null;
  });
  pass(
    "⌘Z reverts the drag",
    reverted.start === original.start && reverted.end === original.end,
    `${reverted.start}–${reverted.end}`,
  );

  // Resize the bottom edge by 30 minutes; ⌘Z.
  await settle();
  const review = await card("event:e2e-review").boundingBox();
  if (!review) throw new Error("no review card");
  await drag(
    { x: review.x + review.width / 2, y: review.y + review.height - 2 },
    { x: review.x + review.width / 2, y: review.y + review.height - 2 + HOUR_PX / 2 },
    12,
  );
  const resized = await until("the resized event", async () => {
    const event = await readEvent("e2e-review");
    return event.end !== original.end ? event : null;
  });
  pass(
    "Dragging the bottom edge resizes it",
    resized.start === original.start && resized.end === `${fixtureDay}T12:00`,
    `${resized.start}–${resized.end}`,
  );
  await press("Meta+z");
  await until("the un-resized event", async () => (await readEvent("e2e-review")).end === original.end);
  pass("⌘Z reverts the resize", true);

  // Drop from the Inbox onto a time slot; ⌘Z puts it back.
  await record("Drop a task from the Inbox onto a time slot", async () => {
    const row = page.locator('.cal-inbox .cal-card[data-key="task:e2e-plumber"] .cal-card-body');
    await row.waitFor({ timeout: 10_000 });
    const box = await row.boundingBox();
    const column = await columnBox(addDays(fixtureDay, 1));
    const reviewBox = await card("event:e2e-review").boundingBox();
    if (!box || !reviewBox) throw new Error("no inbox row");
    const hoursTop = reviewBox.y - 10 * HOUR_PX;
    await drag(
      { x: box.x + 20, y: box.y + box.height / 2 },
      { x: column.x + column.width / 2, y: hoursTop + 12 * HOUR_PX + 2 },
    );
    await until("the scheduled task", async () => (await readTask("e2e-plumber")).due?.time === "12:00");
    await settle();
  });
  const plumber = await readTask("e2e-plumber");
  pass(
    "An Inbox task dropped on a slot gets that day and time and becomes a to-do",
    plumber.due?.date === addDays(fixtureDay, 1) && plumber.due?.time === "12:00" && plumber.status === "todo",
    JSON.stringify(plumber.due),
  );
  const plumberBox = await card("task:e2e-plumber").boundingBox();
  pass(
    "…and keeps its 30-minute height",
    Math.abs((plumberBox?.height ?? 0) - HOUR_PX / 2) < 0.5,
    `${plumberBox?.height} px`,
  );
  await press("Meta+z");
  const back = await until("the task back in the Inbox", async () => {
    const task = await readTask("e2e-plumber");
    return task.status === "inbox" ? task : null;
  });
  pass("⌘Z puts it back in the Inbox", back.due === undefined, JSON.stringify(back.due ?? null));

  // Drop a dated task on the This week strip.
  const strip = await page.locator(".cal-strip").first().boundingBox();
  const plan = await card("task:e2e-plan").locator(".cal-card-body").boundingBox();
  if (!strip || !plan) throw new Error("no strip");
  await drag(
    { x: plan.x + 30, y: plan.y + plan.height / 2 },
    { x: strip.x + strip.width / 2, y: strip.y + strip.height / 2 },
  );
  const planned = await until("the week task", async () => {
    const task = await readTask("e2e-plan");
    return task.due?.period === "week" ? task : null;
  });
  pass(
    "A task dropped on This week is scheduled for that week",
    planned.due?.period === "week",
    JSON.stringify(planned.due),
  );
  await press("Meta+z");
  await until("the dated task again", async () => (await readTask("e2e-plan")).due?.period === undefined);

  // Month view: a drag to another day keeps the time.
  await press("m");
  await page.locator(".cal-month-cell").first().waitFor();
  await settle();
  await shot("04-month-fixture");
  const chip = await card("event:e2e-review").locator(".cal-card-body").boundingBox();
  const cell = await page.locator(`.cal-month-cell[data-day="${addDays(fixtureDay, 3)}"]`).boundingBox();
  if (!chip || !cell) throw new Error("no month chip");
  await drag(
    { x: chip.x + 20, y: chip.y + chip.height / 2 },
    { x: cell.x + cell.width / 2, y: cell.y + cell.height - 12 },
  );
  const monthMoved = await until("the month move", async () => {
    const event = await readEvent("e2e-review");
    return event.start.startsWith(addDays(fixtureDay, 3)) ? event : null;
  });
  pass(
    "A month-view drop moves the day and keeps the time",
    monthMoved.start === `${addDays(fixtureDay, 3)}T10:00` && monthMoved.end === `${addDays(fixtureDay, 3)}T11:30`,
    monthMoved.start,
  );
  await press("Meta+z");
  await until("the month undo", async () => (await readEvent("e2e-review")).start === original.start);

  // Follow-ups (second landing): synced calendars, the item pane with Google Meet, inline create, the day pane,
  // and repeating events with "only this one / all events".
  await press("w");
  await card("event:e2e-review").waitFor({ timeout: 10_000 });
  await page.evaluate(async () => {
    await window.openbot.plannerSync.configure({ source: "apple-calendar", enabled: true });
    await window.openbot.plannerSync.syncNow({ source: "apple-calendar" });
  });
  const syncedKey = await until("the synced Apple events", async () => {
    const range = await page.evaluate(([from, to]) => window.openbot.planner.calendar({ from, to }), [
      fixtureDay,
      addDays(fixtureDay, 6),
    ] as const);
    const dentist = range.events.find((event) => event.title === "Dentist (Apple)");
    return dentist ? `event:${dentist.id}` : null;
  });
  // The page reads the sync status at most every 30 s; a reload of the page shows the new calendars at once.
  await page.reload();
  await waitForWorkspace(page);
  await page.getByRole("navigation", { name: "Pages" }).getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menu", { name: "More" }).getByRole("menuitem", { name: "Calendar", exact: true }).click();
  await page.locator(".cal-col").first().waitFor({ timeout: 20_000 });
  for (let index = 0; index < 8; index++) await page.getByRole("button", { name: "Next week" }).click();
  await card(syncedKey).waitFor({ timeout: 15_000 });
  await settle();

  await record("Synced calendars: colour, lock, and a per-calendar switch in the funnel", async () => {
    const synced = card(syncedKey);
    pass("A synced event is drawn in its calendar's colour", (await synced.getAttribute("data-colored")) === "");
    pass("…with a lock: it is read-only here", (await synced.locator(".cal-card-flags svg").count()) > 0);
    const before = await synced.boundingBox();
    if (!before) throw new Error("no synced card");
    await drag(
      { x: before.x + before.width / 2, y: before.y + 8 },
      { x: before.x + before.width / 2, y: before.y + 100 },
      10,
    );
    await settle();
    const after = await synced.boundingBox();
    pass("…and dragging it moves nothing", Math.abs((after?.y ?? 0) - before.y) < 1);
    await page.getByRole("button", { name: /^Show(,| filter|$)/u }).click();
    await page.getByRole("menuitem", { name: /Calendars/u }).hover();
    const work = page.getByRole("menuitemcheckbox", { name: /Work/u });
    await work.waitFor({ timeout: 5_000 });
    pass(
      "The funnel lists the synced calendars with colour dots",
      (await page.locator(".cal-calendar-dot").count()) >= 3,
    );
    await page.waitForTimeout(300);
    await page.getByRole("menuitemcheckbox", { name: /Home/u }).click();
    await page.waitForTimeout(300);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await settle();
    pass("Switching Home off hides its events", (await card(syncedKey).count()) === 0);
    await page.getByRole("button", { name: /^Show(,| filter|$)/u }).click();
    await page.getByRole("menuitem", { name: /Calendars/u }).hover();
    await page.getByRole("menuitemcheckbox", { name: /Home/u }).click();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await card(syncedKey).waitFor({ timeout: 5_000 });
    await settle();
  });

  await record("The item pane: rename, Add Google Meet link", async () => {
    const body = await card("event:e2e-review").locator(".cal-card-body").boundingBox();
    if (!body) throw new Error("no review card");
    await page.mouse.click(body.x + body.width / 2, body.y + 6);
    await page.locator(".cal-item-pane").waitFor({ timeout: 5_000 });
    pass(
      "A click on a card opens its pane",
      (await page.locator(".cal-item-pane .cal-pane-name input, .cal-item-pane input.cal-pane-name").count()) > 0,
    );
    await page.getByRole("button", { name: "Add Google Meet link" }).click();
    const links = await until("the Meet request", async () => {
      const event = (
        await page.evaluate(([from, to]) => window.openbot.planner.calendar({ from, to }), [
          fixtureDay,
          fixtureDay,
        ] as const)
      ).events.find((entry) => entry.id === "e2e-review");
      return event?.links.some((link) => link.kind === "url" && link.url === "https://meet.google.com/new")
        ? event.links
        : null;
    });
    pass("Add Google Meet link asks for a Meet room on the event", links.length > 0);
    await settle();
    await page.keyboard.press("Meta+z");
    await settle();
  });

  await record("Click or drag on an empty slot: a new event or task, typed in place", async () => {
    const eventDay = addDays(fixtureDay, 3);
    const column = await columnBox(eventDay);
    const reviewBox = await card("event:e2e-review").boundingBox();
    if (!reviewBox) throw new Error("no review card");
    const hoursTop = reviewBox.y - 10 * HOUR_PX;
    await page.mouse.click(column.x + column.width / 2, hoursTop + 13 * HOUR_PX + 4);
    await page.locator(".cal-draft input").waitFor({ timeout: 5_000 });
    await page.keyboard.type("Lunch with Sam", { delay: 30 });
    await page.keyboard.press("Enter");
    const lunch = await until("the new event", async () => {
      const range = await page.evaluate(([from, to]) => window.openbot.planner.calendar({ from, to }), [
        eventDay,
        eventDay,
      ] as const);
      return range.events.find((event) => event.title === "Lunch with Sam") ?? null;
    });
    pass(
      "A click on an empty slot and a title make an hour-long event there",
      lunch.start === `${eventDay}T13:00` && lunch.end === `${eventDay}T14:00`,
      `${lunch.start}–${lunch.end}`,
    );
    await settle();
    const taskDay = addDays(fixtureDay, 4);
    const taskColumn = await columnBox(taskDay);
    await drag(
      { x: taskColumn.x + taskColumn.width / 2, y: hoursTop + 15 * HOUR_PX + 2 },
      { x: taskColumn.x + taskColumn.width / 2, y: hoursTop + 17 * HOUR_PX + 2 },
      12,
    );
    await page.locator(".cal-draft input").waitFor({ timeout: 5_000 });
    await page.locator(".cal-draft").getByRole("button", { name: "Task" }).click();
    await page.keyboard.type("Write the report", { delay: 30 });
    await page.keyboard.press("Enter");
    const report2 = await until("the new task", async () => {
      const range = await page.evaluate(([from, to]) => window.openbot.planner.calendar({ from, to }), [
        taskDay,
        taskDay,
      ] as const);
      return range.tasks.find((task) => task.title === "Write the report") ?? null;
    });
    pass(
      "A drag on an empty slot picks the span; Task makes a task of that length",
      report2.due?.time === "15:00" && report2.durationMin === 120,
      JSON.stringify({ due: report2.due, durationMin: report2.durationMin }),
    );
    await settle();
    await press("Meta+z");
    await until("the task undone", async () => {
      const range = await page.evaluate(([from, to]) => window.openbot.planner.calendar({ from, to }), [
        taskDay,
        taskDay,
      ] as const);
      return !range.tasks.some((task) => task.title === "Write the report");
    });
    pass("⌘Z takes the new task back", true);
  });

  await record("The day pane", async () => {
    await page
      .getByRole("button", { name: new RegExp(`^Open .*${Number(fixtureDay.slice(8))}`, "u") })
      .first()
      .click();
    await page.locator(".cal-day-pane").waitFor({ timeout: 5_000 });
    pass("A click on a day's header opens the day pane", (await page.locator(".cal-day-pane .cal-card").count()) >= 2);
    await settle();
    await page.keyboard.press("Escape");
  });

  await record("A repeating event: only this one, or all events", async () => {
    const occurrenceDay = addDays(fixtureDay, 2);
    const occurrence = card(`event:e2e-daily@${occurrenceDay}`);
    pass(
      "A daily event shows on every day of the week",
      (await page.locator('.cal-card[data-key^="event:e2e-daily@"]').count()) === 7,
    );
    const box = await occurrence.locator(".cal-card-body").boundingBox();
    if (!box) throw new Error("no occurrence");
    await drag(
      { x: box.x + box.width / 2, y: box.y + box.height / 2 },
      { x: box.x + box.width / 2, y: box.y + box.height / 2 + 2 * HOUR_PX },
      14,
    );
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor({ timeout: 5_000 });
    pass(
      "Moving one occurrence asks: only this one, or all events",
      (await dialog.getByRole("button", { name: "All events" }).count()) === 1,
    );
    await settle();
    await dialog.getByRole("button", { name: "Only this one" }).click();
    const one = await until("the occurrence moved alone", async () => {
      const range = await page.evaluate(([from, to]) => window.openbot.planner.calendar({ from, to }), [
        occurrenceDay,
        occurrenceDay,
      ] as const);
      const series = range.events.find((event) => event.id === "e2e-daily");
      const copy = range.events.find((event) => event.title === "Daily check-in" && event.id !== "e2e-daily");
      return series?.repeat?.exceptDates?.includes(occurrenceDay) && copy ? { series, copy } : null;
    });
    pass(
      "Only this one: that day leaves the series and a copy takes the new time",
      one.copy.start === `${occurrenceDay}T10:00`,
      one.copy.start,
    );
    pass(
      "…the other days stay at 08:00",
      (await page.locator('.cal-card[data-key^="event:e2e-daily@"]').count()) === 6,
    );
    await settle();
    await press("Meta+z");
    await until("the occurrence back in the series", async () => {
      const range = await page.evaluate(([from, to]) => window.openbot.planner.calendar({ from, to }), [
        occurrenceDay,
        occurrenceDay,
      ] as const);
      return !range.events.find((event) => event.id === "e2e-daily")?.repeat?.exceptDates?.length;
    });
    pass("⌘Z puts it back", true);
    await settle();
    const again = await card(`event:e2e-daily@${occurrenceDay}`).locator(".cal-card-body").boundingBox();
    if (!again) throw new Error("no occurrence");
    await drag(
      { x: again.x + again.width / 2, y: again.y + again.height / 2 },
      { x: again.x + again.width / 2, y: again.y + again.height / 2 + HOUR_PX },
      14,
    );
    await dialog.waitFor({ timeout: 5_000 });
    await dialog.getByRole("button", { name: "All events" }).click();
    const all = await until("the series moved", async () => {
      const range = await page.evaluate(([from, to]) => window.openbot.planner.calendar({ from, to }), [
        fixtureDay,
        fixtureDay,
      ] as const);
      const series = range.events.find((event) => event.id === "e2e-daily");
      return series?.start === `${fixtureDay}T09:00` ? series : null;
    });
    pass(
      "All events: the whole series moves by the same hour",
      all.end === `${fixtureDay}T09:30`,
      `${all.start}–${all.end}`,
    );
    await settle();
    await press("Meta+z");
    await settle();
  });

  // (4) Smooth with a month of 2,000 events: view switches and a drag, timed in the page.
  await page.getByRole("button", { name: "Today", exact: true }).click();
  await settle();
  await press("w");
  await settle();
  await shot("05-week-busy");
  const switches: Record<string, number> = {};
  await record("A month of 2,000 events: switch views", async () => {
    for (const key of ["m", "w", "d", "w", "m", "w"]) {
      const ms = await viewSwitchMs(key);
      switches[`${key}${Object.keys(switches).filter((name) => name.startsWith(key)).length}`] = Math.round(ms);
      await page.waitForTimeout(350);
    }
  });
  report.timings.viewSwitchMs = Object.values(switches);
  const worstSwitch = Math.max(...Object.values(switches));
  pass(
    "View switches in the busy month land within 150 ms (next frame after the key)",
    worstSwitch < 150,
    JSON.stringify(switches),
  );
  const cards = await page.locator(".cal-col .cal-card").count();
  report.timings.busyWeekCards = cards;
  await settle();
  const busyCard = page.locator(".cal-col .cal-card[data-kind='event'] .cal-card-body").nth(Math.floor(cards / 3));
  const busyBox = await busyCard.boundingBox();
  if (!busyBox) throw new Error("no busy card");
  const monitored = await frameMonitor(async () => {
    await record("A month of 2,000 events: drag a card", async () => {
      await drag(
        { x: busyBox.x + busyBox.width / 2, y: busyBox.y + 4 },
        { x: busyBox.x + 300, y: busyBox.y + 150 },
        40,
      );
      await settle();
    });
  });
  report.timings.dragFrames = `${monitored.frames.length} frames, p50 ${percentile(monitored.frames, 0.5)} ms, p95 ${percentile(monitored.frames, 0.95)} ms, max ${percentile(monitored.frames, 1)} ms`;
  report.timings.dragLongTasks = monitored.longTasks.map((value) => Math.round(value));
  pass(
    "A drag in the busy week keeps frames under 34 ms at p95",
    percentile(monitored.frames, 0.95) < 34,
    String(report.timings.dragFrames),
  );
  await press("Meta+z");
  await settle();

  // The screencast of an invisible window runs at about 10 fps and drops frames on a busy page; for the video,
  // the busy drag is captured again step by step (CDP screenshots between pointer moves; timing measured above).
  await showPointer();
  const stepped = await page
    .locator(".cal-col .cal-card[data-kind='event'] .cal-card-body")
    .nth(Math.floor(cards / 4))
    .boundingBox();
  if (stepped) {
    label = "A month of 2,000 events: drag a card (step by step)";
    const from = { x: stepped.x + stepped.width / 2, y: stepped.y + 4 };
    const to = { x: from.x + 380, y: from.y + 120 };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    for (let index = 1; index <= 30; index++) {
      const t = index / 30;
      await page.mouse.move(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t);
      await stepFrame();
    }
    await page.mouse.up();
    await settle();
    for (let index = 0; index < 8; index++) await stepFrame();
    await press("Meta+z");
    await settle();
    for (let index = 0; index < 8; index++) await stepFrame();
  }

  // (3) The Schedule page still opens.
  await page.keyboard.press("Escape");
  const schedule = page.getByRole("button", { name: "Schedule", exact: true });
  if ((await schedule.count()) > 0) {
    await schedule.first().click();
  } else {
    await rail.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menu", { name: "More" }).getByRole("menuitem", { name: "Schedule", exact: true }).click();
  }
  await page.getByRole("heading", { name: "Schedule" }).first().waitFor({ timeout: 15_000 });
  await settle();
  await shot("06-schedule");
  pass(
    "The Schedule page still opens with its routine calendar",
    (await page.locator(".routine-planner").count()) === 1,
  );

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
