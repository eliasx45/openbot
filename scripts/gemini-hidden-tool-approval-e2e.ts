import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import { completeLines } from "./complete-lines";
import { linkedServerSender } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.openbot-build/gemini-hidden-tool-approval-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-hidden-tool-approval-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const install = join(root, "antigravity", "1.5.14");
const fakeAgy = join(install, "bin", "antigravity");
const logPath = join(root, "agy.jsonl");
const geminiHome = join(home, ".gemini");
const DEADLINE_WAIT_MS = 70_000;

process.env.HOME = home;
process.env.GEMINI_HOME = geminiHome;
process.env.OPENBOT_ANTIGRAVITY_PATH = fakeAgy;
process.env.FAKE_AGY_LOG = logPath;
process.env.FAKE_AGY_FLAGS = root;
mkdirSync(home, { recursive: true });

const sendRequest = globalThis.fetch;
globalThis.fetch = Object.assign(
  (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (!url.hostname.endsWith("googleapis.com")) return sendRequest(input, init);
    return Promise.reject(new Error("This check sends nothing to Google."));
  },
  { preconnect: sendRequest.preconnect },
);

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");

const FAKE_AGY = `#!/usr/bin/env node
if (process.argv[2] === "--version") {
  process.stdout.write("1.5.14\\n");
  process.exit(0);
}
if (process.argv[2] === "-p") process.exit(0);
const fs = require("node:fs");
const path = require("node:path");
const NL = String.fromCharCode(10);
const log = (entry) => fs.appendFileSync(process.env.FAKE_AGY_LOG, JSON.stringify(entry) + NL);
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + NL);
const MODEL = "gemini-3-pro";
const setup = (sessionId) => ({ sessionId, models: { availableModels: [{ modelId: MODEL, name: "Gemini 3 Pro" }], currentModelId: MODEL } });
const servers = new Map();
let sessions = 0;
let ids = 0;
async function post(server, session, body) {
  const response = await fetch(server.url, {
    method: "POST",
    headers: {
      ...Object.fromEntries((server.headers || []).map((header) => [header.name, header.value])),
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      ...(session ? { "mcp-session-id": session } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  const data = text.split(NL).filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5)));
  const answer = data.find((entry) => entry.id === body.id) || (text.startsWith("{") ? JSON.parse(text) : null);
  return { session: response.headers.get("mcp-session-id") || session, answer };
}
async function connect(server) {
  const { session } = await post(server, null, { jsonrpc: "2.0", id: ++ids, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "agy", version: "1" } } });
  await post(server, session, { jsonrpc: "2.0", method: "notifications/initialized" });
  return session;
}
async function run(server, plan, call) {
  const session = await connect(server);
  for (let attempt = 1; ; attempt += 1) {
    const { answer } = await post(server, session, { jsonrpc: "2.0", id: ++ids, method: "tools/call", params: { name: "tool_call", arguments: call } });
    const result = answer && answer.result;
    const text = result ? result.content.map((item) => item.text || "").join("") : JSON.stringify(answer);
    log({ plan: plan.id, tool: call.name, attempt, isError: Boolean(result && result.isError), text });
    if (!text.includes('"status":"waiting"') || plan.stopAfterWaiting) return;
    while (plan.flag && !fs.existsSync(path.join(process.env.FAKE_AGY_FLAGS, plan.flag))) await new Promise((done) => setTimeout(done, 25));
  }
}
async function prompt(message, params) {
  const text = params.prompt.map((block) => block.text || "").join("");
  const match = [...text.matchAll(/<<PLAN(.*?)PLAN>>/g)].at(-1);
  if (match) {
    const plan = JSON.parse(match[1]);
    const server = servers.get(params.sessionId).find((entry) => entry.name === "openbot");
    for (const group of plan.calls) await Promise.all(group.map((call) => run(server, plan, call)));
  }
  write({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } } } });
  write({ id: message.id, result: { stopReason: "end_turn" } });
}
function handle(message) {
  const params = message.params || {};
  if (message.id === undefined || !message.method) return;
  if (message.method === "initialize")
    return write({ id: message.id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true, mcpCapabilities: { http: true }, sessionCapabilities: { resume: {} } } } });
  if (message.method === "session/new" || message.method === "session/resume" || message.method === "session/load") {
    const sessionId = params.sessionId || "agy-" + process.pid + "-" + ++sessions;
    servers.set(sessionId, params.mcpServers || []);
    return write({ id: message.id, result: setup(sessionId) });
  }
  if (message.method === "session/prompt") return void prompt(message, params).catch((error) => {
    log({ failure: String(error && error.stack) });
    write({ id: message.id, error: { code: -32603, message: String(error) } });
  });
  write({ id: message.id, result: {} });
}
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf(NL)) >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (line.trim()) handle(JSON.parse(line));
  }
});
setInterval(() => {}, 1000);
`;

interface HiddenCall {
  name: string;
  arguments: { q: string };
}

interface Plan {
  id: string;
  calls: HiddenCall[][];
  flag?: string;
  stopAfterWaiting?: true;
}

interface ToolAnswer {
  plan: string;
  tool: string;
  attempt: number;
  isError: boolean;
  text: string;
}

interface Card {
  requestId: string | number;
  agentId: string;
  reason: string | null;
}

const report: {
  scenarios: { name: string; answers: ToolAnswer[]; passed: boolean }[];
  passed: boolean;
  error?: string;
} = { scenarios: [], passed: false };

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

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

function answers(plan: string): ToolAnswer[] {
  if (!existsSync(logPath)) return [];
  const entries: (Partial<ToolAnswer> & { failure?: string })[] = completeLines(readFileSync(logPath, "utf8"))
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const failure = entries.find((entry) => entry.failure)?.failure;
  if (failure) throw new Error(failure);
  return entries.filter((entry): entry is ToolAnswer => entry.plan === plan);
}

const toolRuns: { tool: string; q: string }[] = [];
const runsOf = (q: string) => toolRuns.filter((run) => run.q === q).length;
const notes = createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  if (request.method !== "POST") {
    response.writeHead(405).end();
    return;
  }
  const message = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (message.id === undefined) {
    response.writeHead(202).end();
    return;
  }
  let result: object = {};
  if (message.method === "initialize")
    result = {
      protocolVersion: message.params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "notes", version: "1" },
    };
  if (message.method === "tools/list")
    result = {
      tools: ["search", "send"].map((name) => ({
        name,
        description: name,
        inputSchema: { type: "object", properties: { q: { type: "string" } } },
      })),
    };
  if (message.method === "tools/call") {
    toolRuns.push({ tool: message.params.name, q: message.params.arguments.q });
    result = { content: [{ type: "text", text: `ran ${message.params.name} ${message.params.arguments.q}` }] };
  }
  response.writeHead(200, { "content-type": "application/json", "mcp-session-id": "notes-session" });
  response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
});
await new Promise<void>((ready) => notes.listen(0, "127.0.0.1", ready));
const address = notes.address();
assert.ok(address && typeof address === "object");

await mkdir(join(install, "bin"), { recursive: true });
await writeFile(fakeAgy, FAKE_AGY, { mode: 0o755 });
await mkdir(join(geminiHome, "antigravity-acp"), { recursive: true });
await writeFile(
  join(geminiHome, "antigravity-acp", "antigravity-oauth-token"),
  JSON.stringify({
    token: {
      access_token: "fake-access-token",
      token_type: "Bearer",
      refresh_token: "fake-refresh",
      expiry: new Date(Date.now() + 3_600_000).toISOString(),
    },
    auth_method: "consumer",
    id_token_email: "",
  }),
  { mode: 0o600 },
);

const automatic = new Set<string>();
const database = new OpenBotDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const agents = new AgentService({
  store,
  mailbox,
  browser,
  preferredProvider: "antigravity",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "antigravity"),
  approvalAutomation: {
    autoApproves: (agentId) => automatic.has(agentId),
    set: () => Effect.succeed({ defaultAutoApprove: false, autoApproveOverrides: {} }),
  },
});
const cards: Card[] = [];
const closed = new Set<string | number>();
agents.on("event", (event) => {
  if (event.type === "approval")
    cards.push({
      requestId: event.approval.requestId,
      agentId: event.approval.agentId,
      reason: event.approval.reason,
    });
  if (event.type === "agent-input-resolved") closed.add(event.requestId);
});
const cardsOf = (agentId: string) => cards.filter((card) => card.agentId === agentId);
const openCardsOf = (agentId: string) => cardsOf(agentId).filter((card) => !closed.has(card.requestId));
const respond = (card: Card, decision: "accept" | "decline", scope?: "request") =>
  runCauseEffect(agents.respondToApproval({ requestId: card.requestId, decision, ...(scope ? { scope } : {}) }));

async function createAgent(name: string) {
  const agent = await runCauseEffect(
    agents.createAgent({
      name,
      description: "Checks approval cards of hidden tools.",
      avatarSeed: name.toLowerCase().replaceAll(" ", "-"),
      avatarHue: null,
      initialMessage: "Hello.",
    }),
  );
  await waitFor(`${name}: the first turn`, () => idle(agent.id));
  return agent.id;
}

const idle = (agentId: string) =>
  agents
    .listQueue(agentId)
    .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status));

const search = (q: string): HiddenCall => ({ name: "notes.search", arguments: { q } });
const send = (q: string): HiddenCall => ({ name: "notes.send", arguments: { q } });

async function start(agentId: string, plan: Plan) {
  await runCauseEffect(agents.sendMessage({ agentId, text: `<<PLAN${JSON.stringify(plan)}PLAN>>` }));
}

const waitingAnswers = (plan: string, count = 1) =>
  waitFor(
    `${plan}: the deadline answer`,
    () => {
      const waiting = answers(plan).filter((answer) => answer.text.includes('"status":"waiting"'));
      return waiting.length >= count && waiting;
    },
    DEADLINE_WAIT_MS,
  );

const finalAnswers = (plan: string, count = 1) =>
  waitFor(`${plan}: the final answer`, () => {
    const final = answers(plan).filter((answer) => !answer.text.includes('"status":"waiting"'));
    return final.length >= count && final;
  });

function onlyCard(agentId: string): Card {
  const [card, ...others] = cardsOf(agentId);
  assert.ok(card);
  assert.equal(others.length, 0, "a second card showed");
  assert.equal(openCardsOf(agentId).length, 1, "the card closed at the deadline");
  return card;
}

const scenarios: Record<string, (agentId: string, id: string) => Promise<void>> = {
  "an Allow after the deadline runs the tool one time": async (agentId, id) => {
    await start(agentId, { id, calls: [[search(id)]] });
    const [waiting] = await waitingAnswers(id);
    assert.equal(waiting?.isError, false, "the deadline answer counts as a failed step");
    assert.match(waiting.text, /openbot\.tool_call again now with the same name and arguments/u);
    assert.equal(runsOf(id), 0, "the tool ran with no answer");
    await respond(onlyCard(agentId), "accept");
    const [final] = await finalAnswers(id);
    assert.equal(final?.text, `ran search ${id}`);
    assert.equal(runsOf(id), 1);
  },
  "an Allow between two calls goes to the next call": async (agentId, id) => {
    const flag = "call-again";
    await start(agentId, { id, calls: [[search(id)]], flag });
    await waitingAnswers(id);
    await respond(onlyCard(agentId), "accept");
    assert.equal(runsOf(id), 0, "the tool ran with no call that waits for it");
    writeFileSync(join(root, flag), "");
    const [final] = await finalAnswers(id);
    assert.equal(final?.text, `ran search ${id}`);
    assert.equal(cardsOf(agentId).length, 1, "the next call showed a new card");
    assert.equal(runsOf(id), 1);
  },
  "a Deny after the deadline does not run the tool": async (agentId, id) => {
    await start(agentId, { id, calls: [[search(id)]] });
    await waitingAnswers(id);
    await respond(onlyCard(agentId), "decline");
    const [final] = await finalAnswers(id);
    assert.equal(final?.isError, true);
    assert.match(final.text, /did not allow this MCP tool call/u);
    assert.equal(runsOf(id), 0);
  },
  "two hidden tools at the same time keep their own cards": async (agentId, id) => {
    await start(agentId, { id, calls: [[search(`${id}-a`), send(`${id}-b`)]] });
    await waitingAnswers(id, 2);
    const open = openCardsOf(agentId);
    assert.equal(cardsOf(agentId).length, 2);
    assert.equal(open.length, 2, "one hidden tool closed the card of the other");
    const sending = open.find((card) => card.reason?.includes("send"));
    const searching = open.find((card) => card.reason?.includes("search"));
    assert.ok(sending && searching);
    await respond(sending, "decline");
    await respond(searching, "accept");
    await finalAnswers(id, 2);
    assert.equal(runsOf(`${id}-a`), 1);
    assert.equal(runsOf(`${id}-b`), 0);
  },
  "the end of the turn closes the card": async (agentId, id) => {
    await start(agentId, { id, calls: [[search(id)]], stopAfterWaiting: true });
    await waitingAnswers(id);
    await waitFor(`${id}: the end of the turn`, () => idle(agentId));
    await waitFor(`${id}: the card to close`, () => openCardsOf(agentId).length === 0);
    assert.equal(cardsOf(agentId).length, 1);
    assert.equal(runsOf(id), 0);
  },
  "Allow for this request still covers the next call of the tool": async (agentId, id) => {
    await start(agentId, { id, calls: [[search(`${id}-a`)], [search(`${id}-b`)]] });
    await waitingAnswers(id);
    await respond(onlyCard(agentId), "accept", "request");
    await finalAnswers(id, 2);
    assert.equal(cardsOf(agentId).length, 1, "the next call of the tool asked again");
    assert.equal(runsOf(`${id}-a`), 1);
    assert.equal(runsOf(`${id}-b`), 1);
  },
  "automatic approval shows no card": async (agentId, id) => {
    automatic.add(agentId);
    await start(agentId, { id, calls: [[search(id)]] });
    const [final] = await finalAnswers(id);
    assert.equal(final?.attempt, 1);
    assert.equal(cardsOf(agentId).length, 0);
    assert.equal(runsOf(id), 1);
  },
  "a reply of the user in a task from a linked server runs no app tool": async (agentId, id) => {
    automatic.add(agentId);
    const sender = await linkedServerSender(store.mcpRoot, agentId);
    const task = await runCauseEffect(agents.startTask({ agentId, text: "Hello." }, sender));
    await waitFor(`${id}: the turn of the linked server`, () => idle(agentId));
    const text = `<<PLAN${JSON.stringify({ id, calls: [[search(id)]] })}PLAN>>`;
    await runCauseEffect(agents.sendMessage({ agentId, taskId: task.id, text }));
    const [final] = await finalAnswers(id);
    assert.equal(final?.isError, true, `the app tool answered: ${final?.text}`);
    assert.equal(cardsOf(agentId).length, 0);
    assert.equal(runsOf(id), 0, "the app tool ran in a task from a linked server");
  },
};

try {
  await runCauseEffect(agents.initialize());
  await runCauseEffect(
    agents.saveMcpServer({
      config: {
        id: "",
        name: "notes",
        transport: "http",
        enabled: true,
        url: `http://127.0.0.1:${address.port}/mcp`,
        headers: [],
        command: "",
        args: [],
        env: [],
        envPassthrough: [],
        workingDirectory: "",
      },
    }),
  );
  const ready: { name: string; id: string; agentId: string; run: (agentId: string, id: string) => Promise<void> }[] =
    [];
  for (const [index, [name, run]] of Object.entries(scenarios).entries())
    ready.push({ name, run, id: `plan-${index + 1}`, agentId: await createAgent(`Probe ${index + 1}`) });
  const results = await Promise.allSettled(ready.map(({ run, agentId, id }) => run(agentId, id)));
  const failures = results.flatMap((result, index) => {
    const scenario = ready[index];
    assert.ok(scenario);
    report.scenarios.push({
      name: scenario.name,
      answers: answers(scenario.id),
      passed: result.status === "fulfilled",
    });
    return result.status === "rejected" ? [`${scenario.name}: ${String(result.reason?.stack ?? result.reason)}`] : [];
  });
  assert.equal(failures.length, 0, failures.join("\n"));
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await runCauseEffect(agents.stop()).catch(() => {});
  database.close();
  notes.closeAllConnections();
  notes.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(
    `${report.passed ? "PASS" : "FAIL"} ${report.scenarios.filter(({ passed }) => passed).length} of ${report.scenarios.length} scenarios. Report: ${join(OUT, "report.json")}\n`,
  );
  if (report.error) process.stdout.write(`${report.error}\n`);
}
