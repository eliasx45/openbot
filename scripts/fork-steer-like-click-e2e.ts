// Fork (docs/fork/FEATURES.md #141, "Steer like a click"): a teammate's message to a busy agent joins its
// running turn as the user's click on Steer does. 30 Nov 2026: Elias, "why is it not doing the same result
// as me when I click Steer?". Kizaru's turn was started by his own message ("continue your work") and was
// waiting on a background subagent; a Gotham note and a Vegapunk request sat in the queue until he clicked
// Steer, which put each into the turn at once.
//
// Runs the real agent service, mailbox, drain scheduler, turn lifecycle and tool router on a temporary
// profile with a fake Codex app-server; no window, no real model. The fake keeps a turn open when its prompt
// holds a `hold` rule's text (a turn that waits on background work: no tool step comes), and answers a
// `call` rule's turn with that OpenBot tool call. Each `turn/steer` it gets is logged.
// `bun scripts/fork-steer-like-click-e2e.ts`. Writes .openbot-build/fork-steer-like-click-e2e/report.json.
// `STEER_CLICK_SOFT=1` records failed checks and goes on (for a before run on the old code).
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS } from "@openbot/contracts/ipc";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";

const OUT = resolve(import.meta.dirname, "../.openbot-build/fork-steer-like-click-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-steer-click-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
const fakeLog = join(root, "codex.jsonl");
const controlPath = join(root, "control.json");

process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.OPENBOT_CODEX_PATH = fakeCodex;
mkdirSync(home, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");

const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const LOG = ${JSON.stringify(fakeLog)};
const CONTROL = ${JSON.stringify(controlPath)};
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
const prefix = "p" + process.pid + "-";
let buffer = "";
let threads = 0;
let turns = 0;
const waiting = new Map();
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const log = (entry) => fs.appendFileSync(LOG, JSON.stringify({ at: Date.now(), ...entry }) + "\\n");
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const textOf = (input) => (input || []).map((item) => item.text || "").join("\\n");
const finish = (threadId, turnId) => {
  const item = { type: "agentMessage", id: "message-" + turnId, text: "Done.", phase: "final_answer" };
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
};
const takeRule = (text) => {
  const control = JSON.parse(fs.readFileSync(CONTROL, "utf8"));
  const index = control.rules.findIndex((rule) => text.includes(rule.match));
  if (index < 0) return null;
  const [rule] = control.rules.splice(index, 1);
  fs.writeFileSync(CONTROL, JSON.stringify(control));
  return rule;
};
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-5.5", displayName: "GPT-5.5" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": return write({ id: message.id, result: { thread: { id: prefix + "thread-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = prefix + "turn-" + (++turns);
      const text = textOf(params.input);
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      const rule = takeRule(text);
      log({ turnStarted: turnId, threadId: params.threadId, text, rule: rule ? rule.match : null });
      if (!rule) return setTimeout(() => finish(params.threadId, turnId), 20);
      // A turn that waits on background work: open, with no tool step to come.
      if (rule.kind === "hold") return;
      const id = "tool-" + turnId;
      waiting.set(id, { threadId: params.threadId, turnId, rule: rule.match });
      return write({
        id,
        method: "item/tool/call",
        params: {
          threadId: params.threadId,
          turnId,
          callId: "call-" + turnId,
          namespace: "openbot",
          tool: "tool_call",
          arguments: { name: rule.name, arguments: rule.args },
        },
      });
    }
    case "turn/steer": {
      log({ steer: params.expectedTurnId, threadId: params.threadId, text: textOf(params.input) });
      return write({ id: message.id, result: { turnId: params.expectedTurnId } });
    }
    case "turn/interrupt": {
      write({ id: message.id, result: {} });
      return write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: params.turnId, status: "interrupted" } } });
    }
    default:
      return write({ id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
  }
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line) {
      const message = JSON.parse(line);
      if (message.method && message.id !== undefined) answer(message);
      else if (!message.method && waiting.has(message.id)) {
        const turn = waiting.get(message.id);
        waiting.delete(message.id);
        log({ toolResult: turn.turnId, threadId: turn.threadId, rule: turn.rule, result: message.result ?? null, error: message.error ?? null });
        finish(turn.threadId, turn.turnId);
      }
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

interface SendArgs {
  recipientAgentIds: string[];
  text: string;
  expectsReply?: boolean;
  deliver?: "steer" | "queue";
}
type Rule = { match: string; kind: "hold" } | { match: string; kind: "call"; name: string; args: SendArgs };
interface SentDelivery {
  status: string | null;
  outcome: string | null;
  queuedBecause: string | null;
}
interface LogEntry {
  at: number;
  turnStarted?: string;
  toolResult?: string;
  steer?: string;
  threadId: string;
  text?: string;
  rule?: string | null;
  result?: { success: boolean; contentItems: { type: string; text: string }[] } | null;
}

const report: {
  checks: { name: string; passed: boolean; detail?: string }[];
  sends: { marker: string; status: string | null; outcome: string | null; queuedBecause: string | null }[];
  passed: boolean;
  error?: string;
} = { checks: [], sends: [], passed: false };

const unused = () => Effect.die(new Error("Not used by this check."));
const browser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
  beginTakeover: unused,
  endTakeover: () => {},
  resolveUploadTarget: unused,
  handleDynamicTool: unused,
  userControlTabFor: () => null,
  awaitUserControlRelease: unused,
  onChanged: () => () => {},
  onControlChanged: () => () => {},
  onDocumentChanged: () => () => {},
  clearControls: () => {},
  endControl: () => {},
  close: () => Effect.void,
  clearAgentSession: () => Effect.void,
  shareTab: () => undefined,
  unshareThread: () => undefined,
  agentTab: () => null,
};

function pass(name: string, condition: boolean, detail?: string) {
  report.checks.push({ name, passed: condition, ...(condition || !detail ? {} : { detail: detail.slice(0, 600) }) });
  if (!process.env.STEER_CLICK_SOFT) assert.ok(condition, detail ? `${name}: ${detail}` : name);
}

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 120_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 50));
  }
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

function entries(): LogEntry[] {
  try {
    return readFileSync(fakeLog, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

function setRules(rules: Rule[]) {
  writeFileSync(controlPath, JSON.stringify({ rules }));
}

type Service = InstanceType<typeof AgentService>;
interface Instance {
  database: InstanceType<typeof OpenBotDatabase>;
  agents: Service;
}

async function start(): Promise<Instance> {
  const database = new OpenBotDatabase(userData);
  const store = new AgentStore(userData, home, database);
  const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
  const agents = new AgentService({
    store,
    mailbox,
    browser,
    preferredProvider: "codex",
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
    // The app's default "While working" setting.
    busyMessageMode: () => "steer",
    timezone: () => "UTC",
    approvalAutomation: {
      autoApproves: () => true,
      set: () => Effect.succeed({ defaultAutoApprove: true, autoApproveOverrides: {} }),
    },
  });
  await runCauseEffect(agents.initialize());
  return { database, agents };
}

async function stop(instance: Instance) {
  await runCauseEffect(instance.agents.stop()).catch(() => {});
  instance.database.close();
}

function idle(instance: Instance, agentId: string) {
  return waitFor("the agent's turns to end", () =>
    instance.agents
      .listQueue(agentId)
      .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status)),
  );
}

const send = (instance: Instance, agentId: string, text: string) =>
  runCauseEffect(instance.agents.sendMessage({ agentId, text }));

const deliveryOf = (instance: Instance, agentId: string, marker: string) =>
  instance.agents.listQueue(agentId).deliveries.find((delivery) => delivery.text.includes(marker)) ?? null;

/** The send_message result of the sender's turn whose rule is `marker`. */
async function sendResult(marker: string) {
  const entry = await waitFor(`the send_message result of ${marker}`, () =>
    entries().find((item) => item.toolResult && item.rule === marker),
  );
  const text = entry.result?.contentItems.map((item) => item.text).join("\n") ?? "";
  try {
    return firstDelivery(JSON.parse(text));
  } catch {
    throw new Error(`send_message failed for ${marker}: ${text || JSON.stringify(entry.result)}`);
  }
}

/** The first delivery of a send_message result. */
function firstDelivery(parsed: unknown): SentDelivery | null {
  if (!isDynamicRecord(parsed) || !Array.isArray(parsed.deliveries)) return null;
  const first = parsed.deliveries[0];
  if (!isDynamicRecord(first)) return null;
  const text = (value: unknown) => (isString(value) ? value : null);
  return { status: text(first.status), outcome: text(first.outcome), queuedBecause: text(first.queuedBecause) };
}

let instance: Instance | null = null;
try {
  await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
  setRules([]);
  const live = await start();
  instance = live;
  const create = (name: string) =>
    runCauseEffect(
      live.agents.createAgent({
        name,
        description: `${name} works on the fork.`,
        avatarSeed: name.toLowerCase(),
        avatarHue: null,
        initialMessage: "Hello.",
      }),
    );
  const kizaru = await create("Kizaru");
  const vega = await create("Vega");
  await idle(instance, kizaru.id);
  await idle(instance, vega.id);

  // The person's own message starts Kizaru's turn, which then only waits on background work.
  const steerCall = (marker: string, args: Omit<SendArgs, "recipientAgentIds">): Rule => ({
    match: marker,
    kind: "call",
    name: "openbot.send_message",
    args: { recipientAgentIds: [kizaru.id], ...args },
  });
  setRules([
    { match: "PERSON-HOLD", kind: "hold" },
    steerCall("SEND-REQUEST", { text: "REQ-MARK: check the switch-2x numbers and send them to me." }),
    steerCall("SEND-NOTE", { text: "NOTE-MARK: switch-2x is merged and pushed.", expectsReply: false }),
    steerCall("SEND-QUEUED", {
      text: "QUEUE-MARK: when you are free, tidy the worktrees.",
      expectsReply: false,
      deliver: "queue",
    }),
  ]);
  await send(instance, kizaru.id, "PERSON-HOLD: continue your work.");
  const personTurn = await waitFor("the person's turn of Kizaru", () =>
    entries().find((item) => item.turnStarted && item.text?.includes("PERSON-HOLD")),
  );
  const personDelivery = await waitFor("the person's message runs", () => {
    const delivery = deliveryOf(live, kizaru.id, "PERSON-HOLD");
    return delivery?.status === "running" && delivery.turnId ? delivery : null;
  });

  for (const [marker, sender, label] of [
    ["REQ-MARK", "SEND-REQUEST", "A teammate's request"],
    ["NOTE-MARK", "SEND-NOTE", "A teammate's information note (expectsReply false)"],
  ] as const) {
    const before = entries().length;
    await send(instance, vega.id, `${sender}: tell Kizaru.`);
    const result = await sendResult(sender);
    const steer = await waitFor(
      `the steer of ${marker}`,
      () =>
        entries()
          .slice(before)
          .find((item) => item.steer && item.text?.includes(marker)),
      20_000,
    ).catch(() => null);
    const delivery = deliveryOf(instance, kizaru.id, marker);
    report.sends.push({
      marker,
      status: delivery?.status ?? null,
      outcome: result?.outcome ?? null,
      queuedBecause: result?.queuedBecause ?? null,
    });
    pass(
      `${label} steers into the turn the person's message started, which waits on background work`,
      steer?.steer === personTurn.turnStarted &&
        delivery?.status === "running" &&
        delivery.turnId === personDelivery.turnId,
      JSON.stringify({ steer: steer ?? null, delivery, result }),
    );
    pass(`${label}: send_message reports it steered`, result?.outcome === "steered", JSON.stringify(result));
    await idle(instance, vega.id);
  }

  const before = entries().length;
  await send(instance, vega.id, "SEND-QUEUED: tell Kizaru.");
  const queuedResult = await sendResult("SEND-QUEUED");
  await idle(instance, vega.id);
  await pause(1_000);
  const queued = deliveryOf(instance, kizaru.id, "QUEUE-MARK");
  report.sends.push({
    marker: "QUEUE-MARK",
    status: queued?.status ?? null,
    outcome: queuedResult?.outcome ?? null,
    queuedBecause: queuedResult?.queuedBecause ?? null,
  });
  pass(
    'A send with deliver "queue" waits in the queue',
    queued?.status === "queued" &&
      queuedResult?.queuedBecause === "sender-queues" &&
      !entries()
        .slice(before)
        .some((item) => item.steer && item.text?.includes("QUEUE-MARK")),
    JSON.stringify({ queued, queuedResult }),
  );

  report.passed = report.checks.every((check) => check.passed);
  if (!report.passed) process.exitCode = 1;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  if (instance) await stop(instance);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  for (const check of report.checks) process.stdout.write(`${check.passed ? "ok  " : "FAIL"} ${check.name}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
