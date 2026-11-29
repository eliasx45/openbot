// Fork (docs/fork/FEATURES.md, "Rail buttons move into the server menu"): drags rail buttons into the
// server button's menu and back on an invisible, isolated copy of the app with fake data (the perf
// harness's smoke seed), with real pointer drags through CDP `Input.dispatchMouseEvent`, then checks the
// layout after a full restart, fast repeated drags, the right-click commands, Cmd+, and a narrow window.
// While it drags, a sampler in the page records every rail button's place and opacity on every frame;
// the report counts jumps (a button that moves more than JUMP_PX in one frame), flicker (a button that
// hides and shows again) and long frames. Optional CDP screencast videos of the drag in and the drag out.
//
//   OPENBOT_PERF_ROOT=~/Library/Caches/openbot-perf-rail-overflow bun scripts/fork/rail-overflow/e2e.ts \
//     [--out <dir>] [--record]
//
// The smoke template must be in <PERF_ROOT>/templates/smoke-v1 (bun scripts/fork/perf/seed.ts --scale=smoke,
// or a copy). The copy runs with OPENBOT_TEST_INVISIBLE=1 (scripts/fork/perf/launch.ts): no Dock icon,
// windows at opacity 0 and click-through. Screenshots and videos come from CDP only.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { CDPSession, Page } from "playwright-core";
import { launchPerfApp, type PerfApp } from "../perf/launch";
import { PERF_ROOT } from "../perf/paths";
import { startRecording } from "../perf/recording";
import { restoreTemplate } from "../perf/seed";
import { dismissPromotions, dismissWhatsNew, useIsolatedRegistry, waitForWorkspace } from "../perf/warmup";

const NO_AUTH_API = "http://127.0.0.1:9";

declare global {
  interface Window {
    __railSampler?: { frames: Sample[]; running: boolean };
  }
}
const LAYOUT_KEY = "openbot:rail-layout";
/**
 * A button that moves this far in one frame jumped: most of a whole step at once (a rail step is 42 px,
 * a menu row 32 px). The slides ease out, so their first frame covers up to about half a step.
 */
const JUMP_PX = { rail: 34, row: 26 };
/** At the drop, the dropped button starts this close to where the dragged preview was. */
const DROP_GAP_PX = 6;

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const OUT = resolve(option("out") ?? "/Users/elias/OpenBot/Shared/gotham/features/rail-overflow/e2e");
const RECORD = process.argv.includes("--record");
mkdirSync(OUT, { recursive: true });
const print = (line: string) => process.stdout.write(`${line}\n`);
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

interface Result {
  step: string;
  ok: boolean;
  detail?: string | undefined;
  ms: number;
}
const results: Result[] = [];
const motion: Record<string, MotionReport> = {};

let app!: PerfApp;
let page!: Page;
let cdp!: CDPSession;

async function start(): Promise<void> {
  app = await launchPerfApp({ authApiUrl: NO_AUTH_API, logPath: join(PERF_ROOT, "logs", "rail-overflow-e2e.log") });
  page = app.page;
  await waitForWorkspace(page);
  await dismissWhatsNew(page);
  await dismissPromotions(page);
  cdp = await page.context().newCDPSession(page);
  await page.waitForTimeout(1_000);
}

async function shot(name: string): Promise<void> {
  await page.screenshot({ path: join(OUT, `${name}.png`) }).catch(() => undefined);
}

async function check(step: string, run: () => Promise<string | undefined>): Promise<void> {
  const started = Date.now();
  try {
    const detail = await run();
    results.push({ step, ok: true, detail, ms: Date.now() - started });
    print(`  ok   ${step}${detail ? ` (${detail})` : ""}`);
  } catch (error) {
    await shot(`failed-${results.length + 1}`);
    const detail = error instanceof Error ? error.message.split("\n")[0] : String(error);
    results.push({ step, ok: false, detail, ms: Date.now() - started });
    print(`  FAIL ${step}: ${detail}`);
  }
}

// ------------------------------------------------------------------------------------------ the page

interface RailState {
  top: string[];
  bottom: string[];
  rows: string[];
  saved: { top: string[]; bottom: string[]; server: string[] } | null;
}

async function railState(): Promise<RailState> {
  return page.evaluate((key) => {
    const ids = (selector: string) =>
      [...document.querySelectorAll<HTMLElement>(selector)].map(
        (element) => element.dataset.railItem ?? element.dataset.railRow ?? "",
      );
    const raw = localStorage.getItem(key);
    return {
      top: ids("nav.window-rail > .window-rail-group [data-rail-item]").filter((id) => id !== "agents"),
      bottom: ids("nav.window-rail .window-rail-end [data-rail-item]"),
      rows: ids(".server-menu [data-rail-row]"),
      saved: raw ? JSON.parse(raw) : null,
    };
  }, LAYOUT_KEY);
}

async function centerOf(selector: string): Promise<{ x: number; y: number }> {
  const box = await page.evaluate((query) => {
    const element = document.querySelector(query);
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }, selector);
  if (!box) throw new Error(`Nothing matches ${selector}.`);
  return box;
}

const item = (id: string) => `nav.window-rail [data-rail-item="${id}"] .window-rail-button`;
const row = (id: string) => `.server-menu [data-rail-row="${id}"] [role="menuitem"]`;
const SERVER = "nav.window-rail .window-rail-server";

async function mouse(type: "mouseMoved" | "mousePressed" | "mouseReleased", x: number, y: number, buttons = 0) {
  await cdp.send("Input.dispatchMouseEvent", {
    type,
    x,
    y,
    button: type === "mouseMoved" && buttons === 0 ? "none" : "left",
    buttons,
    clickCount: type === "mouseMoved" ? 0 : 1,
    pointerType: "mouse",
  });
}

/** A real pointer drag: press, `steps` moves along an eased path (`delayMs` apart), release. */
async function drag(
  from: { x: number; y: number },
  to: { x: number; y: number },
  options: { steps?: number; delayMs?: number; holdMs?: number } = {},
): Promise<void> {
  const steps = options.steps ?? 24;
  const delay = options.delayMs ?? 16;
  await mouse("mouseMoved", from.x, from.y);
  await mouse("mousePressed", from.x, from.y, 1);
  for (let step = 1; step <= steps; step += 1) {
    const t = step / steps;
    const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    // A slight arc, as a hand drags.
    const arc = Math.sin(t * Math.PI) * 18;
    await mouse("mouseMoved", from.x + (to.x - from.x) * eased + arc, from.y + (to.y - from.y) * eased, 1);
    if (delay > 0) await wait(delay);
  }
  await mouse("mouseMoved", to.x, to.y, 1);
  if (options.holdMs) await wait(options.holdMs);
  await mouse("mouseReleased", to.x, to.y, 1);
}

async function click(point: { x: number; y: number }, button: "left" | "right" = "left"): Promise<void> {
  await mouse("mouseMoved", point.x, point.y);
  for (const type of ["mousePressed", "mouseReleased"] as const) {
    await cdp.send("Input.dispatchMouseEvent", {
      type,
      x: point.x,
      y: point.y,
      button,
      buttons: type === "mousePressed" ? (button === "left" ? 1 : 2) : 0,
      clickCount: 1,
      pointerType: "mouse",
    });
  }
}

async function until<T>(
  read: () => Promise<T | null | undefined | false>,
  what: string,
  timeoutMs = 5_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}.`);
    await wait(100);
  }
}

async function settled(): Promise<void> {
  await page.waitForFunction(
    () =>
      !document.querySelector(".window-rail-drag-preview") &&
      !document.querySelector(".window-rail-drag-shield, [data-rail-drag-active]") &&
      !document.querySelector("[data-rail-settling]") &&
      document.getAnimations().every((animation) => {
        const target = animation.effect instanceof KeyframeEffect ? animation.effect.target : null;
        return !(
          target instanceof Element &&
          target.matches(
            "[data-rail-item], [data-rail-fixed], [data-rail-row], .window-rail-server, .window-rail-drag-preview",
          )
        );
      }),
    undefined,
    { timeout: 5_000 },
  );
}

let menuRetries = 0;

async function openServerMenu(): Promise<void> {
  const menu = page.locator(".server-menu[role='menu']");
  // Right after a start on a busy machine a first press can come before the app listens: press again.
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    if (await menu.isVisible().catch(() => false)) break;
    await click(await centerOf(SERVER));
    const shown = await menu
      .waitFor({ timeout: 4_000 })
      .then(() => true)
      .catch(() => false);
    if (shown) break;
    menuRetries += 1;
    print(`  (the server menu did not open on press ${attempt}; pressing again)`);
    if (attempt === 3) throw new Error("The server menu did not open.");
  }
  await page.waitForTimeout(250);
}

async function closeMenus(): Promise<void> {
  for (let tries = 0; tries < 3; tries += 1) {
    if ((await page.locator("[role='menu']").count()) === 0) return;
    await page.keyboard.press("Escape");
    await page.waitForTimeout(250);
  }
}

async function currentPage(): Promise<string | null> {
  return page.evaluate(() => document.querySelector("[data-window-page]")?.getAttribute("data-window-page") ?? null);
}

async function showAgents(): Promise<void> {
  await click(await centerOf(item("agents")));
  await page.waitForFunction(
    () => document.querySelector("[data-window-page]")?.getAttribute("data-window-page") === "agents",
    undefined,
    {
      timeout: 5_000,
    },
  );
}

// ------------------------------------------------------------------------------------- the sampler

interface Sample {
  t: number;
  items: Record<string, { x: number; y: number; w: number; o: number }>;
}

interface MotionReport {
  frames: number;
  longFrames: number;
  worstFrameMs: number;
  jumps: string[];
  flicker: string[];
  dropGaps: number[];
}

async function startSampler(): Promise<void> {
  await page.evaluate(() => {
    const state: { frames: Sample[]; running: boolean } = { frames: [], running: true };
    window.__railSampler = state;
    const read = () => {
      if (!state.running) return;
      const items: Record<string, { x: number; y: number; w: number; o: number }> = {};
      const elements = document.querySelectorAll<HTMLElement>(
        "[data-rail-item], [data-rail-fixed], [data-rail-row], .window-rail-drag-preview, nav.window-rail .window-rail-server",
      );
      let previews = 0;
      for (const element of elements) {
        // The fading copy of a closing menu is not the live menu.
        if (element.closest("[inert]") && !element.classList.contains("window-rail-drag-preview")) continue;
        const key = element.classList.contains("window-rail-drag-preview")
          ? `preview${previews++}`
          : element.classList.contains("window-rail-server")
            ? "server"
            : element.dataset.railRow !== undefined
              ? `row:${element.dataset.railRow}`
              : (element.dataset.railItem ?? element.dataset.railFixed ?? "?");
        const rect = element.getBoundingClientRect();
        let opacity = 1;
        for (let node: HTMLElement | null = element; node; node = node.parentElement)
          opacity *= Number(getComputedStyle(node).opacity);
        items[key] = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, w: rect.width, o: opacity };
      }
      state.frames.push({ t: performance.now(), items });
      requestAnimationFrame(read);
    };
    requestAnimationFrame(read);
  });
}

async function stopSampler(): Promise<Sample[]> {
  return page.evaluate(() => {
    const state = window.__railSampler;
    if (!state) return [];
    state.running = false;
    return state.frames;
  });
}

/**
 * Jumps: a button (not the dragged preview) that moves more than JUMP_PX between two frames. Flicker: a
 * button shown in one frame, hidden in the next and shown again within 3 frames (or the reverse), except
 * the dragged one, which hides while its preview is up. Drop gap: how far the dropped button's first
 * visible frame is from the preview's last frame.
 */
function analyze(frames: Sample[], dragged: readonly string[], name = "last"): MotionReport {
  rawFrames[name] = frames;
  const report: MotionReport = {
    frames: frames.length,
    longFrames: 0,
    worstFrameMs: 0,
    jumps: [],
    flicker: [],
    dropGaps: [],
  };
  for (let index = 1; index < frames.length; index += 1) {
    const before = frames[index - 1];
    const now = frames[index];
    if (!before || !now) continue;
    const frameMs = now.t - before.t;
    report.worstFrameMs = Math.max(report.worstFrameMs, Math.round(frameMs));
    if (frameMs > 25) report.longFrames += 1;
    for (const [key, place] of Object.entries(now.items)) {
      const was = before.items[key];
      if (!was || key.startsWith("preview")) continue;
      // A button that becomes visible (the dropped one) starts where it is drawn; its gap is checked below.
      if (was.o < 0.05 || place.o < 0.05) continue;
      // Per 60 Hz frame: a slow frame lets a slide cover more ground without a jump.
      const moved = Math.hypot(place.x - was.x, place.y - was.y) / Math.max(1, frameMs / 16.7);
      if (moved > (key.startsWith("row:") ? JUMP_PX.row : JUMP_PX.rail))
        report.jumps.push(`${key} ${Math.round(moved)}px at frame ${index}`);
    }
    // The drop: the preview is gone and the dragged button, hidden while it was dragged, shows again.
    const preview = before.items.preview0;
    if (preview && !now.items.preview0) {
      for (const id of dragged) {
        for (const key of [id, `row:${id}`]) {
          const hidden = before.items[key];
          const landed = now.items[key];
          if (!hidden || hidden.o >= 0.05 || !landed || landed.o <= 0.5) continue;
          // A menu row lands from the preview's left edge (it grows to its width), a button from its center.
          const dx = key.startsWith("row:")
            ? landed.x - landed.w / 2 - (preview.x - preview.w / 2)
            : landed.x - preview.x;
          report.dropGaps.push(Math.round(Math.hypot(dx, landed.y - preview.y)));
        }
      }
    }
  }
  const keys = new Set(frames.flatMap((frame) => Object.keys(frame.items)));
  for (const key of keys) {
    if (key.startsWith("preview") || dragged.some((id) => key === id || key === `row:${id}`)) continue;
    const shown = frames.map((frame) => {
      const place = frame.items[key];
      return place ? place.o > 0.5 : null;
    });
    for (let index = 1; index < shown.length - 1; index += 1) {
      const was = shown[index - 1];
      if (was === null || was === undefined || shown[index] === null || shown[index] === was) continue;
      const back = shown.slice(index + 1, index + 4).indexOf(was);
      if (back >= 0) report.flicker.push(`${key} at frame ${index}`);
    }
  }
  return report;
}

const rawFrames: Record<string, Sample[]> = {};

function assertSmooth(name: string, report: MotionReport): string {
  motion[name] = report;
  assert.equal(report.jumps.length, 0, `jumps: ${report.jumps.slice(0, 4).join(", ")}`);
  assert.equal(report.flicker.length, 0, `flicker: ${report.flicker.slice(0, 4).join(", ")}`);
  for (const gap of report.dropGaps)
    assert.ok(gap <= DROP_GAP_PX, `a dropped button started ${gap}px from its preview`);
  return `${report.frames} frames, ${report.longFrames} over 25 ms (worst ${report.worstFrameMs} ms), no jump, no flicker, drop gaps ${report.dropGaps.join("/") || "-"} px`;
}

// -------------------------------------------------------------------------------------------- the run

useIsolatedRegistry();
restoreTemplate("smoke");
await start();
print(`Test copy pid ${app.pid}, CDP :${app.cdpPort}. Results: ${OUT}`);

try {
  await check("the rail starts with the default layout", async () => {
    await page.evaluate((key) => localStorage.removeItem(key), LAYOUT_KEY);
    await page.reload();
    await waitForWorkspace(page);
    await dismissWhatsNew(page);
    cdp = await page.context().newCDPSession(page);
    await page.waitForTimeout(800);
    const state = await railState();
    assert.deepEqual(state.bottom, ["marketplace", "help", "settings"]);
    await shot("01-default-rail");
    return `top ${state.top.join(",")}; bottom ${state.bottom.join(",")}`;
  });

  // ---- drag 3 bottom buttons onto the server button
  const recordingIn = RECORD
    ? await startRecording(page, join(OUT, "drag-in.mp4"), join(PERF_ROOT, "work", "rail-in-frames"))
    : null;
  await page.waitForTimeout(400);
  await startSampler();
  for (const id of ["marketplace", "help", "settings"]) {
    await check(`drag ${id} onto the server button (it lights up, then takes the button)`, async () => {
      const from = await centerOf(item(id));
      const to = await centerOf(SERVER);
      // Hold over the server button for a moment, as a person does, to see it light up.
      await mouse("mouseMoved", from.x, from.y);
      await mouse("mousePressed", from.x, from.y, 1);
      for (let step = 1; step <= 24; step += 1) {
        const t = step / 24;
        const eased = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
        await mouse("mouseMoved", from.x + Math.sin(t * Math.PI) * 30, from.y + (to.y - from.y) * eased, 1);
        await wait(16);
      }
      await wait(120);
      const lit = await page.evaluate(
        (selector) => document.querySelector(selector)?.hasAttribute("data-rail-drop"),
        SERVER,
      );
      assert.ok(lit, "the server button did not light up under the drag");
      await mouse("mouseReleased", to.x, to.y, 1);
      await settled();
      const state = await railState();
      assert.ok(!state.bottom.includes(id), `${id} is still on the rail`);
      assert.ok(state.saved?.server.includes(id), `${id} is not saved in the server menu`);
      await page.waitForTimeout(250);
      return `server menu: ${state.saved?.server.join(", ")}`;
    });
  }
  await check("dragging in is smooth (frame sampler)", async () =>
    assertSmooth("drag-in", analyze(await stopSampler(), ["marketplace", "help", "settings"], "drag-in")),
  );
  await shot("02-three-moved");
  if (recordingIn) {
    await page.waitForTimeout(400);
    const video = await recordingIn.stop();
    print(`  video drag-in: ${video.frames} frames, ${video.seconds} s`);
  }

  await check("the server menu lists them in drop order", async () => {
    await openServerMenu();
    const state = await railState();
    assert.deepEqual(state.rows, ["marketplace", "help", "settings"]);
    await shot("03-server-menu");
    await closeMenus();
    return state.rows.join(", ");
  });

  await check("Cmd+, still opens Settings while Settings is in the server menu", async () => {
    await page.keyboard.press("Meta+Comma");
    await page.waitForFunction(
      () => document.querySelector("[data-window-page]")?.getAttribute("data-window-page") === "settings",
      undefined,
      {
        timeout: 5_000,
      },
    );
    await showAgents();
    return "settings page opened";
  });

  await check("each row opens its page: Marketplace", async () => {
    await openServerMenu();
    await click(await centerOf(row("marketplace")));
    await page.waitForFunction(
      () => document.querySelector("[data-window-page]")?.getAttribute("data-window-page") === "marketplace",
      undefined,
      {
        timeout: 5_000,
      },
    );
    await shot("04-row-marketplace");
    await showAgents();
    return "marketplace page";
  });

  await check("each row opens its page: Help shows its menu as a submenu", async () => {
    await openServerMenu();
    const point = await centerOf(row("help"));
    await mouse("mouseMoved", point.x - 20, point.y);
    await mouse("mouseMoved", point.x, point.y);
    await click(point);
    const guides = page.getByRole("menuitem", { name: "Guides" });
    await guides.waitFor({ timeout: 5_000 });
    await shot("05-row-help-submenu");
    await closeMenus();
    return "Help submenu with Guides";
  });

  await check("each row opens its page: Settings", async () => {
    await openServerMenu();
    await click(await centerOf(row("settings")));
    await page.waitForFunction(
      () => document.querySelector("[data-window-page]")?.getAttribute("data-window-page") === "settings",
      undefined,
      {
        timeout: 5_000,
      },
    );
    await shot("06-row-settings");
    await showAgents();
    return `page ${await currentPage()}`;
  });

  // ---- drag one back onto the rail, between Workflows and Tasks
  const recordingOut = RECORD
    ? await startRecording(page, join(OUT, "drag-out.mp4"), join(PERF_ROOT, "work", "rail-out-frames"))
    : null;
  await check("drag Settings out of the server menu onto the rail, between Workflows and Tasks", async () => {
    await openServerMenu();
    await page.waitForTimeout(300);
    await startSampler();
    const from = await centerOf(row("settings"));
    const workflows = await centerOf(item("workflows"));
    const tasks = await centerOf(item("tasks"));
    await drag(from, { x: workflows.x, y: (workflows.y + tasks.y) / 2 + 4 }, { steps: 30, delayMs: 16, holdMs: 250 });
    await settled();
    await page.waitForTimeout(250);
    const report = analyze(await stopSampler(), ["settings"], "drag-out");
    const state = await railState();
    assert.deepEqual(state.top.slice(0, 2), ["workflows", "settings"], `top is ${state.top.join(",")}`);
    assert.deepEqual(state.saved?.server, ["marketplace", "help"]);
    assert.equal(await page.locator(".server-menu[role='menu']").count(), 0, "the menu stayed open");
    const selected = await page.evaluate(() => window.getSelection()?.toString() ?? "");
    assert.equal(selected, "", `the drag selected text: ${selected.slice(0, 60)}`);
    await shot("07-settings-back-on-rail");
    return `${state.top.join(",")}; ${assertSmooth("drag-out", report)}`;
  });
  if (recordingOut) {
    await page.waitForTimeout(400);
    const video = await recordingOut.stop();
    print(`  video drag-out: ${video.frames} frames, ${video.seconds} s`);
  }

  await check("reorder inside the server menu by dragging a row", async () => {
    await openServerMenu();
    await startSampler();
    const from = await centerOf(row("help"));
    const to = await centerOf(row("marketplace"));
    await drag(from, { x: to.x, y: to.y - 8 }, { steps: 16, delayMs: 16, holdMs: 150 });
    await settled();
    const report = analyze(await stopSampler(), ["help"], "menu-reorder");
    const state = await railState();
    assert.deepEqual(state.saved?.server, ["help", "marketplace"]);
    await closeMenus();
    return assertSmooth("menu-reorder", report);
  });

  await check("reorder inside the rail by dragging (Usage above Workflows)", async () => {
    await startSampler();
    const from = await centerOf(item("usage"));
    const to = await centerOf(item("workflows"));
    await drag(from, { x: to.x, y: to.y - 10 }, { steps: 20, delayMs: 16, holdMs: 150 });
    await settled();
    const report = analyze(await stopSampler(), ["usage"], "rail-reorder");
    const state = await railState();
    assert.equal(state.top[0], "usage", `top is ${state.top.join(",")}`);
    return assertSmooth("rail-reorder", report);
  });

  const before = await railState();
  await app.stop();
  await check("the layout is the same after a full restart", async () => {
    await start();
    const after = await railState();
    assert.deepEqual(after.top, before.top);
    assert.deepEqual(after.bottom, before.bottom);
    assert.deepEqual(after.saved, before.saved);
    await openServerMenu();
    const rows = (await railState()).rows;
    assert.deepEqual(rows, before.saved?.server);
    await shot("08-after-restart");
    await closeMenus();
    return `top ${after.top.join(",")}; bottom ${after.bottom.join(",") || "-"}; menu ${rows.join(",")}`;
  });

  await check("fast repeated drags leave a consistent rail", async () => {
    await startSampler();
    const fast = { steps: 4, delayMs: 4 };
    for (let round = 0; round < 4; round += 1) {
      // In: Workflows onto the server button; out: back to the top.
      await drag(await centerOf(item("workflows")), await centerOf(SERVER), fast);
      await page.waitForTimeout(30);
      await openServerMenu();
      const top = await centerOf(item("usage"));
      await drag(await centerOf(row("workflows")), { x: top.x, y: top.y + 8 }, fast);
      await page.waitForTimeout(30);
      // Reorder two top buttons back and forth.
      await drag(await centerOf(item("tasks")), await centerOf(item("library")), fast);
      await drag(await centerOf(item("tasks")), await centerOf(item("usage")), fast);
    }
    await settled();
    await page.waitForTimeout(300);
    const report = analyze(await stopSampler(), ["workflows", "tasks"], "fast-drags");
    const state = await railState();
    const visible = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("nav.window-rail [data-rail-item]")].every(
        (element) => Number(getComputedStyle(element).opacity) === 1 && !element.hasAttribute("data-rail-dragging"),
      ),
    );
    assert.ok(visible, "a rail button stayed hidden or marked as dragged");
    assert.ok(state.top.includes("workflows"), `workflows is not on the rail: ${state.top.join(",")}`);
    assert.deepEqual([...state.top].sort(), [...(state.saved?.top ?? [])].sort());
    motion["fast-drags"] = report;
    return `top ${state.top.join(",")}; ${report.frames} frames, ${report.jumps.length} jumps, ${report.flicker.length} flicker`;
  });

  await check("right-click: Move to server menu, then Reset rail", async () => {
    await click(await centerOf(item("library")), "right");
    await page.getByRole("menuitem", { name: "Move to server menu" }).click();
    // A menu command runs once its menu has closed.
    let state = await until(async () => {
      const now = await railState();
      return now.saved?.server.includes("library") && !now.top.includes("library") ? now : null;
    }, "Library to move into the server menu");
    await settled();
    await click(await centerOf(item("agents")), "right");
    await page.getByRole("menuitem", { name: "Reset rail" }).click();
    state = await until(async () => {
      const now = await railState();
      return now.saved === null && now.top.includes("library") ? now : null;
    }, "the rail to reset");
    await settled();
    state = await railState();
    assert.deepEqual(state.bottom, ["marketplace", "help", "settings"], JSON.stringify(state));
    assert.deepEqual(state.top, ["workflows", "tasks", "usage", "library", "apps"], JSON.stringify(state));
    await shot("09-after-reset");
    return "moved, then reset to the default";
  });

  await check("a narrow window: the compact rail still drags in and out", async () => {
    // Wide enough for the rail (under 721 px the window has no rail), short, with the compact sidebar.
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 760,
      height: 560,
      deviceScaleFactor: 0,
      mobile: false,
    });
    await page.waitForTimeout(800);
    await drag(await centerOf(item("help")), await centerOf(SERVER), { steps: 12, delayMs: 16 });
    await settled();
    let state = await railState();
    assert.deepEqual(state.saved?.server, ["help"], JSON.stringify(state));
    await openServerMenu();
    const settings = await centerOf(item("settings"));
    await drag(await centerOf(row("help")), { x: settings.x, y: settings.y + 14 }, { steps: 12, delayMs: 16 });
    await settled();
    state = await railState();
    assert.deepEqual(state.bottom, ["marketplace", "settings", "help"], JSON.stringify(state));
    await shot("10-narrow");
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    return `bottom ${state.bottom.join(",")}`;
  });
} finally {
  await app.stop();
}

writeFileSync(join(OUT, "rail-overflow-frames.json"), JSON.stringify(rawFrames));
writeFileSync(join(OUT, "rail-overflow-e2e.json"), `${JSON.stringify({ results, motion, menuRetries }, null, 2)}\n`);
const failed = results.filter((result) => !result.ok);
print(`${results.length - failed.length}/${results.length} passed. Report: ${join(OUT, "rail-overflow-e2e.json")}`);
process.exit(failed.length > 0 ? 1 : 0);
