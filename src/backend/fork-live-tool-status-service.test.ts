// Fork (docs/fork/FEATURES.md, "Live tool status"): the status line the chat shows (`turn-progress` events of the
// real AgentService) names a command that still runs while shorter tools start and end around it, also after a
// message is steered into the turn. Runs the real AgentService and ClaudeAgentClient against a stand-in `claude`
// CLI that a control file drives step by step, after src/backend/fork-compact-ok.test.ts. The pattern is Tony's
// Antigravity turn of 30 Nov (10:47-11:03), where a render bench ran in the background for minutes while every
// poll of it left the chat on "Reviewing the latest tool result…"; fork-acp-live-tool-status.test.ts replays it
// through the ACP client itself.
import { EventEmitter } from "node:events";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENT_PROVIDERS, defaultProviderModel } from "@openbot/contracts/ipc";
import type { DynamicRecord } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentBrowserHost } from "./agent/turn-lifecycle";
import type { AgentClient, DiagnosticOrigin } from "./agent-client";
import type { AgentService as AgentServiceType } from "./agent-service";
import type { ClaudeCliInfo } from "./cli";
import type { OpenBotDatabase as OpenBotDatabaseType } from "./openbot-database";
import type { AppServerNotification, AppServerRequest, RequestId, ResponseDecoder } from "./protocol";
import { providerSync } from "./provider-client-effects";
import type { ReadProviderHistory } from "./provider-history";

const CLAUDE_MODEL = defaultProviderModel("claude");
const TIMEOUT_MS = 60_000;
const WORK = "Phase 2: run the render bench and check the Cloner prep.";
const STEER = "Quick steer from Elias for your active Phase 2.";

/** A `claude` CLI that logs each user message and writes the frames the test appends to its control file. */
function standInClaude(logPath: string, controlPath: string): string {
  return `#!${process.execPath}
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const args = process.argv.slice(2);
if (args.includes("--version")) {
  process.stdout.write("2.1.329 (Claude Code)\\n");
  process.exit(0);
}
const option = (name) => {
  const index = args.findIndex((arg) => arg === name || arg.startsWith(name + "="));
  if (index < 0) return null;
  return args[index] === name ? (args[index + 1] ?? null) : args[index].slice(name.length + 1);
};
const sessionId = option("--resume") ?? option("--session-id") ?? randomUUID();
const log = (entry) => fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify(entry) + "\\n");
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const frame = (message) => ({ ...message, parent_tool_use_id: null, session_id: sessionId, uuid: randomUUID() });
let working = null;
const reply = (content, stop) => ({ id: "msg_" + randomUUID(), type: "message", role: "assistant",
  model: ${JSON.stringify(CLAUDE_MODEL)}, content, stop_reason: stop, usage: { input_tokens: 1, output_tokens: 1 } });
const run = (command) => {
  if (!working) return;
  if (command.tool) write(frame({ type: "assistant", user_message_uuid: working.uuid,
    message: reply([{ type: "tool_use", id: command.tool.id, name: command.tool.name, input: command.tool.input }], "tool_use") }));
  if (command.result) write(frame({ type: "user",
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: command.result, content: "ok" }] } }));
  if (command.end) {
    write(frame({ type: "assistant", user_message_uuid: working.uuid, message: reply([{ type: "text", text: command.end }], "end_turn") }));
    write(frame({ type: "result", subtype: "success", is_error: false, result: command.end,
      user_message_uuid: working.uuid, user_message_uuids: [working.uuid], terminal_reason: "completed",
      duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 },
      permission_denials: [] }));
    working = null;
  }
  log({ ran: command.mark });
};
let offset = 0;
setInterval(() => {
  let text = "";
  try { text = fs.readFileSync(${JSON.stringify(controlPath)}, "utf8"); } catch { return; }
  if (text.length <= offset) return;
  const lines = text.slice(offset).split("\\n");
  const rest = lines.pop();
  offset = text.length - rest.length;
  for (const line of lines) if (line.trim()) run(JSON.parse(line));
}, 10);
let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    newline = buffer.indexOf("\\n");
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.type === "control_request") {
      write({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response: {} } });
      continue;
    }
    if (message.type !== "user") continue;
    const text = JSON.stringify(message.message);
    if (text.includes(${JSON.stringify(WORK)})) {
      working = message;
      log({ prompt: "work" });
    } else if (working) log({ prompt: text.includes(${JSON.stringify(STEER)}) ? "steer" : "other-during-turn" });
    else {
      log({ prompt: "other" });
      working = message;
      run({ end: "Done.", mark: 0 });
    }
  }
});
process.stdin.on("end", () => process.exit(0));
`;
}

interface ClientEvents {
  notification: [notification: AppServerNotification];
  request: [request: AppServerRequest];
  exit: [error: Error];
  diagnostic: [message: string, origin?: DiagnosticOrigin];
}

const unused = () => Effect.die(new Error("Not used by this test."));
const browser: AgentBrowserHost = {
  listTabs: () => [],
  toolCanUseTab: () => false,
  beginTakeover: unused,
  endTakeover: () => {},
  userControlTabFor: () => null,
  awaitUserControlRelease: unused,
  resolveUploadTarget: unused,
  handleDynamicTool: unused,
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

async function waitFor<T>(label: string, read: () => T | null | undefined | false): Promise<T> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 20));
  }
}

/** One step of the stand-in: a tool call starts, a tool's result comes back, or the turn answers and ends. */
interface StandInStep {
  tool?: { id: string; name: string; input: DynamicRecord };
  result?: string;
  end?: string;
}

interface Progress {
  turnId: string;
  detail: string;
  running: boolean;
}

describe("live tool status through the AgentService (fork, live tool status)", () => {
  const saved = {
    HOME: process.env.HOME,
    path: process.env.OPENBOT_CLAUDE_PATH,
    config: process.env.CLAUDE_CONFIG_DIR,
  };
  let root = "";
  let logPath = "";
  let controlPath = "";
  let agents: AgentServiceType;
  let database: OpenBotDatabaseType;
  let agentId = "";
  let mark = 0;
  const progress: Progress[] = [];
  let runCause: typeof import("./effect-boundary").runCauseEffect;

  const logged = (): { prompt?: string; ran?: number }[] =>
    existsSync(logPath)
      ? readFileSync(logPath, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : [];
  /** Appends a step to the stand-in's control file and waits until its frames reached the AgentService. */
  const step = async (command: StandInStep) => {
    mark += 1;
    const expected = mark;
    appendFileSync(controlPath, `${JSON.stringify({ ...command, mark: expected })}\n`);
    await waitFor(`step ${expected}`, () => logged().some((entry) => entry.ran === expected));
    await new Promise((done) => setTimeout(done, 150));
  };
  const shown = () => progress.at(-1);
  const idle = () =>
    !agents
      .listQueue(agentId)
      .deliveries.some((delivery) => ["queued", "starting", "running", "steering"].includes(delivery.status));

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "openbot-fork-live-tool-status-"));
    const home = join(root, "home");
    const claudeConfig = join(home, ".claude");
    const executable = join(root, "claude");
    logPath = join(root, "stand-in.jsonl");
    controlPath = join(root, "control.jsonl");
    mkdirSync(claudeConfig, { recursive: true });
    process.env.HOME = home;
    process.env.OPENBOT_CLAUDE_PATH = executable;
    process.env.CLAUDE_CONFIG_DIR = claudeConfig;
    await writeFile(executable, standInClaude(logPath, controlPath), { mode: 0o755 });
    await writeFile(controlPath, "");

    const { AgentService } = await import("./agent-service");
    const { AgentStore } = await import("./agent-store");
    const { ClaudeAgentClient } = await import("./claude-client");
    const { runCauseEffect } = await import("./effect-boundary");
    const { MailboxStore } = await import("./mailbox-store");
    const { OpenBotDatabase } = await import("./openbot-database");
    runCause = runCauseEffect;

    class ClaudeStandIn extends EventEmitter<ClientEvents> implements AgentClient {
      readonly provider = "claude";
      readonly contextCompaction = "native";
      readonly #real: InstanceType<typeof ClaudeAgentClient>;
      readonly readHistory: ReadProviderHistory;

      constructor(cli: ClaudeCliInfo) {
        super();
        this.#real = new ClaudeAgentClient(cli);
        this.readHistory = this.#real.readHistory;
        this.#real.on("notification", (notification) => this.emit("notification", notification));
        this.#real.on("request", (request) => this.emit("request", request));
        this.#real.on("diagnostic", (message) => this.emit("diagnostic", message));
        this.#real.on("exit", (error) => this.emit("exit", error));
      }
      get running(): boolean {
        return this.#real.running;
      }
      start(): void {
        this.#real.start();
      }
      stop() {
        return this.#real.stop();
      }
      canReleaseProcess = () => this.#real.canReleaseProcess();
      holdsBackgroundWork(externalThreadId: string) {
        return this.#real.holdsBackgroundWork(externalThreadId);
      }
      wakesAfterBackgroundWork(externalThreadId: string) {
        return this.#real.wakesAfterBackgroundWork(externalThreadId);
      }
      releaseThread(externalThreadId: string) {
        return this.#real.releaseThread(externalThreadId);
      }
      releaseIdleThreads() {
        return this.#real.releaseIdleThreads();
      }
      request<T>(method: string, params: unknown, decoder: ResponseDecoder<T>, timeoutMs?: number) {
        if (!this.#real.running) return this.#real.request(method, params, decoder, timeoutMs);
        switch (method) {
          case "account/read":
            return providerSync(() => decoder({ account: { type: "claude", email: "claude@example.com" } }));
          case "account/rateLimits/read":
            return providerSync(() => decoder({ rateLimits: null, rateLimitsByLimitId: null }));
          case "model/list":
            return providerSync(() => decoder({ data: [{ model: CLAUDE_MODEL, displayName: "Claude" }] }));
          default:
            return this.#real.request(method, params, decoder, timeoutMs);
        }
      }
      notify(): void {
        this.#real.notify();
      }
      respond(id: RequestId, result: unknown): void {
        this.#real.respond(id, result);
      }
      respondError(id: RequestId, error: Parameters<AgentClient["respondError"]>[1]): void {
        this.#real.respondError(id, error);
      }
    }

    const userData = join(root, "user-data");
    database = new OpenBotDatabase(userData);
    const store = new AgentStore(userData, home, database);
    const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
    agents = new AgentService({
      store,
      mailbox,
      browser,
      preferredProvider: "claude",
      offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "claude"),
      busyMessageMode: () => "steer",
      clientFactory: (_provider, cli) => new ClaudeStandIn(cli),
    });
    agents.on("event", (event) => {
      if (event.type === "turn-progress" && event.agentId === agentId)
        progress.push({ turnId: event.turnId, detail: event.detail, running: event.running === true });
    });
    await runCauseEffect(agents.initialize());
    const agent = await runCauseEffect(
      agents.createAgent({
        name: "Tony",
        description: "Runs benches.",
        avatarSeed: "tony",
        avatarHue: null,
        initialMessage: "Hello.",
        provider: "claude",
        model: CLAUDE_MODEL,
      }),
    );
    agentId = agent.id;
    await waitFor("the first turn to end", () => logged().some((entry) => entry.prompt === "other") && idle());
  }, TIMEOUT_MS);

  afterAll(async () => {
    if (agents) await runCause(agents.stop()).catch(() => {});
    database?.close();
    await rm(root, { recursive: true, force: true });
    for (const [key, value] of [
      ["HOME", saved.HOME],
      ["OPENBOT_CLAUDE_PATH", saved.path],
      ["CLAUDE_CONFIG_DIR", saved.config],
    ] as const)
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  }, TIMEOUT_MS);

  it(
    "names the running bench after every shorter tool ends, before and after a steered message",
    async () => {
      const bench = sourceText("status.agent.commandRunning", { program: "python3" });
      const first = progress.length;
      await runCause(agents.sendMessage({ agentId, text: WORK }));
      await waitFor("the work prompt", () => logged().some((entry) => entry.prompt === "work"));

      await step({
        tool: {
          id: "bench",
          name: "Bash",
          input: { command: "cd /lab\npython3 run_render_bench.py", run_in_background: false },
        },
      });
      expect(shown()?.detail).toBe(bench);

      await step({ tool: { id: "read-1", name: "Read", input: { file_path: "/lab/runs/measure.json" } } });
      await step({ result: "read-1" });
      expect(shown()).toMatchObject({ detail: bench, running: true });

      await runCause(agents.sendMessage({ agentId, text: STEER }));
      await waitFor("the steered message", () => logged().some((entry) => entry.prompt === "steer"));

      for (const poll of ["poll-1", "poll-2"]) {
        await step({ tool: { id: poll, name: "BashOutput", input: { bash_id: "bench" } } });
        await step({ result: poll });
        expect(shown()).toMatchObject({ detail: bench, running: true });
      }

      await step({ result: "bench" });
      expect(shown()?.running).toBe(false);
      expect(shown()?.detail).not.toBe(bench);

      // One turn throughout: the steer joined it and did not start another.
      expect(new Set(progress.slice(first).map((line) => line.turnId)).size).toBe(1);
      await step({ end: "Phase 2 done." });
      await waitFor("the turn to end", () => idle());
    },
    TIMEOUT_MS,
  );
});
