// Fork (docs/fork/FEATURES.md, "video-comments"): end-to-end check of frame comments on chat videos, on a
// hidden test copy (OPENBOT_TEST_INVISIBLE=1, the perf harness's launcher) with its own profile:
//
//   OPENBOT_PERF_ROOT=~/Library/Caches/openbot-video-comments \
//     bun scripts/fork/video-comments-e2e.ts --media=<dir with compare_v19.mp4, hero_4k.mp4, promo_24.mp4> --out=<dir>
//
// The clips carry their frame number as 12 black/white blocks across the top (see RESULTS.md), so the
// attached PNG of each comment is checked to be the exact frame its timecode names.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ConversationMessage } from "@openbot/contracts/ipc";
import { translateFor } from "@openbot/i18n";
import type { Page } from "playwright-core";
import { writePerfFakeCodex } from "./perf/fake-codex";
import { launchPerfApp, type PerfApp } from "./perf/launch";
import { ACTIVE_HOME, ACTIVE_USER_DATA, PERF_ROOT } from "./perf/paths";
import { startRecording } from "./perf/recording";
import { restoreTemplate } from "./perf/seed";
import { dismissPromotions, dismissWhatsNew, waitForWorkspace } from "./perf/warmup";

const english = translateFor("en");
const NO_AUTH_API = "http://127.0.0.1:9";
const AGENT_ID = "video-review-agent";
const SHARED_TEMPLATE = join(
  process.env.HOME ?? "",
  "Library",
  "Caches",
  "openbot-perf-harness",
  "templates",
  "smoke-v1",
);
const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const argument = (name: string) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);

if (!PERF_ROOT.includes("openbot-video-comments"))
  throw new Error("Set OPENBOT_PERF_ROOT to a video-comments cache dir.");
const MEDIA = argument("media") ?? join(PERF_ROOT, "media");
const OUT = argument("out") ?? join(PERF_ROOT, "out");
mkdirSync(OUT, { recursive: true });
const lines: string[] = [];
/** What the run saw, written to e2e-report.json. */
const report: {
  log: string[];
  [measure: string]: string | number | boolean | null | object | undefined;
} = { log: lines };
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
  const { OpenBotDatabase } = await import("../../src/backend/openbot-database");
  const { AgentStore } = await import("../../src/backend/agent-store");
  const { MailboxStore } = await import("../../src/backend/mailbox-store");
  const { runCauseEffect } = await import("../../src/backend/effect-boundary");
  const database = new OpenBotDatabase(ACTIVE_USER_DATA);
  const agentStore = new AgentStore(ACTIVE_USER_DATA, ACTIVE_HOME, database);
  await runCauseEffect(agentStore.initialize());
  const mailbox = new MailboxStore(ACTIVE_USER_DATA, agentStore.sharedRoot, agentStore.database);
  await runCauseEffect(mailbox.initialize());
  try {
    await runCauseEffect(agentStore.getOrCreate(AGENT_ID, "Clip Review", "Video review"));
    await runCauseEffect(
      agentStore.updateAgent({
        agentId: AGENT_ID,
        name: "Clip Review",
        title: "Video review",
        description: "Fake agent with rendered clips.",
        provider: "codex",
        model: "gpt-5.5",
        reasoningEffort: "low",
        avatarSeed: AGENT_ID,
        avatarHue: null,
      }),
    );
    const threadId = await runCauseEffect(agentStore.ensureThreadId(AGENT_ID));
    const attachments = [];
    for (const name of ["compare_v19.mp4", "hero_4k.mp4", "promo_24.mp4"]) {
      attachments.push(
        await runCauseEffect(
          mailbox.storeGeneratedAttachment({
            name,
            mimeType: "video/mp4",
            bytes: readFileSync(join(MEDIA, name)),
            ownerAgentId: AGENT_ID,
            ownerThreadId: threadId,
          }),
        ),
      );
    }
    const now = Date.now();
    const messages: ConversationMessage[] = [
      {
        id: "vr-u1",
        author: "user",
        source: "user",
        text: "Render the three cuts please: the v19 compare, the 4K hero and the 24 fps promo.",
        createdAt: new Date(now - 600_000).toISOString(),
        status: "completed",
      },
      {
        id: "vr-a1",
        turnId: "vr-t1",
        author: "assistant",
        itemType: "agentMessage",
        text: "Here are the three renders. Tell me what to change.",
        createdAt: new Date(now - 590_000).toISOString(),
        status: "completed",
      },
      {
        id: "vr-v1",
        turnId: "vr-t1",
        author: "assistant",
        source: "assistant",
        itemType: "agent_attachment",
        text: "",
        createdAt: new Date(now - 589_000).toISOString(),
        status: "completed",
        attachments,
      },
    ];
    agentStore.database.persistConversation(
      { agentId: AGENT_ID, threadId, activeTurnId: null, revision: 0, messages },
      "dev-seed.created",
      { videoComments: 1 },
      `video-comments:${AGENT_ID}`,
    );
  } finally {
    agentStore.database.close();
  }
}

// ------------------------------------------------------------------------------------------ helpers

/** A visible pointer and click ring for the demo video (the hidden window has no cursor). */
const CURSOR = `(() => {
  if (window.__demoCursor) { const c = window.__demoCursor; try { c.hidePopover(); c.showPopover(); } catch {} return; }
  const c = document.createElement("div");
  c.setAttribute("popover", "manual");
  c.style.cssText = "position:fixed;inset:0;margin:0;padding:0;border:0;width:100vw;height:100vh;background:transparent;pointer-events:none;overflow:visible";
  c.innerHTML = '<div id="dc" style="position:absolute;left:0;top:0;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:rgba(255,255,255,.85);box-shadow:0 0 0 2px rgba(0,0,0,.55);transition:transform .12s"></div><div id="dk" style="position:absolute;right:18px;bottom:84px;padding:6px 10px;border-radius:8px;background:rgba(0,0,0,.72);color:#fff;font:600 15px -apple-system;opacity:0;transition:opacity .2s"></div>';
  document.body.append(c); c.showPopover(); window.__demoCursor = c;
  const dot = c.querySelector("#dc"), key = c.querySelector("#dk"); let t = 0;
  addEventListener("pointermove", (e) => { dot.style.left = e.clientX + "px"; dot.style.top = e.clientY + "px"; }, true);
  addEventListener("pointerdown", () => { dot.style.transform = "scale(.6)"; }, true);
  addEventListener("pointerup", () => { dot.style.transform = ""; }, true);
  addEventListener("keydown", (e) => { const k = (e.metaKey ? "⌘" : "") + (e.shiftKey && e.key.length > 1 ? "⇧" : "") + ({" ":"Space",ArrowLeft:"←",ArrowRight:"→",ArrowUp:"↑",ArrowDown:"↓",Enter:"↵",Escape:"Esc"}[e.key] ?? e.key.toUpperCase());
    key.textContent = k; key.style.opacity = "1"; clearTimeout(t); t = setTimeout(() => key.style.opacity = "0", 700); }, true);
})()`;

const player = (page: Page) => page.locator(".media-generation-player:popover-open");
const card = (page: Page, name: string) => page.locator(".message-attachment").filter({ hasText: name }).first();

async function cursor(page: Page): Promise<void> {
  await page.evaluate(CURSOR).catch(() => undefined);
}

async function openFullScreen(page: Page, name: string): Promise<void> {
  const tile = card(page, name);
  await tile.scrollIntoViewIfNeeded();
  await tile.hover();
  const full = tile.getByRole("button", { name: english("chat.visual.fullScreen") });
  if (await full.isDisabled()) {
    await tile
      .getByRole("button", { name: english("chat.video.play") })
      .first()
      .click();
    await full.waitFor({ state: "visible" });
    for (let tries = 0; tries < 100 && (await full.isDisabled()); tries += 1) await wait(100);
    await page.keyboard.press("Space").catch(() => undefined);
  }
  await full.click();
  await player(page).locator(".video-review-timecode").waitFor({ timeout: 15_000 });
  await page.waitForFunction(
    () => {
      const video = document.querySelector<HTMLVideoElement>(".media-generation-player:popover-open video");
      return Boolean(video && video.readyState >= 2 && video.videoWidth > 0);
    },
    undefined,
    { timeout: 30_000 },
  );
  await cursor(page);
  await wait(400);
}

async function exitFullScreen(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await player(page)
    .waitFor({ state: "detached", timeout: 5_000 })
    .catch(async () => {
      await page.keyboard.press("Escape");
    });
  await wait(300);
}

async function mark(page: Page, label: string): Promise<void> {
  await page.evaluate(`window.__vcWatch?.marks.push({ at: performance.now(), label: ${JSON.stringify(label)} })`);
}

async function shownFrame(page: Page): Promise<{ timecode: string; frame: number }> {
  const code = player(page).locator(".video-review-timecode");
  const timecode = (await code.locator("span").first().textContent()) ?? "";
  const frame = Number(((await code.locator("small").textContent()) ?? "").replace(/\D+/gu, ""));
  return { timecode, frame };
}

/** Waits until the video shows the frame its timecode names (a 4K seek can take a moment). */
async function settle(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const video = document.querySelector<HTMLVideoElement>(".media-generation-player:popover-open video");
      return Boolean(video && !video.seeking && video.paused);
    },
    undefined,
    { timeout: 10_000 },
  );
  await wait(120);
}

async function seekTo(page: Page, fraction: number): Promise<void> {
  const track = player(page).locator(".media-generation-seek .ui-seek-slider-track");
  const box = await track.boundingBox();
  if (!box) throw new Error("No seek track.");
  // click under the markers (the lower half of the track)
  await page.mouse.click(box.x + box.width * fraction, box.y + box.height * 0.85);
  await settle(page);
}

async function canvasBox(page: Page) {
  const box = await player(page).locator(".video-review-canvas").boundingBox();
  if (!box) throw new Error("No drawing canvas.");
  return box;
}

async function drag(page: Page, from: [number, number], to: [number, number], steps = 14): Promise<void> {
  const box = await canvasBox(page);
  await page.mouse.move(box.x + box.width * from[0], box.y + box.height * from[1]);
  await page.mouse.down();
  for (let index = 1; index <= steps; index += 1) {
    const t = index / steps;
    await page.mouse.move(
      box.x + box.width * (from[0] + (to[0] - from[0]) * t),
      box.y + box.height * (from[1] + (to[1] - from[1]) * t),
    );
    await wait(16);
  }
  await page.mouse.up();
  await wait(120);
}

async function squiggle(page: Page, center: [number, number]): Promise<void> {
  const box = await canvasBox(page);
  const at = (t: number) =>
    [
      box.x + box.width * (center[0] - 0.12 + t * 0.24),
      box.y + box.height * (center[1] + Math.sin(t * Math.PI * 4) * 0.05),
    ] as const;
  await page.mouse.move(...at(0));
  await page.mouse.down();
  for (let index = 1; index <= 30; index += 1) {
    await page.mouse.move(...at(index / 30));
    await wait(12);
  }
  await page.mouse.up();
  await wait(120);
}

async function clickCanvas(page: Page, at: [number, number]): Promise<void> {
  const box = await canvasBox(page);
  await page.mouse.click(box.x + box.width * at[0], box.y + box.height * at[1]);
  await wait(120);
}

async function typeNote(page: Page, text: string): Promise<void> {
  const note = player(page).locator(".video-review-note-text");
  await note.waitFor();
  await note.click();
  await page.keyboard.type(text, { delay: 18 });
}

async function pileCount(page: Page): Promise<number> {
  const label = page.locator(".composer-selection-notes-count");
  if (!(await label.count())) return 0;
  return Number(((await label.textContent()) ?? "0").replace(/\D+/gu, ""));
}

async function probe(page: Page, label: string): Promise<void> {
  const note = await player(page).locator(".video-review-note").count();
  const text = await player(page).locator(".video-review-text-input").count();
  const focused = await page.evaluate("document.activeElement?.className ?? ''");
  log(`  ${label}: note=${note} text=${text} markers=${await markers(page)} focus=${String(focused).slice(0, 40)}`);
}

async function markers(page: Page): Promise<number> {
  return player(page).locator(".video-review-marker").count();
}

/** Long tasks and the longest gap between frames, watched in the page during the flow. */
const WATCH = `(() => {
  const w = (window.__vcWatch = { longTasks: [], gaps: [], last: performance.now(), marks: [] });
  new PerformanceObserver((list) => { for (const e of list.getEntries()) {
    const mark = [...w.marks].reverse().find((m) => m.at <= e.startTime);
    w.longTasks.push({ ms: Math.round(e.duration), after: mark ? mark.label : "start" });
  } }).observe({ entryTypes: ["longtask"] });
  // what ran in a long frame (Long Animation Frames: scripts with their source)
  w.loaf = [];
  new PerformanceObserver((list) => { for (const e of list.getEntries()) {
    if (e.duration < 120) continue;
    const mark = [...w.marks].reverse().find((m) => m.at <= e.startTime);
    w.loaf.push({ ms: Math.round(e.duration), blockingMs: Math.round(e.blockingDuration), after: mark ? mark.label : "start",
      scripts: e.scripts.map((x) => ({ ms: Math.round(x.duration), invoker: x.invoker, fn: x.sourceFunctionName, src: (x.sourceURL || "").split("/").pop() + ":" + x.sourceCharPosition, layoutMs: Math.round(x.forcedStyleAndLayoutDuration) })),
      renderMs: Math.round(e.startTime + e.duration - e.renderStart), styleLayoutMs: Math.round(e.startTime + e.duration - e.styleAndLayoutStart) });
  } }).observe({ type: "long-animation-frame", buffered: false });
  // input time = the event's own time stamp (before the app's handlers), not the automation's round trip
  addEventListener("keydown", (e) => { window.__vcArm = e.timeStamp; }, true);
  addEventListener("pointerdown", (e) => { window.__vcArm = e.timeStamp; }, true);
  const tick = (now) => { w.gaps.push(now - w.last); w.last = now; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
})()`;

async function watchSummary(page: Page): Promise<string> {
  return page.evaluate(`(() => {
    const watch = window.__vcWatch;
    const gaps = [...watch.gaps].sort((a, b) => a - b);
    return JSON.stringify({
      longTasks: watch.longTasks,
      longestTaskMs: Math.max(0, ...watch.longTasks.map((task) => task.ms)),
      frames: gaps.length,
      p95FrameMs: Math.round(gaps[Math.floor(gaps.length * 0.95)] ?? 0),
      framesOver50Ms: gaps.filter((gap) => gap > 50).length,
      longFrames: watch.loaf,
    });
  })()`);
}

/** Input to the next frame that shows its result, in ms. */
async function inputToFrame(page: Page, act: () => Promise<void>, ready: string): Promise<number> {
  await page.evaluate("window.__vcArm = null");
  await act();
  return page.evaluate(`new Promise((resolve) => {
    const started = window.__vcArm ?? performance.now();
    const probe = () => {
      if (${ready}) requestAnimationFrame(() => resolve(Math.round(performance.now() - started)));
      else requestAnimationFrame(probe);
    };
    probe();
  })`);
}

async function openChat(page: Page): Promise<void> {
  // a chat with an unread reply has no data-chat-id: find its row by name
  const row = page
    .locator(".sidebar-agent-item")
    .filter({ has: page.getByText("Clip Review", { exact: true }) })
    .locator("button")
    .filter({ visible: true })
    .first();
  await row.waitFor({ timeout: 60_000 });
  // the What's New dialog can open a while after the start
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
  await card(page, "compare_v19.mp4").waitFor({ timeout: 30_000 });
  await wait(800);
}

async function launch(codexEnvironment: Record<string, string>, name: string): Promise<PerfApp> {
  const app = await launchPerfApp({
    authApiUrl: NO_AUTH_API,
    environment: codexEnvironment,
    logPath: join(OUT, "logs", `${name}.log`),
  });
  await waitForWorkspace(app.page);
  await dismissWhatsNew(app.page);
  await dismissPromotions(app.page);
  return app;
}

function decodeFrameNumber(png: string): number {
  const raw = execFileSync("ffmpeg", [
    "-v",
    "error",
    "-i",
    png,
    "-vf",
    "crop=iw:ih/30:0:ih/120,scale=12:1:flags=area,format=gray",
    "-f",
    "rawvideo",
    "-",
  ]);
  let frame = 0;
  for (let bit = 0; bit < 12; bit += 1) if ((raw[bit] ?? 0) > 127) frame |= 1 << bit;
  return frame;
}

// ------------------------------------------------------------------------------------------ the flow

async function main(): Promise<void> {
  log("seeding a hidden test profile with 3 clips");
  await seed();
  const codex = await writePerfFakeCodex(join(PERF_ROOT, "work", "fake-codex"));
  // log what the provider receives (the sent message and its images)
  const script = readFileSync(codex.environment.OPENBOT_CODEX_PATH ?? "", "utf8").replace(
    "const PROMPTS = false;",
    "const PROMPTS = true;",
  );
  writeFileSync(codex.environment.OPENBOT_CODEX_PATH ?? "", script);

  // ---------------------------------------------------------------- run 1: add, edit, delete
  let app = await launch(codex.environment, "run1");
  let page = app.page;
  const shots = (file: string) => page.screenshot({ path: join(OUT, file) });
  try {
    await openChat(page);
    await page.evaluate(WATCH);
    const recording = await startRecording(page, join(OUT, "demo-1.mp4"), join(PERF_ROOT, "work", "rec1"));
    await cursor(page);
    await wait(600);
    const expected: Array<{ video: string; frame: number; timecode: string; note: string }> = [];

    // comment A: compare_v19, play, pause, step 5 frames, arrow + note, Enter
    await mark(page, "open compare");
    await openFullScreen(page, "compare_v19.mp4");
    await page.keyboard.press("Space");
    await wait(1_300);
    await page.keyboard.press("Space");
    await settle(page);
    for (let step = 0; step < 5; step += 1) {
      await page.keyboard.press("ArrowRight");
      await wait(90);
    }
    await settle(page);
    const a = await shownFrame(page);
    log(`A at ${a.timecode} frame ${a.frame}`);
    report.stepInputToFrameMs = await inputToFrame(
      page,
      () => page.keyboard.press("ArrowLeft"),
      `document.querySelector(".video-review-timecode small")?.textContent?.includes("${a.frame - 1}")`,
    );
    await page.keyboard.press("ArrowRight");
    await settle(page);
    report.toolKeyInputToFrameMs = await inputToFrame(
      page,
      () => page.keyboard.press("a"),
      `Boolean(document.querySelector(".video-review-toolbar"))`,
    );
    await drag(page, [0.62, 0.72], [0.45, 0.45]);
    await typeNote(page, "Logo is too big here, scale it to 80%");
    await shots("01-comment-arrow.png");
    await mark(page, "add A");
    await page.keyboard.press("Enter");
    // a held Enter right after the add (repeat keys): no new comment opens
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    report.afterHeldEnter = {
      composing: await player(page).locator(".video-review-note").count(),
      markers: await markers(page),
    };
    await wait(400);
    expected.push({ video: "compare_v19.mp4", ...a, note: "Logo is too big here, scale it to 80%" });

    // comment B: seek to 55%, 3 frames on, rectangle, double click on Add (one comment)
    await seekTo(page, 0.55);
    for (let step = 0; step < 3; step += 1) await page.keyboard.press("ArrowRight");
    await settle(page);
    const b = await shownFrame(page);
    log(`B at ${b.timecode} frame ${b.frame}`);
    await page.keyboard.press("r");
    await page.keyboard.press("2");
    await drag(page, [0.2, 0.35], [0.42, 0.62]);
    await typeNote(page, "Yellow box: this title overlaps the cut");
    await player(page).locator(".video-review-save").dblclick();
    await wait(400);
    expected.push({ video: "compare_v19.mp4", ...b, note: "Yellow box: this title overlaps the cut" });
    report.afterDoubleClick = { markers: await markers(page), pile: await pileCount(page) };

    await shots("02-markers-compare.png");
    await exitFullScreen(page);

    await mark(page, "open 4k");
    // comment C and D on the 4K clip
    await openFullScreen(page, "hero_4k.mp4");
    await seekTo(page, 0.3);
    report.step4kInputToFrameMs = await inputToFrame(
      page,
      () => page.keyboard.press("ArrowRight"),
      `!document.querySelector(".media-generation-player:popover-open video").seeking`,
    );
    await settle(page);
    // hold → on the 4K clip: 30 repeats in 1 s, then how long until the picture settles on the last frame
    const before4k = await shownFrame(page);
    await mark(page, "hold right 4k");
    for (let step = 0; step < 30; step += 1) {
      await page.keyboard.down("ArrowRight");
      await wait(33);
    }
    await page.keyboard.up("ArrowRight");
    const released = Date.now();
    await settle(page);
    const after4k = await shownFrame(page);
    report.hold4k = {
      framesAdvanced: after4k.frame - before4k.frame,
      settleAfterReleaseMs: Date.now() - released - 120,
    };
    const c = await shownFrame(page);
    log(`C at ${c.timecode} frame ${c.frame}`);
    await page.keyboard.press("p");
    await page.keyboard.press("3");
    await squiggle(page, [0.5, 0.55]);
    await typeNote(page, "Pen: this part flickers");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await wait(400);
    expected.push({ video: "hero_4k.mp4", ...c, note: "Pen: this part flickers" });

    await seekTo(page, 0.72);
    for (let step = 0; step < 2; step += 1) await page.keyboard.press("ArrowLeft");
    await settle(page);
    const d = await shownFrame(page);
    log(`D at ${d.timecode} frame ${d.frame}`);
    await page.keyboard.press("h");
    await probe(page, "h");
    await page.keyboard.press("1");
    await drag(page, [0.15, 0.82], [0.55, 0.82]);
    await probe(page, "highlight");
    await page.keyboard.press("n");
    await clickCanvas(page, [0.7, 0.4]);
    await clickCanvas(page, [0.8, 0.55]);
    await probe(page, "steps");
    await page.keyboard.press("b");
    await drag(page, [0.3, 0.3], [0.45, 0.45]);
    await probe(page, "pixelate");
    await page.keyboard.press("t");
    await clickCanvas(page, [0.55, 0.68]);
    await probe(page, "text click");
    await page.keyboard.type("SWAP", { delay: 30 });
    await probe(page, "typed");
    await page.keyboard.press("Enter");
    await probe(page, "text enter");
    await page.keyboard.press("Meta+z");
    await page.keyboard.press("Meta+Shift+z");
    await typeNote(page, "Steps 1-2 in this order, blur the plate, swap the end card");
    await shots("03-comment-4k-tools.png");
    await mark(page, "add D (4k export)");
    await page.keyboard.press("Meta+Enter");
    await wait(400);
    expected.push({ video: "hero_4k.mp4", ...d, note: "Steps 1-2 in this order, blur the plate, swap the end card" });
    report.pileAfter4 = await pileCount(page);

    await mark(page, "delete");
    // delete C: its marker, then Delete
    await seekTo(page, 0.05);
    await player(page).locator(".video-review-marker").first().click();
    await settle(page);
    const opened = await shownFrame(page);
    report.markerJump = { expected: c.frame, shown: opened.frame };
    await shots("04-open-marker.png");
    await player(page)
      .locator(".video-review-note")
      .getByRole("button", { name: english("chat.videoReview.delete") })
      .click();
    await wait(300);
    expected.splice(2, 1);
    await exitFullScreen(page);

    await mark(page, "edit");
    // edit B: back on compare_v19, its marker (the 2nd), new note and an ellipse
    await openFullScreen(page, "compare_v19.mp4");
    await player(page).locator(".video-review-marker").nth(1).click();
    await settle(page);
    report.editJump = { expected: b.frame, shown: (await shownFrame(page)).frame };
    await page.keyboard.press("Escape");
    await player(page).locator(".video-review-marker").nth(1).click();
    await settle(page);
    const note = player(page).locator(".video-review-note-text");
    await note.click();
    await page.keyboard.press("Meta+a");
    await page.keyboard.type("Edited: move the title 40 px up", { delay: 18 });
    await note.blur();
    await page.keyboard.press("o");
    await page.keyboard.press("4");
    await drag(page, [0.6, 0.3], [0.85, 0.55]);
    await player(page).locator(".video-review-save").click();
    await wait(400);
    const edited = expected[1];
    if (edited) edited.note = "Edited: move the title 40 px up";
    await shots("05-after-edit.png");
    await exitFullScreen(page);
    report.pileBeforeRestart = await pileCount(page);
    report.watch = await watchSummary(page);
    await page
      .locator(".composer-selection-notes")
      .scrollIntoViewIfNeeded()
      .catch(() => undefined);
    await wait(1_200);
    await shots("06-pile-before-restart.png");
    report.recording1 = await recording.stop();
    report.expected = expected;
  } catch (error) {
    await shots("fail-run1.png").catch(() => undefined);
    throw error;
  } finally {
    await app.stop();
  }

  // ---------------------------------------------------------------- run 2: restart, check the pile, send
  app = await launch(codex.environment, "run2");
  page = app.page;
  try {
    await openChat(page);
    const recording = await startRecording(page, join(OUT, "demo-2.mp4"), join(PERF_ROOT, "work", "rec2"));
    await cursor(page);
    await wait(1_500);
    report.pileAfterRestart = await pileCount(page);
    report.thumbsAfterRestart = await page.locator(".composer-video-note-frame img").count();
    await shots("07-pile-after-restart.png");
    // the fake provider must be ready before the send
    for (let tries = 0; tries < 120; tries += 1) {
      const ready = await page
        .evaluate(async () => (await window.openbot.agent.listModels()).some((model) => model.provider === "codex"))
        .catch(() => false);
      if (ready) break;
      await wait(500);
    }
    const editor = page.locator('.composer-input-label [contenteditable="true"]').first();
    await editor.click();
    await page.keyboard.type("Thanks! Fix these and render v20.", { delay: 25 });
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    const deadline = Date.now() + 60_000;
    let input: unknown[] | null = null;
    while (Date.now() < deadline && !input) {
      for (const line of readFileSync(codex.logPath, "utf8").split("\n")) {
        if (!line.includes("turnInput")) continue;
        const parsed = JSON.parse(line).turnInput;
        if (Array.isArray(parsed)) input = parsed;
      }
      if (!input) await wait(300);
    }
    report.turnInput = input;
    report.pileAfterSend = await pileCount(page);
    await wait(2_500);
    await shots("08-sent-message.png");
    report.recording2 = await recording.stop();
    report.turnCount = readFileSync(codex.logPath, "utf8")
      .split("\n")
      .filter((line) => line.includes("turnInput")).length;
  } finally {
    await app.stop();
  }

  // ---------------------------------------------------------------- what the provider got
  const items: Array<{ type: string; text?: string; path?: string }> = Array.isArray(report.turnInput)
    ? report.turnInput
    : [];
  const images = items.filter((item) => item.type === "localImage" && item.path);
  report.images = images.map((item) => {
    const path = item.path ?? "";
    const copy = join(OUT, `sent-${path.split("/").pop()}`);
    execFileSync("cp", [path, copy]);
    const size = execFileSync("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "stream=width,height",
      "-of",
      "csv=p=0",
      path,
    ])
      .toString()
      .trim();
    return { file: copy, size, decodedFrame: decodeFrameNumber(path) };
  });
  report.text = items
    .filter((item) => item.type === "text")
    .map((item) => item.text)
    .join("\n");
  writeFileSync(join(OUT, "e2e-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  log(`report: ${join(OUT, "e2e-report.json")}`);
}

await main();
process.exit(0);
