import { spawnSync } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import type { CDPSession } from "playwright-core";
import { type FakeCodexOptions, writeFakeCodex } from "./bench-fake-codex";
import {
  CHAT_SCROLL,
  json,
  MAIN_WINDOW_START,
  MAIN_WINDOW_STOP,
  MINUTE,
  mainWindowReading,
  openAgent,
  PREFERRED_MODELS,
  poll,
  type Scenario,
  type ScenarioContext,
  SECOND,
  SHORT_REPLY_PROMPT,
  SWITCH_LONG_TASKS_START,
  SWITCH_LONG_TASKS_STOP,
  scaleAgent,
  scaled,
  scrollThroughHistory,
  turnsEnded,
  useProvider,
  WINDOW_LAG_START,
  WINDOW_LAG_STOP,
} from "./bench-scenarios";
import type { MetricValues } from "./bench-stats";

const STRESS_DELTA_MS = 25;

const LAYOUT_SHIFT_START = `(() => {
  const state = { shifts: 0, score: 0 };
  const observer = new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (entry.hadRecentInput) continue;
      state.shifts += 1;
      state.score += entry.value;
    }
  });
  observer.observe({ type: "layout-shift" });
  window.__openbotStressShifts = { state, observer };
  return true;
})()`;

const LAYOUT_SHIFT_STOP = `(() => {
  const probe = window.__openbotStressShifts;
  if (!probe) return { shifts: 0, score: 0 };
  probe.observer.disconnect();
  delete window.__openbotStressShifts;
  return probe.state;
})()`;

const SHOWN_CHAT = `(() => {
  const main = document.querySelector('main[aria-label="Conversation"]');
  return {
    conversation: main !== null,
    articles: main ? main.querySelectorAll("article").length : 0,
    rowFallbacks: document.querySelectorAll(".chat-row-unavailable").length,
    blockFallbacks: document.querySelectorAll(".message-block-unavailable").length,
    diagrams: document.querySelectorAll("img.message-preview-diagram").length,
    diagramFailures: document.querySelectorAll(".message-preview-failure").length,
    bodyNodes: document.body ? document.body.getElementsByTagName("*").length : 0,
  };
})()`;

interface ShownChat {
  conversation: boolean;
  articles: number;
  rowFallbacks: number;
  blockFallbacks: number;
  diagrams: number;
  diagramFailures: number;
  bodyNodes: number;
}

interface Memory {
  mainHeapMb: number;
  rendererHeapMb: number;
  domNodes: number;
  listeners: number;
  documents: number;
}

async function rendererSession(context: ScenarioContext): Promise<CDPSession> {
  return context.page.context().newCDPSession(context.page);
}

async function settledMemory(context: ScenarioContext): Promise<Memory> {
  const session = await rendererSession(context);
  try {
    await session.send("HeapProfiler.enable");
    await session.send("HeapProfiler.collectGarbage");
    await context.inspector?.collectGarbage();
    const heap = await context.inspector?.readHeap();
    const usage = await session.send("Runtime.getHeapUsage");
    const counters = await session.send("Memory.getDOMCounters");
    return {
      mainHeapMb: Math.round((heap?.heapUsedMb ?? 0) * 10) / 10,
      rendererHeapMb: Math.round((usage.usedSize / 1048576) * 10) / 10,
      domNodes: counters.nodes,
      listeners: counters.jsEventListeners,
      documents: counters.documents,
    };
  } finally {
    await session.detach().catch(() => undefined);
  }
}

function memoryMetrics(prefix: string, memory: Memory): MetricValues {
  return {
    [`${prefix}.mainHeapMb`]: memory.mainHeapMb,
    [`${prefix}.rendererHeapMb`]: memory.rendererHeapMb,
    [`${prefix}.domNodes`]: memory.domNodes,
    [`${prefix}.listeners`]: memory.listeners,
    [`${prefix}.documents`]: memory.documents,
  };
}

interface Measured {
  values: MetricValues;
}

async function measured(context: ScenarioContext, prefix: string, run: () => Promise<void>): Promise<Measured> {
  const inspector = context.inspector;
  if (inspector) await inspector.evaluate(MAIN_WINDOW_START);
  await context.evaluate(WINDOW_LAG_START);
  await context.evaluate(SWITCH_LONG_TASKS_START);
  await context.evaluate(LAYOUT_SHIFT_START);
  const started = Date.now();
  await run();
  const ms = Date.now() - started;
  const lag = await context.evaluate<{ p99: number; max: number }>(WINDOW_LAG_STOP);
  const longTasks = await context.evaluate<{ count: number; ms: number }>(SWITCH_LONG_TASKS_STOP);
  const shifts = await context.evaluate<{ shifts: number; score: number }>(LAYOUT_SHIFT_STOP);
  const main = inspector ? mainWindowReading(await inspector.evaluate(MAIN_WINDOW_STOP)) : null;
  return {
    values: {
      [`${prefix}.ms`]: ms,
      [`${prefix}.window.lagP99Ms`]: Math.round(lag.p99),
      [`${prefix}.window.lagMaxMs`]: Math.round(lag.max),
      [`${prefix}.window.longTasks`]: longTasks.count,
      [`${prefix}.window.longTaskMs`]: Math.round(longTasks.ms),
      [`${prefix}.window.layoutShifts`]: shifts.shifts,
      [`${prefix}.window.layoutShiftScore`]: Math.round(shifts.score * 1000) / 1000,
      ...(main
        ? {
            [`${prefix}.main.cpuPercent`]: Math.round(main.cpuPercent),
            [`${prefix}.main.loopP99Ms`]: Math.round(main.loopP99Ms),
            [`${prefix}.main.loopMaxMs`]: Math.round(main.loopMaxMs),
          }
        : {}),
    },
  };
}

async function recorded(context: ScenarioContext, name: string, run: () => Promise<void>): Promise<void> {
  const root = process.env.OPENBOT_STRESS_RECORD_DIR?.trim();
  if (!root) return run();
  const frames = join(root, `${name}-frames`);
  await rm(frames, { recursive: true, force: true });
  await mkdir(frames, { recursive: true });
  const session = await rendererSession(context);
  const written: { file: string; at: number }[] = [];
  const pending: Promise<unknown>[] = [];
  session.on("Page.screencastFrame", (frame) => {
    const file = join(frames, `${String(written.length).padStart(6, "0")}.jpg`);
    written.push({ file, at: frame.metadata.timestamp ?? Date.now() / 1000 });
    pending.push(writeFile(file, Buffer.from(frame.data, "base64")));
    void session.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => undefined);
  });
  await session.send("Page.startScreencast", { format: "jpeg", quality: 70, maxWidth: 1440, maxHeight: 900 });
  try {
    await run();
  } finally {
    await session.send("Page.stopScreencast").catch(() => undefined);
    await Promise.all(pending);
    await session.detach().catch(() => undefined);
    const lines: string[] = [];
    for (const [index, frame] of written.entries()) {
      const next = written[index + 1];
      const duration = next ? Math.max(0.001, next.at - frame.at) : 0.04;
      lines.push(`file '${frame.file}'`, `duration ${duration.toFixed(3)}`);
    }
    const last = written.at(-1);
    if (last) lines.push(`file '${last.file}'`);
    const list = join(frames, "frames.txt");
    await writeFile(list, `${lines.join("\n")}\n`);
    const video = join(root, `${name}.mp4`);
    const result = spawnSync(
      "ffmpeg",
      [
        "-y",
        "-loglevel",
        "error",
        "-f",
        "concat",
        "-safe",
        "0",
        "-i",
        list,
        "-vf",
        "fps=30,scale=trunc(iw/2)*2:trunc(ih/2)*2",
        "-pix_fmt",
        "yuv420p",
        video,
      ],
      { encoding: "utf8" },
    );
    if (result.status === 0) {
      context.logger.info(`recording written to ${video} (${written.length} frames)`);
      await rm(frames, { recursive: true, force: true });
    } else context.logger.warn(`ffmpeg could not write ${video}: ${result.stderr}`);
  }
}

function shownMetrics(prefix: string, shown: ShownChat): MetricValues {
  return {
    [`${prefix}.conversationShown`]: shown.conversation ? 1 : 0,
    [`${prefix}.articles`]: shown.articles,
    [`${prefix}.rowFallbacks`]: shown.rowFallbacks,
    [`${prefix}.blockFallbacks`]: shown.blockFallbacks,
    [`${prefix}.diagrams`]: shown.diagrams,
    [`${prefix}.diagramFailures`]: shown.diagramFailures,
    [`${prefix}.bodyNodes`]: shown.bodyNodes,
  };
}

const WORDS = ["build", "deploy", "review", "cache", "queue", "worker", "index", "export", "parser", "router", "sync"];

function mermaidChart(index: number, nodes: number): string {
  const lines = [`flowchart ${index % 2 === 0 ? "TD" : "LR"}`];
  const groups = Math.max(1, Math.round(nodes / 8));
  let node = 0;
  for (let group = 0; group < groups; group += 1) {
    lines.push(`  subgraph G${group}["Phase ${group + 1} of chart ${index + 1}"]`);
    for (let member = 0; member < 8 && node < nodes; member += 1, node += 1) {
      const word = WORDS[(node * 7 + index) % WORDS.length];
      const label = `${word} step ${node}`;
      if (node % 3 === 0) lines.push(`    N${node}{"${label}?"}`);
      else if (node % 3 === 1) lines.push(`    N${node}("${label}")`);
      else lines.push(`    N${node}["${label}"]`);
    }
    lines.push("  end");
  }
  for (let edge = 1; edge < nodes; edge += 1) {
    const from = edge % 5 === 0 ? Math.max(0, edge - 4) : edge - 1;
    lines.push(`  N${from} ${edge % 3 === 0 ? "-->|ok|" : "-->"} N${edge}`);
  }
  lines.push("  classDef hot fill:#f96,stroke:#333", `  class N0,N${nodes - 1} hot`);
  return lines.join("\n");
}

function mermaidReply(charts: number, nodes: number): string {
  const parts = [`# ${charts} diagrams`, ""];
  for (let index = 0; index < charts; index += 1) {
    parts.push(`## Chart ${index + 1}`, "", "```mermaid", mermaidChart(index, nodes), "```", "");
  }
  return parts.join("\n");
}

function malformedMermaidReply(): string {
  const chain = Array.from({ length: 4_000 }, (_, index) => `  A${index} --> A${index + 1}`).join("\n");
  const wide = Array.from(
    { length: 1_200 },
    (_, index) => `  Hub --> L${index}["${"long label ".repeat(6)}${index}"]`,
  ).join("\n");
  const blocks = [
    "flowchart TD\n  A[unclosed --> B\n  B --> ",
    "sequenceDiagram\n  participant A\n  A->>B: hi\n  loop forever\n  A->>B: again",
    `graph LR\n${chain}`,
    `flowchart TD\n${wide}`,
    '%%{init: {"theme": "forest", "maxTextSize": 1, "securityLevel": "loose"}}%%\nflowchart TD\n  A-->B',
    "classDiagram\n  class Box~T~ {\n    +List~List~T~~ items\n    +get(i: int) T\n  }\n  Box~T~ <|-- Box~Box~T~~",
    "\u0000\u0001\u0002 not a diagram ￿\uD800",
    "gantt\n  dateFormat YYYY-MM-DD\n  section S\n  Task :a1, 2026-99-99, 30000d",
    'pie\n  "a" : NaN\n  "b" : -1\n  "c" : 1e309',
    "stateDiagram-v2\n  [*] --> A\n  A --> A\n  state A {\n    [*] --> A\n  }",
  ];
  const parts = ["# Malformed diagrams", ""];
  for (const [index, block] of blocks.entries()) {
    parts.push(`## Case ${index + 1}`, "", "```mermaid", block, "```", "", `Text after case ${index + 1}.`, "");
  }
  parts.push("```mermaid", mermaidChart(1, 24), "```", "", "The last chart is valid.");
  return parts.join("\n");
}

function giantReply(bytes: number): string {
  const paragraph =
    "The worker reads each batch, checks the session, writes the rows and sends a short status line back. " +
    "It keeps the queue small and retries a failed batch once.\n\n";
  const section = (index: number) =>
    `## Section ${index}\n\n${paragraph.repeat(6)}| Key | Value |\n| --- | --- |\n| batch | ${index} |\n\n\`\`\`ts\nexport const batch${index} = ${index};\n\`\`\`\n\n`;
  const parts: string[] = [];
  let size = 0;
  for (let index = 1; size < bytes; index += 1) {
    const part = section(index);
    parts.push(part);
    size += part.length;
  }
  return parts.join("");
}

interface StressStream {
  agents: number;
  deltas: number;
  text?: () => string;
  commandBytes?: number;
  reasoning?: boolean;
  commands?: boolean;
  corpus?: FakeCodexOptions["corpus"];
}

interface StreamState {
  logPath: string;
}

function preparedStream(plan: StressStream, state: StreamState): Scenario["prepare"] {
  return async (directory) => {
    let textFile: string | undefined;
    if (plan.text) {
      await mkdir(directory, { recursive: true });
      textFile = join(directory, "reply.md");
      await writeFile(textFile, plan.text());
    }
    const codex = await writeFakeCodex(join(directory, "fake-codex"), {
      deltaMs: STRESS_DELTA_MS,
      deltas: plan.deltas,
      corpus: plan.corpus ?? "markdown",
      reasoning: plan.reasoning ?? false,
      commands: plan.commands ?? plan.commandBytes !== undefined,
      ...(textFile ? { textFile } : {}),
      ...(plan.commandBytes ? { commandBytes: plan.commandBytes } : {}),
    });
    state.logPath = codex.logPath;
    return { ...codex.environment, OPENBOT_CLAUDE_PATH: "/usr/bin/false" };
  };
}

async function endedCount(logPath: string): Promise<number> {
  const { readFile } = await import("node:fs/promises");
  const text = await readFile(logPath, "utf8").catch(() => "");
  return text.split("\n").filter((line) => line.includes('"turnEnded"')).length;
}

async function streamTurns(context: ScenarioContext, agents: string[], state: StreamState, deltas: number) {
  const sent: { agentId: string; id: string }[] = [];
  const before = await endedCount(state.logPath);
  for (const agentId of agents) {
    const ids = await context.evaluate<string[]>(
      `window.openbot.agent.sendMessage(${json({ agentId, text: SHORT_REPLY_PROMPT })}).then((receipt) => receipt.deliveries.map((one) => one.id))`,
    );
    for (const id of ids) sent.push({ agentId, id });
  }
  await poll(
    `${agents.length} fake streams to end`,
    STRESS_DELTA_MS * deltas * 4 + 5 * MINUTE,
    SECOND,
    async () => (await endedCount(state.logPath)) - before >= agents.length,
  );
  await poll("the fake turns to settle", 3 * MINUTE, SECOND, () => turnsEnded(context, sent));
}

async function scrollChat(context: ScenarioContext, steps: number, stepPx: number): Promise<void> {
  for (let step = 0; step < steps; step += 1) {
    const upward = Math.floor(step / 10) % 2 === 0;
    await context.evaluate(`(() => {
      const scroller = document.querySelector(${json(CHAT_SCROLL)});
      if (scroller) scroller.scrollBy(0, ${upward ? -stepPx : stepPx});
    })()`);
    await context.wait(120);
  }
}

const MAIN_WINDOW_CHAT_STATE = `(async () => {
  const window = require("electron").BrowserWindow.getAllWindows().find((candidate) => {
    const url = candidate.webContents.getURL();
    return url.startsWith("openbot-app://app/index.html") && !url.includes("surface=") && !url.includes("window=");
  });
  if (!window || window.webContents.isCrashed() || window.webContents.isLoading()) return null;
  return Promise.race([
    window.webContents.executeJavaScript(\`(() => {
      for (const button of document.querySelectorAll(".message-show-full")) {
        if (button.getAttribute("aria-expanded") === "false") button.click();
      }
      return {
        drawing: document.querySelectorAll(".message-preview-status").length,
        failures: document.querySelectorAll(".message-preview-failure").length,
        diagrams: document.querySelectorAll("img.message-preview-diagram").length,
        tooLarge: [...document.querySelectorAll(".message-preview-failure")].filter((item) => item.textContent.includes("too large")).length,
      };
    })()\`),
    new Promise((resolve) => setTimeout(() => resolve(null), 3000)),
  ]);
})()`;

interface RestartedChat {
  drawing: number;
  failures: number;
  diagrams: number;
  tooLarge: number;
  afterMs: number;
}

function restartedChat(value: unknown, afterMs: number): RestartedChat | null {
  if (!isDynamicRecord(value)) return null;
  const count = (key: string) => (typeof value[key] === "number" ? Number(value[key]) : 0);
  return {
    drawing: count("drawing"),
    failures: count("failures"),
    diagrams: count("diagrams"),
    tooLarge: count("tooLarge"),
    afterMs,
  };
}

async function afterRestart(context: ScenarioContext): Promise<RestartedChat | null> {
  const inspector = context.inspector;
  if (!inspector) return null;
  let last: RestartedChat | null = null;
  const started = Date.now();
  while (Date.now() - started < 3 * MINUTE) {
    const value = await inspector.evaluate(MAIN_WINDOW_CHAT_STATE).catch(() => null);
    last = restartedChat(value, Date.now() - started) ?? last;
    if (last && last.drawing === 0 && last.failures + last.diagrams >= 11) break;
    await context.wait(2 * SECOND);
  }
  return last;
}

function streamScenario(
  id: string,
  description: string,
  seed: string,
  plan: StressStream,
  after?: (context: ScenarioContext, agents: string[]) => Promise<MetricValues>,
): Scenario {
  const agents = Array.from({ length: plan.agents }, (_, index) => scaleAgent(index + 1));
  const state: StreamState = { logPath: "" };
  return {
    id,
    description,
    seed: scaled(seed),
    prepare: preparedStream(plan, state),
    act: async (context) => {
      await useProvider(context, agents, "codex", PREFERRED_MODELS.codex);
      await openAgent(context, agents[0] ?? "chief");
      const before = await settledMemory(context);
      const stream = await measured(context, "stream", () => streamTurns(context, agents, state, plan.deltas));
      const extra = after ? await after(context, agents) : {};
      const shown = await context.evaluate<ShownChat>(SHOWN_CHAT);
      const afterMemory = await settledMemory(context);
      context.record({
        ...stream.values,
        ...extra,
        ...shownMetrics("shown", shown),
        ...memoryMetrics("memory.before", before),
        ...memoryMetrics("memory.after", afterMemory),
      });
    },
  };
}

async function drawnDiagrams(context: ScenarioContext, wanted: number, timeoutMs: number): Promise<number> {
  const started = Date.now();
  await context.evaluate(`(() => {
    for (const button of document.querySelectorAll(".message-show-full")) {
      if (button.getAttribute("aria-expanded") === "false") button.click();
    }
  })()`);
  await poll("the diagrams to settle", timeoutMs, SECOND, async () => {
    const shown = await context.evaluate<ShownChat>(SHOWN_CHAT);
    return shown.diagrams + shown.diagramFailures >= wanted;
  }).catch(() => undefined);
  return Date.now() - started;
}

async function walkDiagrams(context: ScenarioContext): Promise<MetricValues> {
  const walk = await measured(context, "diagrams", async () => {
    await scrollThroughHistory(context);
    await scrollChat(context, 60, 900);
  });
  return walk.values;
}

const SWITCH_AGENTS = 20;
const SWITCH_MINUTES = 2;
const SWITCH_EVERY_MS = 300;

function rapidSwitching(): Scenario {
  return {
    id: "x5-switch-2min",
    description: `${SWITCH_AGENTS} agents x 300 messages, switch chats every ${SWITCH_EVERY_MS} ms for ${SWITCH_MINUTES} min`,
    seed: scaled(`agents:${SWITCH_AGENTS},messages:300`),
    prepare: async () => ({ OPENBOT_CLAUDE_PATH: "/usr/bin/false" }),
    act: async (context) => {
      await openAgent(context, scaleAgent(1));
      await context.wait(2 * SECOND);
      const before = await settledMemory(context);
      let switches = 0;
      let slowest = 0;
      const run = await measured(context, "switch", async () => {
        const until = Date.now() + SWITCH_MINUTES * MINUTE;
        while (Date.now() < until) {
          const startedAt = Date.now();
          await openAgent(context, scaleAgent(((switches * 7) % SWITCH_AGENTS) + 1));
          slowest = Math.max(slowest, Date.now() - startedAt);
          switches += 1;
          await context.wait(SWITCH_EVERY_MS);
        }
      });
      await context.wait(3 * SECOND);
      const shown = await context.evaluate<ShownChat>(SHOWN_CHAT);
      const after = await settledMemory(context);
      context.record({
        ...run.values,
        "switch.count": switches,
        "switch.slowestMs": slowest,
        ...shownMetrics("shown", shown),
        ...memoryMetrics("memory.before", before),
        ...memoryMetrics("memory.after", after),
      });
    },
  };
}

const SOAK_ROUNDS = 10;
const SOAK_AGENTS = 4;
const SOAK_DELTAS = 400;

function soak(): Scenario {
  const agents = Array.from({ length: SOAK_AGENTS }, (_, index) => scaleAgent(index + 1));
  const state: StreamState = { logPath: "" };
  return {
    id: "x7-soak",
    description: `${SOAK_ROUNDS} rounds: ${SOAK_AGENTS} agents stream ${SOAK_DELTAS} Markdown deltas, then 8 chat switches; heap after GC each round`,
    seed: scaled(`agents:${SOAK_AGENTS},messages:200`),
    prepare: preparedStream({ agents: SOAK_AGENTS, deltas: SOAK_DELTAS, reasoning: true, commands: true }, state),
    act: async (context) => {
      await useProvider(context, agents, "codex", PREFERRED_MODELS.codex);
      await openAgent(context, agents[0] ?? "chief");
      const rounds: Memory[] = [await settledMemory(context)];
      const started = Date.now();
      for (let round = 0; round < SOAK_ROUNDS; round += 1) {
        await streamTurns(context, agents, state, SOAK_DELTAS);
        for (let index = 0; index < 8; index += 1) {
          await openAgent(context, agents[index % agents.length] ?? "chief");
          await context.wait(250);
        }
        rounds.push(await settledMemory(context));
        context.logger.info(`soak round ${round + 1}: ${JSON.stringify(rounds.at(-1))}`);
      }
      const first = rounds[1] ?? rounds[0];
      const last = rounds.at(-1);
      if (!first || !last) throw new Error("The soak did not measure memory.");
      context.record({
        "soak.minutes": Math.round((Date.now() - started) / 6_000) / 10,
        ...memoryMetrics("soak.start", rounds[0] ?? first),
        ...memoryMetrics("soak.round1", first),
        ...memoryMetrics("soak.last", last),
        "soak.rendererHeapGrowthMbPerRound":
          Math.round(((last.rendererHeapMb - first.rendererHeapMb) / Math.max(1, rounds.length - 2)) * 100) / 100,
        "soak.mainHeapGrowthMbPerRound":
          Math.round(((last.mainHeapMb - first.mainHeapMb) / Math.max(1, rounds.length - 2)) * 100) / 100,
        "soak.listenerGrowthPerRound": Math.round((last.listeners - first.listeners) / Math.max(1, rounds.length - 2)),
        "soak.domNodeGrowthPerRound": Math.round((last.domNodes - first.domNodes) / Math.max(1, rounds.length - 2)),
      });
    },
  };
}

const ATTACHED_NODES = "document.getElementsByTagName('*').length";

const DOM_CENSUS = `(() => {
  const label = (element) => element.tagName.toLowerCase() + (element.classList.length ? "." + [...element.classList].slice(0, 2).join(".") : "");
  const counts = {};
  for (const element of document.getElementsByTagName("*")) {
    const chain = [];
    for (let node = element; node && node !== document.body; node = node.parentElement) chain.unshift(label(node));
    for (const depth of [4, 7, 10]) {
      if (chain.length < depth) continue;
      const key = depth + ":" + chain.slice(0, depth).join(" > ");
      counts[key] = (counts[key] ?? 0) + 1;
    }
  }
  return counts;
})()`;

function leakProbe(): Scenario {
  const agents = Array.from({ length: SOAK_AGENTS }, (_, index) => scaleAgent(index + 1));
  const state: StreamState = { logPath: "" };
  return {
    id: "x9-leak-probe",
    description: "Soak rounds with heap snapshots after round 2 and round 6, to find what a round leaves behind",
    seed: scaled(`agents:${SOAK_AGENTS},messages:200`),
    prepare: preparedStream({ agents: SOAK_AGENTS, deltas: SOAK_DELTAS, reasoning: true, commands: true }, state),
    act: async (context) => {
      const root = process.env.OPENBOT_STRESS_SNAPSHOT_DIR?.trim();
      await useProvider(context, agents, "codex", PREFERRED_MODELS.codex);
      await openAgent(context, agents[0] ?? "chief");
      const values: MetricValues = {};
      for (let round = 1; round <= 6; round += 1) {
        await streamTurns(context, agents, state, SOAK_DELTAS);
        for (let index = 0; index < 8; index += 1) {
          await openAgent(context, agents[index % agents.length] ?? "chief");
          await context.wait(250);
        }
        const memory = await settledMemory(context);
        const attached = await context.evaluate<number>(ATTACHED_NODES);
        context.logger.info(`leak round ${round}: ${JSON.stringify({ ...memory, attached })}`);
        values[`leak.round${round}.domNodes`] = memory.domNodes;
        values[`leak.round${round}.attachedNodes`] = attached;
        values[`leak.round${round}.listeners`] = memory.listeners;
        values[`leak.round${round}.rendererHeapMb`] = memory.rendererHeapMb;
        if (root) {
          const census = await context.evaluate<Record<string, number>>(DOM_CENSUS);
          await mkdir(root, { recursive: true });
          await writeFile(join(root, `census-round${round}.json`), JSON.stringify(census, null, 1));
        }
        if (root && (round === 2 || round === 6)) {
          const { writeHeapSnapshot } = await import("./memory-profile");
          await writeHeapSnapshot(context.page, join(root, `round${round}.heapsnapshot`), context.logger);
        }
      }
      context.record(values);
    },
  };
}

const CHAT_WINDOW_STATE = (agentId: string) => `(async () => {
  const window = require("electron").BrowserWindow.getAllWindows().find((candidate) => {
    const url = candidate.webContents.getURL();
    return url.includes("window=chat") && url.includes("agent=" + encodeURIComponent(${json(agentId)}));
  });
  if (!window || window.isDestroyed()) return { open: false, crashed: false, ready: false };
  const contents = window.webContents;
  if (contents.isCrashed() || contents.isLoading()) return { open: true, crashed: contents.isCrashed(), ready: false };
  const ready = await Promise.race([
    contents
      .executeJavaScript("Boolean(document.querySelector('.conversation-scroll [data-chat-search-message]'))")
      .catch(() => false),
    new Promise((resolve) => setTimeout(() => resolve(false), 1000)),
  ]);
  return { open: true, crashed: false, ready: ready === true };
})()`;

const CHAT_WINDOW_CALL = (agentId: string, call: string) => `(() => {
  const window = require("electron").BrowserWindow.getAllWindows().find((candidate) => {
    const url = candidate.webContents.getURL();
    return url.includes("window=chat") && url.includes("agent=" + encodeURIComponent(${json(agentId)}));
  });
  if (!window || window.isDestroyed()) return false;
  ${call}
  return true;
})()`;

interface ChatWindowState {
  open: boolean;
  crashed: boolean;
  ready: boolean;
}

function chatWindowState(value: unknown): ChatWindowState {
  const record = isDynamicRecord(value) ? value : {};
  return { open: record.open === true, crashed: record.crashed === true, ready: record.ready === true };
}

async function chatWindowBack(
  context: ScenarioContext,
  agentId: string,
  timeoutMs: number,
): Promise<{ backMs: number; state: ChatWindowState }> {
  const inspector = context.inspector;
  if (!inspector) throw new Error("This scenario needs the main-process inspector.");
  const started = Date.now();
  let state: ChatWindowState = { open: false, crashed: false, ready: false };
  await context.wait(1_500);
  await poll("the chat window to show the chat again", timeoutMs, 500, async () => {
    state = chatWindowState(await inspector.evaluate(CHAT_WINDOW_STATE(agentId)));
    return state.ready || !state.open;
  }).catch(() => undefined);
  return { backMs: state.ready ? Date.now() - started + 1_500 : -1, state };
}

function rendererRecovery(): Scenario {
  const agentId = scaleAgent(2);
  return {
    id: "x8-renderer-recovery",
    description:
      "In a separate chat window: crash its renderer, then hang it for 45 s; the window must come back with the same chat",
    seed: scaled("agents:3,messages:200"),
    prepare: async () => ({ OPENBOT_CLAUDE_PATH: "/usr/bin/false" }),
    act: async (context) => {
      const inspector = context.inspector;
      if (!inspector) throw new Error("This scenario needs the main-process inspector.");
      await openAgent(context, scaleAgent(1));
      await context.evaluate(`window.openbot.openChatWindow(${json({ serverId: "local", agentId })}).then(() => null)`);
      await poll(
        "the chat window to open",
        60 * SECOND,
        500,
        async () => chatWindowState(await inspector.evaluate(CHAT_WINDOW_STATE(agentId))).ready,
      );
      await inspector.evaluate(CHAT_WINDOW_CALL(agentId, "window.webContents.forcefullyCrashRenderer();"));
      const crash = await chatWindowBack(context, agentId, 30 * SECOND);
      await context.wait(2 * SECOND);
      const hangStarted = Date.now();
      await inspector.evaluate(
        CHAT_WINDOW_CALL(
          agentId,
          'window.webContents.executeJavaScript("setTimeout(() => { const end = Date.now() + 45000; while (Date.now() < end) {} }, 0); 0");',
        ),
      );
      await context.wait(2 * SECOND);
      const hang = await chatWindowBack(context, agentId, 90 * SECOND);
      context.record({
        "recovery.crash.windowKept": crash.state.open ? 1 : 0,
        "recovery.crash.backMs": crash.backMs,
        "recovery.hang.windowKept": hang.state.open ? 1 : 0,
        "recovery.hang.backMs": hang.backMs >= 0 ? Date.now() - hangStarted : -1,
      });
    },
  };
}

const UNRECORDED = new Set(["x7-soak", "x9-leak-probe"]);

const SCENARIOS: Scenario[] = [
  {
    id: "x1-huge-chat",
    description: "Two agents x 10,000 messages: open one, scroll to the top and back, then switch",
    seed: scaled("agents:2,messages:10000"),
    prepare: async () => ({ OPENBOT_CLAUDE_PATH: "/usr/bin/false" }),
    act: async (context) => {
      const open = await measured(context, "open", () => openAgent(context, scaleAgent(1)));
      const scroll = await measured(context, "scroll", async () => {
        await scrollThroughHistory(context);
        await scrollChat(context, 40, 1_200);
      });
      const switched = await measured(context, "switch", async () => {
        await openAgent(context, scaleAgent(2));
        await context.wait(SECOND);
        await openAgent(context, scaleAgent(1));
        await context.wait(SECOND);
      });
      const shown = await context.evaluate<ShownChat>(SHOWN_CHAT);
      context.record({
        ...open.values,
        ...scroll.values,
        ...switched.values,
        ...shownMetrics("shown", shown),
        ...memoryMetrics("memory.after", await settledMemory(context)),
      });
    },
  },
  streamScenario(
    "x1-giant-reply",
    "One agent streams a 3 MB Markdown reply in 1,200 deltas (database write volume and main loop)",
    "agents:1,messages:20",
    { agents: 1, deltas: 1_200, text: () => giantReply(3 * 1024 * 1024) },
  ),
  streamScenario(
    "x2-mermaid-50",
    "One agent streams 50 big Mermaid flowcharts (48 nodes each); wait for them to draw, then scroll through",
    "agents:1,messages:20",
    { agents: 1, deltas: 600, text: () => mermaidReply(50, 48) },
    async (context) => {
      const drawMs = await drawnDiagrams(context, 50, 3 * MINUTE);
      return { "diagrams.settleMs": drawMs, ...(await walkDiagrams(context)) };
    },
  ),
  streamScenario(
    "x3-mermaid-bad",
    "One agent streams 10 malformed or huge Mermaid blocks and one valid one; the chat must stay usable",
    "agents:1,messages:20",
    { agents: 1, deltas: 300, text: malformedMermaidReply },
    async (context) => {
      try {
        const drawMs = await drawnDiagrams(context, 11, 2 * MINUTE);
        return { "diagrams.settleMs": drawMs, ...(await walkDiagrams(context)) };
      } catch (error) {
        const after = await afterRestart(context);
        context.logger.info(`x3 after the window restarted: ${JSON.stringify(after)}`);
        throw error;
      }
    },
  ),
  streamScenario(
    "x4-tool-5mb",
    "One agent runs a command that prints 5 MB in 100 parts, then answers",
    "agents:1,messages:20",
    { agents: 1, deltas: 200, commandBytes: 5 * 1024 * 1024 },
    async (context) => {
      const steps = await measured(context, "steps", async () => {
        const toggle = context.page
          .locator(".agent-steps-toggle, .turn-steps-toggle, [aria-controls*='steps']")
          .first();
        if ((await toggle.count()) > 0) await toggle.click().catch(() => undefined);
        await context.wait(3 * SECOND);
        await scrollChat(context, 20, 800);
      });
      return steps.values;
    },
  ),
  rapidSwitching(),
  streamScenario(
    "x6-stream-20",
    "20 agents stream 1,200 Markdown deltas each at once, with reasoning and commands, first chat open",
    "agents:20,messages:50",
    { agents: 20, deltas: 1_200, reasoning: true, commands: true },
  ),
  soak(),
  rendererRecovery(),
  leakProbe(),
];

export const STRESS_SCENARIOS: Scenario[] = SCENARIOS.map((scenario) =>
  UNRECORDED.has(scenario.id)
    ? scenario
    : { ...scenario, act: (context) => recorded(context, scenario.id, () => scenario.act(context)) },
);
