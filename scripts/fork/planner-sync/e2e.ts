// Fork (docs/fork/FEATURES.md, "Planner calendar sync"): the WP-SYNC acceptance checks (REPORT.md §6 row 14) on an
// invisible test copy with fake data. The built app (out/) runs with OPENBOT_TEST_INVISIBLE=1 on a copy of the perf
// smoke seed, a fake EventKit store in a file (OPENBOT_FORK_EVENTKIT_FAKE: the Swift helper never starts, the
// Mac's real calendars are never read) and a mock Google server (OPENBOT_FORK_GOOGLE_CALENDAR_MOCK). Driven over CDP
// only (Playwright's pointer and keyboard), with a CDP screencast.
//
//   bun run build && tsx scripts/fork/planner-sync/e2e.ts [--out=<dir>]
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { PlannerEvent } from "@openbot/contracts/planner";
import type { Page } from "playwright-core";
import type { FakeEventKitData } from "../../../src/backend/planner/sync/fake-eventkit";
import { startGoogleMock } from "./google-mock";

const OWN_ROOT = join(homedir(), "Library", "Caches", "openbot-planner-sync-e2e");
const SHARED_TEMPLATE = join(homedir(), "Library", "Caches", "openbot-perf-harness", "templates", "smoke-v1");
process.env.OPENBOT_PERF_ROOT = OWN_ROOT;

const { ACTIVE_USER_DATA, templateRoot } = await import("../perf/paths");
const { restoreTemplate } = await import("../perf/seed");
const { launchPerfApp, writeWindowState } = await import("../perf/launch");
const { dismissPromotions, dismissWhatsNew, waitForWorkspace } = await import("../perf/warmup");
const { startRecording } = await import("../perf/recording");

const outArg = process.argv.find((arg) => arg.startsWith("--out="))?.slice(6);
const OUT = resolve(outArg ?? join(import.meta.dirname, "../../../.openbot-build/planner-sync-e2e"));
const FAKE = join(OUT, "fake-eventkit.json");
const report: {
  checks: { name: string; passed: boolean; detail?: string }[];
  timings: Record<string, number>;
  screenshots: string[];
  video?: string;
  /** Seconds into the video at which each check passed (for the labels). */
  marks: { at: number; label: string }[];
  passed: boolean;
  error?: string;
} = { checks: [], timings: {}, screenshots: [], marks: [], passed: false };
let recordedAt = 0;

function pass(name: string, condition: boolean, detail?: string) {
  report.checks.push({ name, passed: condition, ...(detail ? { detail } : {}) });
  if (recordedAt && condition) report.marks.push({ at: (Date.now() - recordedAt) / 1000, label: name });
  assert.ok(condition, detail ? `${name}: ${detail}` : name);
}

const pad = (value: number) => String(value).padStart(2, "0");
const localDay = (offset: number) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};
const TODAY = localDay(0);

const calendar = (id: string, title: string, color: string, account: string, writable = true, isDefault = false) => ({
  id,
  title,
  color,
  account,
  writable,
  isDefault,
});
const event = (id: string, calendarId: string, offset: number, title: string, hour = 10) => {
  const day = localDay(offset);
  return {
    id,
    key: `${id}|${day}T${pad(hour)}:00`,
    calendarId,
    title,
    start: `${day}T${pad(hour)}:00`,
    end: `${day}T${pad(hour + 1)}:00`,
    allDay: false,
    attendees: [],
    recurring: false,
  };
};

function seedFake(): FakeEventKitData {
  const named = [
    event("e-out-past", "home", -35, "Too old (−35 d)"),
    event("e-past", "home", -30, "Edge past (−30 d)"),
    event("e-today", "work", 0, "Standup today", 9),
    event("e-mid", "home", 45, "Dentist (+45 d)"),
    event("e-future", "work", 90, "Edge future (+90 d)"),
    event("e-out-future", "home", 95, "Too far (+95 d)"),
    event("e-holiday", "holidays", 3, "Holiday (read-only calendar)"),
  ];
  // Big data: 2,500 filler events and 2,500 open reminders (5,000 rows besides the named ones).
  const filler = Array.from({ length: 2_500 }, (_, index) =>
    event(`e-fill-${index}`, index % 2 ? "home" : "work", (index % 115) - 25, `Filler ${index}`, 7 + (index % 10)),
  );
  const reminders = [
    {
      id: "r-bank",
      calendarId: "todo",
      title: "Call the bank #money",
      completed: false,
      priority: 1,
      due: { date: TODAY, time: "16:00" },
    },
    { id: "r-milk", calendarId: "shop", title: "Milk", completed: false, priority: 0 },
    ...Array.from({ length: 2_500 }, (_, index) => ({
      id: `r-fill-${index}`,
      calendarId: index % 2 ? "todo" : "shop",
      title: `Errand ${index}`,
      completed: false,
      priority: 0,
    })),
  ];
  return {
    access: { event: "fullAccess", reminder: "fullAccess" },
    grant: "fullAccess",
    calendars: [
      calendar("home", "Home", "#1badf8", "iCloud", true, true),
      calendar("work", "Work", "#ff2968", "iCloud"),
      calendar("holidays", "Holidays", "#ff9500", "Other", false),
    ],
    lists: [
      calendar("todo", "Reminders", "#1badf8", "iCloud", true, true),
      calendar("shop", "Shopping", "#ffcc00", "iCloud"),
    ],
    events: [...named, ...filler],
    reminders,
  };
}

const readFake = (): FakeEventKitData => JSON.parse(readFileSync(FAKE, "utf8"));
const writeFake = (change: (data: FakeEventKitData) => void) => {
  const data = readFake();
  change(data);
  writeFileSync(FAKE, `${JSON.stringify(data, null, 2)}\n`);
};

async function until<T>(
  what: string,
  probe: () => Promise<T | null | undefined | false>,
  timeoutMs = 20_000,
): Promise<T> {
  const started = Date.now();
  process.stdout.write(`… ${what}\n`);
  for (;;) {
    const value = await Promise.race([
      probe(),
      new Promise<never>((_, fail) =>
        setTimeout(() => fail(new Error(`The app did not answer while waiting for: ${what}`)), 15_000),
      ),
    ]);
    if (value) {
      report.timings[what] = Date.now() - started;
      return value;
    }
    if (Date.now() - started > timeoutMs) throw new Error(`Timed out waiting for: ${what}`);
    await new Promise((done) => setTimeout(done, 150));
  }
}

/** Every planner event from −60 to +120 days (listEvents answers at most 500, so 10 days at a time). */
async function events(page: Page): Promise<PlannerEvent[]> {
  const ranges = Array.from({ length: 18 }, (_, index): [string, string] => [
    localDay(-60 + index * 10),
    localDay(-51 + index * 10),
  ]);
  const lists: PlannerEvent[][] = await page.evaluate(
    (all) => Promise.all(all.map(([from, to]) => window.openbot.planner.listEvents({ from, to }))),
    ranges,
  );
  return [...new Map(lists.flat().map((entry) => [entry.id, entry])).values()];
}
const taskByTitle = async (page: Page, title: string) =>
  (
    await page.evaluate((text) => window.openbot.planner.listTasks({ includeDone: true, text, limit: 5 }), title)
  ).tasks.find((task) => task.title === title);

if (!existsSync(join(templateRoot("smoke"), "manifest.json"))) {
  if (!existsSync(SHARED_TEMPLATE))
    throw new Error("No perf smoke seed. Run: bun scripts/fork/perf/seed.ts --scale=smoke");
  mkdirSync(join(OWN_ROOT, "templates"), { recursive: true });
  execFileSync("cp", ["-c", "-R", SHARED_TEMPLATE, templateRoot("smoke")]);
}
restoreTemplate("smoke");
writeWindowState(ACTIVE_USER_DATA);
mkdirSync(OUT, { recursive: true });
writeFileSync(FAKE, `${JSON.stringify(seedFake(), null, 2)}\n`);

const google = await startGoogleMock();
google.google.addAccount("acct-1", "elias@mock.example", [
  { id: "primary", summary: "elias@mock.example", backgroundColor: "#0b8043", accessRole: "owner", primary: true },
  { id: "team", summary: "Team", backgroundColor: "#8e24aa", accessRole: "reader" },
]);
google.google.put("acct-1", "team", {
  summary: "Team sync (Google)",
  start: { dateTime: new Date(`${localDay(1)}T11:00:00`).toISOString() },
  end: { dateTime: new Date(`${localDay(1)}T11:30:00`).toISOString() },
  hangoutLink: "https://meet.google.com/aaa-bbbb-ccc",
});

const app = await launchPerfApp({
  authApiUrl: "http://127.0.0.1:9",
  logPath: join(OUT, "app.log"),
  environment: { OPENBOT_FORK_EVENTKIT_FAKE: FAKE, OPENBOT_FORK_GOOGLE_CALENDAR_MOCK: google.url },
});
const { page } = app;
page.setDefaultTimeout(20_000);
let shotIndex = 0;
const shot = async (name: string) => {
  const path = join(OUT, `${String(++shotIndex).padStart(2, "0")}-${name}.png`);
  await page.screenshot({ path });
  report.screenshots.push(path);
};
const rail = page.getByRole("navigation", { name: "Pages" });
const source = (id: string) => page.locator(`[data-sync-source="${id}"]`);
const switchLabel = (scope: ReturnType<typeof source>, text: string) =>
  scope.locator("label.ui-switch-label", { hasText: new RegExp(`^${text.replace(/[()]/gu, "\\$&")}$`, "u") });
let recording: Awaited<ReturnType<typeof startRecording>> | null = null;

function helperProcesses(): string {
  try {
    return execFileSync("pgrep", ["-fl", "OpenBotEventKitBridge"], { encoding: "utf8" }).trim();
  } catch {
    return ""; // pgrep exits 1 when nothing matches
  }
}

try {
  await waitForWorkspace(page);
  await page
    .getByRole("dialog", { name: /What.s new in OpenBot/u })
    .waitFor({ timeout: 15_000 })
    .catch(() => undefined);
  await dismissWhatsNew(page);
  await dismissPromotions(page);
  const visible = await app.inspector?.evaluate(
    `(() => { const { BrowserWindow, app } = require("electron"); return JSON.stringify({ dock: app.dock?.isVisible?.() ?? null, windows: BrowserWindow.getAllWindows().map((w) => ({ opacity: w.getOpacity(), focused: w.isFocused() })) }); })()`,
  );
  report.checks.push({ name: `invisible test copy: ${String(visible)}`, passed: true });
  await rail.getByRole("button", { name: "Settings", exact: true }).click();
  pass(
    "Without the planner preview there is no Sync tab",
    (await page.getByRole("tab", { name: "Sync", exact: true }).count()) === 0,
  );
  await page.locator("label.ui-switch-label", { hasText: "Planner (preview)" }).click();
  await page.waitForFunction(() => window.localStorage.getItem("openbot:fork-planner-preview") === "on");
  const tab = page.getByRole("tab", { name: "Sync", exact: true });
  await tab.click();
  await source("apple-calendar").waitFor();
  recording = await startRecording(page, join(OUT, "planner-sync.mp4"), join(OUT, "frames"));
  recordedAt = Date.now();
  await page.waitForTimeout(600);
  await shot("sync-tab");

  // (1) Apple events from −30 to +90 days appear, read-only.
  let started = Date.now();
  await switchLabel(source("apple-calendar"), "Apple Calendar").click();
  const imported = await until(
    "Apple Calendar first sync",
    async () => {
      const list = await events(page);
      return list.length >= 1_000 ? list : null;
    },
    60_000,
  );
  report.timings["Apple Calendar first sync (2,500+ events)"] = Date.now() - started;
  const titles = new Set(imported.map((entry) => entry.title));
  pass("−30 d and +90 d events are in", titles.has("Edge past (−30 d)") && titles.has("Edge future (+90 d)"));
  pass("−35 d and +95 d events are out", !titles.has("Too old (−35 d)") && !titles.has("Too far (+95 d)"));
  pass(
    "Every Apple event is read-only",
    imported.every((entry) => entry.external?.readOnly === true && entry.source === "sync"),
  );
  const standup = imported.find((entry) => entry.title === "Standup today");
  const refused = await page.evaluate(
    (id) =>
      window.openbot.planner
        .apply({ op: { kind: "update", entity: "event", id, patch: { title: "Mine now" } } })
        .then(() => "applied")
        .catch((error: unknown) => String(error)),
    standup?.id ?? "",
  );
  pass("Editing a synced event is refused", /read-only/u.test(refused), refused);
  const undo = await page.evaluate(() =>
    window.openbot.planner
      .undo({})
      .then(() => "undone")
      .catch((error: unknown) => String(error)),
  );
  pass("The sync is not undoable", /nothing to undo/iu.test(undo), undo);
  await source("apple-calendar")
    .getByText(/Synced/u)
    .waitFor();
  await shot("apple-calendar-on");

  // Colour dot: pick a colour for Work.
  await page.getByRole("button", { name: "Colour of Work" }).click();
  await page.getByRole("group", { name: "Colour of Work" }).waitFor();
  await page.waitForTimeout(250);
  await shot("colour-swatches");
  await page.getByRole("button", { name: "#34c759", exact: true }).click();
  await until("Work colour saved", async () => {
    const status = await page.evaluate(() => window.openbot.plannerSync.status());
    return (
      status.sources.find((entry) => entry.source === "apple-calendar")?.calendars.find((entry) => entry.id === "work")
        ?.color === "#34c759"
    );
  });
  pass("The colour dot keeps the picked colour", true);

  // (2) Two-way: an OpenBot event shows in Calendar within one cycle and follows edits.
  await switchLabel(source("apple-calendar"), "Add my events to Apple Calendar").click();
  await page.waitForTimeout(400);
  const made = await page.evaluate(
    (day) =>
      window.openbot.planner.apply({
        op: {
          kind: "create",
          entity: "event",
          item: { title: "Ship review (OpenBot)", start: `${day}T15:00`, end: `${day}T16:00` },
        },
      }),
    TODAY,
  );
  const madeId = made.status === "applied" ? (made.refs[0]?.id ?? "") : "";
  started = Date.now();
  const copy = await until("OpenBot event in Calendar", async () =>
    readFake().events.find((entry) => entry.title === "Ship review (OpenBot)"),
  );
  report.timings["OpenBot event reaches Calendar"] = Date.now() - started;
  pass("The OpenBot event is in the default calendar", copy.calendarId === "home" && copy.start === `${TODAY}T15:00`);
  pass("…marked as OpenBot's own", copy.url === `openbot://planner/event/${madeId}`);
  await page.evaluate(
    ({ id, day }) =>
      window.openbot.planner.apply({
        op: { kind: "update", entity: "event", id, patch: { start: `${day}T17:00`, end: `${day}T18:30` } },
      }),
    { id: madeId, day: TODAY },
  );
  await until("Calendar copy follows the move", async () =>
    readFake().events.find(
      (entry) =>
        entry.title === "Ship review (OpenBot)" && entry.start === `${TODAY}T17:00` && entry.end === `${TODAY}T18:30`,
    ),
  );
  pass("The copy follows an edit in OpenBot", true);
  writeFake((data) => {
    data.events = data.events.map((entry) =>
      entry.id === copy.id ? { ...entry, title: "Edited in Calendar.app" } : entry,
    );
  });
  await until("OpenBot overwrites an edit to its copy", async () =>
    readFake().events.some((entry) => entry.id === copy.id && entry.title === "Ship review (OpenBot)"),
  );
  pass("OpenBot is in charge of its event (an edit in Calendar is overwritten)", true);
  pass(
    "The copy is not imported back",
    (await events(page)).filter((entry) => entry.title.startsWith("Ship review")).length === 1,
  );

  // (3) Reminders: completing syncs both ways.
  await switchLabel(source("apple-reminders"), "Apple Reminders").click();
  const bank = await until("Reminders imported", async () => taskByTitle(page, "Call the bank #money"), 60_000);
  pass(
    "A reminder is a task with its date, priority and tag",
    bank.due?.date === TODAY && bank.priority === 3 && bank.tags.includes("money"),
  );
  await shot("reminders-on");
  await page.evaluate((id) => window.openbot.planner.apply({ op: { kind: "complete", id, done: true } }), bank.id);
  await until(
    "Reminder completed in Reminders",
    async () => readFake().reminders.find((entry) => entry.id === "r-bank")?.completed === true,
  );
  pass("Completing the task completes the reminder", true);
  writeFake((data) => {
    data.reminders = data.reminders.map((entry) => (entry.id === "r-milk" ? { ...entry, completed: true } : entry));
  });
  await until("Task completed from Reminders", async () => (await taskByTitle(page, "Milk"))?.status === "done");
  pass("Completing the reminder completes the task", true);

  // Calendar list: turn Work off.
  await source("apple-calendar").locator('[data-calendar-id="work"] .ui-switch-control').click();
  await until(
    "Work events removed",
    async () => !(await events(page)).some((entry) => entry.calendarId === "apple-calendar/work"),
  );
  pass("A calendar turned off leaves the planner", true);
  await shot("work-off");

  // Google: one account, two-way, a Meet room.
  const account = source("google:acct-1");
  await account.scrollIntoViewIfNeeded();
  await switchLabel(account, "Show this account").click();
  await until("Google event in", async () =>
    (await events(page)).find((entry) => entry.title === "Team sync (Google)"),
  );
  await account.getByRole("button", { name: "Sync direction" }).click();
  await page.getByRole("option", { name: "Two-way" }).click();
  await page.waitForTimeout(300);
  await page.evaluate(
    (day) =>
      window.openbot.planner.apply({
        op: {
          kind: "create",
          entity: "event",
          item: {
            title: "Design call",
            start: `${day}T13:00`,
            end: `${day}T14:00`,
            calendarId: "google:acct-1/primary",
            links: [{ kind: "url", url: "https://meet.google.com/new" }],
          },
        },
      }),
    localDay(1),
  );
  await until("Meet room on the event", async () =>
    (await events(page)).find(
      (entry) =>
        entry.title === "Design call" &&
        entry.links.some((link) => link.kind === "url" && /meet\.google\.com\/[a-z0-9]{4}-/u.test(link.url)),
    ),
  );
  const remote = google.google.events("acct-1", "primary");
  pass(
    "The event is in Google with a Meet room",
    remote.some((entry) => entry.summary === "Design call" && typeof entry.hangoutLink === "string"),
  );
  pass("The Google calendar got no Apple event", !remote.some((entry) => entry.summary === "Ship review (OpenBot)"));
  await page.waitForTimeout(500);
  await shot("google-two-way");

  // (4) Turning a source off removes only the local copies.
  const outside = JSON.stringify(readFake());
  const googleBefore = JSON.stringify(google.google.events("acct-1", "primary"));
  await source("apple-calendar").scrollIntoViewIfNeeded();
  await switchLabel(source("apple-calendar"), "Apple Calendar").click();
  await until(
    "Apple copies gone",
    async () => !(await events(page)).some((entry) => entry.external?.source === "apple-calendar"),
  );
  await switchLabel(source("apple-reminders"), "Apple Reminders").click();
  await until("Reminder tasks gone", async () => !(await taskByTitle(page, "Errand 1")));
  await page.waitForTimeout(800);
  pass("Calendar and Reminders are unchanged", JSON.stringify(readFake()) === outside);
  pass("Google is unchanged", JSON.stringify(google.google.events("acct-1", "primary")) === googleBefore);
  pass(
    "OpenBot's own event stays",
    (await events(page)).some((entry) => entry.title === "Ship review (OpenBot)"),
  );
  await shot("sources-off");

  // Sync now from the toolbar runs the Google account that is still on.
  await page.locator(".planner-sync-toolbar").getByRole("button", { name: "Sync now" }).click();
  await account.getByText(/Synced/u).waitFor();
  pass("Sync now runs", true);
  await page.waitForTimeout(400);
  pass("The real EventKit helper never started in the test copy", helperProcesses() === "", helperProcesses());
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  await shot("failure").catch(() => undefined);
  process.exitCode = 1;
} finally {
  if (recording) {
    const result = await recording.stop().catch(() => null);
    if (result) report.video = join(OUT, "planner-sync.mp4");
  }
  await app.stop();
  await google.close();
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  rmSync(join(OWN_ROOT, "active"), { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
