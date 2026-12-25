import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS } from "@openbot/contracts/ipc";
import { Effect, Schema } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";
import type { AgentClient, DiagnosticOrigin } from "../src/backend/agent-client";
import type { AgentCliInfo } from "../src/backend/cli";
import type { AppServerNotification, AppServerRequest, RequestId, ResponseDecoder } from "../src/backend/protocol";
import { waitForProvider } from "./provider-fakes/host";

const OUT = resolve(import.meta.dirname, "../.openbot-build/acp-stale-turn-stop-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-acp-stale-stop-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeAgy = join(root, "antigravity", "1.5.15", "bin", "antigravity");
const QUEUED_MESSAGE = "Message that waits behind the stale turn.";
const HELD_MESSAGE = "Download the font.";
const LEAD_MESSAGE = "Lead the work.";

process.env.HOME = home;
process.env.GEMINI_HOME = join(home, ".gemini");
process.env.OPENBOT_ANTIGRAVITY_PATH = fakeAgy;
mkdirSync(home, { recursive: true });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../src/backend/openbot-database");
const { NO_PROVIDER_CREDENTIALS, requireProviderDriver } = await import("../src/backend/provider-drivers");

const FAKE_AGY = `#!/usr/bin/env node
const NL = String.fromCharCode(10);
if (process.argv[2] === "--version") { process.stdout.write("1.5.15" + NL); process.exit(0); }
const write = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + NL);
const models = { availableModels: [{ modelId: "gemini-flash", name: "gemini-flash" }], currentModelId: "gemini-flash" };
let sessions = 0;
const held = new Map();
function handle(message) {
  const params = message.params ?? {};
  if (message.method === "session/cancel" && held.has(params.sessionId)) {
    write({ id: held.get(params.sessionId), result: { stopReason: "cancelled" } });
    held.delete(params.sessionId);
  }
  if (message.id === undefined || !message.method) return;
  if (message.method === "initialize")
    return write({ id: message.id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} } } } });
  if (message.method === "session/new") return write({ id: message.id, result: { sessionId: "agy-" + process.pid + "-" + ++sessions, models } });
  if (message.method === "session/resume" || message.method === "session/load") return write({ id: message.id, result: { sessionId: params.sessionId, models } });
  if (message.method === "session/prompt") {
    const current = (params.prompt ?? []).map((block) => block.text ?? "").join(" ").split("--- current message ---").at(-1);
    if (current.includes(${JSON.stringify(LEAD_MESSAGE)})) return void held.set(params.sessionId, message.id);
    if (current.includes(${JSON.stringify(HELD_MESSAGE)})) {
      held.set(params.sessionId, message.id);
      return write({
        id: "permission-" + process.pid + "-" + message.id,
        method: "session/request_permission",
        params: {
          sessionId: params.sessionId,
          toolCall: { toolCallId: "font-" + message.id, title: "curl -O https://example.com/font.ttf", kind: "execute", status: "pending", rawInput: { command: "curl -O https://example.com/font.ttf" } },
          options: [
            { optionId: "allow", name: "Allow", kind: "allow_once" },
            { optionId: "reject", name: "Reject", kind: "reject_once" },
          ],
        },
      });
    }
    write({ method: "session/update", params: { sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done." } } } });
    return write({ id: message.id, result: { stopReason: "end_turn" } });
  }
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

const lostTurnEvents: { active: boolean; dropped: string[] } = { active: false, dropped: [] };

interface ClientEvents {
  notification: [notification: AppServerNotification];
  request: [request: AppServerRequest];
  exit: [error: Error];
  diagnostic: [message: string, origin?: DiagnosticOrigin];
}

const decodeTurnStarted = Schema.decodeUnknownSync(
  Schema.Struct({ threadId: Schema.String, turn: Schema.Struct({ id: Schema.String }) }),
);
const clients: AntigravityStandIn[] = [];
const toolAnswers = new Map<string, unknown>();
const turnClients = new Map<string, AntigravityStandIn>();
const turnSessions = new Map<string, string>();

class AntigravityStandIn extends EventEmitter<ClientEvents> implements AgentClient {
  readonly provider = "antigravity";
  readonly #real: AgentClient;
  #stopHangs = false;

  constructor(cli: AgentCliInfo) {
    super();
    clients.push(this);
    this.#real = requireProviderDriver("antigravity").createClient(cli, 10_000, NO_PROVIDER_CREDENTIALS);
    this.#real.on("notification", (notification) => {
      if (
        lostTurnEvents.active &&
        (notification.method === "turn/started" || notification.method === "turn/completed")
      ) {
        lostTurnEvents.dropped.push(notification.method);
        return;
      }
      if (notification.method === "turn/started") {
        const { threadId, turn } = decodeTurnStarted(notification.params);
        turnClients.set(turn.id, this);
        turnSessions.set(turn.id, threadId);
      }
      this.emit("notification", notification);
    });
    this.#real.on("request", (request) => this.emit("request", request));
    this.#real.on("diagnostic", (message, origin) => this.emit("diagnostic", message, origin));
    this.#real.once("exit", (error) => this.emit("exit", error));
  }

  get running(): boolean {
    return !this.#stopHangs && this.#real.running;
  }

  hangNextStop(): void {
    this.#stopHangs = true;
  }

  stopProcess() {
    return this.#real.stop();
  }

  replaceForNextTurn() {
    return Effect.succeed(this.#stopHangs);
  }

  start(): void {
    this.#real.start();
  }

  stop() {
    return this.#stopHangs ? Effect.never : this.#real.stop();
  }

  request<T>(method: string, params: unknown, decoder: ResponseDecoder<T>, timeoutMs?: number) {
    return this.#real.request(method, params, decoder, timeoutMs);
  }

  notify(method: string, params?: unknown): void {
    this.#real.notify(method, params);
  }

  respond(id: RequestId, result: unknown): void {
    if (typeof id === "string" && id.startsWith("lead-call-")) {
      toolAnswers.set(id, result);
      return;
    }
    this.#real.respond(id, result);
  }

  respondError(id: RequestId, error: Parameters<AgentClient["respondError"]>[1]): void {
    if (typeof id === "string" && id.startsWith("lead-call-")) {
      toolAnswers.set(id, error);
      return;
    }
    this.#real.respondError(id, error);
  }
}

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

type LeadCall = { agentId: string; reason: string } | { recipientAgentIds: string[]; text: string };

interface AccessCase {
  answer: string;
  turnEnded: boolean;
  cardOpen: boolean;
  queued: string | undefined;
  nextTurnOnOwnProcess: boolean;
}

const report: {
  staleTurnId?: string;
  droppedEvents?: string[];
  beforeStop?: { queued: string | undefined };
  afterStop?: { activeTurnId: string | null; queued: string | undefined };
  accessCases: Record<string, AccessCase>;
  passed: boolean;
  error?: string;
} = { accessCases: {}, passed: false };

await mkdir(join(root, "antigravity", "1.5.15", "bin"), { recursive: true });
await writeFile(fakeAgy, FAKE_AGY, { mode: 0o755 });
const database = new OpenBotDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const agents = new AgentService({
  store,
  mailbox,
  browser,
  preferredProvider: "antigravity",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "antigravity"),
  busyMessageMode: () => "queue",
  clientFactory: (_provider, cli) => new AntigravityStandIn(cli),
});
const deliveryStatus = (deliveryId: string) => mailbox.getDelivery(deliveryId)?.delivery.status;
const approvals = new Map<string, string>();
agents.on("event", (event) => {
  if (event.type === "approval") approvals.set(event.approval.agentId, String(event.approval.requestId));
});
const idle = (agentId: string) =>
  agents
    .listQueue(agentId)
    .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status));
try {
  await runCauseEffect(agents.initialize());
  const agent = await runCauseEffect(
    agents.createAgent({
      name: "Stale turn",
      description: "Checks Stop on a turn that Gemini does not run.",
      avatarSeed: "stale-turn",
      avatarHue: null,
      provider: "antigravity",
      model: "gemini-flash",
      initialMessage: "Start.",
    }),
  );
  await waitForProvider("the first turn to end", () => idle(agent.id), 20_000);

  lostTurnEvents.active = true;
  await runCauseEffect(agents.sendMessage({ agentId: agent.id, text: "A turn whose events are lost." }));
  await waitForProvider("Gemini to end the turn", () => lostTurnEvents.dropped.includes("turn/completed"), 20_000);
  lostTurnEvents.active = false;
  const conversation = await runCauseEffect(agents.readConversation(agent.id));
  const turnId = conversation.activeTurnId;
  assert.ok(turnId, "The chat keeps the turn that Gemini ended as active.");
  report.staleTurnId = turnId;
  report.droppedEvents = [...lostTurnEvents.dropped];

  const receipt = await runCauseEffect(agents.sendMessage({ agentId: agent.id, text: QUEUED_MESSAGE }));
  const queuedId = receipt.deliveries[0]?.id;
  assert.ok(queuedId, "The new message has a delivery.");
  report.beforeStop = { queued: deliveryStatus(queuedId) };
  assert.equal(report.beforeStop.queued, "queued", "The new message waits behind the stale turn.");

  await runCauseEffect(agents.interrupt(agent.id, turnId));
  await waitForProvider(
    "the queued message to run after Stop",
    () => deliveryStatus(queuedId) === "completed",
    10_000,
  ).catch(() => null);
  const after = await runCauseEffect(agents.readConversation(agent.id));
  report.afterStop = { activeTurnId: after.activeTurnId, queued: deliveryStatus(queuedId) };
  assert.notEqual(report.afterStop.activeTurnId, turnId, "Stop ends the stale turn.");
  assert.equal(report.afterStop.queued, "completed", "The queued message runs after Stop.");

  const sharedClient = clients[0];
  assert.ok(sharedClient, "Gemini runs on a shared process.");
  const createWorker = async (name: string, initialMessage: string) => {
    const worker = await runCauseEffect(
      agents.createAgent({
        name,
        description: "Checks Stop after an access change.",
        avatarSeed: "access-case",
        avatarHue: null,
        provider: "antigravity",
        model: "gemini-flash",
        initialMessage,
      }),
    );
    return worker.id;
  };
  const leadId = await createWorker("Lead", LEAD_MESSAGE);
  const leadTurnId = await waitForProvider(
    "the lead turn",
    () => {
      const turn = mailbox.listQueue(leadId).deliveries[0]?.turnId;
      return turn && turnSessions.has(turn) ? turn : null;
    },
    20_000,
  );
  const leadCalls = async (tool: string, args: LeadCall) => {
    const id = `lead-call-${toolAnswers.size + 1}`;
    sharedClient.emit("request", {
      id,
      method: "item/tool/call",
      params: {
        threadId: turnSessions.get(leadTurnId),
        turnId: leadTurnId,
        callId: id,
        namespace: "openbot",
        tool,
        arguments: args,
      },
    });
    return JSON.stringify(await waitForProvider(`the answer of ${tool}`, () => toolAnswers.get(id), 10_000));
  };
  const interruptAgent = (agentId: string) => leadCalls("interrupt_agent", { agentId, reason: "It waits." });
  const userStop = (agentId: string, turnId: string) =>
    runCauseEffect(agents.interrupt(agentId, turnId)).then(
      () => "ok",
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );

  const accessCase = async (
    name: string,
    before: "changed-during-turn" | "own-process-gone" | "newer-own-process",
    stop: (agentId: string, turnId: string) => Promise<string>,
  ) => {
    const agentId = await createWorker(name, "Start.");
    await waitForProvider(`${name}: the first turn to end`, () => idle(agentId), 20_000);
    const limitAccess = () => runCauseEffect(store.updateAgent({ agentId, access: "workspace" }));
    if (before === "own-process-gone") await limitAccess();
    await leadCalls("send_message", { recipientAgentIds: [agentId], text: HELD_MESSAGE });
    const requestId = await waitForProvider(`${name}: the approval card`, () => approvals.get(agentId), 20_000);
    const { activeTurnId } = await runCauseEffect(agents.readConversation(agentId));
    assert.ok(activeTurnId, `${name}: the turn waits for the approval.`);
    const turnClient = turnClients.get(activeTurnId);
    assert.ok(turnClient, `${name}: a process runs the turn.`);
    assert.equal(turnClient === sharedClient, before !== "own-process-gone", `${name}: the turn runs where expected.`);
    if (before !== "own-process-gone") await limitAccess();
    if (before === "own-process-gone") turnClient.hangNextStop();
    if (before !== "changed-during-turn") {
      const known = clients.length;
      const side = runCauseEffect(agents.startTask({ agentId, text: "Side work." })).catch(() => null);
      if (before === "newer-own-process") {
        await side;
        await waitForProvider(
          `${name}: the side work on the own process`,
          () => clients.slice(known).some((client) => [...turnClients.values()].includes(client)),
          20_000,
        );
      } else await new Promise((done) => setTimeout(done, 500));
    }
    const receipt = await runCauseEffect(agents.sendMessage({ agentId, text: QUEUED_MESSAGE }));
    const queuedId = receipt.deliveries[0]?.id;
    assert.ok(queuedId, `${name}: the new message has a delivery.`);
    assert.equal(deliveryStatus(queuedId), "queued", `${name}: the new message waits behind the turn.`);
    const answer = await stop(agentId, activeTurnId);
    await waitForProvider(
      `${name}: the queued message to run after Stop`,
      () => deliveryStatus(queuedId) === "completed",
      10_000,
    ).catch(() => null);
    const nextTurnId = mailbox.getDelivery(queuedId)?.delivery.turnId;
    const nextClient = nextTurnId ? turnClients.get(nextTurnId) : undefined;
    const result: AccessCase = {
      answer,
      turnEnded: (await runCauseEffect(agents.readConversation(agentId))).activeTurnId !== activeTurnId,
      cardOpen: agents.pendingApproval(requestId) !== undefined,
      queued: deliveryStatus(queuedId),
      nextTurnOnOwnProcess: nextClient !== undefined && nextClient !== sharedClient,
    };
    report.accessCases[name] = result;
    if (before === "own-process-gone") await runCauseEffect(turnClient.stopProcess());
    return result;
  };
  const cases = [
    await accessCase("user-stop", "changed-during-turn", async (agentId, turnId) =>
      [await userStop(agentId, turnId), await userStop(agentId, turnId)].join(", "),
    ),
    await accessCase("interrupt-agent", "changed-during-turn", interruptAgent),
    await accessCase("newer-own-process", "newer-own-process", userStop),
    await accessCase("process-gone-user-stop", "own-process-gone", userStop),
    await accessCase("process-gone-interrupt-agent", "own-process-gone", interruptAgent),
    await accessCase("stop-all", "changed-during-turn", async () => {
      await runCauseEffect(agents.interruptAll());
      return "ok";
    }),
  ];
  for (const [index, name] of Object.keys(report.accessCases).entries()) {
    const result = cases[index];
    assert.ok(result);
    assert.equal(/has no process running/.test(result.answer), false, `${name}: Stop finds the process of the turn.`);
    assert.equal(result.turnEnded, true, `${name}: Stop ends the turn.`);
    assert.equal(result.cardOpen, false, `${name}: Stop closes the approval card.`);
    assert.equal(result.queued, "completed", `${name}: the waiting message runs.`);
    assert.equal(result.nextTurnOnOwnProcess, true, `${name}: the next turn uses Workspace only.`);
  }
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await Promise.race([runCauseEffect(agents.stop()).catch(() => {}), new Promise((done) => setTimeout(done, 5_000))]);
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
process.exit();
