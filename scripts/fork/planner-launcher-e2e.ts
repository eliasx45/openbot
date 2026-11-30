// Fork (docs/fork/FEATURES.md, "⌥Space launcher", WP-LAUNCHER): the launcher on an invisible test copy with fake
// data, against REPORT.md §6 row 6. Copies the perf harness's smoke seed into its own cache folder, starts the
// built app (out/) with OPENBOT_TEST_INVISIBLE=1 and a fake Codex, seeds 5,000 tasks, events and notes, and
// drives the launcher window with a real CDP keyboard and pointer:
//   (1) opens from another app (the hotkey's handler) in under 150 ms, measured from the key to the settled frame;
//   (2) the tab indicator moves in about 85 ms, the same for one tab or six;
//   (3) the Calendar tab adds a task on the picked day;
//   (4) Esc closes the picker, then the actions, then the panel;
//   (5) it never takes the focus unless the hotkey was pressed (open_launcher and the app open it unfocused);
// plus: opening a row brings the main window forward on it, Ask answers with live item rows, `open_launcher`
// through the real tool path, and the test copy holds no real hotkey (never ⌥Space).
// The test copy registers only a test-only hotkey (OPENBOT_TEST_LAUNCHER_HOTKEY) and the script presses it by
// running its handler in the main process: nothing is typed on the user's screen.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { PlannerOp } from "@openbot/contracts/planner";
import { chromium, type Page } from "playwright-core";

declare global {
  interface Window {
    __openbotLauncherTimings?: {
      seq: number;
      trigger: string;
      requestedAt: number;
      receivedAt: number;
      firstFrameAt: number | null;
      settledAt: number | null;
    }[];
  }
}

const OWN_ROOT = join(homedir(), "Library", "Caches", "openbot-planner-launcher-e2e");
const SHARED_TEMPLATE = join(homedir(), "Library", "Caches", "openbot-perf-harness", "templates", "smoke-v1");
process.env.OPENBOT_PERF_ROOT = OWN_ROOT;

const { ACTIVE_USER_DATA, templateRoot } = await import("./perf/paths");
const { restoreTemplate } = await import("./perf/seed");
const { launchPerfApp, writeWindowState } = await import("./perf/launch");
const { dismissPromotions, dismissWhatsNew, waitForWorkspace } = await import("./perf/warmup");

const OUT = resolve(
  process.env.PLANNER_LAUNCHER_OUT ?? join(import.meta.dirname, "../../.openbot-build/planner-launcher-e2e"),
);
const FRAMES = join(OUT, "frames");
const TEST_HOTKEY = "Control+Alt+Shift+Command+F20";
const RECORD = process.env.PLANNER_LAUNCHER_RECORD !== "0";

interface Check {
  name: string;
  passed: boolean;
  detail?: string;
}
const report: {
  checks: Check[];
  timings: Record<string, string | number | number[]>;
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
const fakeCodex = join(OWN_ROOT, "codex");
writeFileSync(
  fakeCodex,
  `#!/bin/sh\nexec node ${JSON.stringify(resolve(import.meta.dirname, "planner-slash-fake-codex.cjs"))} "$@"\n`,
  { mode: 0o755 },
);

const app = await launchPerfApp({
  authApiUrl: "http://127.0.0.1:9",
  logPath: join(OUT, "app.log"),
  environment: {
    OPENBOT_CODEX_PATH: fakeCodex,
    PLANNER_FAKE_LOG: join(OWN_ROOT, "codex.jsonl"),
    OPENBOT_TEST_LAUNCHER_HOTKEY: TEST_HOTKEY,
  },
});
const { page } = app;
const inspector = app.inspector;
if (!inspector) throw new Error("No main-process inspector.");

const main = async <T>(expression: string): Promise<T> => {
  const text = await inspector.evaluate(`(async () => JSON.stringify(await (${expression})))()`);
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: the main process's own state, read back for this test only.
  return JSON.parse(String(text)) as T;
};
const pressHotkey = () => main<boolean>(`(() => globalThis.__openbotTestLauncher.hotkeys.press("launcher"))()`);
const controller = <T>(expression: string) =>
  main<T>(`((launcher) => ${expression})(globalThis.__openbotTestLauncher.launcher)`);

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
async function until<T>(what: string, probe: () => Promise<T | null | false | undefined>, timeoutMs = 10_000) {
  const started = Date.now();
  for (;;) {
    const value = await probe().catch(() => null);
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await wait(80);
  }
}

let launcher: Page | null = null;
const ui = (): Page => {
  if (!launcher) throw new Error("No launcher window yet.");
  return launcher;
};
const shot = async (target: Page, name: string) => {
  const path = join(OUT, `${name}.png`);
  await target.screenshot({ path });
  report.screenshots.push(path);
};

/* ---------------------------------------------------------------- recording */

let frameIndex = 0;
const frameLog: { file: string; at: number; label: string }[] = [];
let label = "";
let recording = false;

async function record(target: Page, name: string, run: () => Promise<void>) {
  if (!RECORD) return run();
  const cdp = await target.context().newCDPSession(target);
  cdp.on("Page.screencastFrame", (frame: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
    void cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => undefined);
    if (!recording) return;
    const file = join(FRAMES, `f${String(frameIndex++).padStart(5, "0")}.png`);
    writeFileSync(file, Buffer.from(frame.data, "base64"));
    frameLog.push({ file, at: frame.metadata.timestamp ?? Date.now() / 1000, label });
  });
  label = name;
  recording = true;
  await cdp.send("Page.startScreencast", { format: "png", maxWidth: 1400, maxHeight: 1400, everyNthFrame: 1 });
  try {
    await run();
    await wait(400);
  } finally {
    recording = false;
    await cdp.send("Page.stopScreencast").catch(() => undefined);
    await cdp.detach().catch(() => undefined);
  }
}

/** The launcher window is clear: for the video, a desktop-like backdrop behind the panel. */
async function backdrop(target: Page) {
  await target.addStyleTag({
    content: "html{background:radial-gradient(120% 140% at 30% 0%, #9fb7d9 0%, #6d8b5a 55%, #3f5a32 100%) !important}",
  });
}

/* ---------------------------------------------------------------- helpers */

async function localToday(target: Page): Promise<string> {
  return target.evaluate(() => {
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

async function findLauncherPage(): Promise<Page> {
  return until(
    "the launcher window",
    async () => {
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${app.cdpPort}`);
      const found = browser
        .contexts()
        .flatMap((context) => context.pages())
        .find((candidate) => candidate.url().includes("surface=launcher"));
      return found ?? null;
    },
    40_000,
  );
}

const panelState = () =>
  launcher?.evaluate(() => document.querySelector(".launcher-panel")?.getAttribute("data-state"));
const activeTab = () =>
  launcher?.evaluate(() => document.querySelector(".launcher-panel")?.getAttribute("data-tab") ?? null);

async function openWithHotkey(): Promise<{ firstFrame: number; settled: number; received: number }> {
  const before = await launcher?.evaluate(() => window.__openbotLauncherTimings?.length ?? 0);
  assert.ok(await pressHotkey(), "the test hotkey is registered");
  const timing = await until(
    "the launcher to settle",
    async () =>
      launcher?.evaluate((count) => {
        const all = window.__openbotLauncherTimings ?? [];
        const last = all.at(-1);
        return all.length > (count ?? 0) && last?.settledAt && last.firstFrameAt ? last : null;
      }, before),
    5_000,
  );
  if (!timing) throw new Error("no timing");
  return {
    received: timing.receivedAt - timing.requestedAt,
    firstFrame: (timing.firstFrameAt ?? 0) - timing.requestedAt,
    settled: (timing.settledAt ?? 0) - timing.requestedAt,
  };
}

async function closeWithEscape() {
  await launcher?.keyboard.press("Escape");
  await until("the launcher to close", async () => (await controller<boolean>("launcher.visible")) === false, 3_000);
}

const percentile = (values: number[], fraction: number) => {
  const sorted = [...values].sort((a, b) => a - b);
  return Number((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * fraction))] ?? 0).toFixed(1));
};

/* ---------------------------------------------------------------- run */

try {
  await waitForWorkspace(page);
  await page
    .getByRole("dialog", { name: /What.s new in OpenBot/u })
    .waitFor({ timeout: 15_000 })
    .catch(() => undefined);
  await dismissWhatsNew(page);
  await dismissPromotions(page);
  report.timings.invisible = JSON.stringify(
    await main<unknown>(
      `(() => { const { BrowserWindow, app } = require("electron"); return { dock: app.dock?.isVisible?.() ?? null, windows: BrowserWindow.getAllWindows().map((w) => ({ opacity: w.getOpacity(), focused: w.isFocused() })) }; })()`,
    ),
  );

  // The planner (preview) setting on: the bridge tells the main process, which takes the (test) hotkey.
  await page.evaluate(() => window.localStorage.setItem("openbot:fork-planner-preview", "on"));
  await page.reload();
  await waitForWorkspace(page);
  await dismissWhatsNew(page);
  await dismissPromotions(page);

  const shortcuts = await until(
    "the test hotkey",
    async () => {
      const state = await main<{ test: boolean; real: boolean; status: { registered: boolean } }>(
        `(() => { const { globalShortcut } = require("electron"); return { test: globalShortcut.isRegistered(${JSON.stringify(TEST_HOTKEY)}), real: globalShortcut.isRegistered("Alt+Space"), status: globalThis.__openbotTestLauncher.launcher.status() }; })()`,
      );
      return state.test ? state : null;
    },
    20_000,
  );
  pass("the test copy holds only its test hotkey, never ⌥Space", shortcuts.test && !shortcuts.real);

  // Fake data: three bots with titles, 5,000 tasks over the past and next weeks, events and notes.
  const today = await localToday(page);
  const seeded = await page.evaluate(
    async ({ today }) => {
      const api = window.openbot.planner;
      const shift = (day: string, days: number) => {
        const date = new Date(`${day}T12:00:00Z`);
        date.setUTCDate(date.getUTCDate() + days);
        return date.toISOString().slice(0, 10);
      };
      const started = performance.now();
      const fixtures: PlannerOp[] = [
        {
          kind: "create",
          entity: "task",
          item: { title: "Pick up dry cleaning", due: { date: today }, tags: ["errand"] },
        },
        {
          kind: "create",
          entity: "task",
          item: { title: "Pushups ×100", due: { date: today, time: "07:30" }, priority: 3, tags: ["fitness"] },
        },
        {
          kind: "create",
          entity: "task",
          item: {
            title: "Send the Q3 report to finance",
            due: { date: shift(today, -1), time: "15:00" },
            priority: 2,
            tags: ["work"],
          },
        },
        {
          kind: "create",
          entity: "task",
          item: { title: "Reply to Anna about the kickoff", due: { date: shift(today, -2) }, tags: ["work"] },
        },
        {
          kind: "create",
          entity: "event",
          item: { title: "Design review · Anna", start: `${today}T10:00`, end: `${today}T11:00`, allDay: false },
        },
        {
          kind: "create",
          entity: "event",
          item: { title: "Dinner with Pete", start: `${today}T19:00`, end: `${today}T21:00`, allDay: false },
        },
        { kind: "create", entity: "note", item: { title: "Welcome to the planner", bodyMd: "Hello", icon: "⭐" } },
        { kind: "create", entity: "note", item: { title: "Product launch plan", bodyMd: "Plan", icon: "🚀" } },
        { kind: "create", entity: "note", item: { title: "Weekend in Lisbon", bodyMd: "Trip" } },
      ];
      await api.apply({ op: { kind: "batch", ops: fixtures } });
      for (let batch = 0; batch < 10; batch += 1) {
        const ops: PlannerOp[] = Array.from({ length: 500 }, (_, index) => {
          const number = batch * 500 + index;
          return {
            kind: "create",
            entity: "task",
            item: {
              title: `Seeded task ${number}`,
              tags: [`seed${number % 12}`],
              ...(number % 5 === 0 ? {} : { due: { date: shift(today, (number % 60) - 30) } }),
            },
          };
        });
        await api.apply({ op: { kind: "batch", ops } });
      }
      const events: PlannerOp[] = Array.from({ length: 300 }, (_, index) => {
        const day = shift(today, (index % 40) - 10);
        const hour = String(8 + (index % 10)).padStart(2, "0");
        return {
          kind: "create",
          entity: "event",
          item: { title: `Meeting ${index}`, start: `${day}T${hour}:00`, end: `${day}T${hour}:45`, allDay: false },
        };
      });
      await api.apply({ op: { kind: "batch", ops: events } });
      return { ms: Math.round(performance.now() - started) };
    },
    { today },
  );
  report.timings.seed = seeded.ms;
  const agents = await page.evaluate(async () => {
    const listed = await window.openbot.agent.listAgents();
    const roles = [
      ["Team lead", "Plans the week, the calendar and the day; answers questions about tasks."],
      ["Video editor", "Cuts film, exports video and fixes export presets."],
      ["Software engineer", "Writes TypeScript and fixes bugs."],
    ] as const;
    const picked = listed.slice(0, 3);
    for (const [index, agent] of picked.entries()) {
      const [title, description] = roles[index] ?? roles[0];
      await window.openbot.agent.updateAgent({ agentId: agent.id, title, description });
    }
    return picked.map((agent, index) => ({ id: agent.id, name: agent.name, title: roles[index]?.[0] ?? "" }));
  });
  report.timings.agents = JSON.stringify(agents);

  launcher = await findLauncherPage();
  await launcher.waitForFunction(() => document.querySelector(".launcher-panel") !== null);
  if (RECORD) await backdrop(launcher);

  /* ---- (1) opens in under 150 ms, from another app: the hotkey's own handler, the window kept warm ---- */
  const opens: { firstFrame: number; settled: number; received: number }[] = [];
  for (let round = 0; round < 12; round += 1) {
    opens.push(await openWithHotkey());
    await wait(250);
    await closeWithEscape();
    await wait(200);
  }
  const settled = opens.slice(2).map((entry) => entry.settled);
  const first = opens.slice(2).map((entry) => entry.firstFrame);
  report.timings.open = JSON.stringify({
    firstFrameMedian: percentile(first, 0.5),
    firstFrameP95: percentile(first, 0.95),
    settledMedian: percentile(settled, 0.5),
    settledP95: percentile(settled, 0.95),
    all: opens,
  });
  pass(
    "(1) opens in under 150 ms (hotkey → settled frame)",
    percentile(settled, 0.95) < 150,
    `settled median ${percentile(settled, 0.5)} ms, p95 ${percentile(settled, 0.95)} ms; first frame median ${percentile(first, 0.5)} ms`,
  );

  /* ---- (5) focus: the hotkey takes the keyboard, the agent tool and the app do not ---- */
  const focusBefore = await controller<{ focus: boolean; trigger: string }[]>("launcher.focusLog");
  pass(
    "(5) every hotkey open asked for the keyboard",
    focusBefore.length >= 12 && focusBefore.every((entry) => entry.trigger === "hotkey" && entry.focus),
  );
  await controller(`launcher.open({ tab: "today" }, "agent")`);
  await until("the agent open", async () => (await panelState()) === "open");
  const agentEntry = (await controller<{ focus: boolean; trigger: string }[]>("launcher.focusLog")).at(-1);
  const focusedWindows = await main<number>(
    `(() => require("electron").BrowserWindow.getAllWindows().filter((w) => w.isFocused()).length)()`,
  );
  pass(
    "(5) open_launcher shows it without taking the focus",
    agentEntry?.trigger === "agent" && agentEntry.focus === false && focusedWindows === 0,
    JSON.stringify(agentEntry),
  );
  pass("(5) agent open lands on the asked tab", (await activeTab()) === "today");
  await controller("launcher.hide()");
  await until("closed", async () => (await controller<boolean>("launcher.visible")) === false);

  /* ---- Today, Tasks, Events, Calendar, Notes with 5,000 tasks; the tab indicator (2) ---- */
  const tabSwitches: number[] = [];
  const emptySwitches: string[] = [];
  await record(launcher, "Opens with ⌥Space, Tab steps through the tabs", async () => {
    await openWithHotkey();
    await wait(300);
    for (let step = 0; step < 6; step += 1) {
      const started = await launcher?.evaluate(() => performance.now());
      await launcher?.keyboard.press("Tab");
      const shown = await launcher?.evaluate(async (start) => {
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        return performance.now() - (start ?? 0);
      }, started);
      tabSwitches.push(Number((shown ?? 0).toFixed(1)));
      const filled = await launcher?.evaluate(
        () =>
          document.querySelector(
            ".ui-cross-blur-layer:not([data-leaving]) :is(.launcher-row, .launcher-empty, .launcher-month, .launcher-answer)",
          ) !== null || document.querySelector(".launcher-body") === null,
      );
      if (!filled) emptySwitches.push((await activeTab()) ?? "?");
      await wait(650);
      await shot(ui(), `tab-${String(step + 1)}-${(await activeTab()) ?? ""}`);
    }
  });
  report.timings.tabSwitchToSecondFrameMs = tabSwitches;
  pass("Tab steps through all seven tabs", (await activeTab()) === "ask");
  pass(
    "a switched tab shows its rows in its first frames (no empty card)",
    emptySwitches.length === 0,
    emptySwitches.join(", "),
  );

  // (2) the indicator: one tab and six tabs take the same 83 ms.
  const indicator = async (key: "Tab" | "Shift+Tab", times: number) =>
    launcher?.evaluate(
      async ({ key, times }) => {
        const pill = document.querySelector<HTMLElement>(".ui-fused-tabs-indicator");
        if (!pill) return null;
        const samples: { t: number; x: number }[] = [];
        const read = () => new DOMMatrixReadOnly(getComputedStyle(pill).transform).m41;
        const input = document.querySelector<HTMLInputElement>(".launcher-capture-input");
        const start = performance.now();
        // Switch directly to the target tab: the pill slides from the current one to it in one move.
        const tabs = [...document.querySelectorAll<HTMLElement>(".ui-fused-tabs-tab")];
        const current = tabs.findIndex((tab) => tab.getAttribute("aria-selected") === "true");
        const target = key === "Tab" ? (current + times) % tabs.length : (current - times + tabs.length) % tabs.length;
        tabs[target]?.click();
        input?.focus();
        let duration = 0;
        await new Promise<void>((done) => {
          const tick = () => {
            samples.push({ t: performance.now() - start, x: read() });
            const running = pill.getAnimations().find((animation) => animation.playState === "running");
            if (running) duration = Number(running.effect?.getComputedTiming().duration ?? 0);
            if (performance.now() - start < 220) requestAnimationFrame(tick);
            else done();
          };
          requestAnimationFrame(tick);
        });
        const last = samples.at(-1)?.x ?? 0;
        const settledAt = samples.find((sample) => Math.abs(sample.x - last) < 0.5)?.t ?? 0;
        return {
          duration,
          settledAt: Number(settledAt.toFixed(1)),
          distance: Math.round(Math.abs(last - (samples[0]?.x ?? 0))),
        };
      },
      { key, times },
    );
  const one = await indicator("Shift+Tab", 1);
  await wait(300);
  const six = await indicator("Shift+Tab", 5);
  report.timings.indicator = JSON.stringify({ one, six });
  pass(
    "(2) the tab indicator moves in about 85 ms, for one tab or six",
    one?.duration === 83 && six?.duration === 83 && (one.settledAt ?? 0) < 140 && (six.settledAt ?? 0) < 140,
    JSON.stringify({ one, six }),
  );

  /* ---- (3) the Calendar tab adds a task on the picked day ---- */
  await launcher.evaluate(() => {
    const tab = document.querySelector<HTMLElement>('.ui-fused-tabs-tab[data-tab-id="calendar"]');
    tab?.click();
    document.querySelector<HTMLInputElement>(".launcher-capture-input")?.focus();
  });
  await until("the Calendar tab", async () => (await activeTab()) === "calendar");
  await until("the month grid", async () =>
    launcher?.evaluate(() => document.querySelectorAll(".launcher-month-day").length > 27),
  );
  const picked = addDays(today, 3);
  await record(launcher, "Calendar: pick a day, add a task for this day", async () => {
    for (let step = 0; step < 3; step += 1) {
      await launcher?.keyboard.press("ArrowRight");
      await wait(220);
    }
    await launcher?.keyboard.type("Buy flowers for Mia #home", { delay: 45 });
    await wait(300);
    await shot(ui(), "calendar-typed");
    await launcher?.keyboard.press("Enter");
    await wait(700);
  });
  const selectedDay = await launcher.evaluate(
    () => document.querySelector('.launcher-month-day[aria-pressed="true"]')?.getAttribute("data-date") ?? null,
  );
  pass("the picked day is three days on", selectedDay === picked, String(selectedDay));
  const flowers = await until("the new task", async () => {
    const page = await launcher?.evaluate(() => window.openbot.planner.listTasks({ text: "Buy flowers", limit: 5 }));
    return page?.tasks[0] ?? null;
  });
  pass(
    "(3) the Calendar tab adds the task on the picked day",
    flowers.due?.date === picked && flowers.source === "launcher" && flowers.tags.includes("home"),
    JSON.stringify({ due: flowers.due, source: flowers.source, tags: flowers.tags }),
  );
  const listed = await until("the row in the day list", async () =>
    launcher?.evaluate(
      (id) =>
        document.querySelector(`.ui-cross-blur-layer:not([data-leaving]) .launcher-row[data-id="${id}"]`) !== null,
      flowers.id,
    ),
  );
  pass("the new task shows in the day's list", Boolean(listed));
  await shot(launcher, "calendar-added");

  /* ---- the live date token (§3 #13) and the @ picker; (4) the Esc order ---- */
  await launcher.evaluate(() => {
    document.querySelector<HTMLElement>('.ui-fused-tabs-tab[data-tab-id="today"]')?.click();
    document.querySelector<HTMLInputElement>(".launcher-capture-input")?.focus();
  });
  await until("Today", async () => (await activeTab()) === "today");
  let tokenAt = 0;
  await record(launcher, "Today: a date word gets its chip, @ opens the date picker, Esc closes it first", async () => {
    await launcher?.keyboard.type("Call the dentist tomorrow", { delay: 40 });
    tokenAt = (await launcher?.evaluate(() => document.querySelectorAll(".launcher-token").length)) ?? 0;
    await wait(300);
    await shot(ui(), "token-chip");
    await launcher?.keyboard.press("Meta+A");
    await launcher?.keyboard.press("Backspace");
    await launcher?.keyboard.type("Water the plants @", { delay: 40 });
    await wait(300);
  });
  pass("a typed date word gets its chip at once", tokenAt === 1, String(tokenAt));
  const menuOpen = (name: string) =>
    launcher?.evaluate((name) => document.querySelector(`[data-launcher-menu="${name}"]`) !== null, name);
  pass("@ opens the date picker", Boolean(await until("the date picker", async () => menuOpen("Dates"))));
  await shot(launcher, "picker-dates");
  await launcher.keyboard.press("Escape");
  await wait(150);
  pass("(4) Esc 1 closes the picker only", !(await menuOpen("Dates")) && (await panelState()) === "open");
  await launcher.keyboard.press("Meta+A");
  await launcher.keyboard.press("Backspace");
  await launcher.keyboard.press("ArrowDown");
  await launcher.keyboard.press("Meta+Enter");
  pass("⌘Return shows the row's actions", Boolean(await until("the actions", async () => menuOpen("Actions"))));
  await shot(launcher, "actions");
  await launcher.keyboard.press("Escape");
  await wait(150);
  pass("(4) Esc 2 closes the actions only", !(await menuOpen("Actions")) && (await panelState()) === "open");
  await launcher.keyboard.press("Escape");
  await until("the panel to close", async () => (await controller<boolean>("launcher.visible")) === false, 3_000);
  pass("(4) Esc 3 closes the panel", (await panelState()) === "closed");

  /* ---- opening a row brings the main window forward on it ---- */
  await openWithHotkey();
  await launcher.evaluate(() => {
    document.querySelector<HTMLElement>('.ui-fused-tabs-tab[data-tab-id="tasks"]')?.click();
    document.querySelector<HTMLInputElement>(".launcher-capture-input")?.focus();
  });
  const firstRow = await until("a task row", async () =>
    launcher?.evaluate(() => {
      const row = document.querySelector<HTMLElement>(
        '.ui-cross-blur-layer:not([data-leaving]) .launcher-row[data-entity="task"]',
      );
      return row
        ? { id: row.dataset.id ?? "", title: row.querySelector(".launcher-row-title")?.textContent ?? "" }
        : null;
    }),
  );
  const rowsInDom = await launcher.evaluate(() => document.querySelectorAll(".launcher-row").length);
  pass("Tasks with 5,000 tasks keeps a capped list", rowsInDom <= 130, `${rowsInDom} rows`);
  await shot(launcher, "tasks-5000");
  await launcher.keyboard.press("Enter");
  await until("the launcher to close", async () => (await controller<boolean>("launcher.visible")) === false, 3_000);
  const paneTitle = await until(
    "the task pane in the main window",
    async () =>
      page.evaluate(
        (title) =>
          [...document.querySelectorAll("input, textarea, h1, h2, [contenteditable]")].some((element) =>
            (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
              ? element.value
              : (element.textContent ?? "")
            ).includes(title),
          ),
        firstRow.title,
      ),
    10_000,
  );
  pass("Return on a row opens it in the main window (Tasks, its pane)", Boolean(paneTitle), firstRow.title);
  await shot(page, "main-window-task");

  /* ---- Ask: the best-fit bot answers with live item rows ---- */
  await openWithHotkey();
  await launcher.evaluate(() => {
    document.querySelector<HTMLElement>('.ui-fused-tabs-tab[data-tab-id="ask"]')?.click();
    document.querySelector<HTMLInputElement>(".launcher-capture-input")?.focus();
  });
  await record(launcher, "Ask: the best-fit bot answers with live item rows", async () => {
    await launcher?.keyboard.type("plan my day and the calendar", { delay: 40 });
    await until("the bot pick", async () =>
      launcher?.evaluate(() => document.querySelector(".launcher-ask-hint")?.textContent?.includes("Ask ")),
    );
    await wait(400);
    await shot(ui(), "ask-hint");
    await launcher?.keyboard.press("Enter");
    await until(
      "the answer",
      async () =>
        launcher?.evaluate(
          () => document.querySelector('[data-launcher-answer="answered"] .planner-item-cards .today-row') !== null,
        ),
      30_000,
    );
    await wait(600);
  });
  const answer = await launcher.evaluate(() => ({
    rows: document.querySelectorAll('[data-launcher-answer="answered"] .today-row').length,
    bot: document.querySelector(".launcher-answer-head")?.textContent ?? "",
  }));
  pass("Ask shows the answer with live item rows", answer.rows > 0, JSON.stringify(answer));
  const lead = agents.find((agent) => agent.title === "Team lead");
  pass("Ask went to the best-fit bot (the /task matcher)", Boolean(lead && answer.bot.includes(lead.name)), answer.bot);
  await shot(launcher, "ask-answer");
  await closeWithEscape();

  /* ---- open_launcher through the real tool path (a fake bot calls it) ---- */
  const bot = agents[0];
  if (bot) {
    const before = (await controller<unknown[]>("launcher.focusLog")).length;
    await page.evaluate(async (agentId) => {
      await window.openbot.agent.sendMessage({
        agentId,
        text: 'show my calendar PLANNER-CALL <<ARGS{"__tool":"open_launcher","tab":"calendar"}ARGS>>',
        clientMessageId: `launcher-e2e-${Date.now()}`,
      });
    }, bot.id);
    await until(
      "the tool to open the launcher",
      async () => (await controller<boolean>("launcher.visible")) && (await activeTab()) === "calendar",
      30_000,
    );
    const log = await controller<{ focus: boolean; trigger: string }[]>("launcher.focusLog");
    const added = log.slice(before);
    pass(
      "open_launcher (real tool path) opens the Calendar tab without the focus",
      added.length > 0 && added.every((entry) => entry.trigger === "agent" && !entry.focus),
      JSON.stringify(added),
    );
    await controller("launcher.hide()");
  }

  report.passed = report.checks.every((check) => check.passed);
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stdout.write(`ERROR ${report.error}\n`);
  if (launcher) await shot(launcher, "error-launcher").catch(() => undefined);
  await shot(page, "error-main").catch(() => undefined);
} finally {
  writeFileSync(join(OUT, "report.json"), JSON.stringify(report, null, 2));
  writeFileSync(join(OUT, "frames.json"), JSON.stringify(frameLog, null, 2));
  await app.stop();
}
process.exit(report.passed ? 0 : 1);
