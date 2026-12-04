// Fork (docs/fork/FEATURES.md, "The launcher reads on any background", fork #194): screenshots and a screencast of the
// ⌥Space launcher as the user sees it, composited over a busy app window, on an invisible test copy with fake data.
// - Copies the perf harness's smoke seed into its own cache folder and starts the built app (out/) with
//   OPENBOT_TEST_INVISIBLE=1: no Dock icon, every window at opacity 0, no real hotkey (only a test one, pressed by
//   running its handler in the main process).
// - Turns Planner (preview) on, then shoots every tab empty, seeds tasks, events and notes (long titles too), and
//   shoots every tab, the Ask bot menu (open and scrolled), the @ # ! pickers and the ⌘Return actions, at two
//   screen sizes, dark and light.
// - The launcher window is transparent: each shot draws the app window behind it into the launcher page's own
//   background at the window's offset, so the page's pixels are what the screen would show there, clipped by the
//   window's bounds. compose.py (or any viewer) pastes the shot onto the backdrop at `offset`.
// Usage: bun scripts/fork/launcher-ui-proof.ts <out dir> [--video]
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { PlannerOp } from "@openbot/contracts/planner";
import { chromium, type Page } from "playwright-core";

const OWN_ROOT = join(homedir(), "Library", "Caches", "openbot-launcher-ui-proof");
const SHARED_TEMPLATE = join(homedir(), "Library", "Caches", "openbot-perf-harness", "templates", "smoke-v1");
process.env.OPENBOT_PERF_ROOT = OWN_ROOT;

const { ACTIVE_USER_DATA, templateRoot } = await import("./perf/paths");
const { restoreTemplate } = await import("./perf/seed");
const { launchPerfApp, writeWindowState, WINDOW } = await import("./perf/launch");
const { dismissPromotions, dismissWhatsNew, waitForWorkspace } = await import("./perf/warmup");

const OUT = resolve(process.argv[2] ?? join(import.meta.dirname, "../../.openbot-build/launcher-ui-proof"));
const VIDEO = process.argv.includes("--video");
const TEST_HOTKEY = "Control+Alt+Shift+Command+F20";
const SIZES = [
  { name: "large", width: 1440, height: 900 },
  { name: "small", width: 1100, height: 700 },
] as const;
const THEMES = ["dark", "light"] as const;

interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface ShotEntry {
  file: string;
  backdrop: string;
  offset: { x: number; y: number };
  launcher: Bounds;
  main: Bounds;
}
const manifest: { shots: ShotEntry[]; notes: string[]; video?: unknown } = { shots: [], notes: [] };

if (!existsSync(join(templateRoot("smoke"), "perf-seed-manifest.json"))) {
  if (!existsSync(SHARED_TEMPLATE))
    throw new Error("No perf smoke seed. Run: bun scripts/fork/perf/seed.ts --scale=smoke");
  mkdirSync(join(OWN_ROOT, "templates"), { recursive: true });
  execFileSync("cp", ["-c", "-R", SHARED_TEMPLATE, templateRoot("smoke")]);
}
restoreTemplate("smoke");
writeWindowState(ACTIVE_USER_DATA);
rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, "raw"), { recursive: true });

const app = await launchPerfApp({
  authApiUrl: "http://127.0.0.1:9",
  logPath: join(OUT, "app.log"),
  environment: { OPENBOT_TEST_LAUNCHER_HOTKEY: TEST_HOTKEY },
});
const { page } = app;
const inspector = app.inspector;
if (!inspector) throw new Error("No main-process inspector.");

const main = async <T>(expression: string): Promise<T> => {
  const text = await inspector.evaluate(`(async () => JSON.stringify(await (${expression})))()`);
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: the main process's own state, read back for this script only.
  return JSON.parse(String(text)) as T;
};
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

const MAIN_WINDOW = `require("electron").BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes("surface="))`;
const launcherBounds = () => main<Bounds>("globalThis.__openbotTestLauncher.launcher.window.getContentBounds()");
const mainBounds = () => main<Bounds>(`${MAIN_WINDOW}.getContentBounds()`);
const launcherVisible = () => main<boolean>("globalThis.__openbotTestLauncher.launcher.visible");

/** A screen of this size: the main window fills it and the launcher places itself on it. */
async function useScreen(size: { width: number; height: number }) {
  const area = { x: WINDOW.x, y: WINDOW.y, width: size.width, height: size.height };
  await main(`(() => {
    const { screen } = require("electron");
    const proof = (globalThis.__proofScreen ??= { near: screen.getDisplayNearestPoint.bind(screen) });
    const area = ${JSON.stringify(area)};
    screen.getDisplayNearestPoint = (point) => ({ ...proof.near(point), workArea: area, bounds: area });
    ${MAIN_WINDOW}.setBounds(area, false);
    return true;
  })()`);
  await wait(500);
}

let launcher: Page | null = null;
const ui = (): Page => {
  if (!launcher) throw new Error("No launcher window yet.");
  return launcher;
};

async function backdrop(name: string): Promise<{ backdrop: string; main: Bounds }> {
  const file = join(OUT, "raw", `backdrop-${name}.png`);
  await page.screenshot({ path: file });
  return { backdrop: file, main: await mainBounds() };
}

/** Draws the backdrop into the launcher page at the window's offset (the page itself stays clear). */
async function paintBackdrop(file: string, main: Bounds) {
  const bounds = await launcherBounds();
  const url = `data:image/png;base64,${readFileSync(file).toString("base64")}`;
  await ui().evaluate(
    ({ url, x, y, width, height }) => {
      const style =
        document.querySelector<HTMLStyleElement>("#proof-backdrop") ??
        Object.assign(document.createElement("style"), { id: "proof-backdrop" });
      style.textContent = `html{background:url(${url}) no-repeat !important;background-position:${-x}px ${-y}px !important;background-size:${width}px ${height}px !important}`;
      document.head.append(style);
    },
    { url, x: bounds.x - main.x, y: bounds.y - main.y, width: main.width, height: main.height },
  );
}

let current: { backdrop: string; main: Bounds } | null = null;
async function shot(name: string) {
  if (!current) throw new Error("No backdrop.");
  await paintBackdrop(current.backdrop, current.main);
  await wait(120);
  const bounds = await launcherBounds();
  const file = join(OUT, "raw", `${name}.png`);
  await ui().screenshot({ path: file });
  manifest.shots.push({
    file,
    backdrop: current.backdrop,
    offset: { x: bounds.x - current.main.x, y: bounds.y - current.main.y },
    launcher: bounds,
    main: current.main,
  });
  process.stdout.write(`shot ${name} ${JSON.stringify(bounds)}\n`);
}

async function openLauncher() {
  if (await launcherVisible()) return;
  await main(`globalThis.__openbotTestLauncher.hotkeys.press("launcher")`);
  await until("the launcher to open", async () =>
    launcher?.evaluate(() => document.querySelector(".launcher-panel")?.getAttribute("data-state") === "open"),
  );
  await wait(350);
}

async function closeLauncher() {
  if (!(await launcherVisible())) return;
  await main("globalThis.__openbotTestLauncher.launcher.hide()");
  await until("the launcher to close", async () => !(await launcherVisible()), 3_000);
  await wait(150);
}

async function tab(id: string) {
  await ui().evaluate((id) => {
    document.querySelector<HTMLElement>(`.ui-fused-tabs-tab[data-tab-id="${id}"]`)?.click();
    document.querySelector<HTMLInputElement>(".launcher-capture-input")?.focus();
  }, id);
  await wait(450);
}

async function clearLine() {
  await ui().keyboard.press("Meta+A");
  await ui().keyboard.press("Backspace");
  await wait(150);
}

const botTrigger = () => ui().locator(".launcher-ask-bot").first();
const botMenuOpen = () => ui().evaluate(() => document.querySelector('[role="menu"]') !== null);

async function shootAll(prefix: string, full: boolean) {
  await openLauncher();
  await tab("search");
  await shot(`${prefix}-search-empty`);
  await ui().keyboard.type(full ? "plan" : "zzqx", { delay: 20 });
  await wait(700);
  await shot(`${prefix}-search-query`);
  await clearLine();
  for (const id of ["today", "tasks", "events", "calendar", "notes"]) {
    await tab(id);
    await wait(400);
    await shot(`${prefix}-${id}`);
  }
  await tab("ask");
  await shot(`${prefix}-ask-empty`);
  if (!full) return closeLauncher();
  await ui().keyboard.type("what is on my calendar this week", { delay: 15 });
  await until("the bot pick", async () =>
    ui().evaluate(() => document.querySelector(".launcher-ask-hint")?.textContent?.includes("Ask ")),
  );
  await wait(500);
  await shot(`${prefix}-ask-hint`);
  await botTrigger().click();
  await until("the bot menu", botMenuOpen);
  await wait(500);
  await shot(`${prefix}-ask-bot-menu`);
  const box = await ui()
    .locator('[role="menu"]')
    .first()
    .boundingBox()
    .catch(() => null);
  if (box) {
    await ui().mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await ui().mouse.wheel(0, 2000);
    await wait(400);
    await shot(`${prefix}-ask-bot-menu-scrolled`);
  }
  await ui().keyboard.press("Escape");
  await wait(300);
  manifest.notes.push(
    `${prefix}: Esc in the bot menu → menu ${(await botMenuOpen()) ? "still open" : "closed"}, launcher ${(await launcherVisible()) ? "open" : "closed"}`,
  );
  await openLauncher();
  await tab("today");
  await clearLine();
  await ui().keyboard.type("Water the plants @", { delay: 20 });
  await wait(500);
  await shot(`${prefix}-picker-date`);
  await clearLine();
  await ui().keyboard.type("Call the bank #", { delay: 20 });
  await wait(700);
  await shot(`${prefix}-picker-tag`);
  await clearLine();
  await ui().keyboard.type("Pay rent !", { delay: 20 });
  await wait(500);
  await shot(`${prefix}-picker-priority`);
  await clearLine();
  await tab("tasks");
  await ui().keyboard.press("ArrowDown");
  await ui().keyboard.press("Meta+Enter");
  await wait(500);
  await shot(`${prefix}-actions`);
  await ui().keyboard.press("Escape");
  await wait(200);
  await closeLauncher();
}

async function setTheme(theme: "dark" | "light") {
  await page.evaluate((appearance) => window.openbot.setAppAppearancePreference({ appearance }), theme);
  await wait(900);
}

/* ---------------------------------------------------------------- screencast */

async function recordVideo() {
  const frames = join(OUT, "frames");
  mkdirSync(frames, { recursive: true });
  const log: { file: string; at: number; step: string }[] = [];
  let step = "";
  let index = 0;
  const cdp = await ui().context().newCDPSession(ui());
  cdp.on("Page.screencastFrame", (frame: { data: string; sessionId: number; metadata: { timestamp?: number } }) => {
    void cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => undefined);
    const file = join(frames, `f${String(index++).padStart(5, "0")}.jpg`);
    writeFileSync(file, Buffer.from(frame.data, "base64"));
    log.push({ file, at: frame.metadata.timestamp ?? Date.now() / 1000, step });
  });
  const mark = (name: string) => {
    step = name;
    process.stdout.write(`video: ${name}\n`);
  };
  // JPEG keeps up with every frame the compositor draws (PNG encoding dropped it to ~9 fps).
  await cdp.send("Page.startScreencast", {
    format: "jpeg",
    quality: 92,
    maxWidth: 2000,
    maxHeight: 2000,
    everyNthFrame: 1,
  });
  try {
    mark("open");
    await main(`globalThis.__openbotTestLauncher.hotkeys.press("launcher")`);
    await wait(900);
    mark("Tab through the tabs");
    for (let count = 0; count < 6; count += 1) {
      await ui().keyboard.press("Tab");
      await wait(700);
    }
    mark("type a question");
    await ui().keyboard.type("what is on my calendar this week", { delay: 35 });
    await wait(900);
    mark("open the bot menu");
    await botTrigger().click();
    await wait(900);
    mark("scroll the bot menu");
    const box = await ui().locator('[role="menu"]').first().boundingBox();
    if (box) {
      await ui().mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      for (let tick = 0; tick < 12; tick += 1) {
        await ui().mouse.wheel(0, 40);
        await wait(60);
      }
      await wait(500);
      for (let tick = 0; tick < 12; tick += 1) {
        await ui().mouse.wheel(0, -40);
        await wait(60);
      }
      await wait(500);
    }
    mark("arrow keys in the bot menu");
    for (let count = 0; count < 6; count += 1) {
      await ui().keyboard.press("ArrowDown");
      await wait(260);
    }
    mark("Return picks the bot");
    await ui().keyboard.press("Enter");
    await wait(1000);
    mark("⌘Return opens the bot menu from the line");
    await ui().keyboard.press("Meta+Enter");
    await wait(700);
    await ui().keyboard.press("ArrowDown");
    await wait(300);
    await ui().keyboard.press("ArrowDown");
    await wait(500);
    mark("Esc closes only the menu");
    await ui().keyboard.press("Escape");
    await wait(900);
    mark("typing goes on in the line");
    await ui().keyboard.type(" please", { delay: 40 });
    await wait(500);
    mark("Shift+Tab back to Calendar and Events");
    await clearLine();
    await ui().keyboard.press("Shift+Tab");
    await wait(700);
    await ui().keyboard.press("Shift+Tab");
    await wait(700);
    await ui().keyboard.press("Shift+Tab");
    await wait(700);
    mark("Esc closes the launcher");
    await ui().keyboard.press("Escape");
    await wait(900);
  } finally {
    await cdp.send("Page.stopScreencast").catch(() => undefined);
    await cdp.detach().catch(() => undefined);
  }
  return log;
}

/* ---------------------------------------------------------------- run */

let failed: unknown = null;
try {
  await waitForWorkspace(page);
  await dismissWhatsNew(page);
  await dismissPromotions(page);
  await page.evaluate(() => window.localStorage.setItem("openbot:fork-planner-preview", "on"));
  await page.reload();
  await waitForWorkspace(page);
  await dismissWhatsNew(page);
  await dismissPromotions(page);
  await until(
    "the test hotkey",
    async () =>
      main<boolean>(
        `(() => globalThis.__openbotTestLauncher.launcher.status().plannerPreview && require("electron").globalShortcut.isRegistered(${JSON.stringify(TEST_HOTKEY)}))()`,
      ),
    60_000,
  );
  manifest.notes.push(
    `invisible: ${JSON.stringify(await main(`(() => { const { app, BrowserWindow } = require("electron"); return { dock: app.dock?.isVisible?.() ?? null, opacities: BrowserWindow.getAllWindows().map((w) => w.getOpacity()) }; })()`))}`,
  );
  // A busy chat behind the launcher.
  await page.locator(".sidebar-agent-item").first().click();
  await wait(1500);

  // Bots with roles (the Ask tab's best fit) and one long name.
  await page.evaluate(async () => {
    const listed = await window.openbot.agent.listAgents();
    const roles = [
      ["Team lead", "Plans the week, the calendar and the day; answers questions about tasks."],
      ["Video editor", "Cuts film, exports video and fixes export presets."],
      ["Software engineer", "Writes TypeScript and fixes bugs."],
    ] as const;
    for (const [index, agent] of listed.slice(0, 3).entries()) {
      const [title, description] = roles[index] ?? roles[0];
      await window.openbot.agent.updateAgent({ agentId: agent.id, title, description });
    }
    const last = listed.at(-1);
    if (last)
      await window.openbot.agent.updateAgent({
        agentId: last.id,
        name: "Quarterly finance reconciliation assistant",
      });
  });

  launcher = await until(
    "the launcher window",
    async () => {
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${app.cdpPort}`);
      return (
        browser
          .contexts()
          .flatMap((context) => context.pages())
          .find((candidate) => candidate.url().includes("surface=launcher")) ?? null
      );
    },
    40_000,
  );
  await launcher.waitForFunction(() => document.querySelector(".launcher-panel") !== null);

  // Empty planner first.
  await useScreen(SIZES[0]);
  for (const theme of THEMES) {
    await setTheme(theme);
    current = await backdrop(`${theme}-large`);
    await shootAll(`empty-${theme}-large`, false);
  }

  // Fake planner data, with long titles.
  await page.evaluate(async () => {
    const pad = (value: number) => String(value).padStart(2, "0");
    const now = new Date();
    const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const shift = (day: string, days: number) => {
      const date = new Date(`${day}T12:00:00Z`);
      date.setUTCDate(date.getUTCDate() + days);
      return date.toISOString().slice(0, 10);
    };
    const ops: PlannerOp[] = [
      {
        kind: "create",
        entity: "task",
        item: { title: "Pick up dry cleaning", due: { date: today }, tags: ["errand"] },
      },
      {
        kind: "create",
        entity: "task",
        item: {
          title:
            "Draft the onboarding checklist for the three new contractors, including laptop setup, accounts, and the first-week calendar",
          due: { date: today, time: "09:30" },
          priority: 3,
          tags: ["work", "people", "onboarding", "q4"],
        },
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
        entity: "task",
        item: { title: "Plan the team offsite", due: { date: shift(today, 2) }, tags: ["planning"] },
      },
      { kind: "create", entity: "task", item: { title: "Book flights for the Lisbon trip", tags: ["travel"] } },
      {
        kind: "create",
        entity: "event",
        item: { title: "Design review · Anna", start: `${today}T10:00`, end: `${today}T11:00`, allDay: false },
      },
      {
        kind: "create",
        entity: "event",
        item: {
          title: "Quarterly planning with the whole product and engineering group, plus the follow-up retro",
          start: `${today}T14:00`,
          end: `${today}T16:30`,
          allDay: false,
          location: "Main conference room, 4th floor, building B",
        },
      },
      {
        kind: "create",
        entity: "event",
        item: { title: "Dinner with Pete", start: `${today}T19:00`, end: `${today}T21:00`, allDay: false },
      },
      { kind: "create", entity: "note", item: { title: "Product launch plan", bodyMd: "Plan", icon: "🚀" } },
      {
        kind: "create",
        entity: "note",
        item: {
          title: "Notes from the planning session about the roadmap for next year and the hiring plan",
          bodyMd: "Notes",
        },
      },
      { kind: "create", entity: "note", item: { title: "Weekend in Lisbon", bodyMd: "Trip" } },
    ];
    for (let index = 0; index < 40; index += 1)
      ops.push({
        kind: "create",
        entity: "task",
        item: {
          title: `Follow up ${index + 1}`,
          due: { date: shift(today, (index % 9) - 3) },
          tags: [`tag${index % 6}`],
        },
      });
    await window.openbot.planner.apply({ op: { kind: "batch", ops } });
  });
  await wait(600);

  for (const size of SIZES) {
    await useScreen(size);
    for (const theme of THEMES) {
      await setTheme(theme);
      current = await backdrop(`${theme}-${size.name}`);
      await shootAll(`${theme}-${size.name}`, true);
    }
  }

  if (VIDEO) {
    await useScreen(SIZES[0]);
    await setTheme("dark");
    current = await backdrop("video");
    await openLauncher();
    await tab("search");
    await paintBackdrop(current.backdrop, current.main);
    await closeLauncher();
    const before = await launcherBounds();
    const frames = await recordVideo();
    manifest.video = {
      frames,
      backdrop: current.backdrop,
      main: current.main,
      launcherAtOpen: before,
    };
  }
} catch (error) {
  failed = error;
  process.stdout.write(`ERROR ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  if (launcher) await launcher.screenshot({ path: join(OUT, "error-launcher.png") }).catch(() => undefined);
} finally {
  writeFileSync(join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2));
  await app.stop();
}
process.exit(failed ? 1 : 0);
