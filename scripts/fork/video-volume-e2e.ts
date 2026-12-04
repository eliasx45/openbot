// Fork (docs/fork/FEATURES.md #192 "Video volume slider"): end-to-end check and demo of the volume slider on
// chat videos, inline and in full screen, on a hidden test copy (OPENBOT_TEST_INVISIBLE=1, the perf harness's
// launcher) with its own profile and fake clips:
//
//   OPENBOT_PERF_ROOT=~/Library/Caches/openbot-video-volume \
//     bun scripts/fork/video-volume-e2e.ts --media=<dir with launch_cut_v3.mp4, teaser_b.mp4> --out=<dir>
//
// Writes demo.mp4 (CDP screencast) and e2e-report.json: volumes after each step, the bar's control boxes
// before and after the slider shows (no move, no overlap), the review keys, and the volume after a restart.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ConversationMessage } from "@openbot/contracts/ipc";
import { translateFor } from "@openbot/i18n";
import type { Locator, Page } from "playwright-core";
import { writePerfFakeCodex } from "./perf/fake-codex";
import { launchPerfApp, type PerfApp } from "./perf/launch";
import { ACTIVE_HOME, ACTIVE_USER_DATA, PERF_ROOT } from "./perf/paths";
import { startRecording } from "./perf/recording";
import { restoreTemplate } from "./perf/seed";
import { dismissPromotions, dismissWhatsNew, waitForWorkspace } from "./perf/warmup";

const english = translateFor("en");
const NO_AUTH_API = "http://127.0.0.1:9";
const AGENT_ID = "video-volume-agent";
const CLIPS = ["launch_cut_v3.mp4", "teaser_b.mp4"];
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

if (!PERF_ROOT.includes("openbot-video-volume")) throw new Error("Set OPENBOT_PERF_ROOT to a video-volume cache dir.");
const MEDIA = argument("media") ?? join(PERF_ROOT, "media");
const OUT = argument("out") ?? join(PERF_ROOT, "out");
mkdirSync(OUT, { recursive: true });
const lines: string[] = [];
const report: { log: string[]; [measure: string]: unknown } = { log: lines };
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
    await runCauseEffect(agentStore.getOrCreate(AGENT_ID, "Cutroom", "Video edits"));
    await runCauseEffect(
      agentStore.updateAgent({
        agentId: AGENT_ID,
        name: "Cutroom",
        title: "Video edits",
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
    for (const name of CLIPS) {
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
        id: "vv-u1",
        author: "user",
        source: "user",
        text: "Export the launch cut and the teaser with the new mix.",
        createdAt: new Date(now - 600_000).toISOString(),
        status: "completed",
      },
      {
        id: "vv-a1",
        turnId: "vv-t1",
        author: "assistant",
        itemType: "agentMessage",
        text: "Both are rendered with the new mix. Check the levels.",
        createdAt: new Date(now - 590_000).toISOString(),
        status: "completed",
      },
      {
        id: "vv-v1",
        turnId: "vv-t1",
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
      { videoVolume: 1 },
      `video-volume:${AGENT_ID}`,
    );
  } finally {
    agentStore.database.close();
  }
}

// ------------------------------------------------------------------------------------------ helpers

/** A visible pointer, the step caption and the live volume of each video (the hidden window has no cursor). */
const OVERLAY = `(() => {
  if (window.__demoCursor) { const c = window.__demoCursor; try { c.hidePopover(); c.showPopover(); } catch {} return; }
  const c = document.createElement("div");
  c.setAttribute("popover", "manual");
  c.style.cssText = "position:fixed;inset:0;margin:0;padding:0;border:0;width:100vw;height:100vh;background:transparent;pointer-events:none;overflow:visible";
  c.innerHTML = '<div id="dc" style="position:absolute;left:0;top:0;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:rgba(255,255,255,.85);box-shadow:0 0 0 2px rgba(0,0,0,.55);transition:transform .12s"></div>'
    + '<div id="dl" style="position:absolute;left:50%;top:14px;translate:-50% 0;padding:6px 12px;border-radius:8px;background:rgba(20,20,20,.82);color:#fff;font:600 15px system-ui,-apple-system,sans-serif;white-space:nowrap"></div>'
    + '<div id="dv" style="position:absolute;left:50%;top:58px;translate:-50% 0;padding:5px 10px;border-radius:8px;background:rgba(20,20,20,.82);color:#fff;font:500 13px ui-monospace,Menlo;white-space:pre"></div>'
    + '<div id="dk" style="position:absolute;right:18px;top:14px;padding:6px 10px;border-radius:8px;background:rgba(0,0,0,.72);color:#fff;font:600 15px system-ui,-apple-system,sans-serif;opacity:0;transition:opacity .2s"></div>';
  document.body.append(c); c.showPopover(); window.__demoCursor = c;
  const dot = c.querySelector("#dc"), key = c.querySelector("#dk"), volume = c.querySelector("#dv"); let t = 0;
  addEventListener("pointermove", (e) => { dot.style.left = e.clientX + "px"; dot.style.top = e.clientY + "px"; }, true);
  addEventListener("pointerdown", () => { dot.style.transform = "scale(.6)"; }, true);
  addEventListener("pointerup", () => { dot.style.transform = ""; }, true);
  addEventListener("wheel", (e) => { key.textContent = e.deltaY < 0 ? "wheel ▲" : "wheel ▼"; key.style.opacity = "1"; clearTimeout(t); t = setTimeout(() => key.style.opacity = "0", 500); }, true);
  addEventListener("keydown", (e) => { const k = (e.shiftKey && e.key.length > 1 ? "⇧" : "") + ({" ":"Space",ArrowLeft:"←",ArrowRight:"→",ArrowUp:"↑",ArrowDown:"↓",Tab:"Tab",Escape:"Esc"}[e.key] ?? e.key.toUpperCase());
    key.textContent = k; key.style.opacity = "1"; clearTimeout(t); t = setTimeout(() => key.style.opacity = "0", 700); }, true);
  const tick = () => {
    const rows = [...document.querySelectorAll("video")].map((v, i) => "video " + (i + 1) + ": " + (v.muted ? "muted (" + Math.round(v.volume * 100) + "% kept)" : Math.round(v.volume * 100) + "%"));
    volume.textContent = rows.join("\\n");
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})()`;

async function overlay(page: Page): Promise<void> {
  await page.evaluate(OVERLAY).catch(() => undefined);
}

async function caption(page: Page, text: string): Promise<void> {
  log(`— ${text}`);
  await page
    .evaluate(`(() => { const c = window.__demoCursor; if (!c) return; try { c.hidePopover(); c.showPopover(); } catch {}
      c.querySelector("#dl").textContent = ${JSON.stringify(text)}; })()`)
    .catch(() => undefined);
}

const card = (page: Page, name: string) => page.locator(".message-attachment").filter({ hasText: name }).first();
const fullPlayer = (page: Page) => page.locator(".media-generation-player:popover-open");

interface VolumeState {
  volume: number;
  muted: boolean;
  label: string | null;
  valueText: string | null;
  sliderOpacity: number;
  stored: string | null;
}

async function state(scope: Locator): Promise<VolumeState> {
  return scope.evaluate((root) => {
    const video = root.querySelector("video");
    const button = root.querySelector<HTMLElement>(".media-volume-button");
    const thumb = root.querySelector<HTMLElement>(".media-volume [role=slider]");
    const pop = root.querySelector<HTMLElement>(".media-volume-pop");
    return {
      volume: Math.round((video?.volume ?? -1) * 100) / 100,
      muted: Boolean(video?.muted),
      label: button?.getAttribute("aria-label") ?? null,
      valueText: thumb?.getAttribute("aria-valuetext") ?? null,
      sliderOpacity: pop ? Number(getComputedStyle(pop).opacity) : -1,
      stored: localStorage.getItem("openbot.videoVolume.v1"),
    };
  });
}

/** The scroll position of the chat around a card (its nearest scrolled ancestor). */
function scrollOfChat(root: Element): number | null {
  for (let element = root.parentElement; element; element = element.parentElement) {
    const { overflowY } = getComputedStyle(element);
    if ((overflowY === "auto" || overflowY === "scroll") && element.scrollHeight > element.clientHeight)
      return element.scrollTop;
  }
  return null;
}

/** Every control of the bar: its box, to compare before/after the slider shows, and to find overlaps. */
async function barBoxes(scope: Locator) {
  return scope.evaluate((root) => {
    const bar = root.querySelector(".media-generation-bar");
    const pop = root.querySelector(".media-volume-slider");
    const box = (element: Element) => {
      const r = element.getBoundingClientRect();
      return {
        x: Math.round(r.x * 10) / 10,
        y: Math.round(r.y * 10) / 10,
        w: Math.round(r.width * 10) / 10,
        h: Math.round(r.height * 10) / 10,
      };
    };
    const controls = [...(bar?.querySelectorAll(":scope > *, .media-volume-button, .media-speed .ui-button") ?? [])]
      .filter((element) => !element.classList.contains("media-volume") && element.getBoundingClientRect().width > 0)
      .map((element) => ({
        name: element.getAttribute("aria-label") ?? element.className.toString().split(" ").slice(-1)[0] ?? "",
        ...box(element),
      }));
    return { bar: bar ? box(bar) : null, slider: pop ? box(pop) : null, controls };
  });
}

function overlaps(
  slider: { x: number; y: number; w: number; h: number } | null,
  controls: { name: string; x: number; y: number; w: number; h: number }[],
) {
  if (!slider) return ["no slider"];
  return controls
    .filter(
      (c) =>
        c.x < slider.x + slider.w - 0.5 &&
        slider.x < c.x + c.w - 0.5 &&
        c.y < slider.y + slider.h - 0.5 &&
        slider.y < c.y + c.h - 0.5,
    )
    .map((c) => c.name);
}

async function center(locator: Locator): Promise<[number, number]> {
  const box = await locator.boundingBox();
  if (!box) throw new Error("No box.");
  return [box.x + box.width / 2, box.y + box.height / 2];
}

/** A slow pointer move, so the demo shows the path. */
async function glide(page: Page, from: [number, number], to: [number, number], steps = 14): Promise<void> {
  for (let index = 1; index <= steps; index += 1) {
    const t = index / steps;
    await page.mouse.move(from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t);
    await wait(16);
  }
}

let pointer: [number, number] = [700, 450];
async function moveTo(page: Page, to: [number, number], steps = 14): Promise<void> {
  await glide(page, pointer, to, steps);
  pointer = to;
}

/** Drag on the volume track from one fraction to another, in small steps. */
async function dragVolume(page: Page, scope: Locator, from: number, to: number): Promise<void> {
  const track = scope.locator(".media-volume-slider .ui-seek-slider-track");
  const box = await track.boundingBox();
  if (!box) throw new Error("No volume track.");
  const y = box.y + box.height / 2;
  const at = (fraction: number): [number, number] => [box.x + box.width * fraction, y];
  await moveTo(page, at(from), 8);
  await page.mouse.down();
  await wait(60);
  const steps = 24;
  for (let index = 1; index <= steps; index += 1) {
    const point = at(from + ((to - from) * index) / steps);
    await page.mouse.move(...point);
    pointer = point;
    await wait(24);
  }
  await page.mouse.up();
  await wait(200);
}

async function wheel(page: Page, deltaY: number, times: number): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await page.mouse.wheel(0, deltaY);
    await wait(140);
  }
}

async function openChat(page: Page): Promise<void> {
  const row = page
    .locator(".sidebar-agent-item")
    .filter({ has: page.getByText("Cutroom", { exact: true }) })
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
  await card(page, CLIPS[0] ?? "").waitFor({ timeout: 30_000 });
  await wait(800);
}

/** Loads a card's video (its first play), then pauses it at the start. */
async function loadVideo(page: Page, name: string): Promise<void> {
  const tile = card(page, name);
  await tile.scrollIntoViewIfNeeded();
  const play = tile.getByRole("button", { name: english("chat.video.play") }).first();
  await moveTo(page, await center(play));
  await play.click();
  await page.waitForFunction(
    (clip) => {
      const tiles = [...document.querySelectorAll(".message-attachment")].filter((element) =>
        element.textContent?.includes(clip),
      );
      const video = tiles[0]?.querySelector("video");
      return Boolean(video && video.readyState >= 2 && !video.paused);
    },
    name,
    { timeout: 30_000 },
  );
  await wait(900);
  await tile.evaluate((root) => root.querySelector("video")?.pause());
  await wait(200);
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

// ------------------------------------------------------------------------------------------ the flow

async function inline(page: Page): Promise<void> {
  const name = CLIPS[0] ?? "";
  const tile = card(page, name);
  await caption(page, "Inline chat video: load it");
  await loadVideo(page, name);
  const speaker = tile.locator(".media-volume-button");
  const tileBox = await tile.boundingBox();
  report.inlineCardWidth = tileBox?.width;

  await caption(page, "Inline: hover the speaker → the slider shows above it");
  await moveTo(page, [
    (tileBox?.x ?? 0) + (tileBox?.width ?? 0) * 0.4,
    (tileBox?.y ?? 0) + (tileBox?.height ?? 0) * 0.85,
  ]);
  await wait(400);
  const before = await barBoxes(tile);
  await moveTo(page, await center(speaker));
  await wait(450);
  const after = await barBoxes(tile);
  report.inlineReveal = {
    state: await state(tile),
    controlsMoved: JSON.stringify(before.controls) !== JSON.stringify(after.controls),
    overlapsWith: overlaps(after.slider, after.controls),
    slider: after.slider,
    bar: after.bar,
  };
  await page.screenshot({ path: join(OUT, "01-inline-hover.png") });

  await caption(page, "Inline: drag the slider to about 30 %");
  await dragVolume(page, tile, 1, 0.3);
  report.inlineDrag = await state(tile);
  await page.screenshot({ path: join(OUT, "02-inline-drag.png") });

  await caption(page, "Inline: wheel over the speaker (▲ ×4, ▼ ×2)");
  await moveTo(page, await center(speaker));
  const scrollBefore = await tile.evaluate(scrollOfChat);
  await wheel(page, -100, 4);
  report.inlineWheelUp = await state(tile);
  await wheel(page, 100, 2);
  report.inlineWheelDown = await state(tile);
  report.inlineWheelChatScroll = {
    before: scrollBefore,
    after: await tile.evaluate(scrollOfChat),
  };

  await caption(page, "Inline: click the speaker → mute; again → back to the same volume");
  const kept = (await state(tile)).volume;
  await speaker.click();
  await wait(500);
  report.inlineMuted = await state(tile);
  await page.screenshot({ path: join(OUT, "03-inline-muted.png") });
  await speaker.click();
  await wait(500);
  report.inlineUnmuted = { ...(await state(tile)), expected: kept };

  await caption(page, "Inline: drag to 0 → muted; unmute → back to where the drag began");
  const start = (await state(tile)).volume;
  await dragVolume(page, tile, start, 0);
  report.inlineDragToZero = await state(tile);
  await moveTo(page, await center(speaker), 6);
  await speaker.click();
  await wait(500);
  report.inlineUnmuteAfterZero = { ...(await state(tile)), expected: start };

  await caption(page, "Inline: the pointer leaves → the slider fades out");
  await moveTo(page, [
    (tileBox?.x ?? 0) + (tileBox?.width ?? 0) * 0.3,
    (tileBox?.y ?? 0) + (tileBox?.height ?? 0) * 0.4,
  ]);
  await wait(700);
  report.inlineLeave = await state(tile);

  await caption(page, "A small card (260 px, like a video you send): the pill still covers no control");
  await tile.evaluate((root) => {
    if (root instanceof HTMLElement) root.style.cssText += ";width:260px;justify-self:start";
  });
  await wait(500);
  await tile.scrollIntoViewIfNeeded();
  const narrowBox = await tile.boundingBox();
  await moveTo(page, [
    (narrowBox?.x ?? 0) + (narrowBox?.width ?? 0) * 0.3,
    (narrowBox?.y ?? 0) + (narrowBox?.height ?? 0) * 0.85,
  ]);
  await wait(400);
  const narrowBefore = await barBoxes(tile);
  await moveTo(page, await center(speaker));
  await wait(450);
  const narrowAfter = await barBoxes(tile);
  const play = await tile.evaluate((root) => {
    const button = root.querySelector(".media-generation-play");
    if (!button) return null;
    const r = button.getBoundingClientRect();
    return {
      name: "center play",
      x: r.x,
      y: r.y,
      w: r.width,
      h: r.height,
      opacity: Number(getComputedStyle(button).opacity),
    };
  });
  report.narrowReveal = {
    cardWidth: narrowBox?.width,
    state: await state(tile),
    controlsMoved: JSON.stringify(narrowBefore.controls) !== JSON.stringify(narrowAfter.controls),
    overlapsWith: overlaps(narrowAfter.slider, narrowAfter.controls),
    centerPlay: play,
    overlapsCenterPlay: play && play.opacity > 0.05 ? overlaps(narrowAfter.slider, [play]) : [],
    slider: narrowAfter.slider,
    bar: narrowAfter.bar,
  };
  await page.screenshot({ path: join(OUT, "03b-narrow-card.png") });
  await dragVolume(page, tile, 0.4, 0.7);
  await dragVolume(page, tile, 0.7, 0.4);
  report.narrowDrag = await state(tile);
  await moveTo(page, [
    (narrowBox?.x ?? 0) + (narrowBox?.width ?? 0) * 0.3,
    (narrowBox?.y ?? 0) + (narrowBox?.height ?? 0) * 0.4,
  ]);
  await wait(700);
  await tile.evaluate((root) => {
    if (root instanceof HTMLElement) {
      root.style.width = "";
      root.style.justifySelf = "";
    }
  });
  await wait(500);
}

async function fullScreen(page: Page): Promise<void> {
  const name = CLIPS[0] ?? "";
  const tile = card(page, name);
  await caption(page, "Full screen (review player)");
  const full = tile.getByRole("button", { name: english("chat.visual.fullScreen") });
  await moveTo(page, await center(full));
  await full.click();
  await fullPlayer(page).locator(".video-review-timecode").waitFor({ timeout: 15_000 });
  await overlay(page);
  await wait(600);
  const player = fullPlayer(page);
  const speaker = player.locator(".media-volume-button");

  await caption(page, "Full screen: hover the speaker → the slider shows beside it (its slot is kept: nothing moves)");
  const before = await barBoxes(player);
  await moveTo(page, await center(speaker), 20);
  await wait(450);
  const after = await barBoxes(player);
  report.fullReveal = {
    state: await state(player),
    controlsMoved: JSON.stringify(before.controls) !== JSON.stringify(after.controls),
    overlapsWith: overlaps(after.slider, after.controls),
    slider: after.slider,
    bar: after.bar,
  };
  await page.screenshot({ path: join(OUT, "04-full-hover.png") });

  await caption(page, "Full screen: drag the slider");
  const current = (await state(player)).volume;
  await dragVolume(page, player, current, 0.85);
  await dragVolume(page, player, 0.85, 0.2);
  report.fullDrag = await state(player);
  await page.screenshot({ path: join(OUT, "05-full-drag.png") });

  await caption(page, "Full screen: wheel over the slider (▲ ×6)");
  await wheel(page, -100, 6);
  report.fullWheel = await state(player);

  await caption(page, "Full screen: ← after a drag still steps a frame (the volume stays)");
  const frame = async () =>
    Number(((await player.locator(".video-review-timecode small").textContent()) ?? "").replace(/\D+/gu, ""));
  const volumeBefore = (await state(player)).volume;
  const frameBefore = await frame();
  await page.keyboard.press("ArrowRight");
  await wait(400);
  await page.keyboard.press("ArrowRight");
  await wait(400);
  report.fullArrowAfterDrag = {
    frameBefore,
    frameAfter: await frame(),
    volumeBefore,
    volumeAfter: (await state(player)).volume,
  };

  await caption(page, "Full screen: Tab to the slider, then ↓ ↓ ↑ set the volume (no frame step)");
  // A keyboard focus: Tab from the control before it (the speed's +), as a person moves to it.
  await player.getByRole("button", { name: english("chat.video.faster") }).focus();
  await page.keyboard.press("Tab");
  const keyFrame = await frame();
  const keyStart = (await state(player)).volume;
  for (const key of ["ArrowDown", "ArrowDown", "ArrowUp"]) {
    await page.keyboard.press(key);
    await wait(350);
  }
  report.fullKeys = {
    focusVisible: await player
      .locator(".media-volume [role=slider]")
      .evaluate((thumb) => thumb.matches(":focus-visible")),
    frameBefore: keyFrame,
    frameAfter: await frame(),
    volumeBefore: keyStart,
    volumeAfter: (await state(player)).volume,
  };
  await page.screenshot({ path: join(OUT, "06-full-keys.png") });
  await caption(page, "Full screen: Space still plays and pauses");
  await page.keyboard.press("Space");
  await wait(900);
  const playing = await player.evaluate((root) => !root.querySelector("video")?.paused);
  await page.keyboard.press("Space");
  await wait(300);
  report.fullSpaceOnSlider = { playing };

  await caption(page, "Full screen: click the speaker → mute; again → back");
  await moveTo(page, await center(speaker), 10);
  const kept = (await state(player)).volume;
  await speaker.click();
  await wait(600);
  report.fullMuted = await state(player);
  await page.screenshot({ path: join(OUT, "07-full-muted.png") });
  await speaker.click();
  await wait(600);
  report.fullUnmuted = { ...(await state(player)), expected: kept };

  await caption(page, "Full screen: the pointer leaves → the slider fades out, its slot stays");
  const leaveBox = await player.boundingBox();
  await moveTo(page, [(leaveBox?.width ?? 1400) * 0.5, (leaveBox?.height ?? 900) * 0.45], 16);
  await wait(800);
  report.fullLeave = { state: await state(player), boxes: await barBoxes(player) };
  await page.keyboard.press("Escape");
  await fullPlayer(page)
    .waitFor({ state: "detached", timeout: 5_000 })
    .catch(async () => {
      await page.keyboard.press("Escape");
    });
  await wait(400);
}

async function secondVideo(page: Page): Promise<void> {
  const name = CLIPS[1] ?? "";
  await caption(page, "The other video in the chat gets the same volume");
  await loadVideo(page, name);
  const tile = card(page, name);
  await moveTo(page, await center(tile.locator(".media-volume-button")));
  await wait(600);
  report.secondVideo = await state(tile);
  await page.screenshot({ path: join(OUT, "08-second-video.png") });
}

async function main(): Promise<void> {
  log("seeding a hidden test profile with 2 clips");
  await seed();
  const codex = await writePerfFakeCodex(join(PERF_ROOT, "work", "fake-codex"));

  let app = await launch(codex.environment, "run1");
  let page = app.page;
  try {
    await openChat(page);
    const recording = await startRecording(page, join(OUT, "demo.mp4"), join(PERF_ROOT, "work", "rec1"));
    await overlay(page);
    await wait(600);
    await inline(page);
    await fullScreen(page);
    await secondVideo(page);
    await caption(page, "Restart OpenBot…");
    await wait(800);
    report.beforeRestart = await state(card(page, CLIPS[0] ?? ""));
    report.recording1 = await recording.stop();
  } catch (error) {
    await page.screenshot({ path: join(OUT, "fail-run1.png") }).catch(() => undefined);
    throw error;
  } finally {
    await app.stop();
  }

  app = await launch(codex.environment, "run2");
  page = app.page;
  try {
    await openChat(page);
    const recording = await startRecording(page, join(OUT, "demo-restart.mp4"), join(PERF_ROOT, "work", "rec2"));
    await overlay(page);
    await caption(page, "After a restart: the volume is the one set before");
    await loadVideo(page, CLIPS[0] ?? "");
    const tile = card(page, CLIPS[0] ?? "");
    await moveTo(page, await center(tile.locator(".media-volume-button")));
    await wait(900);
    report.afterRestart = await state(tile);
    await page.screenshot({ path: join(OUT, "09-after-restart.png") });
    report.recording2 = await recording.stop();
  } finally {
    await app.stop();
  }
  writeFileSync(join(OUT, "e2e-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  log(`report: ${join(OUT, "e2e-report.json")}`);
}

await main();
process.exit(0);
