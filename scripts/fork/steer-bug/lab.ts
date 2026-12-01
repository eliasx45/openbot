// Fork steer-bug lab (docs/fork/FEATURES.md, "A teammate's message steers in once a silent turn answers").
// 1 Dec 2026, 14:19: Kizaru (Antigravity, Gemini 4 Neon high) worked on Kallaway's request and showed nothing
// for 48 s; Devin's message to him sat above the composer as "Not steered", and Steer did nothing.
//
// Runs the built app (out/) as an invisible test copy (OPENBOT_TEST_INVISIBLE=1) on its own profile under
// OPENBOT_PERF_ROOT, seeded with the perf smoke seed (fake data). Kizaru runs on a fake Antigravity CLI that
// stays silent until a file is written; Devin runs on a fake Codex that calls OpenBot's send_message to Kizaru.
// No real model, account or network. Records an mp4 and screenshots through CDP only.
//
//   OPENBOT_PERF_ROOT=~/Library/Caches/openbot-steer-bug bun scripts/fork/steer-bug/lab.ts --label before|after --out <dir>
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ConversationSnapshot, QueueSnapshot } from "@openbot/contracts/ipc";
import type { Page } from "playwright-core";
import { launchPerfApp, type PerfApp } from "../perf/launch";
import { ACTIVE_HOME, ACTIVE_USER_DATA, PERF_ROOT, templateRoot } from "../perf/paths";
import { startRecording } from "../perf/recording";
import { restoreTemplate } from "../perf/seed";
import { dismissPromotions, dismissWhatsNew, useIsolatedRegistry, waitForWorkspace } from "../perf/warmup";

function option(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

if (!PERF_ROOT.includes("openbot-steer-bug"))
  throw new Error("Set OPENBOT_PERF_ROOT to ~/Library/Caches/openbot-steer-bug.");
const LABEL = option("label") ?? "run";
const OUT = resolve(option("out") ?? join(PERF_ROOT, "out", LABEL));
mkdirSync(OUT, { recursive: true });
const KIZARU = "perf-agent-011";
const DEVIN = "perf-agent-012";
const KALLAWAY = "perf-agent-010";
const DEVIN_TEXT =
  "Hi Kizaru, this is Devin (Devin Jatho Style Editor). Elias asked for a blind two-model comparison, and you're the one teammate running Gemini, so please run the Gemini arm.";
const SHARED_TEMPLATE = join(homedir(), "Library", "Caches", "openbot-perf-harness", "templates", "smoke-v1");
const print = (line: string) => process.stdout.write(`[${LABEL}] ${line}\n`);
type Detail = Partial<Awaited<ReturnType<typeof rowState>>> & {
  frames?: number;
  seconds?: number;
  error?: string;
  enabled?: boolean;
};
const timeline: Array<Detail & { t: number; event: string }> = [];
const t0 = Date.now();
const mark = (event: string, detail: Detail = {}) => {
  timeline.push({ t: Math.round((Date.now() - t0) / 100) / 10, event, ...detail });
  print(`${event} ${JSON.stringify(detail)}`);
};

// ---------------------------------------------------------------- profile with fake data
useIsolatedRegistry();
if (!existsSync(join(templateRoot("smoke"), "perf-seed-manifest.json"))) {
  if (!existsSync(SHARED_TEMPLATE)) throw new Error("No perf smoke seed to copy.");
  mkdirSync(join(PERF_ROOT, "templates"), { recursive: true });
  execFileSync("cp", ["-c", "-R", SHARED_TEMPLATE, templateRoot("smoke")]);
}
restoreTemplate("smoke");
{
  const { AgentStore } = await import("../../../src/backend/agent-store");
  const { runCauseEffect } = await import("../../../src/backend/effect-boundary");
  const { OpenBotDatabase } = await import("../../../src/backend/openbot-database");
  const database = new OpenBotDatabase(ACTIVE_USER_DATA);
  await runCauseEffect(database.initialize());
  const store = new AgentStore(ACTIVE_USER_DATA, ACTIVE_HOME, database);
  await runCauseEffect(store.initialize());
  try {
    await runCauseEffect(
      store.updateAgent({
        agentId: KIZARU,
        name: "Kizaru",
        title: "OpenBot speed lead",
        provider: "antigravity",
        model: "gemini-fake",
        // `--busy queue`: Kizaru's own "While working" is Queue, so Devin's message waits with a Steer button.
        busyMessageMode: option("busy") === "queue" ? "queue" : null,
      }),
    );
    await runCauseEffect(store.updateAgent({ agentId: DEVIN, name: "Devin", title: "Devin Jatho Style Editor" }));
    await runCauseEffect(store.updateAgent({ agentId: KALLAWAY, name: "Kallaway", title: "Kallaway Style Editor" }));
  } finally {
    store.database.close();
  }
  writeFileSync(join(ACTIVE_USER_DATA, "openbot-busy-message-mode-v1.json"), '{"version":1,"mode":"steer"}\n');
}

// ---------------------------------------------------------------- fake providers
const work = join(PERF_ROOT, "work", LABEL);
rmSync(work, { recursive: true, force: true });
mkdirSync(join(work, "release"), { recursive: true });
mkdirSync(join(work, "codex-home"), { recursive: true });
const firstUpdate = join(work, "release", "first-update");
const finish = join(work, "release", "finish");
const agyLog = join(work, "antigravity.jsonl");
const codexLog = join(work, "codex.jsonl");
const agy = join(work, "antigravity");
writeFileSync(
  agy,
  [
    "#!/bin/sh",
    `export FAKE_LOG=${JSON.stringify(agyLog)}`,
    `export FAKE_FIRST_UPDATE_RELEASE=${JSON.stringify(firstUpdate)}`,
    `export FAKE_FINISH_RELEASE=${JSON.stringify(finish)}`,
    `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(resolve(import.meta.dirname, "fake-antigravity.ts"))} "$@"`,
    "",
  ].join("\n"),
);
chmodSync(agy, 0o755);
const codex = join(work, "codex");
writeFileSync(
  codex,
  `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) { process.stdout.write("codex-cli 0.160.1\\n"); process.exit(0); }
const LOG = ${JSON.stringify(codexLog)};
const CALLS = ${JSON.stringify({
    ASK_KIZARU: { name: "openbot.send_message", arguments: { recipientAgentIds: [KIZARU], text: DEVIN_TEXT } },
    KALLAWAY_SLOW: {
      name: "openbot.send_message",
      arguments: {
        recipientAgentIds: [KIZARU],
        text: "Kizaru, Kallaway here: SLOW_START build the Neon arm of the video (blind comparison).",
      },
    },
  })};
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
const prefix = "p" + process.pid + "-";
let buffer = ""; let threads = 0; let turns = 0;
const waiting = new Map();
process.stdout.on("error", (error) => { if (error.code === "EPIPE") process.exit(0); throw error; });
const log = (entry) => fs.appendFileSync(LOG, JSON.stringify({ at: Date.now(), ...entry }) + "\\n");
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const textOf = (input) => (input || []).map((item) => item.text || "").join("\\n");
const finish = (threadId, turnId, text) => {
  const item = { type: "agentMessage", id: "message-" + turnId, text, phase: "final_answer" };
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
};
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-5.5", displayName: "GPT-5.5", supportedReasoningEfforts: [{ reasoningEffort: "low" }], defaultReasoningEffort: "low" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": return write({ id: message.id, result: { thread: { id: prefix + "thread-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/name/set": case "thread/archive": case "thread/unarchive": return write({ id: message.id, result: {} });
    case "thread/backgroundTerminals/list": case "thread/turns/list": case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = prefix + "turn-" + (++turns);
      const text = textOf(params.input);
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      const key = Object.keys(CALLS).find((name) => text.includes(name));
      log({ turnStarted: turnId, call: key || null });
      if (!key) return setTimeout(() => finish(params.threadId, turnId, "ok"), 20);
      const id = "tool-" + turnId;
      waiting.set(id, { threadId: params.threadId, turnId });
      return write({ id, method: "item/tool/call", params: { threadId: params.threadId, turnId, callId: "call-" + turnId, namespace: "openbot", tool: "tool_call", arguments: CALLS[key] } });
    }
    case "turn/steer": return write({ id: message.id, result: { turnId: params.expectedTurnId } });
    case "turn/interrupt": {
      write({ id: message.id, result: {} });
      return write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: params.turnId, status: "interrupted" } } });
    }
    default: return write({ id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
  }
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let newline = buffer.indexOf("\\n"); newline >= 0; newline = buffer.indexOf("\\n")) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.method && message.id !== undefined) answer(message);
    else if (!message.method && waiting.has(message.id)) {
      const turn = waiting.get(message.id);
      waiting.delete(message.id);
      const result = message.result || {};
      log({ toolResult: turn.turnId, result: result.contentItems ? result.contentItems.map((item) => item.text).join("") : null, error: message.error || null });
      finish(turn.threadId, turn.turnId, "Sent Kizaru the brief.");
    }
  }
});
process.stdin.on("end", () => process.exit(0));
`,
);
chmodSync(codex, 0o755);
writeFileSync(join(work, "package.json"), '{ "type": "commonjs" }\n');

// ---------------------------------------------------------------- app helpers
const readQueue = (page: Page, agentId: string): Promise<QueueSnapshot> =>
  page.evaluate((id) => window.openbot.agent.listQueue(id), agentId);
const readChat = (page: Page, agentId: string): Promise<ConversationSnapshot> =>
  page.evaluate((id) => window.openbot.agent.readConversation(id), agentId);
const devinRow = (queue: QueueSnapshot) => queue.deliveries.find((delivery) => delivery.text.includes("Devin Jatho"));

async function until<T>(what: string, probe: () => Promise<T>, ok: (value: T) => boolean, ms = 30_000): Promise<T> {
  const deadline = Date.now() + ms;
  let last: T | undefined;
  while (Date.now() < deadline) {
    last = await probe();
    if (ok(last)) return last;
    await new Promise((done) => setTimeout(done, 150));
  }
  throw new Error(`Timed out waiting for ${what}: ${JSON.stringify(last)?.slice(0, 600)}`);
}

async function rowState(page: Page) {
  const queue = await readQueue(page, KIZARU);
  const row = devinRow(queue);
  const ui = await page.evaluate(() => {
    const item = [...document.querySelectorAll(".agent-queue-item, [class*='agent-queue'] li")].find((node) =>
      node.textContent?.includes("Devin Jatho"),
    );
    const actions = item?.querySelector(".agent-queue-actions");
    const activity = document.querySelector(".agent-activity-entry");
    return {
      rowActions: actions?.textContent?.replace(/\s+/gu, " ").trim() ?? null,
      rowTitle: item?.querySelector(".agent-queue-editing-badge, .agent-queue-fallback")?.getAttribute("title") ?? null,
      activityLine: activity ? (activity.textContent ?? "").replace(/\s+/gu, " ").trim() : null,
    };
  });
  return {
    status: row?.status ?? null,
    steerFallback: row?.steerFallback ?? null,
    turnId: row?.turnId ?? null,
    ...ui,
  };
}

async function shot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: join(OUT, `${name}.png`) });
  const queue = page.locator(".agent-queue").first();
  if (await queue.isVisible().catch(() => false))
    await queue.screenshot({ path: join(OUT, `${name}-queue-row.png`) }).catch(() => undefined);
}

// ---------------------------------------------------------------- run
const app: PerfApp = await launchPerfApp({
  authApiUrl: "http://127.0.0.1:9",
  environment: {
    OPENBOT_ANTIGRAVITY_PATH: agy,
    OPENBOT_CODEX_PATH: codex,
    CODEX_HOME: join(work, "codex-home"),
    GEMINI_HOME: join(work, "gemini"),
  },
  logPath: join(PERF_ROOT, "logs", `${LABEL}.log`),
});
let failure: string | null = null;
try {
  const { page } = app;
  await waitForWorkspace(page);
  await page.waitForTimeout(1_500);
  await dismissWhatsNew(page);
  await dismissPromotions(page);
  const agent = page.locator(`[data-chat-id="${KIZARU}"] button`).first();
  await agent.waitFor({ state: "visible", timeout: 20_000 });
  await agent.click();
  await page.waitForTimeout(1_000);
  const recording = await startRecording(page, join(OUT, `${LABEL}.mp4`), join(work, "frames"));
  try {
    // 1. Kallaway's request starts Kizaru's turn, which stays silent (no update from the model).
    await page.evaluate((id) => window.openbot.agent.sendMessage({ agentId: id, text: "KALLAWAY_SLOW" }), KALLAWAY);
    await until(
      "Kizaru's turn",
      () => readChat(page, KIZARU),
      (chat) => chat.activeTurnId !== null,
      60_000,
    );
    mark("kizaru-turn-started");
    await page.waitForTimeout(2_000);
    // 2. Devin's turn calls send_message to the busy Kizaru.
    await page.evaluate((id) => window.openbot.agent.sendMessage({ agentId: id, text: "ASK_KIZARU" }), DEVIN);
    await until(
      "Devin's message in Kizaru's queue",
      () => readQueue(page, KIZARU),
      (queue) => devinRow(queue) !== undefined,
      60_000,
    );
    mark("devin-message-arrived", await rowState(page));
    await page.waitForTimeout(2_000);
    mark("silent-turn+2s", await rowState(page));
    await shot(page, `${LABEL}-1-silent-turn`);
    // 3. Past the 10 s steer wait, the model still silent.
    await page.waitForTimeout(12_000);
    mark("silent-turn+14s", await rowState(page));
    await shot(page, `${LABEL}-2-after-10s-wait`);
    // 4. Click Steer on the row while the model is still silent.
    const steer = page.locator(".agent-queue-steer").first();
    if (await steer.isVisible().catch(() => false)) {
      mark("steer-click", { enabled: await steer.isEnabled() });
      await steer.click({ force: true }).catch((error) => mark("steer-click-failed", { error: String(error) }));
      await page.waitForTimeout(1_500);
      mark("steer-click+1.5s", await rowState(page));
      await shot(page, `${LABEL}-3-steer-clicked`);
      await page.waitForTimeout(11_000);
      mark("steer-click+12.5s", await rowState(page));
      await shot(page, `${LABEL}-4-steer-click-later`);
    } else mark("no-steer-button", await rowState(page));
    // 5. The model starts answering (its first update).
    writeFileSync(firstUpdate, "");
    mark("first-update-released");
    await page.waitForTimeout(4_000);
    mark("first-update+4s", await rowState(page));
    await shot(page, `${LABEL}-5-model-answering`);
    // 6. Let the turn finish on its own if nothing steered.
    writeFileSync(finish, "");
    mark("finish-released");
    await until(
      "Kizaru idle and the queue empty",
      async () => ({ chat: await readChat(page, KIZARU), queue: await readQueue(page, KIZARU) }),
      ({ chat, queue }) =>
        chat.activeTurnId === null && !["queued", "starting"].includes(devinRow(queue)?.status ?? ""),
      60_000,
    ).catch((error) => mark("not-idle", { error: String(error).slice(0, 300) }));
    await page.waitForTimeout(2_000);
    mark("end", await rowState(page));
    await shot(page, `${LABEL}-6-end`);
  } finally {
    const video = await recording.stop();
    mark("video", video);
  }
  const chat = await readChat(page, KIZARU);
  writeFileSync(
    join(OUT, `${LABEL}-chat.json`),
    `${JSON.stringify(
      chat.messages.slice(-8).map((message) => ({
        author: message.author,
        turnId: message.turnId,
        text: message.text.slice(0, 120),
        steered: message.steered ?? message.delivery?.steered ?? null,
        delivery: message.delivery ?? null,
      })),
      null,
      2,
    )}\n`,
  );
} catch (error) {
  failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
  print(`FAILED ${failure}`);
  await app.page.screenshot({ path: join(OUT, `${LABEL}-failure.png`) }).catch(() => undefined);
} finally {
  await app.stop();
  const agyEntries = existsSync(agyLog)
    ? readFileSync(agyLog, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
  const codexEntries = existsSync(codexLog)
    ? readFileSync(codexLog, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
  writeFileSync(
    join(OUT, `${LABEL}-report.json`),
    `${JSON.stringify({ label: LABEL, failure, timeline, antigravity: agyEntries.map((entry) => ({ ...entry, t: Math.round((entry.at - t0) / 100) / 10 })), codex: codexEntries.map((entry) => ({ ...entry, t: Math.round((entry.at - t0) / 100) / 10 })) }, null, 2)}\n`,
  );
  print(`report: ${join(OUT, `${LABEL}-report.json`)}`);
}
if (failure) process.exitCode = 1;
