// Fork (docs/fork/FEATURES.md, "Menus close once"): opens and closes overlays in a hidden lab copy and checks that
// each close is one clean fade. Every scenario is recorded twice: as CDP screencast frames (what was painted) and as
// the overlay opacity the page reports in every animation frame.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CDPSession, Page } from "playwright-core";

/** Every overlay surface: popper panels and their exit ghosts, dialogs and their scrims. */
const OVERLAY_SELECTOR =
  '[data-popper-positioner] > *, .ui-dialog-content, .ui-dialog-overlay, [role="dialog"], [role="alertdialog"]';

/** In the app window: the visible opacity of every overlay in every frame, and its state changes. */
export const OVERLAY_PROBE = `(() => {
  if (window.__overlayProbe) return true;
  const selector = ${JSON.stringify(OVERLAY_SELECTOR)};
  const lab = (window.__overlayProbe = { frames: [], events: [], input: [] });
  const ids = new WeakMap();
  let next = 1;
  const id = (element) => {
    if (!ids.has(element)) ids.set(element, next++);
    return ids.get(element);
  };
  const ghost = (element) => element.closest("[inert]") !== null;
  const event = (type, element, extra) =>
    lab.events.push({ t: performance.now(), type, id: element ? id(element) : null, ghost: element ? ghost(element) : null, ...extra });
  for (const type of ["animationstart", "animationend", "animationcancel"])
    document.addEventListener(type, (e) => {
      if (e.target instanceof Element && e.target.matches(selector)) event(type, e.target, { name: e.animationName });
    }, true);
  for (const type of ["pointerdown", "pointermove", "keydown", "contextmenu"])
    window.addEventListener(type, () => lab.input.push({ t: performance.now(), type }), true);
  new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "attributes" && record.target instanceof Element && record.target.matches(selector))
        event(record.attributeName + "=" + record.target.getAttribute(record.attributeName), record.target);
      for (const node of record.addedNodes)
        if (node instanceof Element) for (const element of [node, ...node.querySelectorAll(selector)]) if (element.matches(selector)) event("added", element);
      for (const node of record.removedNodes)
        if (node instanceof Element) for (const element of [node, ...node.querySelectorAll(selector)]) if (element.matches(selector)) event("removed", element);
    }
  }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-expanded", "data-closed", "data-presence", "data-menu-left"] });
  // The screencast sends a frame only when the page paints: a pixel that changes every frame keeps it painting.
  const pulse = document.createElement("div");
  pulse.style.cssText = "position:fixed;left:0;bottom:0;width:1px;height:1px;pointer-events:none;opacity:0.02;z-index:2147483647";
  document.body.append(pulse);
  const tick = (now) => {
    pulse.style.background = Math.round(now / 16) % 2 ? "#000" : "#010101";
    const items = [];
    for (const element of document.querySelectorAll(selector)) {
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      let opacity = 1;
      for (let node = element; node instanceof Element; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
      items.push({ id: id(element), ghost: ghost(element), expanded: element.hasAttribute("data-expanded"), opacity: Math.round(opacity * 1000) / 1000,
        x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) });
    }
    lab.frames.push({ t: performance.now(), items });
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  return true;
})()`;

export interface ProbeItem {
  id: number;
  ghost: boolean;
  /** Open (Kobalte's data-expanded): a panel that opens after the close is not part of the close. */
  expanded: boolean;
  opacity: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ProbeFrame {
  t: number;
  items: ProbeItem[];
}

const RISE_TOLERANCE = 0.03;
const PIXEL_RISE_TOLERANCE = 0.12;

/**
 * How far an opacity sequence rises again after it started to fall: 0 for one clean fade. Rises smaller than the
 * tolerance (rounding, JPEG noise) do not count.
 */
export function largestRise(values: readonly number[], tolerance = RISE_TOLERANCE): number {
  let lowest = Number.POSITIVE_INFINITY;
  let rise = 0;
  for (const value of values) {
    if (value - lowest > tolerance) rise = Math.max(rise, value - lowest);
    lowest = Math.min(lowest, value);
  }
  return Math.round(rise * 1000) / 1000;
}

/**
 * The most visible closing overlay in each frame, from the last frame before the close: what the eye follows. A
 * closing overlay is a live panel that is no longer open, or an exit ghost. A panel that opens again (a right-click
 * elsewhere) is not part of the close.
 */
export function closeOpacities(frames: readonly ProbeFrame[], from: number): number[] {
  const before = frames.filter((frame) => frame.t < from).at(-1);
  const after = frames.filter((frame) => frame.t >= from);
  const strongest = (items: readonly ProbeItem[]) => Math.max(0, ...items.map((item) => item.opacity));
  const old = new Set(before?.items.map((item) => item.id) ?? []);
  const closed = new Set<number>();
  const reopened = new Set<number>();
  const closing = (item: ProbeItem) => {
    if (item.ghost) return true;
    if (!old.has(item.id) || reopened.has(item.id)) return false;
    if (!item.expanded) closed.add(item.id);
    else if (closed.has(item.id)) reopened.add(item.id);
    return !reopened.has(item.id);
  };
  return [
    ...(before ? [strongest(before.items)] : []),
    ...after.map((frame) => strongest(frame.items.filter(closing))),
  ];
}

/** Frames where a panel shows up at a spot it was not at in the frame before or after (a one-frame jump). */
export function oneFrameJumps(frames: readonly ProbeFrame[]) {
  let jumps = 0;
  for (let index = 1; index < frames.length - 1; index += 1) {
    const [before, now, after] = [frames[index - 1], frames[index], frames[index + 1]];
    if (!before || !now || !after) continue;
    for (const item of now.items) {
      if (item.opacity < 0.05) continue;
      const previous = before.items.find((candidate) => candidate.id === item.id);
      const following = after.items.find((candidate) => candidate.id === item.id);
      if (!previous || !following) continue;
      const away = (other: ProbeItem) => Math.abs(other.x - item.x) + Math.abs(other.y - item.y) > 24;
      if (away(previous) && away(following) && !away({ ...previous, x: following.x, y: following.y })) jumps += 1;
    }
  }
  return jumps;
}

interface ScreencastFrame {
  file: string;
  at: number;
}

export async function startScreencast(page: Page, directory: string) {
  const cdp: CDPSession = await page.context().newCDPSession(page);
  const frames: ScreencastFrame[] = [];
  mkdirSync(directory, { recursive: true });
  cdp.on("Page.screencastFrame", (frame) => {
    const file = join(directory, `f${String(frames.length).padStart(5, "0")}.jpg`);
    writeFileSync(file, Buffer.from(frame.data, "base64"));
    frames.push({ file, at: (frame.metadata.timestamp ?? Date.now() / 1000) * 1000 });
    void cdp.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => undefined);
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 90, everyNthFrame: 1 });
  return {
    frames,
    cdp,
    stop: async () => {
      await cdp.send("Page.stopScreencast").catch(() => undefined);
    },
  };
}

/** A frame's size in pixels (ffprobe). */
function frameSize(file: string): { width: number; height: number } {
  const [width = 0, height = 0] = execFileSync("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "stream=width,height",
    "-of",
    "csv=p=0",
    file,
  ])
    .toString()
    .trim()
    .split(",")
    .map(Number);
  return { width, height };
}

/** One region of a frame as grey bytes (ffmpeg). */
function greyRegion(file: string, crop: { left: number; top: number; width: number; height: number }): Buffer {
  return execFileSync(
    "ffmpeg",
    [
      "-v",
      "error",
      "-i",
      file,
      "-vf",
      `crop=${crop.width}:${crop.height}:${crop.left}:${crop.top},scale=trunc(iw/4/2)*2+2:trunc(ih/4/2)*2+2,format=gray`,
      "-f",
      "rawvideo",
      "-",
    ],
    { maxBuffer: 64 * 1024 * 1024 },
  );
}

/** Visible strength of the overlay region in each frame: 1 like the open frame, 0 like the closed one. */
export function pixelVisibility(
  files: readonly string[],
  region: { x: number; y: number; width: number; height: number },
  viewport: { width: number; height: number },
): number[] {
  const first = files[0];
  if (!first || files.length < 2) return [];
  const size = frameSize(first);
  const scale = (size.width || viewport.width) / viewport.width;
  const left = Math.max(0, Math.round(region.x * scale));
  const top = Math.max(0, Math.round(region.y * scale));
  const crop = {
    left,
    top,
    width: Math.max(1, Math.min(Math.round(region.width * scale), size.width - left)),
    height: Math.max(1, Math.min(Math.round(region.height * scale), size.height - top)),
  };
  const pixels = files.map((file) => greyRegion(file, crop));
  const open = pixels[0];
  const closed = pixels.at(-1);
  if (!open || !closed) return [];
  const distance = (a: Buffer, b: Buffer) => {
    let sum = 0;
    for (let index = 0; index < a.length; index += 1) sum += Math.abs((a[index] ?? 0) - (b[index] ?? 0));
    return sum / a.length;
  };
  const full = distance(open, closed) || 1;
  return pixels.map((frame) => Math.round((distance(frame, closed) / full) * 1000) / 1000);
}

export interface Scenario {
  name: string;
  /** Opens the overlay. */
  open: (page: Page) => Promise<void>;
  /** Closes it (outside click by default). */
  close: (page: Page) => Promise<void>;
  /** How long the overlay is left open before the close. */
  holdMs?: number;
  /** False when another overlay opens in the same spot (a right-click elsewhere): only the page's opacities count. */
  pixels?: boolean;
}

export interface ScenarioResult {
  name: string;
  closeAt: number;
  domRise: number;
  pixelRise: number;
  frames: number;
  oneFrameJumps: number;
  domOpacities: number[];
  pixelOpacities: number[];
  region: { x: number; y: number; width: number; height: number } | null;
  strip: string | null;
}

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Union of the overlays shown in the last frames before the close. */
function openRegion(frames: readonly ProbeFrame[], before: number) {
  const shown = frames
    .filter((frame) => frame.t < before)
    .slice(-5)
    .flatMap((frame) => frame.items);
  const visible = shown.filter((item) => item.opacity > 0.5 && item.width < 4000);
  if (visible.length === 0) return null;
  const left = Math.min(...visible.map((item) => item.x));
  const top = Math.min(...visible.map((item) => item.y));
  const right = Math.max(...visible.map((item) => item.x + item.width));
  const bottom = Math.max(...visible.map((item) => item.y + item.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export async function runScenario(
  page: Page,
  scenario: Scenario,
  directory: string,
  viewport: { width: number; height: number },
): Promise<ScenarioResult> {
  await page.evaluate(OVERLAY_PROBE);
  const cast = await startScreencast(page, join(directory, scenario.name));
  await wait(150);
  await scenario.open(page);
  await wait(scenario.holdMs ?? 700);
  const mark = Number(await page.evaluate("performance.now()"));
  await scenario.close(page);
  await wait(900);
  await cast.stop();
  await cast.cdp.detach().catch(() => undefined);
  writeFileSync(join(directory, scenario.name, "frames.json"), JSON.stringify(cast.frames));
  const probe: { frames: ProbeFrame[]; input: { t: number; type: string }[]; events: unknown[]; origin: number } =
    JSON.parse(
      String(
        await page.evaluate(
          "JSON.stringify({ frames: window.__overlayProbe.frames, input: window.__overlayProbe.input, events: window.__overlayProbe.events, origin: performance.timeOrigin })",
        ),
      ),
    );
  await page.evaluate(
    "window.__overlayProbe.frames.length = 0; window.__overlayProbe.events.length = 0; window.__overlayProbe.input.length = 0",
  );
  writeFileSync(join(directory, scenario.name, "probe.json"), JSON.stringify(probe));
  // The close starts with the first input the page sees after the mark.
  const closeAt = probe.input.find((entry) => entry.t >= mark)?.t ?? mark;
  const closeWall = probe.origin + closeAt;
  const region = openRegion(probe.frames, closeAt);
  const domOpacities = closeOpacities(probe.frames, closeAt);
  const lastBefore = cast.frames.filter((frame) => frame.at < closeWall).at(-1);
  const after = cast.frames.filter((frame) => frame.at >= closeWall);
  const files = [...(lastBefore ? [lastBefore.file] : []), ...after.map((frame) => frame.file)];
  const pixelOpacities = region && scenario.pixels !== false ? pixelVisibility(files, region, viewport) : [];
  return {
    name: scenario.name,
    closeAt,
    domRise: largestRise(domOpacities),
    pixelRise: largestRise(pixelOpacities, PIXEL_RISE_TOLERANCE),
    frames: after.length,
    oneFrameJumps: oneFrameJumps(probe.frames),
    domOpacities,
    pixelOpacities,
    region,
    strip: files.length > 1 ? join(directory, scenario.name) : null,
  };
}
