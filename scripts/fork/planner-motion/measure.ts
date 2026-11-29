// Fork (WP-MOTION, docs/fork/FEATURES.md "Planner motion"): records every story of `Planner/Woday motion` at 60 fps
// and checks it against Woday's measured numbers (lab RE-woday REPORT.md §3b), ±1 frame.
//
//   bun scripts/fork/planner-motion/measure.ts --storybook=http://127.0.0.1:6006 --out=<dir> [--only=name,…]
//
// Two recordings per motion, in a headless browser (never a window on screen):
// 1. Live: the trigger is a real pointer click (CDP input). After every painted frame the page notes the moving
//    values (scale, opacity, translate, blur, colour, text). From these: frames from the click to the first change,
//    and from the first change to the frame where the value has settled (frame times from requestAnimationFrame,
//    so a dropped frame on a busy machine does not change the count). Run again with "Reduce motion".
// 2. Stepped: after the click every animation is paused and moved one 60 fps frame (16.667 ms) at a time, with a
//    screenshot per frame. The frames that differ from the one before give the duration as seen in the recording.
//    The frames become a labelled mp4 (real speed and 4× slower) and a PNG strip per motion.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createOpenBotLogger } from "@openbot/logging";
import { chromium, type Page } from "playwright-core";

const logger = createOpenBotLogger("planner-motion-measure", (line) => process.stdout.write(`${line}\n`), "info");

const FRAME_MS = 1000 / 60;

interface Check {
  /** The metric key. */
  key: string;
  /** "settle": frames from the first change to the settled frame. "click": frames from the click to the settled frame. */
  mode: "settle" | "click";
  expect: number;
  /** Allowed difference in frames (±). */
  tolerance?: number;
  /** What §3b says, for the report. */
  spec: string;
  /** Settled when the value first equals this (for a value that later goes away, such as a pending pill). */
  target?: number | string;
}

interface Scenario {
  name: string;
  story: string;
  label: string;
  setup?: (page: Page) => Promise<void>;
  trigger: string;
  /** Page expression returning the measured values: `m.<helper>(selector)`. */
  metric: string;
  checks: Check[];
  /** How long the live run samples, ms. */
  sampleMs?: number;
  /** Stepped frames to record. */
  frames: number;
  /** Extra URL query for the stepped recording (it runs slower than real time, so timers fire early in it). */
  steppedQuery?: string;
  /** The region whose pixels the stepped recording compares (default: the whole page). */
  clip?: string;
  /** Extra page check run on the live samples (returns a failure message or ""). */
  extra?: (samples: Sample[], click: number) => string;
}

interface Sample {
  t: number;
  click?: boolean;
  m: Record<string, number | string | null>;
}

const HELPERS = `(() => {
  const q = (selector) => typeof selector === "string" ? document.querySelector(selector) : selector;
  const style = (selector) => { const element = q(selector); return element ? getComputedStyle(element) : null; };
  const matrix = (selector) => { const s = style(selector); if (!s) return null; return new DOMMatrixReadOnly(s.transform === "none" ? undefined : s.transform); };
  const round = (value, digits = 3) => value === null || value === undefined ? null : Math.round(value * 10 ** digits) / 10 ** digits;
  window.__m = {
    q,
    exists: (selector) => (q(selector) ? 1 : 0),
    opacity: (selector) => { const s = style(selector); return s ? round(Number(s.opacity)) : null; },
    w: (selector) => { const element = q(selector); return element ? Math.round(element.getBoundingClientRect().width) : null; },
    scale: (selector) => { const m = matrix(selector); return m ? round(Math.hypot(m.a, m.b)) : null; },
    tx: (selector) => { const m = matrix(selector); return m ? round(m.m41, 1) : null; },
    ty: (selector) => { const m = matrix(selector); return m ? round(m.m42, 1) : null; },
    blur: (selector) => { const s = style(selector); if (!s) return null; const found = /blur\\(([-\\d.]+)px\\)/.exec(s.filter); return found ? round(Number(found[1]), 2) : 0; },
    width: (selector) => { const s = style(selector); return s ? round(Number.parseFloat(s.width), 1) : null; },
    top: (selector) => { const element = q(selector); return element ? round(element.getBoundingClientRect().top, 1) : null; },
    left: (selector) => { const element = q(selector); return element ? round(element.getBoundingClientRect().left, 1) : null; },
    bg: (selector) => { const s = style(selector); return s ? s.backgroundColor : null; },
    deco: (selector) => { const s = style(selector); return s ? s.textDecorationLine : null; },
    text: (selector) => { const element = q(selector); return element ? element.textContent : null; },
    visible: (selector) => { const element = q(selector); if (!element) return 0; const s = getComputedStyle(element); return s.visibility === "hidden" || Number(s.opacity) === 0 ? 0 : 1; },
    count: (selector) => document.querySelectorAll(selector).length,
    animations: () => document.getAnimations().filter((a) => a.playState === "running" && Number.isFinite(Number(a.effect?.getComputedTiming().endTime))).length,
  };
  window.__sampler = { samples: [], running: false };
  const channel = new MessageChannel();
  let pending = null;
  channel.port1.onmessage = () => {
    const sampler = window.__sampler;
    if (!sampler.running || pending === null) return;
    // After the frame's rendering: the values below are the ones that were painted in it.
    sampler.samples.push({ t: pending, m: window.__metric() });
    pending = null;
  };
  const loop = (time) => {
    const sampler = window.__sampler;
    if (!sampler.running) return;
    pending = time;
    channel.port2.postMessage(0);
    requestAnimationFrame(loop);
  };
  window.__startSampling = () => {
    window.__sampler.samples = [];
    window.__sampler.running = true;
    requestAnimationFrame(loop);
  };
  window.__stopSampling = () => { window.__sampler.running = false; return window.__sampler.samples; };
  document.addEventListener("click", () => {
    if (window.__sampler.running) window.__sampler.samples.push({ t: performance.now(), click: true, m: {} });
  }, true);
  return true;
})()`;

const tabSetup = (tab: string) => async (page: Page) => {
  await page.click(`[data-tab-id="${tab}"]`);
  await page.waitForTimeout(400);
};

const toggle = (selector: string) => async (page: Page) => {
  await page.click(selector);
  await page.waitForTimeout(600);
};

const POPOVER = ".ui-anchored-popover:has([data-measure='popover'])";
const POPOVER_FLIP = ".ui-anchored-popover:has([data-measure='popover-flip'])";
const POPOVER_LARGE = ".ui-anchored-popover:has([data-measure='popover-large'])";
const CURRENT_LAYER = "[data-measure='tabs'] .ui-cross-blur-layer:not([data-leaving])";
const PANE_LAYER = ".ui-side-pane .ui-cross-blur-layer:not([data-leaving])";

const SCENARIOS: Scenario[] = [
  {
    name: "popover-open",
    story: "popover",
    label: "#4 Popover grows from its tip",
    trigger: "[data-testid='popover-pill']",
    metric: `({ scale: m.scale(${JSON.stringify(POPOVER)}), width: m.w(${JSON.stringify(POPOVER)}), opacity: m.opacity(${JSON.stringify(POPOVER)}) })`,
    checks: [
      {
        key: "width",
        mode: "settle",
        expect: 6,
        spec: "scale 0.45–0.6 → 1 settles in 5–7 frames (83–117 ms), drawn width in px",
      },
      { key: "opacity", mode: "settle", expect: 4, spec: "opacity 0.3–0.4 → 1 within about 4 frames" },
    ],
    extra: (samples, click) => {
      const first = samples.slice(click + 1).find((sample) => sample.m.scale !== null);
      const scale = Number(first?.m.scale);
      const opacity = Number(first?.m.opacity);
      const values = samples.slice(click + 1).map((sample) => Number(sample.m.scale ?? 0));
      const overshoot = values.some((value) => value > 1.0005);
      if (!(scale >= 0.45 && scale <= 0.62)) return `first frame scale ${scale}, want 0.45–0.6`;
      if (!(opacity >= 0.3 && opacity <= 0.45)) return `first frame opacity ${opacity}, want 0.3–0.4`;
      if (overshoot) return "overshoot";
      return "";
    },
    frames: 10,
  },
  {
    name: "popover-close",
    story: "popover",
    label: "#4 Popover closes instantly",
    setup: toggle("[data-testid='popover-pill']"),
    trigger: "[data-testid='popover-option-Yearly']",
    metric: `({ shown: m.visible(${JSON.stringify(POPOVER)}), copies: m.count("[data-popper-positioner][inert]") })`,
    checks: [{ key: "shown", mode: "click", expect: 0, tolerance: 0, spec: "closes instantly (no exit)" }],
    extra: (samples) =>
      samples.some((sample) => Number(sample.m.copies ?? 0) > 0) ? "an inert exit copy was made" : "",
    frames: 4,
  },
  {
    name: "popover-flip",
    story: "popover",
    label: "#4 Popover flips up near the bottom",
    trigger: "[data-testid='popover-caret']",
    metric: `({ scale: m.scale(${JSON.stringify(POPOVER_FLIP)}), bottom: (() => { const e = m.q(${JSON.stringify(POPOVER_FLIP)}); return e ? Math.round(e.getBoundingClientRect().bottom) : null; })(), origin: (() => { const e = m.q(${JSON.stringify(POPOVER_FLIP)}); return e ? getComputedStyle(e).transformOrigin : null; })(), caret: Math.round(document.querySelector('.planner-motion-story-line span').getBoundingClientRect().top) })`,
    checks: [{ key: "scale", mode: "settle", expect: 6, spec: "same grow, upward (flipped)" }],
    extra: (samples) => {
      const last = samples.at(-1)?.m;
      if (!last || last.bottom === null) return "no popover";
      if (Number(last.bottom) > Number(last.caret))
        return `not flipped: bottom ${last.bottom} below caret top ${last.caret}`;
      const originY = Number.parseFloat(String(last.origin).split(" ")[1] ?? "0");
      return originY > 0 ? "" : `origin ${last.origin} is not at the bottom tip`;
    },
    frames: 10,
  },
  {
    name: "popover-large",
    story: "popover",
    label: "#4 Large correction card",
    trigger: "[data-testid='popover-correction']",
    metric: `({ scale: m.scale(${JSON.stringify(POPOVER_LARGE)}), width: m.w(${JSON.stringify(POPOVER_LARGE)}) })`,
    checks: [
      {
        key: "width",
        mode: "settle",
        expect: 10,
        spec: "0.1 → 1 in 167 ms (10 frames), measured on its drawn width (px)",
      },
    ],
    frames: 14,
  },
  {
    name: "tabs-one",
    story: "tabs-cross-blur",
    label: "#2 Fused tab: one tab over",
    trigger: "[data-tab-id='tasks']",
    metric: `({ x: m.tx(".ui-fused-tabs-indicator"), width: m.width(".ui-fused-tabs-indicator") })`,
    checks: [{ key: "x", mode: "settle", expect: 5, spec: "5 frames ≈ 83 ms" }],
    clip: ".ui-fused-tabs-row",
    frames: 9,
  },
  {
    name: "tabs-six",
    story: "tabs-cross-blur",
    label: "#2 Fused tab: six tabs over",
    setup: tabSetup("search"),
    trigger: "[data-tab-id='ask']",
    metric: `({ x: m.tx(".ui-fused-tabs-indicator"), width: m.width(".ui-fused-tabs-indicator") })`,
    checks: [{ key: "x", mode: "settle", expect: 5, spec: "the same 5 frames for 6 tabs" }],
    clip: ".ui-fused-tabs-row",
    frames: 9,
  },
  {
    name: "cross-blur",
    story: "tabs-cross-blur",
    label: "#3 Tab content cross-blur",
    trigger: "[data-tab-id='notes']",
    metric: `({ opacity: m.opacity(${JSON.stringify(CURRENT_LAYER)}), blur: m.blur(${JSON.stringify(CURRENT_LAYER)}), y: m.ty(${JSON.stringify(CURRENT_LAYER)}), layers: m.count("[data-measure='tabs'] .ui-cross-blur-layer") })`,
    checks: [
      { key: "opacity", mode: "settle", expect: 11, spec: "opacity, blur 6 → 0, y 12 → 0 over 180 ms (~11 frames)" },
      { key: "blur", mode: "settle", expect: 11, spec: "blur 6 → 0 over 180 ms" },
      { key: "y", mode: "settle", expect: 11, spec: "y 12 → 0 over 180 ms" },
    ],
    clip: ".ui-fused-tabs-body",
    frames: 14,
  },
  {
    name: "edge-in",
    story: "screen-edge-panel",
    label: "#5 Edge panel in",
    trigger: "[data-testid='edge-toggle']",
    metric: `({ x: m.tx(".ui-edge-panel"), left: m.left(".ui-edge-panel") })`,
    checks: [{ key: "left", mode: "settle", expect: 16, spec: "about 300 px in 16 frames ≈ 267 ms, no overshoot" }],
    sampleMs: 700,
    frames: 20,
  },
  {
    name: "edge-out",
    story: "screen-edge-panel",
    label: "#5 Edge panel out",
    setup: toggle("[data-testid='edge-toggle']"),
    trigger: "[data-testid='edge-toggle']",
    metric: `({ left: (() => { const panel = m.q(".ui-edge-panel"); const edge = Math.round(m.q(".planner-motion-story-screen").getBoundingClientRect().right); return panel ? Math.min(edge, Math.round(panel.getBoundingClientRect().left)) : edge; })() })`,
    checks: [
      { key: "left", mode: "click", expect: 13, spec: "about 13 frames ≈ 220 ms, ease-in (until it is off the edge)" },
    ],
    sampleMs: 700,
    frames: 17,
  },
  {
    name: "pane-open",
    story: "in-window-side-pane",
    label: "#6 Side pane fades in",
    trigger: "[data-testid='pane-row-launch']",
    metric: `({ opacity: m.opacity(".ui-side-pane"), cards: m.width(".planner-motion-story-cards") })`,
    checks: [
      { key: "opacity", mode: "settle", expect: 5, spec: "fades in place in 4–5 frames (67–83 ms)" },
      { key: "cards", mode: "settle", expect: 0, tolerance: 0, spec: "main content narrows in the same frame" },
    ],
    frames: 8,
  },
  {
    name: "pane-swap",
    story: "in-window-side-pane",
    label: "#6 Side pane item swap",
    setup: toggle("[data-testid='pane-row-launch']"),
    trigger: "[data-testid='pane-row-lisbon']",
    metric: `({ opacity: m.opacity(${JSON.stringify(PANE_LAYER)}), text: m.text(${JSON.stringify(`${PANE_LAYER} h2`)}) })`,
    checks: [{ key: "opacity", mode: "settle", expect: 6, spec: "cross-fades in 100–115 ms" }],
    frames: 9,
  },
  {
    name: "pane-close",
    story: "in-window-side-pane",
    label: "#6 Side pane closes",
    setup: toggle("[data-testid='pane-row-launch']"),
    trigger: "[data-testid='pane-close']",
    metric: `({ shown: m.exists(".ui-side-pane"), opacity: m.opacity(".ui-side-pane") })`,
    checks: [{ key: "shown", mode: "click", expect: 3, spec: "about 40 ms fade (2–3 frames), then the layout snaps" }],
    frames: 6,
  },
  {
    name: "collapse",
    story: "collapse-groups",
    label: "#7 Group collapse",
    trigger: ".ui-collapse-group:nth-child(2) .ui-collapse-group-header",
    metric: `({ below: m.top(".ui-collapse-group:nth-child(3)"), rows: m.opacity(".ui-collapse-group:nth-child(2) .ui-collapse-group-rows") })`,
    checks: [
      { key: "below", mode: "settle", expect: 8, spec: "groups below slide in 8 frames = 133 ms, ease-in-out" },
      { key: "rows", mode: "click", expect: 4, spec: "rows fade in about 4 frames" },
    ],
    frames: 11,
  },
  {
    name: "expand",
    story: "collapse-groups",
    label: "#7 Group expand",
    setup: toggle(".ui-collapse-group:nth-child(2) .ui-collapse-group-header"),
    trigger: ".ui-collapse-group:nth-child(2) .ui-collapse-group-header",
    metric: `({ below: m.top(".ui-collapse-group:nth-child(3)"), rows: m.opacity(".ui-collapse-group:nth-child(2) .ui-collapse-group-rows") })`,
    checks: [
      { key: "below", mode: "settle", expect: 8, spec: "other toggles 6–8 frames (100–133 ms)" },
      { key: "rows", mode: "settle", expect: 4, spec: "rows fade in about 4 frames" },
    ],
    frames: 11,
  },
  {
    name: "filter-reveal",
    story: "filter-bar",
    label: "#8 Filter bar reveal",
    trigger: "[data-testid='filter-toggle']",
    metric: `({ top: m.top("[data-measure='filter-content']"), pills: m.opacity(".ui-filter-reveal-bar") })`,
    checks: [
      { key: "top", mode: "settle", expect: 5, spec: "content pushed down 14 px in 5 frames = 83 ms" },
      { key: "pills", mode: "settle", expect: 3, spec: "pills fade in over 3 frames" },
    ],
    frames: 8,
  },
  {
    name: "checkbox",
    story: "complete-task",
    label: "#9 Checkbox complete",
    trigger: "[data-measure='subtask-1'] .ui-check-complete-input",
    metric: `({ fill: m.bg("[data-measure='subtask-1'] .ui-check-complete-box"), strike: m.deco("[data-measure='subtask-1'] .ui-check-complete-label"), parent: m.text("[data-measure='parent-count']"), pie: (() => { const e = document.querySelector('.ui-progress-pie'); return e ? e.style.getPropertyValue('--ui-progress-pie-share') : null; })() })`,
    checks: [
      { key: "fill", mode: "settle", expect: 4, spec: "fills grey → black with the check in 4 frames = 67 ms" },
      { key: "strike", mode: "click", expect: 0, tolerance: 0, spec: "strike-through on the click frame" },
      { key: "parent", mode: "click", expect: 0, tolerance: 0, spec: "parent n/m on the same frame" },
      { key: "pie", mode: "click", expect: 0, tolerance: 0, spec: "parent pie on the same frame" },
    ],
    clip: "[data-measure='subtask-1']",
    frames: 7,
  },
  {
    name: "skeleton",
    story: "pending-answer",
    label: "#10 Pending answer pill",
    trigger: "[data-testid='skeleton-ask']",
    metric: `({ pill: m.opacity("[data-measure='answer-0'] .ui-line-skeleton"), answer: m.exists("[data-measure='answer-0'] .ui-line-answer-value"), skeleton: m.exists("[data-measure='answer-0'] .ui-line-skeleton") })`,
    checks: [{ key: "pill", mode: "settle", expect: 10, target: 1, spec: "fades in over 130–220 ms (8–13 frames)" }],
    clip: "[data-measure='answer-0']",
    steppedQuery: "&answerAfterMs=60000",
    sampleMs: 1000,
    extra: (samples, click) => {
      const after = samples.slice(click + 1);
      const gone = after.findIndex((sample, index) => index > 0 && sample.m.skeleton === 0);
      if (gone < 0) return "the answer never came back";
      return after[gone]?.m.answer === 1 ? "" : "the answer did not replace the pill in the same frame";
    },
    frames: 13,
  },
  {
    name: "toast-card",
    story: "undo-toast",
    label: "#11 Fade toast card",
    trigger: "[data-testid='toast-card']",
    metric: `({ opacity: m.opacity(".ui-fade-toast"), y: m.top(".ui-fade-toast"), scale: m.scale(".ui-fade-toast") })`,
    checks: [
      { key: "opacity", mode: "settle", expect: 8, spec: "45 → 100 % over 8 frames = 133 ms, no slide or scale" },
    ],
    extra: (samples, click) => {
      const shown = samples.slice(click + 1).filter((sample) => sample.m.opacity !== null);
      const first = Number(shown[0]?.m.opacity);
      if (!(first >= 0.43 && first <= 0.5)) return `first frame opacity ${first}, want 0.45`;
      if (new Set(shown.map((sample) => sample.m.y)).size > 1) return "it moved";
      if (shown.some((sample) => sample.m.scale !== 1)) return "it scaled";
      return "";
    },
    frames: 11,
  },
  {
    name: "toast-action",
    story: "undo-toast",
    label: "#11 App action toast (Sonner)",
    trigger: "[data-testid='toast-action']",
    metric: `({ opacity: m.opacity("[data-sonner-toast].ui-toast-fade"), y: m.ty("[data-sonner-toast].ui-toast-fade") })`,
    checks: [
      { key: "opacity", mode: "settle", expect: 8, spec: "action-toast.ts: 133 ms fade instead of the 340 ms enter" },
    ],
    extra: (samples, click) => {
      const shown = samples.slice(click + 1).filter((sample) => sample.m.opacity !== null);
      const first = Number(shown[0]?.m.opacity);
      if (!(first >= 0.43 && first <= 0.5)) return `first frame opacity ${first}, want 0.45`;
      return shown.some((sample) => Math.abs(Number(sample.m.y)) > 0.5) ? "it slid" : "";
    },
    frames: 11,
  },
  {
    name: "rule-layout",
    story: "the-rule",
    label: "§3a Layout switch: one frame",
    trigger: "[data-testid='rule-layout']",
    metric: `({ width: m.width("[data-measure='rule'] li"), moving: m.animations() })`,
    checks: [{ key: "width", mode: "settle", expect: 0, tolerance: 0, spec: "layout switches change in one frame" }],
    frames: 3,
  },
  {
    name: "rule-insert",
    story: "the-rule",
    label: "§3a List insert: one frame",
    trigger: "[data-testid='rule-insert']",
    metric: `({ rows: m.count("[data-measure='rule'] li"), second: m.top("[data-measure='rule'] li:last-child"), moving: m.animations() })`,
    checks: [
      { key: "rows", mode: "settle", expect: 0, tolerance: 0, spec: "list inserts change in one frame" },
      { key: "second", mode: "settle", expect: 0, tolerance: 0, spec: "the rows below jump, no slide" },
    ],
    frames: 3,
  },
  // Not regressed: an app menu still closes with one exit (menu-motion.tsx, "Menus close once").
  {
    name: "menu-close-once",
    story: "foundations-dropdown-menu--agent-actions",
    label: "Existing menu: one exit",
    trigger: "[role='menuitem']:not([data-disabled])",
    metric: `({ shown: Math.max(0, ...Array.from(document.querySelectorAll("[role='menu']"), (e) => { const s = getComputedStyle(e); return s.visibility === "hidden" ? 0 : Math.round(Number(s.opacity) * 1000) / 1000; })) })`,
    checks: [
      { key: "shown", mode: "click", expect: 8, tolerance: 2, spec: "fades out once in about 120 ms (unchanged)" },
    ],
    extra: (samples, click) => {
      const values = samples.slice(click + 1).map((sample) => Number(sample.m.shown ?? 0));
      const rise = values.findIndex((value, index) => index > 0 && value > (values[index - 1] ?? 0) + 0.01);
      return rise >= 0 ? `the closed menu came back at frame ${rise}: ${values.join(", ")}` : "";
    },
    frames: 10,
  },
];

interface CheckResult {
  scenario: string;
  key: string;
  spec: string;
  expect: number;
  tolerance: number;
  delayFrames: number | null;
  durationFrames: number | null;
  measuredFrames: number | null;
  steppedFrames: number | null;
  pass: boolean;
}

function equal(a: unknown, b: unknown): boolean {
  if (typeof a === "number" && typeof b === "number") return Math.abs(a - b) < 0.002;
  return a === b;
}

function analyse(samples: Sample[], key: string, target?: number | string) {
  const click = samples.findIndex((sample) => sample.click);
  const frames = samples.slice(click + 1);
  const before = samples.slice(0, click).at(-1)?.m[key];
  const final = frames.at(-1)?.m[key];
  const first = frames.findIndex((sample) => !equal(sample.m[key], before));
  if (first < 0) return { click, first: null, settled: null, delayFrames: null, durationFrames: null, fromClick: null };
  let settled = frames.length - 1;
  if (target !== undefined) {
    const reached = frames.findIndex((sample, index) => index >= first && equal(sample.m[key], target));
    settled = reached < 0 ? frames.length - 1 : reached;
  } else while (settled > 0 && equal(frames[settled - 1]?.m[key], final)) settled -= 1;
  settled = Math.max(settled, first);
  const at = (index: number) => frames[index]?.t ?? 0;
  const clickTime = samples[click]?.t ?? 0;
  return {
    click,
    first,
    settled,
    delayFrames: first,
    durationFrames: Math.round((at(settled) - at(first)) / FRAME_MS),
    // Frames from the first frame after the click (frame 0) to the settled frame, by frame time.
    fromClick: Math.round((at(settled) - at(0)) / FRAME_MS),
    clickTime,
  };
}

async function openStory(page: Page, base: string, story: string, reduced: boolean, query = ""): Promise<void> {
  await page.emulateMedia({ reducedMotion: reduced ? "reduce" : "no-preference" });
  const id = story.includes("--") ? story : `planner-woday-motion--${story}`;
  await page.goto(`${base}/iframe.html?id=${id}&viewMode=story${query}`, { waitUntil: "load" });
  await page.waitForSelector("#storybook-root main", { timeout: 60_000 });
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.waitForTimeout(300);
  await page.evaluate(HELPERS);
}

async function clickReal(page: Page, selector: string): Promise<void> {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`no element for ${selector}`);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

/** The longest gap between two painted frames after the click, ms (a stall of the busy machine, not the motion). */
function longestGap(samples: Sample[]): number {
  const click = samples.findIndex((sample) => sample.click);
  const frames = samples.slice(click + 1);
  return Math.max(0, ...frames.slice(1).map((sample, index) => sample.t - (frames[index]?.t ?? sample.t)));
}

const STALL_MS = 3 * FRAME_MS;
const STALL_RETRIES = 3;

/** The live run, again when the browser stalled for more than 3 frames during it (at most 3 more times). */
async function liveSteady(
  page: Page,
  base: string,
  scenario: Scenario,
  reduced: boolean,
): Promise<{ samples: Sample[]; retries: number }> {
  let samples = await live(page, base, scenario, reduced);
  let retries = 0;
  while (longestGap(samples) > STALL_MS && retries < STALL_RETRIES) {
    retries += 1;
    samples = await live(page, base, scenario, reduced);
  }
  return { samples, retries };
}

async function live(page: Page, base: string, scenario: Scenario, reduced: boolean): Promise<Sample[]> {
  await openStory(page, base, scenario.story, reduced);
  await scenario.setup?.(page);
  await page.evaluate(`window.__metric = () => { const m = window.__m; return ${scenario.metric}; }`);
  await page.evaluate("window.__startSampling()");
  await page.waitForTimeout(120);
  await clickReal(page, scenario.trigger);
  await page.waitForTimeout(scenario.sampleMs ?? 500);
  return await page.evaluate<Sample[]>("window.__stopSampling()");
}

const LABEL_SCRIPT = `(text) => {
  let label = document.getElementById("planner-motion-label");
  if (!label) {
    label = document.createElement("div");
    label.id = "planner-motion-label";
    label.style.cssText = "position:fixed;left:12px;bottom:12px;z-index:2147483647;padding:6px 10px;border-radius:8px;background:rgba(0,0,0,0.78);color:#fff;font:600 13px/1.3 ui-monospace,Menlo,monospace;pointer-events:none;white-space:pre";
    document.body.append(label);
  }
  label.textContent = text;
}`;

/** Clicks, then plays every new animation one 60 fps frame at a time with a screenshot per frame. */
async function stepped(
  page: Page,
  base: string,
  scenario: Scenario,
  dir: string,
): Promise<{ files: string[]; changed: number[] }> {
  await openStory(page, base, scenario.story, false, scenario.steppedQuery);
  await scenario.setup?.(page);
  const label = (frame: string) => page.evaluate(`(${LABEL_SCRIPT})(${JSON.stringify(`${scenario.label}\n${frame}`)})`);
  const files: string[] = [];
  const shot = async (name: string) => {
    const file = join(dir, `${name}.png`);
    writeFileSync(file, await page.screenshot({ animations: "allow" }));
    files.push(file);
    return file;
  };
  await page.evaluate(
    "window.__known = new Set(document.getAnimations()); document.getAnimations().forEach((a) => { if (!Number.isFinite(Number(a.effect?.getComputedTiming().endTime))) a.pause(); })",
  );
  await label("before the click");
  await shot("f-before");
  // The click, then hold every new animation at its start before the next frame can move it on.
  await page.evaluate(`window.__clickTime = performance.now()`);
  await clickReal(page, scenario.trigger);
  await page.evaluate(`new Promise((resolve) => {
    let frames = 0;
    const take = () => {
      const fresh = document.getAnimations().filter((a) => !window.__known.has(a));
      if (fresh.length > 0 && frames >= 2 || frames > 6) {
        const finite = fresh.filter((a) => Number.isFinite(Number(a.effect?.getComputedTiming().endTime)));
        const starts = finite.map((a) => Number(a.startTime ?? document.timeline.currentTime));
        const zero = starts.length > 0 ? Math.min(...starts) : 0;
        window.__stepped = finite.map((a, index) => ({ a, offset: starts[index] - zero }));
        for (const a of fresh) a.pause();
        for (const { a, offset } of window.__stepped) a.currentTime = Math.max(0, -offset);
        resolve(true);
        return;
      }
      frames += 1;
      requestAnimationFrame(take);
    };
    requestAnimationFrame(take);
  })`);
  const region = scenario.clip ? await page.locator(scenario.clip).first().boundingBox() : null;
  const clip = region
    ? { x: Math.max(0, region.x - 4), y: Math.max(0, region.y - 4), width: region.width + 8, height: region.height + 8 }
    : undefined;
  const hashes: string[] = [];
  const changed: number[] = [];
  let previous = "";
  for (let frame = 0; frame <= scenario.frames; frame += 1) {
    await page.evaluate(
      `for (const { a, offset } of window.__stepped) a.currentTime = Math.max(0, ${frame * FRAME_MS} - offset);`,
    );
    await page.evaluate("new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    await page.evaluate(`document.getElementById("planner-motion-label").style.visibility = "hidden"`);
    const bare = await page.screenshot({ animations: "allow", ...(clip ? { clip } : {}) });
    const hash = Buffer.from(bare).toString("base64");
    hashes.push(hash);
    if (frame > 0 && hash !== previous) changed.push(frame);
    previous = hash;
    await page.evaluate(`document.getElementById("planner-motion-label").style.visibility = "visible"`);
    await label(`frame ${frame} · ${Math.round(frame * FRAME_MS)} ms · spec: ${scenario.checks[0]?.spec ?? ""}`);
    await shot(`f-${String(frame).padStart(3, "0")}`);
  }
  await page.evaluate("for (const { a } of window.__stepped ?? []) a.play()");
  return { files, changed };
}

function video(dir: string, out: string, slow: number): void {
  // before ×12, every stepped frame `slow` times, last frame held 30.
  const list = join(dir, `frames-${slow}.txt`);
  const steps = execFileSync("ls", [dir])
    .toString()
    .split("\n")
    .filter((name) => /^f-\d+\.png$/.test(name))
    .sort();
  const lines: string[] = [];
  const add = (name: string, count: number) => {
    for (let index = 0; index < count; index += 1)
      lines.push(`file '${join(dir, name)}'`, `duration ${FRAME_MS / 1000}`);
  };
  add("f-before.png", 12);
  for (const name of steps) add(name, slow);
  add(steps.at(-1) ?? "f-before.png", 30);
  lines.push(`file '${join(dir, steps.at(-1) ?? "f-before.png")}'`);
  writeFileSync(list, `${lines.join("\n")}\n`);
  execFileSync("ffmpeg", [
    "-y",
    "-loglevel",
    "error",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    list,
    "-r",
    "60",
    "-pix_fmt",
    "yuv420p",
    "-vf",
    "scale=trunc(iw/2)*2:trunc(ih/2)*2",
    out,
  ]);
}

async function main(): Promise<void> {
  const args = new Map(
    process.argv.slice(2).map((argument) => {
      const [key, ...rest] = argument.replace(/^--/, "").split("=");
      return [key ?? "", rest.join("=")] as const;
    }),
  );
  const base = args.get("storybook") ?? "http://127.0.0.1:6006";
  const out = args.get("out") ?? join(process.cwd(), "planner-motion-out");
  const only = args.get("only")?.split(",").filter(Boolean);
  const scenarios = only ? SCENARIOS.filter((scenario) => only.includes(scenario.name)) : SCENARIOS;
  mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const results: CheckResult[] = [];
  const reducedResults: Array<{
    scenario: string;
    key: string;
    delayFrames: number | null;
    durationFrames: number | null;
    pass: boolean;
  }> = [];
  const extras: Array<{ scenario: string; problem: string }> = [];
  const curves: Record<string, Sample[]> = {};
  const stalls: Array<{ scenario: string; retries: number; gapMs: number }> = [];
  const reducedCurves: Record<string, Sample[]> = {};
  try {
    const context = await browser.newContext({ viewport: { width: 1100, height: 720 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    for (const scenario of scenarios) {
      const { samples, retries } = await liveSteady(page, base, scenario, false);
      if (retries > 0) stalls.push({ scenario: scenario.name, retries, gapMs: Math.round(longestGap(samples)) });
      curves[scenario.name] = samples;
      const dir = join(out, "frames", scenario.name);
      mkdirSync(dir, { recursive: true });
      const recording = await stepped(page, base, scenario, dir);
      const steppedFrames = recording.changed.at(-1) ?? 0;
      for (const check of scenario.checks) {
        const result = analyse(samples, check.key, check.target);
        const measured = check.mode === "settle" ? result.durationFrames : result.fromClick;
        const tolerance = check.tolerance ?? 1;
        // A motion starts within a frame of the click (an exit's end is counted from the click instead).
        const prompt = check.mode === "click" || (result.delayFrames ?? 0) <= 1;
        const pass = measured !== null && Math.abs(measured - check.expect) <= tolerance && prompt;
        results.push({
          scenario: scenario.name,
          key: check.key,
          spec: check.spec,
          expect: check.expect,
          tolerance,
          delayFrames: result.delayFrames,
          durationFrames: result.durationFrames,
          measuredFrames: measured,
          steppedFrames,
          pass,
        });
      }
      const problem =
        scenario.extra?.(
          samples,
          samples.findIndex((sample) => sample.click),
        ) ?? "";
      if (problem) extras.push({ scenario: scenario.name, problem });
      video(dir, join(out, `${scenario.name}.mp4`), 1);
      video(dir, join(out, `${scenario.name}-slow4x.mp4`), 4);
      execFileSync("ffmpeg", [
        "-y",
        "-loglevel",
        "error",
        "-pattern_type",
        "glob",
        "-i",
        join(dir, "f-0*.png"),
        "-vf",
        `scale=550:-1,tile=${Math.min(6, scenario.frames + 1)}x${Math.ceil((scenario.frames + 1) / 6)}`,
        "-frames:v",
        "1",
        join(out, `${scenario.name}-strip.png`),
      ]);
      // Reduce motion: every change is instant (settled in the frame it starts).
      const reducedSamples = (await liveSteady(page, base, scenario, true)).samples;
      reducedCurves[scenario.name] = reducedSamples;
      for (const check of scenario.checks) {
        const result = analyse(reducedSamples, check.key, check.target);
        const instant = result.durationFrames === null || result.durationFrames === 0;
        const exitInstant = check.mode === "click" ? (result.fromClick ?? 0) <= 1 : true;
        reducedResults.push({
          scenario: scenario.name,
          key: check.key,
          delayFrames: result.delayFrames,
          durationFrames: check.mode === "click" ? result.fromClick : result.durationFrames,
          pass: instant && exitInstant,
        });
      }
      logger.info(
        `${scenario.name}: ${results
          .filter((result) => result.scenario === scenario.name)
          .map(
            (result) =>
              `${result.key} ${result.measuredFrames}f (want ${result.expect}±${result.tolerance}, stepped ${result.steppedFrames}) ${result.pass ? "ok" : "FAIL"}`,
          )
          .join("; ")}${problem ? ` · ${problem}` : ""}`,
      );
    }
    await context.close();
  } finally {
    await browser.close();
  }
  writeFileSync(
    join(out, "results.json"),
    JSON.stringify({ results, reduced: reducedResults, extras, stalls, curves, reducedCurves }, null, 2),
  );
  const failed =
    results.filter((result) => !result.pass).length + extras.length + reducedResults.filter((r) => !r.pass).length;
  logger.info(
    `\n${results.length - results.filter((r) => !r.pass).length}/${results.length} timing checks within tolerance; ` +
      `${reducedResults.filter((r) => r.pass).length}/${reducedResults.length} instant with Reduce motion; ${extras.length} other problems`,
  );
  for (const extra of extras) logger.info(`  ${extra.scenario}: ${extra.problem}`);
  for (const reduced of reducedResults.filter((r) => !r.pass))
    logger.info(`  reduced ${reduced.scenario}.${reduced.key}: ${reduced.durationFrames} frames`);
  process.exitCode = failed > 0 ? 1 : 0;
}

await main();
