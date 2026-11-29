// Fork perf harness: what the harness measures inside the app window. Installed at the start of a
// scenario's measured part, read at its end.
//
// - Frames: a requestAnimationFrame loop. The frame interval of the display is the 10th percentile of
//   the gaps; a gap of N intervals counts N-1 dropped frames.
// - Long tasks: PerformanceObserver "longtask" (over 50 ms), plus long animation frames (LoAF) with the
//   scripts that ran in them.
// - Interaction latency: Event Timing (input to the next paint, 16 ms floor), and for every pointer and key
//   press the harness's own "input to the next frame" time, which also counts the fast ones.
// - JS heap: performance.memory every 250 ms (start, peak, end).
import type { Page } from "playwright-core";

export interface PageMetrics {
  durationMs: number;
  frames: number;
  fps: number;
  frameIntervalMs: number;
  droppedFrames: number;
  droppedPct: number;
  framesOver50ms: number;
  worstFrameMs: number;
  longTasks: number;
  longTaskTotalMs: number;
  longTaskMaxMs: number;
  loafCount: number;
  loafBlockingMs: number;
  loafScripts: { source: string; ms: number }[];
  interactions: number;
  interactionP50Ms: number;
  interactionP95Ms: number;
  interactionMaxMs: number;
  inputToFrameP50Ms: number;
  inputToFrameP95Ms: number;
  inputToFrameMaxMs: number;
  inputs: number;
  heapStartMb: number;
  heapPeakMb: number;
  heapEndMb: number;
}

const INSTALL = `(() => {
  const old = window.__perfHarness;
  if (old) old.stop();
  const state = { start: performance.now(), frames: [], longTasks: [], loafs: [], events: [], inputs: [], heap: [], running: true };
  const heap = () => (performance.memory ? performance.memory.usedJSHeapSize : 0);
  state.heap.push(heap());
  const frame = (now) => {
    if (!state.running) return;
    state.frames.push(now);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  const observers = [];
  const observe = (type, onEntry, options = {}) => {
    try {
      const observer = new PerformanceObserver((list) => list.getEntries().forEach(onEntry));
      observer.observe({ type, buffered: false, ...options });
      observers.push(observer);
    } catch {}
  };
  observe("longtask", (entry) => state.longTasks.push(entry.duration));
  observe("long-animation-frame", (entry) => state.loafs.push({
    blocking: entry.blockingDuration || 0,
    scripts: (entry.scripts || []).map((script) => ({
      source: (script.sourceFunctionName || script.invoker || "?") + " " + (script.sourceURL || "").split("/").pop() + ":" + (script.sourceCharPosition ?? -1),
      ms: script.duration,
    })),
  }));
  observe("event", (entry) => {
    if (entry.interactionId) state.events.push({ name: entry.name, duration: entry.duration, id: entry.interactionId });
  }, { durationThreshold: 16 });
  const onInput = (event) => {
    const at = event.timeStamp;
    requestAnimationFrame(() => {
      // The frame callback runs before paint; the next task after it runs after the frame is presented.
      const channel = new MessageChannel();
      channel.port1.onmessage = () => state.inputs.push({ type: event.type, ms: performance.now() - at });
      channel.port2.postMessage(0);
    });
  };
  for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, onInput, { capture: true, passive: true });
  const timer = setInterval(() => state.heap.push(heap()), 250);
  window.__perfHarness = {
    stop() {
      if (!state.running) return state;
      state.running = false;
      clearInterval(timer);
      for (const observer of observers) {
        try { observer.takeRecords(); } catch {}
        observer.disconnect();
      }
      for (const type of ["pointerdown", "keydown"]) window.removeEventListener(type, onInput, { capture: true });
      state.heap.push(heap());
      state.end = performance.now();
      return state;
    },
  };
  return true;
})()`;

const COLLECT = `(() => {
  const state = window.__perfHarness ? window.__perfHarness.stop() : null;
  if (!state) return null;
  // Event Timing reports one entry per event of an interaction; keep the longest one per interaction.
  const byInteraction = new Map();
  for (const event of state.events) byInteraction.set(event.id, Math.max(byInteraction.get(event.id) || 0, event.duration));
  return {
    start: state.start, end: state.end, frames: state.frames, longTasks: state.longTasks, loafs: state.loafs,
    interactions: [...byInteraction.values()], inputs: state.inputs.map((input) => input.ms), heap: state.heap,
  };
})()`;

interface Raw {
  start: number;
  end: number;
  frames: number[];
  longTasks: number[];
  loafs: { blocking: number; scripts: { source: string; ms: number }[] }[];
  interactions: number[];
  inputs: number[];
  heap: number[];
}

function quantile(values: number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;
}

const round = (value: number, digits = 1) => Math.round(value * 10 ** digits) / 10 ** digits;
const MB = 1024 * 1024;

export async function startPageMetrics(page: Page): Promise<void> {
  await page.evaluate(INSTALL);
}

export async function stopPageMetrics(page: Page): Promise<PageMetrics> {
  const raw = await page.evaluate<Raw | null>(COLLECT);
  if (!raw) throw new Error("The page metrics were not installed.");
  const gaps: number[] = [];
  for (let index = 1; index < raw.frames.length; index += 1)
    gaps.push((raw.frames[index] ?? 0) - (raw.frames[index - 1] ?? 0));
  const interval = Math.max(4, Math.min(16.7, quantile(gaps, 0.1) || 16.7));
  let dropped = 0;
  for (const gap of gaps) dropped += Math.max(0, Math.round(gap / interval) - 1);
  const durationMs = raw.end - raw.start;
  const expected = durationMs / interval;
  const scripts = new Map<string, number>();
  for (const loaf of raw.loafs)
    for (const script of loaf.scripts) scripts.set(script.source, (scripts.get(script.source) ?? 0) + script.ms);
  return {
    durationMs: Math.round(durationMs),
    frames: raw.frames.length,
    fps: round((raw.frames.length / durationMs) * 1000),
    frameIntervalMs: round(interval, 2),
    droppedFrames: dropped,
    droppedPct: round(expected > 0 ? (dropped / expected) * 100 : 0),
    framesOver50ms: gaps.filter((gap) => gap > 50).length,
    worstFrameMs: round(Math.max(0, ...gaps)),
    longTasks: raw.longTasks.length,
    longTaskTotalMs: Math.round(raw.longTasks.reduce((sum, value) => sum + value, 0)),
    longTaskMaxMs: Math.round(Math.max(0, ...raw.longTasks)),
    loafCount: raw.loafs.length,
    loafBlockingMs: Math.round(raw.loafs.reduce((sum, loaf) => sum + loaf.blocking, 0)),
    loafScripts: [...scripts]
      .sort((left, right) => right[1] - left[1])
      .slice(0, 15)
      .map(([source, ms]) => ({ source, ms: Math.round(ms) })),
    interactions: raw.interactions.length,
    interactionP50Ms: Math.round(quantile(raw.interactions, 0.5)),
    interactionP95Ms: Math.round(quantile(raw.interactions, 0.95)),
    interactionMaxMs: Math.round(Math.max(0, ...raw.interactions)),
    inputs: raw.inputs.length,
    inputToFrameP50Ms: Math.round(quantile(raw.inputs, 0.5)),
    inputToFrameP95Ms: Math.round(quantile(raw.inputs, 0.95)),
    inputToFrameMaxMs: Math.round(Math.max(0, ...raw.inputs)),
    heapStartMb: round((raw.heap[0] ?? 0) / MB),
    heapPeakMb: round(Math.max(0, ...raw.heap) / MB),
    heapEndMb: round((raw.heap[raw.heap.length - 1] ?? 0) / MB),
  };
}

/**
 * Time from now until the chat of `agentId` paints its first message row, and until it settles (its
 * diagrams in view are drawn and the conversation stops changing for 400 ms). The harness's message ids
 * start with the agent id, so the row proves which chat is shown.
 */
export function chatPaintWatcher(agentId: string, timeoutMs = 20_000): string {
  return `new Promise((resolve) => {
    // The clock starts at the input that opens the chat (its event time), or now when none comes.
    let start = performance.now();
    const onInput = (event) => { start = event.timeStamp; window.removeEventListener("pointerdown", onInput, true); window.removeEventListener("keydown", onInput, true); };
    window.addEventListener("pointerdown", onInput, true);
    window.addEventListener("keydown", onInput, true);
    const prefix = ${JSON.stringify(`${agentId}-`)};
    let shownAt = null;
    let lastChange = performance.now();
    const mutations = new MutationObserver(() => { lastChange = performance.now(); });
    mutations.observe(document.body, { childList: true, subtree: true, characterData: true });
    const shown = () => [...document.querySelectorAll('main[aria-label="Conversation"] [data-chat-search-message]')]
      .some((row) => (row.getAttribute("data-chat-search-message") || "").startsWith(prefix));
    const pendingDiagrams = () => {
      const view = document.querySelector('main[aria-label="Conversation"] .conversation-scroll');
      if (!view) return 0;
      const box = view.getBoundingClientRect();
      let pending = 0;
      for (const card of view.querySelectorAll(".message-preview")) {
        const rect = card.getBoundingClientRect();
        if (rect.bottom < box.top || rect.top > box.bottom) continue;
        const image = card.querySelector("img.message-preview-diagram");
        if (!image || !image.complete) pending += 1;
      }
      return pending;
    };
    const tick = () => {
      const now = performance.now();
      if (shownAt === null && shown()) {
        // This frame callback runs before the paint that shows the row; take the time after it.
        const channel = new MessageChannel();
        channel.port1.onmessage = () => { if (shownAt === null) shownAt = performance.now() - start; };
        channel.port2.postMessage(0);
      }
      const settled = shownAt !== null && pendingDiagrams() === 0 && now - lastChange > 400;
      if (settled || now - start > ${timeoutMs}) {
        mutations.disconnect();
        window.removeEventListener("pointerdown", onInput, true);
        window.removeEventListener("keydown", onInput, true);
        resolve({ startEpochMs: performance.timeOrigin + start, shownMs: shownAt === null ? null : Math.round(shownAt), settledMs: settled ? Math.round(Math.max(lastChange, start + (shownAt ?? 0)) - start) : null, diagramsPending: pendingDiagrams() });
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  })`;
}

export interface ChatPaint {
  startEpochMs: number;
  shownMs: number | null;
  settledMs: number | null;
  diagramsPending: number;
}

export interface ActionTiming {
  /** Input event to the first frame presented after it. */
  inputToFrameMs: number | null;
  /** Input event until the page stops changing for 150 ms (the UI finished reacting). */
  doneMs: number | null;
}

/** Arms a one-shot watcher for the next input; `readAction` returns its timing. */
export const ARM_ACTION = `(() => {
  const result = { inputAt: null, frameAt: null, lastChange: null, done: false };
  window.__perfAction = result;
  const observer = new MutationObserver(() => { result.lastChange = performance.now(); });
  observer.observe(document.body, { childList: true, subtree: true, attributes: true, characterData: true });
  const onInput = (event) => {
    if (result.inputAt !== null) return;
    result.inputAt = event.timeStamp;
    requestAnimationFrame(() => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => { result.frameAt = performance.now(); };
      channel.port2.postMessage(0);
    });
  };
  for (const type of ["pointerdown", "keydown"]) window.addEventListener(type, onInput, { capture: true, once: true });
  result.stop = () => { observer.disconnect(); };
  return true;
})()`;

export const READ_ACTION = `new Promise((resolve) => {
  const result = window.__perfAction;
  if (!result) return resolve({ inputToFrameMs: null, doneMs: null });
  const started = performance.now();
  const check = () => {
    const now = performance.now();
    const quiet = result.lastChange === null ? now - (result.inputAt ?? started) : now - result.lastChange;
    if ((result.frameAt !== null && quiet >= 150) || now - started > 10000) {
      result.stop();
      resolve({
        inputToFrameMs: result.inputAt !== null && result.frameAt !== null ? Math.round(result.frameAt - result.inputAt) : null,
        doneMs: result.inputAt !== null ? Math.round((result.lastChange ?? result.frameAt ?? now) - result.inputAt) : null,
      });
      return;
    }
    setTimeout(check, 16);
  };
  check();
})`;
