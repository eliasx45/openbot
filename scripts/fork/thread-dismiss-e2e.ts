// Fork (docs/fork/FEATURES.md #195 "Dismiss stale side-thread chips"): end-to-end check and demo of the side-thread
// strip under the chat header, on a hidden test copy (OPENBOT_TEST_INVISIBLE=1, the perf harness's launcher) with its
// own profile and fake threads only:
//
//   OPENBOT_PERF_ROOT=~/Library/Caches/openbot-thread-dismiss \
//     bun scripts/fork/thread-dismiss-e2e.ts --phase=before|after --out=<dir>
//
// Seeds one agent with side threads: stopped 3 days ago, stopped 1 hour ago, failed 30 minutes ago, two finished
// ones, and starts one that works (a slow fake Codex). Records the strip (CDP screencast, every frame kept in
// frames/ with marks.json for contact sheets) and writes report.json: the chips shown, and what each step did.
// "before" runs the same steps on a build without the feature and only records what it finds.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ConversationMessage } from "@openbot/contracts/ipc";
import { translateFor } from "@openbot/i18n";
import type { CDPSession, Locator, Page } from "playwright-core";
import { writePerfFakeCodex } from "./perf/fake-codex";
import { launchPerfApp, type PerfApp } from "./perf/launch";
import { ACTIVE_HOME, ACTIVE_USER_DATA, PERF_ROOT } from "./perf/paths";
import { restoreTemplate } from "./perf/seed";
import { dismissPromotions, dismissWhatsNew, waitForWorkspace } from "./perf/warmup";

const english = translateFor("en");
const NO_AUTH_API = "http://127.0.0.1:9";
const AGENT_ID = "thread-dismiss-agent";
const AGENT_NAME = "Scout";
const HOUR = 60 * 60 * 1000;
const SHARED_TEMPLATE = join(
  process.env.HOME ?? "",
  "Library",
  "Caches",
  "openbot-perf-harness",
  "templates",
  "smoke-v1",
);
const THREADS = {
  old: { title: "https://ichirosmedia.com/ use 10 subagents to audit every page", ago: 72 * HOUR },
  recent: { title: "Draft the launch post", ago: 1 * HOUR },
  failed: { title: "Check broken links", ago: 0.5 * HOUR },
  done: { title: "Weekly summary", ago: 2 * HOUR },
  older: { title: "Rename the assets", ago: 5 * HOUR },
} as const;
const THREAD_KEYS = ["old", "recent", "failed", "done", "older"] as const;
const WORKING_TEXT = "Index the media library";

declare global {
  interface Window {
    /** Set by armRemoval: ms from a pointerup to the frame after a chip left the strip. */
    __removal?: Promise<number>;
    __demoCursor?: HTMLElement;
  }
}

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const argument = (name: string) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);

if (!PERF_ROOT.includes("openbot-thread-dismiss"))
  throw new Error("Set OPENBOT_PERF_ROOT to a thread-dismiss cache dir.");
const PHASE = argument("phase") === "before" ? "before" : "after";
const OUT = argument("out") ?? join(PERF_ROOT, "out", PHASE);
mkdirSync(OUT, { recursive: true });
const lines: string[] = [];
const report: { phase: string; log: string[]; [measure: string]: unknown } = { phase: PHASE, log: lines };
const log = (line: string) => {
  process.stderr.write(`${line}\n`);
  lines.push(line);
};

// ------------------------------------------------------------------------------------------ seed

async function seed(): Promise<void> {
  const template = join(PERF_ROOT, "templates", "smoke-v1");
  if (!existsSync(template)) {
    mkdirSync(join(PERF_ROOT, "templates"), { recursive: true });
    execFileSync("cp", ["-c", "-R", SHARED_TEMPLATE, template]);
  }
  restoreTemplate("smoke");
  const { AgentStore } = await import("../../src/backend/agent-store");
  const { AgentThreadStore } = await import("../../src/backend/agent-threads/agent-thread-store");
  const { runCauseEffect } = await import("../../src/backend/effect-boundary");
  const { OpenBotDatabase } = await import("../../src/backend/openbot-database");
  const database = new OpenBotDatabase(ACTIVE_USER_DATA);
  const agentStore = new AgentStore(ACTIVE_USER_DATA, ACTIVE_HOME, database);
  await runCauseEffect(agentStore.initialize());
  try {
    await runCauseEffect(agentStore.getOrCreate(AGENT_ID, AGENT_NAME, "Research"));
    await runCauseEffect(
      agentStore.updateAgent({
        agentId: AGENT_ID,
        name: AGENT_NAME,
        title: "Research",
        description: "Fake agent with side threads.",
        provider: "codex",
        model: "gpt-5.5",
        reasoningEffort: "low",
        avatarSeed: AGENT_ID,
        avatarHue: null,
      }),
    );
    const threadId = await runCauseEffect(agentStore.ensureThreadId(AGENT_ID));
    const now = Date.now();
    const at = (ago: number) => new Date(now - ago).toISOString();
    const persist = (id: string, thread: string, text: string, ago: number) => {
      const messages: ConversationMessage[] = [
        { id: `${id}-u`, author: "user", source: "user", text, createdAt: at(ago + 60_000), status: "completed" },
        {
          id: `${id}-a`,
          turnId: `${id}-t`,
          author: "assistant",
          itemType: "agentMessage",
          text: `Working on: ${text}`,
          createdAt: at(ago),
          status: "completed",
        },
      ];
      database.persistConversation(
        { agentId: AGENT_ID, threadId: thread, activeTurnId: null, revision: 0, messages },
        "dev-seed.created",
        {},
        `thread-dismiss:${id}`,
      );
    };
    persist("main", threadId, "Plan the launch week.", 3 * HOUR);
    const store = new AgentThreadStore(database);
    const outcomes = {
      old: ["interrupted", null],
      recent: ["interrupted", null],
      failed: ["failed", "Auth expired"],
      done: ["completed", null],
      older: ["completed", null],
    } as const;
    for (const key of THREAD_KEYS) {
      const thread = THREADS[key];
      const record = store.create({ agentId: AGENT_ID, origin: "user", title: thread.title, titleSource: "agent" });
      persist(key, record.threadId, thread.title, thread.ago);
      const [outcome, error] = outcomes[key];
      database.connection
        .prepare("UPDATE projection_agent_threads SET outcome = ?, error = ?, updated_at = ? WHERE thread_id = ?")
        .run(outcome, error, at(thread.ago), record.threadId);
    }
  } finally {
    database.close();
  }
}

// ------------------------------------------------------------------------------------------ recording

interface Mark {
  label: string;
  at: number;
}

/** A CDP screencast that keeps every frame (frames/ + frames.json) and makes a 60 fps mp4. */
async function keepPainting(page: Page): Promise<() => Promise<void>> {
  const session: CDPSession = await page.context().newCDPSession(page);
  session.on("Page.screencastFrame", (frame) => {
    void session.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => undefined);
  });
  await session.send("Page.startScreencast", { format: "jpeg", quality: 10, maxWidth: 320, maxHeight: 200 });
  return async () => {
    await session.send("Page.stopScreencast").catch(() => undefined);
    await session.detach().catch(() => undefined);
  };
}

async function record(page: Page, directory: string) {
  rmSync(directory, { recursive: true, force: true });
  mkdirSync(join(directory, "frames"), { recursive: true });
  const session: CDPSession = await page.context().newCDPSession(page);
  const frames: { file: string; at: number }[] = [];
  const startedAt = Date.now() / 1000;
  session.on("Page.screencastFrame", (frame) => {
    const file = join(directory, "frames", `frame-${String(frames.length).padStart(6, "0")}.jpg`);
    writeFileSync(file, Buffer.from(frame.data, "base64"));
    frames.push({ file, at: frame.metadata.timestamp ?? Date.now() / 1000 });
    void session.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => undefined);
  });
  await session.send("Page.startScreencast", {
    format: "jpeg",
    quality: 90,
    maxWidth: 1440,
    maxHeight: 900,
    everyNthFrame: 1,
  });
  return async (mp4: string, marks: Mark[]) => {
    const stoppedAt = Date.now() / 1000;
    await session.send("Page.stopScreencast").catch(() => undefined);
    await session.detach().catch(() => undefined);
    const list: string[] = [];
    for (const [index, frame] of frames.entries()) {
      const next = frames[index + 1]?.at ?? stoppedAt;
      const begin = index === 0 ? Math.min(frame.at, startedAt) : frame.at;
      list.push(`file '${frame.file}'`, `duration ${Math.max(0.001, next - begin).toFixed(4)}`);
    }
    const last = frames.at(-1);
    if (last) list.push(`file '${last.file}'`);
    writeFileSync(join(directory, "frames.txt"), `${list.join("\n")}\n`);
    writeFileSync(join(directory, "frames.json"), `${JSON.stringify({ startedAt, stoppedAt, frames, marks })}\n`);
    execFileSync(
      "ffmpeg",
      [
        ...["-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", join(directory, "frames.txt")],
        ...["-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=60", "-c:v", "libx264", "-pix_fmt", "yuv420p"],
        ...["-crf", "18", "-preset", "veryfast", "-movflags", "+faststart", mp4],
      ],
      { stdio: "inherit" },
    );
    return { frames: frames.length, seconds: Math.round((stoppedAt - startedAt) * 10) / 10 };
  };
}

// ------------------------------------------------------------------------------------------ helpers

/** A visible pointer and the step caption (the hidden window has no cursor). */
const OVERLAY = `(() => {
  if (window.__demoCursor) { const c = window.__demoCursor; try { c.hidePopover(); c.showPopover(); } catch {} return; }
  const c = document.createElement("div");
  c.setAttribute("popover", "manual");
  c.style.cssText = "position:fixed;inset:0;margin:0;padding:0;border:0;width:100vw;height:100vh;background:transparent;pointer-events:none;overflow:visible";
  c.innerHTML = '<div id="dc" style="position:absolute;left:0;top:0;width:16px;height:16px;margin:-8px 0 0 -8px;border-radius:50%;background:rgba(255,255,255,.8);box-shadow:0 0 0 2px rgba(0,0,0,.55);transition:transform .12s"></div>'
    + '<div id="dl" style="position:absolute;left:50%;bottom:18px;translate:-50% 0;padding:6px 12px;border-radius:8px;background:rgba(20,20,20,.84);color:#fff;font:600 14px system-ui,-apple-system,sans-serif;white-space:nowrap"></div>';
  document.body.append(c); c.showPopover(); window.__demoCursor = c;
  const dot = c.querySelector("#dc");
  addEventListener("pointermove", (e) => { dot.style.left = e.clientX + "px"; dot.style.top = e.clientY + "px"; }, true);
  addEventListener("pointerdown", (e) => { dot.style.transform = "scale(.6)"; dot.style.background = e.button === 2 ? "rgba(255,170,60,.9)" : "rgba(255,255,255,.8)"; }, true);
  addEventListener("pointerup", () => { dot.style.transform = ""; }, true);
})()`;

const marks: Mark[] = [];
async function caption(page: Page, text: string): Promise<void> {
  log(`— ${text}`);
  marks.push({ label: text, at: Date.now() / 1000 });
  // Text only: re-showing the popover would reset the page's :hover for a few frames.
  await page
    .evaluate(
      `(() => { const c = window.__demoCursor; if (c) c.querySelector("#dl").textContent = ${JSON.stringify(text)}; })()`,
    )
    .catch(() => undefined);
}

let pointer: [number, number] = [900, 500];
async function moveTo(page: Page, to: [number, number], steps = 16): Promise<void> {
  const from = pointer;
  for (let index = 1; index <= steps; index += 1) {
    const t = index / steps;
    const ease = 1 - (1 - t) * (1 - t);
    await page.mouse.move(from[0] + (to[0] - from[0]) * ease, from[1] + (to[1] - from[1]) * ease);
    await wait(16);
  }
  pointer = to;
}

async function center(locator: Locator): Promise<[number, number]> {
  const box = await locator.boundingBox({ timeout: 3_000 });
  if (!box) throw new Error("No box.");
  return [box.x + box.width / 2, box.y + box.height / 2];
}

async function clickAt(page: Page, to: [number, number], button: "left" | "right" = "left", steps = 16): Promise<void> {
  await moveTo(page, to, steps);
  await wait(120);
  await page.mouse.down({ button });
  await wait(70);
  await page.mouse.up({ button });
}

const strip = (page: Page) => page.locator(".side-threads-strip");
const chip = (page: Page, title: string) => page.locator(".side-threads-strip-chip").filter({ hasText: title }).first();
const dismiss = (page: Page, title: string) => chip(page, title).locator(".side-threads-strip-dismiss");

async function chips(page: Page): Promise<{ title: string; status: string | null; dismiss: boolean }[]> {
  return page.locator(".side-threads-strip-chip").evaluateAll((elements) =>
    elements.map((element) => ({
      title: element.querySelector(".side-threads-strip-title")?.textContent ?? "",
      status: element.getAttribute("data-status"),
      dismiss: element.querySelector(".side-threads-strip-dismiss") !== null,
    })),
  );
}

/** Boxes of the strip and the chat below it, to show nothing jumps but what should. */
async function layout(page: Page) {
  return page.evaluate(() => {
    const box = (selector: string) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const r = element.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    };
    return {
      strip: box(".side-threads-strip"),
      header: box(".conversation-header"),
      chips: [...document.querySelectorAll(".side-threads-strip-chip")].map((element) => {
        const r = element.getBoundingClientRect();
        return { x: Math.round(r.x), w: Math.round(r.width), h: Math.round(r.height) };
      }),
    };
  });
}

async function listTasks(page: Page) {
  return page.evaluate(
    (agentId) =>
      window.openbot.agent
        .listTasks(agentId)
        .then((snapshot) =>
          snapshot.tasks.map((task) => ({ title: task.title, state: task.state, outcome: task.outcome })),
        ),
    AGENT_ID,
  );
}

async function step(name: string, run: () => Promise<unknown>): Promise<void> {
  try {
    const result = await run();
    report[name] = result ?? "ok";
  } catch (error) {
    const message = error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error);
    report[name] = { error: message };
    log(`  ${name}: ${message}`);
  }
}

async function launch(codexEnvironment: Record<string, string>): Promise<PerfApp> {
  const app = await launchPerfApp({
    authApiUrl: NO_AUTH_API,
    environment: codexEnvironment,
    logPath: join(OUT, "logs", `${PHASE}.log`),
  });
  await waitForWorkspace(app.page);
  await dismissWhatsNew(app.page);
  await dismissPromotions(app.page);
  return app;
}

async function openChat(page: Page): Promise<void> {
  const row = page
    .locator(".sidebar-agent-item")
    .filter({ has: page.getByText(AGENT_NAME, { exact: true }) })
    .locator("button")
    .filter({ visible: true })
    .first();
  await row.waitFor({ timeout: 60_000 });
  for (let tries = 0; ; tries += 1) {
    await dismissWhatsNew(page);
    await dismissPromotions(page);
    try {
      await row.click({ timeout: 3_000 });
      break;
    } catch (error) {
      if (tries > 20) throw error;
    }
  }
  await page.getByText("Plan the launch week.").first().waitFor({ timeout: 30_000 });
}

async function startWorking(page: Page): Promise<void> {
  await page.evaluate((input) => window.openbot.agent.startTask(input), { agentId: AGENT_ID, text: WORKING_TEXT });
  await chip(page, WORKING_TEXT).waitFor({ timeout: 30_000 });
  await page.locator('.side-threads-strip-chip[data-status="working"]').first().waitFor({ timeout: 30_000 });
}

async function scheme(page: Page, value: "light" | "dark"): Promise<void> {
  await page.evaluate((appearance) => window.openbot.setAppAppearancePreference({ appearance }), value);
  await page.waitForFunction((next) => document.documentElement.dataset.openbotColorScheme === next, value, {
    timeout: 5_000,
  });
  await wait(400);
}

/** Milliseconds from the next pointerup to the frame after the chip left the strip (measured in the page). */
async function armRemoval(page: Page, title: string): Promise<void> {
  await page.evaluate((name) => {
    window.__removal = new Promise((done) => {
      let pressed = 0;
      addEventListener("pointerup", () => (pressed = performance.now()), { capture: true, once: true });
      const observer = new MutationObserver(() => {
        const shown = [...document.querySelectorAll(".side-threads-strip-title")].some((e) => e.textContent === name);
        if (shown || pressed === 0) return;
        observer.disconnect();
        requestAnimationFrame(() => done(Math.round(performance.now() - pressed)));
      });
      observer.observe(document.body, { subtree: true, childList: true });
    });
  }, title);
}

const removalMs = (page: Page) => page.evaluate(() => window.__removal ?? null);

const menuButton = (page: Page) => page.locator(".agent-threads-menu-button, .agent-threads-switcher").first();
const openMenu = (page: Page) => page.locator(".agent-threads-menu").first();
const menuRow = (page: Page, title: string) =>
  page
    .locator(".agent-threads-menu .agent-threads-menu-list .agent-threads-menu-item")
    .filter({ hasText: title })
    .first();

async function closeMenus(page: Page): Promise<void> {
  for (let index = 0; index < 3; index += 1) {
    if ((await page.locator('[role="menu"]').count()) === 0) return;
    await page.keyboard.press("Escape");
    await wait(250);
  }
}

// ------------------------------------------------------------------------------------------ the flow

async function painted(page: Page): Promise<void> {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

async function stills(page: Page): Promise<void> {
  const box = await strip(page).boundingBox();
  if (!box) return;
  const clip = { x: box.x, y: box.y - 4, width: Math.min(box.width, 1100), height: box.height + 8 };
  for (const mode of ["dark", "light"] as const) {
    await scheme(page, mode);
    await page.mouse.move(5, 890);
    await wait(250);
    await page.screenshot({ path: join(OUT, `strip-${mode}-rest.png`), clip });
    await step(`hover-${mode}`, async () => {
      await page.mouse.move(...(await center(chip(page, THREADS.recent.title))));
      await wait(350);
      await painted(page);
      await page.screenshot({ path: join(OUT, `strip-${mode}-hover-chip.png`), clip });
      await page.mouse.move(...(await center(dismiss(page, THREADS.recent.title))));
      await wait(350);
      await painted(page);
      await page.screenshot({ path: join(OUT, `strip-${mode}-hover-x.png`), clip });
      await page.mouse.move(5, 890);
      await chip(page, THREADS.recent.title).locator(".side-threads-strip-open").focus();
      await page.keyboard.press("Tab");
      await wait(250);
      report[`focus-${mode}`] = await page.evaluate(
        () => document.activeElement?.matches(".side-threads-strip-dismiss:focus-visible") ?? false,
      );
      await page.screenshot({ path: join(OUT, `strip-${mode}-focus-x.png`), clip });
      await page.evaluate(() => {
        const active = document.activeElement;
        if (active instanceof HTMLElement) active.blur();
      });
    });
    await step(`menu-${mode}`, async () => {
      await menuButton(page).click();
      await openMenu(page).waitFor({ timeout: 3_000 });
      await page.mouse.move(...(await center(menuRow(page, THREADS.old.title))));
      await wait(400);
      const box = await openMenu(page).boundingBox();
      if (box)
        await page.screenshot({
          path: join(OUT, `menu-${mode}-hover-row.png`),
          clip: { x: box.x - 6, y: box.y - 6, width: box.width + 12, height: box.height + 12 },
        });
      await closeMenus(page);
      await page.mouse.move(5, 890);
    });
  }
  await scheme(page, "dark");
  await page.mouse.move(...pointer);
  await wait(800);
}

async function flow(page: Page): Promise<void> {
  await caption(page, "Side threads under the header: stopped 3 days ago, stopped 1 h ago, failed 30 min ago, working");
  report.chipsAtStart = await chips(page);
  report.layoutAtStart = await layout(page);
  await wait(1600);

  await caption(page, "Hover the chip stopped 1 h ago");
  await step("hoverChip", async () => moveTo(page, await center(chip(page, THREADS.recent.title))));
  await wait(900);
  await caption(page, "Hover its ×");
  await step("hoverX", async () => moveTo(page, await center(dismiss(page, THREADS.recent.title)), 8));
  await wait(800);

  await caption(page, "Click × → the chip goes to Archived, with Undo");
  await step("clickX", async () => {
    await armRemoval(page, THREADS.recent.title);
    await clickAt(page, await center(dismiss(page, THREADS.recent.title)), "left");
    await chip(page, THREADS.recent.title).waitFor({ state: "detached", timeout: 5_000 });
    return { removalMs: await removalMs(page), chips: await chips(page), layout: await layout(page) };
  });
  await wait(500);

  await caption(page, "The thread is in the Archived submenu");
  await step("archivedSubmenu", async () => {
    await clickAt(page, await center(menuButton(page)), "left", 6);
    await openMenu(page).waitFor({ timeout: 3_000 });
    const archived = page.getByRole("menuitem", { name: english("conversation.threads.archived") }).first();
    await moveTo(page, await center(archived), 5);
    const item = page.locator(".agent-threads-archived .agent-threads-menu-item", { hasText: THREADS.recent.title });
    await item.first().waitFor({ timeout: 3_000 });
    const rows = (await page.locator(".agent-threads-archived .agent-threads-menu-item").allTextContents()).map(
      (text) => text.trim(),
    );
    await moveTo(page, await center(item.first()), 5);
    await wait(400);
    return rows;
  });
  await closeMenus(page);

  await caption(page, "Undo → the chip comes back");
  await step("undo", async () => {
    const undo = page.getByRole("button", { name: english("conversation.threads.deleteUndo.action") }).first();
    await clickAt(page, await center(undo), "left", 8);
    await chip(page, THREADS.recent.title).waitFor({ timeout: 5_000 });
    return { chips: await chips(page), tasks: await listTasks(page) };
  });
  await wait(1200);

  await caption(page, "Right-click the failed chip → Archive / Delete, as on a tab");
  await step("chipMenu", async () => {
    await clickAt(page, await center(chip(page, THREADS.failed.title)), "right");
    const menu = page.locator('[role="menu"]').last();
    await menu.waitFor({ timeout: 3_000 });
    const items = await menu.getByRole("menuitem").evaluateAll((elements) =>
      elements.map((element) => ({
        text: element.textContent?.trim() ?? "",
        disabled: element.getAttribute("aria-disabled") === "true" || element.hasAttribute("data-disabled"),
      })),
    );
    await moveTo(page, await center(menu.getByRole("menuitem", { name: english("common.delete") })), 10);
    await wait(500);
    await moveTo(page, await center(menu.getByRole("menuitem", { name: english("conversation.threads.archive") })), 6);
    await wait(500);
    await armRemoval(page, THREADS.failed.title);
    await clickAt(page, await center(menu.getByRole("menuitem", { name: english("conversation.threads.archive") })));
    await chip(page, THREADS.failed.title).waitFor({ state: "detached", timeout: 5_000 });
    return { items, removalMs: await removalMs(page), chips: await chips(page) };
  });
  await wait(1000);

  await caption(page, "Right-click the working chip → no ×, Archive / Delete disabled while it works");
  await step("workingMenu", async () => {
    await clickAt(page, await center(chip(page, WORKING_TEXT)), "right");
    const menu = page.locator('[role="menu"]').last();
    await menu.waitFor({ timeout: 3_000 });
    await wait(900);
    return menu.getByRole("menuitem").evaluateAll((elements) =>
      elements.map((element) => ({
        text: element.textContent?.trim() ?? "",
        disabled: element.getAttribute("aria-disabled") === "true" || element.hasAttribute("data-disabled"),
      })),
    );
  });
  await closeMenus(page);
  await wait(400);

  await caption(page, "Thread list (v): hover a row → archive icon; right-click → Archive / Delete");
  await step("dropdownRow", async () => {
    const listOpen = async () => (await openMenu(page).count()) > 0;
    await clickAt(page, await center(menuButton(page)));
    await openMenu(page).waitFor({ timeout: 3_000 });
    await moveTo(page, await center(menuRow(page, THREADS.done.title)), 10);
    await wait(700);
    const icon = menuRow(page, THREADS.done.title).locator(".agent-threads-menu-archive");
    await moveTo(page, await center(icon), 8);
    await wait(600);
    await clickAt(page, await center(icon));
    await menuRow(page, THREADS.done.title).waitFor({ state: "detached", timeout: 5_000 });
    await wait(900);
    const openAfterIcon = await listOpen();
    if (!openAfterIcon) {
      await clickAt(page, await center(menuButton(page)));
      await openMenu(page).waitFor({ timeout: 3_000 });
    }
    await caption(page, "Right-click a row → Archive / Delete, as on a tab");
    await clickAt(page, await center(menuRow(page, THREADS.older.title)), "right");
    const menu = page.locator(".agent-threads-row-menu").last();
    await menu.waitFor({ timeout: 3_000 });
    await wait(300);
    const items = await menu
      .getByRole("menuitem")
      .evaluateAll((elements) => elements.map((element) => element.textContent?.trim() ?? ""));
    await moveTo(page, await center(menu.getByRole("menuitem", { name: english("common.delete") })), 8);
    await wait(500);
    await moveTo(page, await center(menu.getByRole("menuitem", { name: english("conversation.threads.archive") })), 6);
    await wait(500);
    await clickAt(page, await center(menu.getByRole("menuitem", { name: english("conversation.threads.archive") })));
    await menuRow(page, THREADS.older.title).waitFor({ state: "detached", timeout: 5_000 });
    await wait(900);
    const openAfterMenu = await listOpen();
    if (!openAfterMenu) {
      await caption(page, "Both rows are under Archived");
      await clickAt(page, await center(menuButton(page)));
      await openMenu(page).waitFor({ timeout: 3_000 });
      const archived = page.getByRole("menuitem", { name: english("conversation.threads.archived") }).first();
      await moveTo(page, await center(archived), 10);
      await page.locator(".agent-threads-archived .agent-threads-menu-item").first().waitFor({ timeout: 3_000 });
      await wait(1200);
    }
    const archivedRows = (await page.locator(".agent-threads-archived .agent-threads-menu-item").allTextContents()).map(
      (text) => text.trim(),
    );
    return { items, openAfterIcon, openAfterMenu, archivedRows, tasks: await listTasks(page) };
  });
  await closeMenus(page);
  await wait(1200);
  report.chipsAtEnd = await chips(page);
}

async function beforeFlow(page: Page): Promise<void> {
  await caption(page, "Before: the thread stopped 3 days ago still shows; no way to dismiss it");
  report.chipsAtStart = await chips(page);
  report.layoutAtStart = await layout(page);
  await wait(1800);
  await caption(page, "Hover the 3-day-old stopped chip: no ×");
  await step("hoverOld", async () => moveTo(page, await center(chip(page, THREADS.old.title))));
  await wait(1200);
  report.dismissButtons = await page.locator(".side-threads-strip-dismiss").count();
  await caption(page, "Right-click it: no menu");
  await step("rightClickOld", async () => {
    await clickAt(page, await center(chip(page, THREADS.old.title)), "right");
    await wait(900);
    return { menus: await page.locator('[role="menu"]').count() };
  });
  await closeMenus(page);
  await caption(page, "Thread list (v): right-click a row: no Archive / Delete");
  await step("dropdown", async () => {
    await clickAt(page, await center(menuButton(page)));
    await openMenu(page).waitFor({ timeout: 3_000 });
    await moveTo(page, await center(menuRow(page, THREADS.old.title)), 10);
    await wait(800);
    await clickAt(page, await center(menuRow(page, THREADS.old.title)), "right");
    await wait(900);
    return {
      menus: await page.locator('[role="menu"]').count(),
      items: await page.locator('[role="menu"]').last().getByRole("menuitem").allTextContents(),
    };
  });
  await closeMenus(page);
  await wait(1000);
}

async function main(): Promise<void> {
  log(`seeding a hidden test profile (${PHASE})`);
  await seed();
  const codex = await writePerfFakeCodex(join(PERF_ROOT, "work", "fake-codex"));
  // A slow answer: the started thread keeps working for the whole recording.
  const app = await launch({ ...codex.environment, OPENBOT_BENCH_CODEX_DELTA_MS: "1500" });
  const page = app.page;
  try {
    report.invisible = await app.inspector
      ?.evaluate(
        `(() => { const { app, BrowserWindow } = require("electron"); return JSON.stringify({ dock: app.dock?.isVisible?.() ?? null, windows: BrowserWindow.getAllWindows().map((w) => ({ opacity: w.getOpacity(), focusable: w.isFocusable(), focused: w.isFocused() })) }); })()`,
      )
      .catch((error: unknown) => String(error));
    await openChat(page);
    await startWorking(page);
    await page.mouse.move(...pointer);
    await wait(800);
    await page.screenshot({ path: join(OUT, "start.png") });
    const stop = await record(page, join(OUT, "work"));
    await page.evaluate(OVERLAY);
    await page.mouse.move(...pointer);
    await wait(600);
    if (PHASE === "after") await flow(page);
    else await beforeFlow(page);
    report.recording = await stop(join(OUT, `${PHASE}.mp4`), marks);
    if (PHASE === "after") {
      // Stills are shot after the video (a clipped screenshot shows up in a screencast as a frame of its own).
      // Blink updates :hover only while it paints frames, so a screencast that keeps none runs meanwhile.
      const painting = await keepPainting(page);
      await page.evaluate(() => window.__demoCursor?.hidePopover());
      await stills(page);
      await painting();
    }
    await page.screenshot({ path: join(OUT, "end.png") });
  } catch (error) {
    await page.screenshot({ path: join(OUT, "fail.png") }).catch(() => undefined);
    throw error;
  } finally {
    writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    await app.stop();
  }
  log(`report: ${join(OUT, "report.json")}`);
}

await main();
process.exit(0);
