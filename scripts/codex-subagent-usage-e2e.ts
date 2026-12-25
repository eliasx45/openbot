import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  AGENT_PROVIDERS,
  decodeUsageTokens,
  MCP_ELICITATION_DECISION_QUESTION_ID,
  type UsageTokens,
} from "@openbot/contracts/ipc";
import { THREAD_TITLE_MARKER } from "../src/backend/agent/thread-title";
import { idleAgentBrowser as browser } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.openbot-build/codex-subagent-usage-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-codex-subagent-usage-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
const handOverPath = join(root, "hand-over");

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
  process.stdout.write("codex-cli 0.179.0\\n");
  process.exit(0);
}
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let threads = 0;
let turns = 0;
const usage = new Map();
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const breakdown = (input, cached, written, output) => ({ totalTokens: input + output, inputTokens: input, cachedInputTokens: cached, cacheWriteInputTokens: written, outputTokens: output, reasoningOutputTokens: 0 });
const request = (threadId, turnId, prompt, repeat = 1) => {
  const total = usage.get(threadId) ?? { input: 0, cached: 0, written: 0, output: 0, prompt: 0 };
  const cached = Math.min(total.prompt, prompt);
  const written = Math.floor((prompt - cached) / 2);
  Object.assign(total, { input: total.input + prompt, cached: total.cached + cached, written: total.written + written, output: total.output + 100, prompt });
  usage.set(threadId, total);
  const tokenUsage = { total: breakdown(total.input, total.cached, total.written, total.output), last: breakdown(prompt, cached, written, 100), modelContextWindow: 1000000 };
  for (let index = 0; index < repeat; index++) write({ method: "thread/tokenUsage/updated", params: { threadId, turnId, tokenUsage } });
};
const runSubagents = (threadId, turnId) => {
  const parent = (method, item) => write({ method, params: { threadId, turnId, item } });
  request(threadId, turnId, 12000);
  const spawn = { type: "collabAgentToolCall", id: "spawn-1", tool: "spawnAgent", status: "inProgress", senderThreadId: threadId, receiverThreadIds: [], prompt: "Summarize the README.", model: null, agentsStates: {} };
  parent("item/started", spawn);
  parent("item/completed", { ...spawn, status: "completed", receiverThreadIds: ["child-1"], agentsStates: { "child-1": { status: "running", message: null } } });
  parent("item/completed", { type: "subAgentActivity", id: "activity-started", kind: "started", agentThreadId: "child-2", agentPath: "/root/review", model: "gpt-5.6-luna" });
  write({ method: "turn/started", params: { threadId: "child-1", turn: { id: "child-turn-1" } } });
  write({ method: "turn/started", params: { threadId: "child-2", turn: { id: "child-turn-2" } } });
  request("child-1", "child-turn-1", 8000, 2);
  request("child-2", "child-turn-2", 5000);
  request("child-2", "child-turn-2", 6000);
  request("child-unknown", "child-turn-x", 9000);
  write({ method: "item/completed", params: { threadId: "child-1", turnId: "child-turn-1", item: { type: "agentMessage", id: "child-msg-1", text: "Summary." } } });
  const wait = { type: "collabAgentToolCall", id: "wait-1", tool: "wait", status: "completed", senderThreadId: threadId, receiverThreadIds: ["child-1"], agentsStates: { "child-1": { status: "completed", message: "Summary." } } };
  parent("item/started", { ...wait, status: "inProgress", agentsStates: {} });
  parent("item/completed", wait);
  parent("item/completed", { type: "subAgentActivity", id: "activity-completed", kind: "completed", agentThreadId: "child-2", agentPath: "/root/review", model: "gpt-5.6-luna" });
  request("child-2", "child-turn-2", 7000);
  request(threadId, turnId, 15000);
};
const followUp = (threadId, turnId) => {
  const parent = (method, item) => write({ method, params: { threadId, turnId, item } });
  parent("item/completed", { type: "collabAgentToolCall", id: "send-1", tool: "sendInput", status: "completed", senderThreadId: threadId, receiverThreadIds: ["child-1"], prompt: "One more check.", model: null, agentsStates: { "child-1": { status: "running", message: null } } });
  parent("item/completed", { type: "subAgentActivity", id: "activity-old", kind: "interacted", agentThreadId: "child-old", agentPath: "/root/old", model: "gpt-5.6-luna" });
  parent("item/completed", { type: "collabAgentToolCall", id: "spawn-3", tool: "spawnAgent", status: "completed", senderThreadId: threadId, receiverThreadIds: ["child-3"], prompt: "Check the tests.", model: "gpt-5.6-luna", agentsStates: { "child-3": { status: "running", message: null } } });
  request("child-1", "child-turn-3", 9000);
  request(threadId, turnId, 21000);
  setTimeout(() => {
    usage.set("child-old", { input: 500000, cached: 400000, written: 50000, output: 5000, prompt: 4000 });
    request("child-old", "child-turn-old", 4000);
    request("child-3", "child-turn-4", 3000);
  }, 300);
};
const replies = new Map();
const ask = (method, params) => new Promise((done) => {
  const id = "ask-" + (replies.size + 1);
  replies.set(id, done);
  write({ id, method, params });
});
const readAgent = (threadId, turnId) =>
  ask("item/tool/call", { threadId, turnId, callId: "read-" + replies.size, namespace: "openbot", tool: "read_agent", arguments: {} })
    .then((result) => (result && result.success ? JSON.parse(result.contentItems[0].text).id : "refused"));
const consent = (threadId, turnId) =>
  ask("mcpServer/elicitation/request", { threadId, turnId, serverName: "probe", mode: "form", message: 'Allow the probe MCP server to run tool "echo"?', requestedSchema: { type: "object", properties: {} }, _meta: { codex_approval_kind: "mcp_tool_call", persist: ["always"] } })
    .then((result) => result?.action ?? "refused");
const resumeHelper = async (threadId, turnId) => {
  const start = (child, id) => write({ method: "turn/started", params: { threadId: child, turn: { id } } });
  const finish = (child, id) => write({ method: "turn/completed", params: { threadId: child, turn: { id, status: "completed" } } });
  const activity = (kind) => write({ method: "item/completed", params: { threadId, turnId, item: { type: "subAgentActivity", id: "resume-" + kind, kind, agentThreadId: "child-2", agentPath: "/root/review" } } });
  start("child-2", "resumed-1");
  const resumed = await readAgent("child-2", "resumed-1");
  const approval = await consent("child-2", "resumed-1");
  const earlierTurn = await readAgent("child-2", "child-turn-2");
  const earlierApproval = await consent("child-2", "child-turn-2");
  activity("interacted");
  finish("child-2", "resumed-1");
  const helperEnded = await readAgent("child-2", "resumed-1");
  activity("completed");
  start("child-2", "resumed-2");
  const resumedAgain = await readAgent("child-2", "resumed-2");
  activity("completed");
  const parentEnded = await readAgent("child-2", "resumed-2");
  const endedApproval = await consent("child-2", "resumed-2");
  finish("child-2", "resumed-2");
  start("child-unknown", "child-turn-x");
  const unknown = await readAgent("child-unknown", "child-turn-x");
  write({ method: "thread/closed", params: { threadId: "child-2" } });
  start("child-2", "resumed-3");
  const closed = await readAgent("child-2", "resumed-3");
  const results = { resumed, approval, earlierTurn, earlierApproval, helperEnded, resumedAgain, parentEnded, endedApproval, unknown, closed };
  write({ method: "item/completed", params: { threadId, turnId, item: { type: "agentMessage", id: "message-" + turnId, text: "Access: " + JSON.stringify(results), phase: "final_answer" } } });
  finish(threadId, turnId);
};
const interrupted = new Set();
const save = (path, value) => {
  fs.writeFileSync(path + ".tmp", JSON.stringify(value));
  fs.renameSync(path + ".tmp", path);
};
const handOver = async (threadId, turnId, order) => {
  const start = (child, id) => write({ method: "turn/started", params: { threadId: child, turn: { id } } });
  const finish = (child, id, status = "completed") => write({ method: "turn/completed", params: { threadId: child, turn: { id, status } } });
  const item = (item) => write({ method: "item/completed", params: { threadId, turnId, item } });
  const helper = order === "sent-input" ? "child-1" : order === "older-work" ? "helper-long-work" : "helper-" + order;
  const activity = (kind) => item({ type: "subAgentActivity", id: order + "-" + kind, kind, agentThreadId: helper, agentPath: "/root/" + order });
  const endParent = async () => {
    item({ type: "agentMessage", id: "message-" + turnId, text: "The helper goes on.", phase: "final_answer" });
    finish(threadId, turnId);
    while (!fs.existsSync(${JSON.stringify(handOverPath)} + "-" + order + "-ended")) await new Promise((done) => setTimeout(done, 25));
  };
  const endWork = (status) => {
    finish(helper, helper + "-work", status);
    activity("completed");
  };
  const next = order + "-next";
  if (order === "sent-input") {
    item({ type: "collabAgentToolCall", id: order, tool: "sendInput", status: "completed", senderThreadId: threadId, receiverThreadIds: [helper], prompt: "Go on.", model: null, agentsStates: { [helper]: { status: "completed", message: "Summary." } } });
    start(helper, next);
    await endParent();
  } else {
    if (order !== "older-work") {
      activity("started");
      start(helper, helper + "-work");
      while ((await readAgent(helper, helper + "-work")) === "refused") await new Promise((done) => setTimeout(done, 25));
    }
    if (order === "long-work") return endParent();
    activity("interacted");
    if (order === "queued") {
      endWork();
      start(helper, next);
      await endParent();
    } else {
      await endParent();
      endWork(order === "stopped" ? "interrupted" : "completed");
      start(helper, next);
    }
  }
  const read = await readAgent(helper, next);
  const approval = await consent(helper, next);
  request(helper, next, 2000);
  const path = ${JSON.stringify(handOverPath)} + "-" + order;
  save(path + "-works", { turnId });
  while (!fs.existsSync(path + "-checked") && !interrupted.has(next)) await new Promise((done) => setTimeout(done, 25));
  if (!interrupted.has(next)) finish(helper, next);
  const ended = await readAgent(helper, next);
  save(path, { read, approval, ended, end: interrupted.has(next) ? "stopped" : "completed" });
};
const endInParentTurn = async (threadId, turnId) => {
  const helper = "helper-ends-early";
  const path = ${JSON.stringify(handOverPath)} + "-ends-early";
  const start = (id) => write({ method: "turn/started", params: { threadId: helper, turn: { id } } });
  const finish = (id, status) => write({ method: "turn/completed", params: { threadId: helper, turn: { id, status } } });
  const activity = (kind) => write({ method: "item/completed", params: { threadId, turnId, item: { type: "subAgentActivity", id: "early-" + kind, kind, agentThreadId: helper, agentPath: "/root/ends_early" } } });
  const reads = [];
  const check = async (step) => {
    save(path + "-" + step, { turnId });
    while (!fs.existsSync(path + "-" + step + "-checked")) await new Promise((done) => setTimeout(done, 25));
  };
  activity("started");
  start("early-1");
  while ((await readAgent(helper, "early-1")) === "refused") await new Promise((done) => setTimeout(done, 25));
  finish("early-1", "failed");
  start("early-2");
  reads.push(await readAgent(helper, "early-2"));
  activity("interrupted");
  await check("interrupted");
  reads.push(await readAgent(helper, "early-2"));
  finish("early-2", "interrupted");
  start("early-3");
  reads.push(await readAgent(helper, "early-3"));
  finish("early-3", "failed");
  await check("failed");
  start("early-4");
  reads.push(await readAgent(helper, "early-4"));
  finish("early-4", "completed");
  await check("completed");
  save(path, reads);
  write({ method: "item/completed", params: { threadId, turnId, item: { type: "agentMessage", id: "message-" + turnId, text: "Done.", phase: "final_answer" } } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
};
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize": return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-6-luna", displayName: "GPT-6 Luna" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": return write({ id: message.id, result: { thread: { id: "thread-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = "turn-" + (++turns);
      const input = JSON.stringify(params.input);
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      if (input.includes(${JSON.stringify(THREAD_TITLE_MARKER)})) {
        write({ method: "item/completed", params: { threadId: params.threadId, turnId, item: { type: "agentMessage", id: "message-" + turnId, text: '{"title":"Work"}', phase: "final_answer" } } });
        return write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "completed" } } });
      }
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      const order = /hand over ([a-z-]+)/.exec(input)?.[1];
      if (order) return void handOver(params.threadId, turnId, order);
      if (input.includes("end the helper early")) return void endInParentTurn(params.threadId, turnId);
      if (input.includes("resume the helper")) return void resumeHelper(params.threadId, turnId);
      if (input.includes("use subagents")) runSubagents(params.threadId, turnId);
      else if (input.includes("follow up")) followUp(params.threadId, turnId);
      else request(params.threadId, turnId, 20000);
      setTimeout(() => {
        write({ method: "item/completed", params: { threadId: params.threadId, turnId, item: { type: "agentMessage", id: "message-" + turnId, text: "Done.", phase: "final_answer" } } });
        write({ method: "turn/completed", params: { threadId: params.threadId, turn: { id: turnId, status: "completed" } } });
      }, input.includes("follow up") ? 800 : 50);
      return;
    }
    case "turn/interrupt": {
      interrupted.add(params.turnId);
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
      else replies.get(message.id)?.(message.result);
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

const RATES: Record<string, { input: number; cached: number; cacheWrite: number; output: number }> = {
  "gpt-6-luna": { input: 0.1, cached: 0.01, cacheWrite: 0.125, output: 0.5 },
  "gpt-5.6-luna": { input: 0.2, cached: 0.02, cacheWrite: 0.25, output: 1.2 },
};

interface Expected {
  source: string;
  model: string;
  tokens: UsageTokens;
  cost: number;
}

function request(source: string, model: string, prompt: number, previousPrompt: number): Expected {
  const cachedInput = Math.min(previousPrompt, prompt);
  const cacheCreation = Math.floor((prompt - cachedInput) / 2);
  const tokens = { uncachedInput: prompt - cachedInput - cacheCreation, cachedInput, cacheCreation, output: 100 };
  const rates = RATES[model];
  assert.ok(rates);
  const cost =
    (tokens.uncachedInput * rates.input +
      tokens.cachedInput * rates.cached +
      tokens.cacheCreation * rates.cacheWrite +
      tokens.output * rates.output) /
    1_000_000;
  return { source, model, tokens, cost };
}

interface UsageRecord {
  agentId: string;
  threadId: string;
  model: string;
  tokens: UsageTokens;
  cost: number | null;
}

interface HelperAccess {
  read: string;
  approval: string;
  ended: string;
  end: string;
  working: boolean;
  usage: number;
  row: string | undefined;
}

const report: {
  subagentTurn?: { turnId: string; records: UsageRecord[]; expected: Expected[] };
  laterTurn?: { turnId: string; records: UsageRecord[] };
  followUpTurn?: { turnId: string; records: UsageRecord[]; expected: Expected[] };
  childCounters?: Record<string, UsageTokens>;
  analytics?: { estimatedCostUsd: number | null; processedTokens: number; unpricedRecords: number };
  helperAccess?: Record<string, string>;
  accessAfterParentTurn?: Record<string, HelperAccess>;
  endsInParentTurn?: string[];
  passed: boolean;
  error?: string;
} = { passed: false };

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
const database = new OpenBotDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const agents = new AgentService({
  store,
  mailbox,
  browser,
  preferredProvider: "codex",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
});
const workingTurn = (agentId: string) =>
  agents.getRuntimeSnapshot().subagentTurns?.find((turn) => turn.agentId === agentId)?.turnId ?? null;
const approvalCards: { threadId: string; turnId: string }[] = [];
agents.on("event", (event) => {
  if (event.type !== "prompt") return;
  approvalCards.push({ threadId: event.threadId, turnId: event.turnId });
  const answers = { [MCP_ELICITATION_DECISION_QUESTION_ID]: ["Allow once"] };
  runCauseEffect(agents.respondToPrompt({ requestId: event.requestId, answers })).catch((error: unknown) => {
    report.error = `The approval answer failed: ${String(error)}`;
  });
});
let connection: DatabaseSync | null = null;
const sqlite = () => {
  connection ??= new DatabaseSync(database.path);
  return connection;
};
const closeReader = () => connection?.close();

function records(turnId: string): UsageRecord[] {
  return sqlite()
    .prepare(
      `SELECT r.agent_id, s.thread_id, r.model, r.tokens_json, r.estimated_cost_usd
       FROM agent_usage_records r JOIN projection_provider_sessions s ON s.id = r.session_id
       WHERE r.turn_id = ? ORDER BY r.recorded_at, r.rowid`,
    )
    .all(turnId)
    .map((row) => ({
      agentId: String(row.agent_id),
      threadId: String(row.thread_id),
      model: String(row.model),
      tokens: decodeUsageTokens(JSON.parse(String(row.tokens_json))),
      cost: typeof row.estimated_cost_usd === "number" ? row.estimated_cost_usd : null,
    }));
}

function turnsOf(threadId: string): string[] {
  return sqlite()
    .prepare(
      `SELECT a.turn_id FROM agent_usage_activity a JOIN projection_provider_sessions s ON s.id = a.session_id
       WHERE a.kind = 'turn' AND s.thread_id = ? ORDER BY a.occurred_at, a.rowid`,
    )
    .all(threadId)
    .map((row) => String(row.turn_id));
}

function childCounters(agentId: string): Record<string, UsageTokens> {
  return Object.fromEntries(
    sqlite()
      .prepare("SELECT counter_id, tokens_json FROM agent_usage_checkpoints WHERE agent_id = ? AND counter_id LIKE ?")
      .all(agentId, "%:codex:subagent:%")
      .map((row) => {
        const { reportedCost: _cost, ...tokens } = JSON.parse(String(row.tokens_json));
        return [String(row.counter_id).replace(/^.*:codex:subagent:/u, ""), decodeUsageTokens(tokens)];
      }),
  );
}

function sumTokens(entries: readonly { tokens: UsageTokens }[]): number {
  return entries.reduce(
    (sum, { tokens }) =>
      sum +
      (tokens.uncachedInput ?? 0) +
      (tokens.cachedInput ?? 0) +
      (tokens.cacheCreation ?? 0) +
      (tokens.output ?? 0),
    0,
  );
}

function idle(agentId: string): boolean {
  return agents
    .listQueue(agentId)
    .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status));
}

try {
  await runCauseEffect(agents.initialize());
  const agent = await runCauseEffect(
    agents.createAgent({
      name: "Subagents",
      description: "Checks Codex subagent usage.",
      avatarSeed: "subagents",
      avatarHue: null,
      initialMessage: "Please use subagents for a summary.",
    }),
  );
  assert.equal(agent.model, "gpt-6-luna", "The check prices GPT-6 Luna.");
  const chatThread = await waitFor(
    "the agent's own thread",
    () => store.list().find((a) => a.id === agent.id)?.threadId,
  );
  const subagentTurn = await waitFor("the subagent turn", () => turnsOf(chatThread)[0]);
  await waitFor(
    "the subagent turn to end",
    () => new Set(records(subagentTurn).map((record) => record.model)).size === 2 && idle(agent.id),
  );

  const expected = [
    request("parent", "gpt-6-luna", 12000, 0),
    request("child-1 (parent model)", "gpt-6-luna", 8000, 0),
    request("child-2 (own model)", "gpt-5.6-luna", 5000, 0),
    request("child-2 (own model)", "gpt-5.6-luna", 6000, 5000),
    request("child-2 after it ended", "gpt-5.6-luna", 7000, 6000),
    request("parent", "gpt-6-luna", 15000, 12000),
  ];
  const got = records(subagentTurn);
  report.subagentTurn = { turnId: subagentTurn, records: got, expected };
  for (const record of got) {
    assert.equal(record.agentId, agent.id, "Each record belongs to the parent agent.");
    assert.equal(record.threadId, chatThread, "Each record belongs to the parent thread.");
  }
  for (const model of Object.keys(RATES)) {
    const want = expected.filter((entry) => entry.model === model);
    const have = got.filter((record) => record.model === model);
    assert.equal(sumTokens(have), sumTokens(want), `${model}: each parent and child request counts once`);
    const cost = have.reduce((sum, record) => sum + (record.cost ?? Number.NaN), 0);
    const wantCost = want.reduce((sum, entry) => sum + entry.cost, 0);
    assert.ok(Math.abs(cost - wantCost) < 1e-12, `${model}: cost ${cost} is not ${wantCost}`);
  }

  const counters = childCounters(agent.id);
  report.childCounters = counters;
  assert.deepEqual(Object.keys(counters).sort(), ["child-1", "child-2"], "Only known subagents have a counter.");
  for (const [child, prompts] of [
    ["child-1", expected.slice(1, 2)],
    ["child-2", expected.slice(2, 5)],
  ] as const) {
    const counter = counters[child];
    assert.ok(counter);
    assert.equal(sumTokens([{ tokens: counter }]), sumTokens(prompts), `${child}: the counter has all its requests`);
  }

  const later = await runCauseEffect(agents.sendMessage({ agentId: agent.id, text: "Thanks." }));
  assert.ok(later.deliveries[0]?.id);
  const laterTurn = await waitFor("the later turn", () => turnsOf(chatThread)[1]);
  await waitFor("the later turn to end", () => records(laterTurn).length >= 1 && idle(agent.id));
  const laterRecords = records(laterTurn);
  report.laterTurn = { turnId: laterTurn, records: laterRecords };
  assert.equal(laterRecords.length, 1, "A later turn without subagents records only its own request.");
  assert.deepEqual(laterRecords[0]?.tokens, request("parent", "gpt-6-luna", 20000, 15000).tokens);
  assert.deepEqual(childCounters(agent.id), counters, "The subagent counters do not change in a later turn.");

  const followUpReceipt = await runCauseEffect(agents.sendMessage({ agentId: agent.id, text: "Please follow up." }));
  assert.ok(followUpReceipt.deliveries[0]?.id);
  const followUpTurn = await waitFor("the follow-up turn", () => turnsOf(chatThread)[2]);
  const followUpExpected = [
    request("child-1 again, model from the parent turn", "gpt-6-luna", 9000, 8000),
    request("older child, only its newest request", "gpt-5.6-luna", 4000, 4000),
    request("new child in the follow-up turn", "gpt-5.6-luna", 3000, 0),
    request("parent", "gpt-6-luna", 21000, 20000),
  ];
  const ownModel = (entries: readonly { model: string; tokens: UsageTokens }[]) =>
    sumTokens(entries.filter((entry) => entry.model === "gpt-5.6-luna"));
  await waitFor(
    "the follow-up turn to end",
    () => idle(agent.id) && ownModel(records(followUpTurn)) >= ownModel(followUpExpected),
  );
  const followUpRecords = records(followUpTurn);
  report.followUpTurn = { turnId: followUpTurn, records: followUpRecords, expected: followUpExpected };
  for (const model of Object.keys(RATES))
    assert.equal(
      sumTokens(followUpRecords.filter((record) => record.model === model)),
      sumTokens(followUpExpected.filter((entry) => entry.model === model)),
      `${model}: a child used again counts its new requests, and an older child does not count its old total`,
    );
  assert.deepEqual(childCounters(agent.id)["child-2"], counters["child-2"], "child-2 does not change.");
  assert.deepEqual(records(subagentTurn), got, "The subagent turn keeps its records.");

  const today = new Date().toISOString().slice(0, 10);
  const analytics = agents.getAnalytics({ agentId: agent.id, startDate: today, endDate: today, timeZone: "UTC" });
  report.analytics = {
    estimatedCostUsd: analytics.totals.estimatedCostUsd,
    processedTokens: analytics.totals.processedTokens,
    unpricedRecords: analytics.totals.unpricedRecords,
  };
  const all = [...got, ...laterRecords, ...followUpRecords];
  assert.equal(analytics.totals.unpricedRecords, 0, "Every record is priced.");
  assert.equal(analytics.totals.processedTokens, sumTokens(all), "Usage counts parent and subagent tokens once.");
  const cost = all.reduce((sum, record) => sum + (record.cost ?? 0), 0);
  assert.ok(
    analytics.totals.estimatedCostUsd !== null && Math.abs(analytics.totals.estimatedCostUsd - cost) < 1e-12,
    "The cost estimate includes the subagents once.",
  );

  await runCauseEffect(agents.sendMessage({ agentId: agent.id, text: "Please resume the helper." }));
  await waitFor("the resumed helper's turn to end", () => approvalCards.length > 0 && idle(agent.id));
  const { messages } = await runCauseEffect(agents.readConversation(agent.id));
  const accessMessage = messages.find(({ text }) => text.startsWith("Access: "));
  assert.ok(accessMessage, "The resumed helper reports its access.");
  const access: Record<string, string> = JSON.parse(accessMessage.text.slice("Access: ".length));
  report.helperAccess = access;
  assert.deepEqual(
    access,
    {
      resumed: agent.id,
      approval: "accept",
      earlierTurn: "refused",
      earlierApproval: "decline",
      helperEnded: "refused",
      resumedAgain: agent.id,
      parentEnded: "refused",
      endedApproval: "decline",
      unknown: "refused",
      closed: "refused",
    },
    "A resumed helper uses OpenBot tools at once, and only during its own turn.",
  );
  assert.deepEqual(
    approvalCards,
    [{ threadId: chatThread, turnId: accessMessage.turnId }],
    "The approval card shows in the current parent turn.",
  );

  const accessAfterParentTurn: Record<string, HelperAccess> = {};
  report.accessAfterParentTurn = accessAfterParentTurn;
  for (const order of ["message-first", "queued", "sent-input", "long-work", "older-work", "stopped"]) {
    await runCauseEffect(agents.sendMessage({ agentId: agent.id, text: `Please hand over ${order}.` }));
    await waitFor(`the parent turn of ${order} to end`, () => idle(agent.id));
    writeFileSync(`${handOverPath}-${order}-ended`, "");
    if (order === "long-work") continue;
    const path = `${handOverPath}-${order}`;
    await waitFor(`the helper of ${order} to work`, () => existsSync(`${path}-works`));
    const { turnId }: { turnId: string } = JSON.parse(readFileSync(`${path}-works`, "utf8"));
    const working = workingTurn(agent.id) === turnId;
    if (order !== "stopped") await waitFor(`the usage of ${order}`, () => records(turnId).length > 0);
    const usage = sumTokens(records(turnId));
    if (order === "sent-input" || order === "message-first") await runCauseEffect(agents.interrupt(agent.id, turnId));
    else writeFileSync(`${path}-checked`, "");
    await waitFor(`the helper of ${order} to end`, () => existsSync(path));
    await waitFor(`the chat to be idle after ${order}`, () => workingTurn(agent.id) === null);
    const row = (await runCauseEffect(agents.readConversation(agent.id))).messages
      .find(({ id }) => id === `${turnId}:subagents`)
      ?.subagents?.at(-1)?.status;
    accessAfterParentTurn[order] = { ...JSON.parse(readFileSync(path, "utf8")), working, usage, row };
  }
  const goesOn = { read: agent.id, approval: "accept", ended: "refused", working: true, usage: 2100 };
  const finished = { ...goesOn, end: "completed", row: "completed" };
  const stopped = { ...goesOn, end: "stopped", row: "stopped" };
  assert.deepEqual(
    accessAfterParentTurn,
    {
      "message-first": stopped,
      queued: finished,
      "sent-input": stopped,
      "older-work": { ...finished, row: undefined },
      stopped: {
        read: "refused",
        approval: "decline",
        ended: "refused",
        end: "completed",
        working: false,
        usage: 0,
        row: "stopped",
      },
    },
    "A resumed helper keeps its tools after its parent turn ends, shows as working and can be stopped.",
  );

  await runCauseEffect(agents.sendMessage({ agentId: agent.id, text: "Please end the helper early." }));
  const endsInParentTurn: string[] = [];
  report.endsInParentTurn = endsInParentTurn;
  for (const step of ["interrupted", "failed", "completed"]) {
    const path = `${handOverPath}-ends-early-${step}`;
    await waitFor(`the ${step} helper turn`, () => existsSync(path));
    const { turnId }: { turnId: string } = JSON.parse(readFileSync(path, "utf8"));
    await waitFor(`the ${step} helper to show as ended`, () => workingTurn(agent.id) === null);
    assert.equal(idle(agent.id), false, "The parent turn still works.");
    const rows = (await runCauseEffect(agents.readConversation(agent.id))).messages.find(
      ({ id }) => id === `${turnId}:subagents`,
    )?.subagents;
    endsInParentTurn.push(String(rows?.map(({ status }) => status)));
    writeFileSync(`${path}-checked`, "");
  }
  await waitFor("the parent turn to end after its helper", () => idle(agent.id));
  assert.deepEqual(
    endsInParentTurn,
    ["stopped", "failed", "completed"],
    "A helper that ended does not show as working.",
  );
  assert.deepEqual(
    JSON.parse(readFileSync(`${handOverPath}-ends-early`, "utf8")),
    [agent.id, "refused", agent.id, agent.id],
    "A helper that the agent interrupted has no tools until it resumes.",
  );
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await runCauseEffect(agents.stop()).catch(() => {});
  closeReader();
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
