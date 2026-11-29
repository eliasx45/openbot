// Fork perf harness: the scenarios. Each runs on a fresh copy of the seed in a freshly started app.
// `prepare` runs before measuring (not traced); `act` is the measured part.
import { readFileSync, writeFileSync } from "node:fs";
import type { Page } from "playwright-core";
import { z } from "zod";
import type { InspectorClient } from "../../dev-automation/inspector-client";
import type { DataPlan } from "./data-shape";
import type { PerfFakeCodex } from "./fake-codex";
import type { PerfApp } from "./launch";
import { type ActionTiming, ARM_ACTION, type ChatPaint, chatPaintWatcher, READ_ACTION } from "./page-metrics";

export type Values = Record<string, number | string | null>;

declare global {
  interface Window {
    /** Set by the launcher's start watcher (launch.ts). */
    __perfStart?: { timeOrigin: number; workspaceAt: number | null; firstChatAt: number | null };
  }
}

const FakeLogLine = z.object({
  streamStarted: z.string().optional(),
  turnEnded: z.string().optional(),
  deltas: z.number().optional(),
  status: z.string().optional(),
});
const Bounds = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() });

export interface ScenarioContext {
  app: PerfApp;
  page: Page;
  inspector: InspectorClient | null;
  plan: DataPlan;
  codex: PerfFakeCodex;
  /** Records a value in the scenario's results. */
  record: (values: Values) => void;
  /** Ends the current measured phase and starts the next one (separate frame and long-task numbers). */
  phase: (name: string) => Promise<void>;
  log: (line: string) => void;
}

export interface Scenario {
  id: string;
  title: string;
  /** The app starts inside the measured part (cold start). */
  cold?: boolean;
  prepare?: (context: ScenarioContext) => Promise<void>;
  act: (context: ScenarioContext) => Promise<void>;
}

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const CONVERSATION = 'main[aria-label="Conversation"] .conversation-scroll';
const COMPOSER = '.composer-input-label [contenteditable="true"]';

function quantile(values: number[], q: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? null;
}

function sidebarRow(page: Page, agentId: string) {
  return page.locator(`[data-chat-id="${agentId}"] button`).first();
}

/** Clicks the chat's sidebar row and waits until its first message row paints (and, if asked, settles). */
async function openChat(page: Page, agentId: string, settle: boolean, timeoutMs = 20_000): Promise<ChatPaint> {
  const watcher = page.evaluate<ChatPaint>(chatPaintWatcher(agentId, settle ? timeoutMs : 4_000));
  await wait(30);
  await sidebarRow(page, agentId).click();
  return watcher;
}

async function openChatQuietly(context: ScenarioContext, agentId: string): Promise<void> {
  const paint = await openChat(context.page, agentId, true);
  if (paint.shownMs === null) throw new Error(`The chat of ${agentId} did not show.`);
}

async function timedAction(page: Page, action: () => Promise<void>): Promise<ActionTiming> {
  await page.evaluate(ARM_ACTION);
  await action();
  return page.evaluate<ActionTiming>(READ_ACTION);
}

/** Runs labelled actions and records each one's input-to-frame and done times (median of the rounds). */
async function recordActions(
  context: ScenarioContext,
  prefix: string,
  timings: Map<string, ActionTiming[]>,
): Promise<void> {
  const all: number[] = [];
  for (const [label, list] of timings) {
    const frames = list.map((timing) => timing.inputToFrameMs).filter((value): value is number => value !== null);
    const done = list.map((timing) => timing.doneMs).filter((value): value is number => value !== null);
    all.push(...frames);
    context.record({
      [`${prefix}.${label}.inputToFrameMs`]: quantile(frames, 0.5),
      [`${prefix}.${label}.doneMs`]: quantile(done, 0.5),
    });
  }
  context.record({
    [`${prefix}.inputToFrameP95Ms`]: quantile(all, 0.95),
    [`${prefix}.inputToFrameMaxMs`]: all.length ? Math.max(...all) : null,
  });
}

function push(map: Map<string, ActionTiming[]>, label: string, timing: ActionTiming): void {
  map.set(label, [...(map.get(label) ?? []), timing]);
}

// ----------------------------------------------------------------------------------------- scenarios

const coldStart: Scenario = {
  id: "cold-start",
  title: "Cold app start to first chat shown",
  cold: true,
  act: async ({ app, page, record }) => {
    await page.waitForFunction(
      () => {
        const state = window.__perfStart;
        return state !== undefined && state.firstChatAt !== null;
      },
      undefined,
      { timeout: 90_000, polling: 100 },
    );
    const paint = await page.evaluate<ChatPaint>(chatPaintWatcher("perf-agent", 30_000));
    const timing = await page.evaluate(() => {
      const fcp = performance.getEntriesByName("first-contentful-paint")[0];
      const state = window.__perfStart ?? { timeOrigin: performance.timeOrigin, workspaceAt: null, firstChatAt: null };
      return { ...state, fcp: fcp ? fcp.startTime : null };
    });
    const since = (at: number | null) => (at === null ? null : Math.round(timing.timeOrigin + at - app.spawnedAt));
    record({
      "start.windowNavigationMs": Math.round(timing.timeOrigin - app.spawnedAt),
      "start.firstContentfulPaintMs": since(timing.fcp),
      "start.workspaceShownMs": since(timing.workspaceAt),
      "start.firstChatShownMs": since(timing.firstChatAt),
      "start.firstChatSettledMs":
        paint.settledMs === null ? null : Math.round(paint.startEpochMs + paint.settledMs - app.spawnedAt),
    });
    await wait(2_000);
  },
};

const heavyScroll: Scenario = {
  id: "heavy-chat-scroll",
  title: "Open the heaviest chart chat, then scroll top and bottom fast",
  prepare: async (context) => {
    // Start from another chat, so the measured part opens the heavy one.
    const other =
      context.plan.agents.find((agent) => !agent.heavy && agent.section !== null) ??
      context.plan.agents.find((agent) => agent.id !== context.plan.heaviestChartAgentId);
    if (other) await openChatQuietly(context, other.id);
  },
  act: async (context) => {
    const { page, plan, record } = context;
    const paint = await openChat(page, plan.heaviestChartAgentId, true);
    record({
      "open.shownMs": paint.shownMs,
      "open.settledMs": paint.settledMs,
      "open.diagramsPending": paint.diagramsPending,
    });
    await context.phase("scroll");
    const box = await page.locator(CONVERSATION).first().boundingBox();
    if (!box) throw new Error("No conversation to scroll.");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    let wheels = 0;
    let pixels = 0;
    const readScroll = () =>
      page.evaluate((selector) => {
        const scroller = document.querySelector(selector);
        if (!scroller) return null;
        // Message ids are "<agent>-<turn>-<kind>": the smallest turn in the DOM is how far back the view is.
        const turns = [...scroller.querySelectorAll("[data-chat-search-message]")]
          .map((row) => /^perf-agent-\d+-(\d+)-/u.exec(row.getAttribute("data-chat-search-message") ?? "")?.[1])
          .filter((turn): turn is string => turn !== undefined)
          .map(Number);
        return {
          top: scroller.scrollTop,
          max: scroller.scrollHeight - scroller.clientHeight,
          oldestTurn: turns.length ? Math.min(...turns) : null,
        };
      }, CONVERSATION);
    const newestTurn = (await readScroll())?.oldestTurn ?? null;
    let oldestTurn = newestTurn;
    // A fast trackpad fling: about 6,000 px/s. Each wheel event carries the distance since the last one,
    // so a slow UI gets fewer, bigger events, as with a real trackpad.
    const fling = async (direction: -1 | 1, ms: number, stopAtBottom: boolean) => {
      const until = Date.now() + ms;
      let last = Date.now();
      while (Date.now() < until) {
        await wait(16);
        const now = Date.now();
        const delta = Math.min(1_500, Math.round(((now - last) / 1000) * 6_000));
        last = now;
        await page.mouse.wheel(0, direction * delta);
        wheels += 1;
        pixels += delta;
        if (stopAtBottom && wheels % 10 === 0) {
          const scroll = await readScroll();
          if (scroll && scroll.max - scroll.top < 4) break;
        }
      }
    };
    for (let cycle = 0; cycle < 2; cycle += 1) {
      await fling(-1, 8_000, false);
      const reached = (await readScroll())?.oldestTurn ?? null;
      if (reached !== null) oldestTurn = oldestTurn === null ? reached : Math.min(oldestTurn, reached);
      await fling(1, 10_000, true);
    }
    record({
      "scroll.wheelEvents": wheels,
      "scroll.pixels": pixels,
      "scroll.turnsBack": newestTurn !== null && oldestTurn !== null ? newestTurn - oldestTurn : null,
    });
  },
};

const switchChats: Scenario = {
  id: "switch-10-chats",
  title: "Switch rapidly between 10 heavy chats",
  prepare: (context) => openChatQuietly(context, context.plan.heavyAgentIds[0] ?? ""),
  act: async (context) => {
    const { page, plan, record } = context;
    const order = [...plan.heavyAgentIds.slice(1), plan.heavyAgentIds[0] ?? ""];
    const rapid: number[] = [];
    for (const agentId of order) {
      const paint = await openChat(page, agentId, false);
      if (paint.shownMs !== null) rapid.push(paint.shownMs);
      await wait(300);
    }
    record({
      "rapid.switches": order.length,
      "rapid.shownP50Ms": quantile(rapid, 0.5),
      "rapid.shownP95Ms": quantile(rapid, 0.95),
      "rapid.shownMaxMs": rapid.length ? Math.max(...rapid) : null,
      "rapid.notShown": order.length - rapid.length,
    });
    await context.phase("settled-switches");
    const shown: number[] = [];
    const settled: number[] = [];
    for (const agentId of order) {
      const paint = await openChat(page, agentId, true, 10_000);
      if (paint.shownMs !== null) shown.push(paint.shownMs);
      if (paint.settledMs !== null) settled.push(paint.settledMs);
    }
    record({
      "settled.shownP50Ms": quantile(shown, 0.5),
      "settled.shownMaxMs": shown.length ? Math.max(...shown) : null,
      "settled.settledP50Ms": quantile(settled, 0.5),
      "settled.settledMaxMs": settled.length ? Math.max(...settled) : null,
      "settled.notSettled": order.length - settled.length,
    });
  },
};

const TYPED =
  "Please draw the release flow again as a chart, with the retry path and the rollback step, and add a table of owners. ";

const typing: Scenario = {
  id: "type-in-composer",
  title: "Type in the composer while a big chart chat is open",
  prepare: (context) => openChatQuietly(context, context.plan.heaviestChartAgentId),
  act: async ({ page, record }) => {
    const editor = page.locator(COMPOSER).first();
    await editor.click();
    await editor.pressSequentially(TYPED, { delay: 70 });
    await editor.pressSequentially(TYPED.slice(0, 60), { delay: 40 });
    record({ "typing.characters": TYPED.length + 60 });
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.press("Backspace");
    await wait(500);
  },
};

function fakeLog(path: string): { ended: boolean; started: boolean; deltas: number } {
  let ended = false;
  let started = false;
  let deltas = 0;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue;
    const entry = FakeLogLine.parse(JSON.parse(line));
    if (entry.streamStarted) started = true;
    if (entry.turnEnded && entry.status === "completed") {
      ended = true;
      deltas = entry.deltas ?? 0;
    }
  }
  return { ended, started, deltas };
}

const liveStream: Scenario = {
  id: "live-stream-chart-chat",
  title: "A live stream (fake provider, ~320 chars/s) into a chart-heavy chat",
  prepare: async (context) => {
    await openChatQuietly(context, context.plan.streamAgentId);
    // The fake Codex must be ready before the composer sends.
    const deadline = Date.now() + 60_000;
    for (;;) {
      const ready = await context.page
        .evaluate(async (agentId) => {
          const models = await window.openbot.agent.listModels();
          return models.some((model: { provider: string }) => model.provider === "codex") && agentId.length > 0;
        }, context.plan.streamAgentId)
        .catch(() => false);
      if (ready) break;
      if (Date.now() > deadline) throw new Error("The fake Codex provider did not become ready.");
      await wait(500);
    }
    await wait(1_000);
  },
  act: async (context) => {
    const { page, codex, record } = context;
    const editor = page.locator(COMPOSER).first();
    await editor.click();
    await editor.pressSequentially("Draw the release flow as charts please", { delay: 30 });
    const sentAt = Date.now();
    await page.keyboard.press("Enter");
    let firstDeltaMs: number | null = null;
    const deadline = Date.now() + 180_000;
    for (;;) {
      const state = fakeLog(codex.logPath);
      if (state.started && firstDeltaMs === null) firstDeltaMs = Date.now() - sentAt;
      if (state.ended) {
        record({ "stream.deltas": state.deltas });
        break;
      }
      if (Date.now() > deadline) throw new Error("The fake stream did not end in 3 minutes.");
      await wait(250);
    }
    record({
      "stream.sendToFirstDeltaMs": firstDeltaMs,
      "stream.totalMs": Date.now() - sentAt,
      "stream.characters": codex.answerLength,
    });
    await context.phase("after-stream");
    // The last diagrams render once their fences close; give them time to draw.
    await wait(5_000);
    const diagrams = await page.evaluate(
      (selector) => document.querySelectorAll(`${selector} img.message-preview-diagram`).length,
      CONVERSATION,
    );
    record({ "stream.diagramsInDom": diagrams });
  },
};

async function exists(page: Page, selector: string): Promise<boolean> {
  return (await page.locator(selector).count()) > 0;
}

const uiOpenClose: Scenario = {
  id: "open-close-ui",
  title: "Open and close sidebar, side panel, settings, popovers and menus",
  prepare: (context) => openChatQuietly(context, context.plan.heaviestChartAgentId),
  act: async (context) => {
    const { page } = context;
    const timings = new Map<string, ActionTiming[]>();
    const pressEscape = () => page.keyboard.press("Escape");
    const step = async (label: string, open: () => Promise<void>, close: () => Promise<void>) => {
      try {
        push(timings, `${label}.open`, await timedAction(page, open));
        await wait(400);
        push(timings, `${label}.close`, await timedAction(page, close));
        await wait(400);
      } catch (error) {
        context.log(`${label}: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`);
        await pressEscape().catch(() => undefined);
      }
    };
    const click = (selector: string) => () => page.locator(selector).first().click({ timeout: 5_000 });
    for (let round = 0; round < 2; round += 1) {
      await step(
        "sidebar",
        () => page.keyboard.press("ControlOrMeta+B"),
        () => page.keyboard.press("ControlOrMeta+B"),
      );
      await step("sidePanel", click('button[aria-label="Open side panel"]'), async () => {
        if (await exists(page, 'button[aria-label="Close side panel"]'))
          await click('button[aria-label="Close side panel"]')();
        else await click('button[aria-label="Open side panel"]')();
      });
      await step("settings", click('button[aria-label="Settings"]'), async () => {
        await pressEscape();
        if (
          await exists(
            page,
            'button[aria-label="Settings"][aria-pressed="true"], button[aria-label="Settings"][aria-current]',
          )
        )
          await click('button[aria-label="Agents"]')();
      });
      await step("filterPopover", click('button[aria-label="Filter chats"]'), pressEscape);
      await step("modelPicker", click("button.provider-model-trigger"), pressEscape);
      await step("newMenu", click('button[aria-label="New agent, channel or folder"]'), pressEscape);
      await step("searchDialog", click('button[aria-label="Search OpenBot"]'), pressEscape);
      await step("pinnedPopover", click('button[aria-label="Pinned messages"]'), pressEscape);
      await step(
        "chatContextMenu",
        () => sidebarRow(page, context.plan.heavyAgentIds[1] ?? "").click({ button: "right", timeout: 5_000 }),
        pressEscape,
      );
      await step(
        "messageMenu",
        async () => {
          const message = page.locator(`${CONVERSATION} [data-chat-search-message]`).last();
          await message.hover();
          await message.locator('button[aria-label="More actions"]').first().click({ timeout: 5_000 });
        },
        pressEscape,
      );
    }
    await recordActions(context, "ui", timings);
  },
};

const mermaidPreview: Scenario = {
  id: "mermaid-expand-toggle",
  title: "Expand a mermaid preview, toggle Preview/Code",
  prepare: async (context) => {
    await openChatQuietly(context, context.plan.heaviestChartAgentId);
    // Bring the newest diagram into view.
    await context.page.locator(`${CONVERSATION} .message-preview`).last().scrollIntoViewIfNeeded();
    await wait(1_500);
  },
  act: async (context) => {
    const { page } = context;
    const timings = new Map<string, ActionTiming[]>();
    const cards = page.locator(`${CONVERSATION} .message-preview`);
    const count = Math.min(3, await cards.count());
    for (let round = 0; round < 2; round += 1) {
      for (let index = 0; index < count; index += 1) {
        const card = cards.nth((await cards.count()) - 1 - index);
        await card.scrollIntoViewIfNeeded();
        await card.hover();
        try {
          push(
            timings,
            "expand",
            await timedAction(page, () => card.locator(".message-preview-expand").click({ timeout: 5_000 })),
          );
          await page
            .locator(".message-preview-dialog .message-preview-dialog-body > *")
            .first()
            .waitFor({ timeout: 10_000 });
          await wait(400);
          push(timings, "closeExpanded", await timedAction(page, () => page.keyboard.press("Escape")));
          await page
            .locator(".message-preview-dialog")
            .waitFor({ state: "detached", timeout: 10_000 })
            .catch(() => undefined);
          await wait(300);
          for (let toggle = 0; toggle < 2; toggle += 1) {
            push(
              timings,
              "showCode",
              await timedAction(page, () => card.getByRole("tab", { name: "Code" }).click({ timeout: 5_000 })),
            );
            await wait(300);
            push(
              timings,
              "showPreview",
              await timedAction(page, () => card.getByRole("tab", { name: "Preview" }).click({ timeout: 5_000 })),
            );
            await wait(300);
          }
        } catch (error) {
          context.log(
            `mermaid card ${index}: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`,
          );
          await page.keyboard.press("Escape").catch(() => undefined);
        }
      }
    }
    await recordActions(context, "mermaid", timings);
  },
};

const MAIN_WINDOW = `require("electron").BrowserWindow.getAllWindows().find((window) => {
  const url = window.webContents.getURL();
  return url.startsWith("openbot-app://app/index.html") && !url.includes("surface=");
})`;

const resize: Scenario = {
  id: "window-resize",
  title: "Resize the window (drag-like, 2 cycles)",
  prepare: (context) => openChatQuietly(context, context.plan.heaviestChartAgentId),
  act: async ({ inspector, record }) => {
    if (!inspector) throw new Error("The resize scenario needs the main-process inspector.");
    const bounds = Bounds.nullable().parse(
      await inspector.evaluate(
        `(() => { const window = ${MAIN_WINDOW}; return window ? window.getBounds() : null; })()`,
      ),
    );
    if (!bounds) throw new Error("No app window.");
    let steps = 0;
    const setWidth = (width: number, height: number) =>
      inspector.evaluate(
        `(() => { const window = ${MAIN_WINDOW}; window.setBounds({ x: ${bounds.x}, y: ${bounds.y}, width: ${Math.round(width)}, height: ${Math.round(height)} }); return true; })()`,
      );
    for (let cycle = 0; cycle < 2; cycle += 1) {
      for (const [from, to] of [
        [bounds.width, 980],
        [980, bounds.width],
      ] as const) {
        for (let index = 0; index <= 40; index += 1) {
          const t = index / 40;
          await setWidth(from + (to - from) * t, bounds.height - Math.sin(t * Math.PI) * 120);
          steps += 1;
          await wait(16);
        }
      }
    }
    await setWidth(bounds.width, bounds.height);
    record({ "resize.steps": steps });
    await wait(1_000);
  },
};

/** Counts what the main process sends each window, per IPC channel (perf F5: chat events). */
const IPC_COUNTER = `(() => {
  const { BrowserWindow } = require("electron");
  const { serialize } = require("node:v8");
  const stats = (globalThis.__perfIpc ??= {});
  for (const window of BrowserWindow.getAllWindows()) {
    const contents = window.webContents;
    if (contents.__perfIpcCounted) continue;
    contents.__perfIpcCounted = true;
    const send = contents.send.bind(contents);
    contents.send = (channel, ...args) => {
      const entry = (stats[channel] ??= { messages: 0, bytes: 0 });
      entry.messages += 1;
      entry.bytes += serialize(args).byteLength;
      return send(channel, ...args);
    };
  }
  return true;
})()`;

const IpcStats = z.record(z.string(), z.object({ messages: z.number(), bytes: z.number() }));

const WORK_AGENTS = 8;

const agentsWork: Scenario = {
  id: "agents-work",
  title: `${WORK_AGENTS} agents work at once (reasoning, 5 commands, a chart answer each), one of them open`,
  prepare: async (context) => {
    await openChatQuietly(context, context.plan.streamAgentId);
    const deadline = Date.now() + 60_000;
    for (;;) {
      const ready = await context.page
        .evaluate(async () => {
          const models = await window.openbot.agent.listModels();
          return models.some((model: { provider: string }) => model.provider === "codex");
        })
        .catch(() => false);
      if (ready) break;
      if (Date.now() > deadline) throw new Error("The fake Codex provider did not become ready.");
      await wait(500);
    }
    if (context.inspector) await context.inspector.evaluate(IPC_COUNTER);
    await wait(1_000);
  },
  act: async (context) => {
    const { page, plan, codex, record, inspector } = context;
    const agents = [plan.streamAgentId, ...plan.heavyAgentIds.filter((id) => id !== plan.streamAgentId)].slice(
      0,
      WORK_AGENTS,
    );
    if (inspector)
      await inspector.evaluate(
        "(() => { for (const key of Object.keys(globalThis.__perfIpc ?? {})) delete globalThis.__perfIpc[key]; return true; })()",
      );
    const sentAt = Date.now();
    await page.evaluate(
      (ids) =>
        Promise.all(
          ids.map((agentId) =>
            window.openbot.agent.sendMessage(
              { agentId, text: "Run the release checks and draw the flow as charts please", attachmentDraftIds: [] },
              "local",
            ),
          ),
        ),
      agents,
    );
    const deadline = Date.now() + 300_000;
    let ended = 0;
    for (;;) {
      ended = readFileSync(codex.logPath, "utf8")
        .split("\n")
        .filter((line) => line.includes('"turnEnded"') && line.includes('"completed"')).length;
      if (ended >= agents.length) break;
      if (Date.now() > deadline) throw new Error(`Only ${ended} of ${agents.length} turns ended in 5 minutes.`);
      await wait(250);
    }
    record({ "work.agents": agents.length, "work.turnsEnded": ended, "work.totalMs": Date.now() - sentAt });
    if (inspector) {
      const stats = IpcStats.parse(await inspector.evaluate("JSON.parse(JSON.stringify(globalThis.__perfIpc ?? {}))"));
      const events = stats["agent:event"];
      record({
        "ipc.agentEventMessages": events?.messages ?? null,
        "ipc.agentEventMB": events ? Math.round((events.bytes / 1024 / 1024) * 100) / 100 : null,
        "ipc.allMB":
          Math.round((Object.values(stats).reduce((sum, entry) => sum + entry.bytes, 0) / 1024 / 1024) * 100) / 100,
      });
    }
    await context.phase("after-work");
    await wait(3_000);
  },
};

const SOAK_ROUNDS = 6;
const SOAK_AGENTS = 4;

interface SoakMemory {
  heapMb: number;
  /** Live DOM nodes after GC (Chrome's count: in the document or held by script). */
  nodes: number;
  /** Nodes in the document, of any type (elements, text, comments). */
  attached: number;
  /** Chat lists in the document. */
  chatLists: number;
  listeners: number;
  documents: number;
}

async function settledMemory(page: Page): Promise<SoakMemory> {
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("Performance.enable");
    for (let index = 0; index < 3; index += 1) {
      await session.send("HeapProfiler.collectGarbage");
      await wait(300);
    }
    const { metrics } = await session.send("Performance.getMetrics");
    const metric = (name: string) => metrics.find((entry) => entry.name === name)?.value ?? 0;
    const dom = await page.evaluate(() => {
      let attached = 0;
      const walker = document.createTreeWalker(document, NodeFilter.SHOW_ALL);
      while (walker.nextNode()) attached += 1;
      return { attached: attached + 1, chatLists: document.querySelectorAll(".virtual-chat-list").length };
    });
    return {
      ...dom,
      heapMb: Math.round((metric("JSHeapUsedSize") / 1024 / 1024) * 10) / 10,
      nodes: metric("Nodes"),
      listeners: metric("JSEventListeners"),
      documents: metric("Documents"),
    };
  } finally {
    await session.detach().catch(() => undefined);
  }
}

/**
 * Opens a chat by its agent's name: a row whose chat waits for the reader (a new reply) has no
 * `data-chat-id`, and a hidden copy of a row can come first.
 */
async function openSoakChat(context: ScenarioContext, agentId: string): Promise<void> {
  const { page, plan } = context;
  const name = plan.agents.find((agent) => agent.id === agentId)?.name ?? agentId;
  const rows = page
    .locator(".sidebar-agent-item")
    .filter({ has: page.getByText(name, { exact: true }) })
    .locator("button")
    .filter({ visible: true });
  await rows.first().click();
}

/** A heap snapshot of the page, for a retainer hunt (OPENBOT_PERF_SOAK_SNAPSHOT=<file>). */
async function writeHeapSnapshot(page: Page, path: string): Promise<void> {
  const session = await page.context().newCDPSession(page);
  const chunks: string[] = [];
  session.on("HeapProfiler.addHeapSnapshotChunk", ({ chunk }) => chunks.push(chunk));
  try {
    await session.send("HeapProfiler.collectGarbage");
    await session.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false });
    writeFileSync(path, chunks.join(""));
  } finally {
    await session.detach().catch(() => undefined);
  }
}

async function sendAndWait(context: ScenarioContext, agents: string[], ended: number): Promise<number> {
  await context.page.evaluate(
    (ids) =>
      Promise.all(
        ids.map((agentId) =>
          window.openbot.agent.sendMessage(
            { agentId, text: "Run the release checks and draw the flow as charts please", attachmentDraftIds: [] },
            "local",
          ),
        ),
      ),
    agents,
  );
  const deadline = Date.now() + 300_000;
  for (;;) {
    const count = readFileSync(context.codex.logPath, "utf8")
      .split("\n")
      .filter((line) => line.includes('"turnEnded"') && line.includes('"completed"')).length;
    if (count >= ended + agents.length) return count;
    if (Date.now() > deadline) throw new Error(`Only ${count - ended} of ${agents.length} turns ended in 5 minutes.`);
    await wait(250);
  }
}

/**
 * Perf F5: the crash-hardening soak (x7) without its Auth API, on 4 of the heavy chats (their rows are the
 * ones the harness can click). Each round 4 agents work, then 8 chat switches, then the heap after GC. At the end a quiet chat opens: what the rounds added and is still
 * held without the open chat on screen is retained, the rest was the open chat's rows.
 */
const agentsSoak: Scenario = {
  id: "agents-soak",
  title: `${SOAK_ROUNDS} rounds: ${SOAK_AGENTS} agents work, 8 chat switches, heap after GC; then a quiet chat`,
  prepare: async (context) => {
    await openChatQuietly(context, context.plan.streamAgentId);
    const deadline = Date.now() + 60_000;
    for (;;) {
      const ready = await context.page
        .evaluate(async () => {
          const models = await window.openbot.agent.listModels();
          return models.some((model: { provider: string }) => model.provider === "codex");
        })
        .catch(() => false);
      if (ready) break;
      if (Date.now() > deadline) throw new Error("The fake Codex provider did not become ready.");
      await wait(500);
    }
  },
  act: async (context) => {
    const { page, plan, record, log } = context;
    // The chats the switch scenario opens: their sidebar rows are reliably clickable.
    const pool = plan.heavyAgentIds.filter((id) => id !== plan.streamAgentId);
    const agents = pool.slice(0, SOAK_AGENTS);
    const rest = pool[SOAK_AGENTS];
    if (agents.length < SOAK_AGENTS || !rest) throw new Error("Not enough heavy chats.");
    await openChatQuietly(context, agents[0] ?? "");
    const rounds: SoakMemory[] = [await settledMemory(page)];
    let ended = 0;
    for (let round = 0; round < SOAK_ROUNDS; round += 1) {
      ended = await sendAndWait(context, agents, ended);
      for (let index = 0; index < 8; index += 1) {
        await openSoakChat(context, agents[index % agents.length] ?? "");
        await wait(400);
      }
      await wait(1_000);
      rounds.push(await settledMemory(page));
      log(`soak round ${round + 1}: ${JSON.stringify(rounds.at(-1))}`);
    }
    await openSoakChat(context, rest);
    await wait(2_500);
    const away = await settledMemory(page);
    // Still held 15 s later, and after another switch? Then the left chat's view is retained, not slow to go.
    await wait(15_000);
    const awayLater = await settledMemory(page);
    await openSoakChat(context, agents[0] ?? "");
    await wait(1_500);
    await openSoakChat(context, rest);
    await wait(2_500);
    const awayAgain = await settledMemory(page);
    const snapshotPath = process.env.OPENBOT_PERF_SOAK_SNAPSHOT;
    if (snapshotPath) await writeHeapSnapshot(page, snapshotPath);
    const first = rounds[1] ?? rounds[0];
    const last = rounds.at(-1);
    if (!first || !last) throw new Error("The soak did not measure memory.");
    const per = (value: number) => Math.round((value / Math.max(1, rounds.length - 2)) * 100) / 100;
    record({
      "soak.rounds": SOAK_ROUNDS,
      "soak.heapMbStart": rounds[0]?.heapMb ?? null,
      "soak.heapMbRound1": first.heapMb,
      "soak.heapMbLast": last.heapMb,
      "soak.heapGrowthMbPerRound": per(last.heapMb - first.heapMb),
      "soak.nodeGrowthPerRound": per(last.nodes - first.nodes),
      "soak.listenerGrowthPerRound": per(last.listeners - first.listeners),
      "soak.away.heapMb": away.heapMb,
      "soak.away.nodes": away.nodes,
      "soak.away.listeners": away.listeners,
      "soak.away.nodesAboveRound1": away.nodes - first.nodes,
      "soak.awayLater.detachedNodes": awayLater.nodes - awayLater.attached,
      "soak.awayAgain.detachedNodes": awayAgain.nodes - awayAgain.attached,
      "soak.awayAgain.heapMb": awayAgain.heapMb,
      "soak.last.detachedNodes": last.nodes - last.attached,
      "soak.away.detachedNodes": away.nodes - away.attached,
      "soak.away.attachedAboveRound1": away.attached - first.attached,
      "soak.attachedGrowthPerRound": per(last.attached - first.attached),
      "soak.detachedGrowthPerRound": per(last.nodes - last.attached - (first.nodes - first.attached)),
      "soak.away.heapMbAboveRound1": Math.round((away.heapMb - first.heapMb) * 10) / 10,
      "soak.series": JSON.stringify(rounds),
    });
  },
};

export const SCENARIOS: Scenario[] = [
  coldStart,
  heavyScroll,
  switchChats,
  typing,
  liveStream,
  agentsWork,
  agentsSoak,
  uiOpenClose,
  mermaidPreview,
  resize,
];
