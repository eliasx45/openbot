import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import { AGENT_PROVIDERS, defaultProviderModel } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";

const OUT = resolve(import.meta.dirname, "../.openbot-build/new-thread-quit-e2e");
const FIRST_MESSAGE = "FIRST-MESSAGE Check the report.";
const RESULT_MARK = "NEW-THREAD-RESULT ";
const CLIENT_MESSAGE_ID = "new-thread-quit-e2e";

type Quit = "kill" | "stop" | "none";
type Moment = "provider-start" | "turn-start";

interface ThreadState {
  title: string;
  messages: string[];
}

interface Snapshot {
  threads: ThreadState[];
  messageSaved: boolean;
}

function fakeCodex(root: string): string {
  return `#!/usr/bin/env node
const { existsSync } = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const ROOT = ${JSON.stringify(root)};
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
process.stdout.on("error", () => process.exit(0));
process.stdin.on("end", () => process.exit(0));
let count = 0;
let buffer = "";
const after = (gate, run) => (existsSync(ROOT + "/" + gate) ? setTimeout(() => after(gate, run), 25) : run());
const answer = ({ id, method, params = {} }) => {
  const reply = (result) => write({ id, result });
  switch (method) {
    case "initialize":
      if (existsSync(ROOT + "/refuse")) process.exit(1);
      return after("hold-provider-start", () => reply({}));
    case "account/read": return reply({ account: { type: "chatgpt", email: "codex@example.com" } });
    case "account/rateLimits/read": return reply({ rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null });
    case "model/list": return reply({ data: [{ model: ${JSON.stringify(defaultProviderModel("codex"))}, displayName: "Primary" }] });
    case "plugin/list": return reply({ marketplaces: [] });
    case "config/read": return reply(config);
    case "config/batchWrite":
    case "thread/name/set": return reply({});
    case "thread/start": return after("hold-turn-start", () => reply({ thread: { id: "thread-" + process.pid + "-" + ++count, turns: [] } }));
    case "thread/resume":
    case "thread/read": return reply({ thread: { id: params.threadId, turns: [] } });
    case "thread/unsubscribe": return reply({ status: "Unsubscribed" });
    case "thread/turns/list":
    case "thread/items/list": return reply({ data: [], nextCursor: null });
    case "turn/start": {
      const turnId = "turn-" + process.pid + "-" + ++count;
      const { threadId } = params;
      reply({ turn: { id: turnId, status: "inProgress", items: [] } });
      write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
      write({ method: "item/completed", params: { threadId, turnId, item: { type: "agentMessage", id: "message-" + turnId, text: "All good.", phase: "final_answer" } } });
      return write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
    }
    default: return write({ id, error: { code: -32601, message: "Method not found: " + method } });
  }
};
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let end = buffer.indexOf("\\n"); end >= 0; end = buffer.indexOf("\\n")) {
    const line = buffer.slice(0, end);
    buffer = buffer.slice(end + 1);
    const message = line ? JSON.parse(line) : {};
    if (message.method && message.id !== undefined) answer(message);
  }
});
`;
}

async function waitFor<T>(label: string, read: () => T | null | undefined | false): Promise<T> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

async function openApp(root: string) {
  const { AgentService } = await import("../src/backend/agent-service");
  const { AgentStore } = await import("../src/backend/agent-store");
  const { AgentThreadStore } = await import("../src/backend/agent-threads/agent-thread-store");
  const { runCauseEffect } = await import("../src/backend/effect-boundary");
  const { MailboxStore } = await import("../src/backend/mailbox-store");
  const { OpenBotDatabase } = await import("../src/backend/openbot-database");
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
  const database = new OpenBotDatabase(join(root, "user-data"));
  const store = new AgentStore(join(root, "user-data"), join(root, "home"), database);
  const mailbox = new MailboxStore(join(root, "user-data"), store.sharedRoot, store.database);
  const agents = new AgentService({
    store,
    mailbox,
    browser,
    preferredProvider: "codex",
    offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
  });
  const ready = runCauseEffect(agents.initialize());
  const agentId = () => {
    try {
      return store.list()[0]?.id;
    } catch {
      return undefined;
    }
  };
  const snapshot = (): Snapshot => {
    const id = agentId();
    const tasks = id ? agents.listTasks(id).tasks : [];
    return {
      threads: tasks.map((task) => ({
        title: task.title,
        messages: agents
          .readTask(task.agentId, task.id)
          .messages.filter((message) => message.author === "user")
          .map((message) => message.text),
      })),
      messageSaved: JSON.stringify(database.readMailboxState()).includes(FIRST_MESSAGE),
    };
  };
  const idle = (id: string) =>
    agents.listQueue(id).deliveries.every(({ status }) => status !== "queued" && status !== "starting") &&
    agents.listTasks(id).tasks.every((task) => task.state !== "running");
  const start = (id: string, attachmentDraftIds: string[] = []) =>
    runCauseEffect(
      agents.startTask({
        agentId: id,
        text: FIRST_MESSAGE,
        clientMessageId: CLIENT_MESSAGE_ID,
        ...(attachmentDraftIds.length ? { attachmentDraftIds } : {}),
      }),
    );
  const close = async () => {
    await runCauseEffect(agents.stop());
    database.close();
  };
  return {
    agents,
    mailbox,
    database,
    threads: new AgentThreadStore(database),
    ready,
    agentId,
    snapshot,
    idle,
    start,
    close,
    run: runCauseEffect,
  };
}

const hold = (root: string, moment: Moment) => writeFileSync(join(root, `hold-${moment}`), "");
const release = (root: string, moment: Moment) => rmSync(join(root, `hold-${moment}`), { force: true });
const report = (result: unknown) => process.stdout.write(`${RESULT_MARK}${JSON.stringify(result)}\n`);

async function seed(root: string): Promise<void> {
  const app = await openApp(root);
  await app.ready;
  const agent = await app.run(
    app.agents.createAgent({
      name: "Probe",
      description: "Starts threads.",
      avatarSeed: "probe",
      avatarHue: null,
      initialMessage: "Hello.",
    }),
  );
  await waitFor("the first turn", () => app.idle(agent.id));
  await app.close();
  report({ seeded: true });
}

async function send(root: string, moment: Moment, quit: Quit): Promise<void> {
  hold(root, moment);
  const app = await openApp(root);
  if (moment === "turn-start") await app.ready;
  const agentId = await waitFor("the agent", app.agentId);
  let settled = false;
  const started = app.start(agentId).finally(() => {
    settled = true;
  });
  started.catch(() => undefined);
  if (moment === "turn-start") await started;
  else await new Promise((done) => setTimeout(done, 500));
  const held = { ...app.snapshot(), settled };
  report({ held });
  if (quit === "kill") process.kill(process.pid, "SIGKILL");
  if (quit === "none") {
    release(root, moment);
    await started;
    await waitFor("the first turn of the thread", () => app.idle(agentId));
  }
  await app.close();
}

async function reopen(root: string): Promise<void> {
  release(root, "provider-start");
  release(root, "turn-start");
  const app = await openApp(root);
  await app.ready;
  const agentId = await waitFor("the agent", app.agentId);
  await waitFor("the restored work to end", () => app.idle(agentId));
  const opened = app.snapshot();
  await app.start(agentId);
  await waitFor("the thread after a repeated send", () => app.idle(agentId));
  report({ opened, sentAgain: app.snapshot() });
  await app.close();
}

async function faults(root: string): Promise<void> {
  const app = await openApp(root);
  await app.ready;
  const agentId = await waitFor("the agent", app.agentId);
  const [draft] = await app.run(
    app.mailbox.prepareImportedAttachments(
      [],
      [{ name: "notes.txt", mimeType: "text/plain", bytes: Buffer.from("Notes") }],
    ),
  );
  assert.ok(draft);
  const failWhile = async (table: string) => {
    app.database.connection.exec(
      `CREATE TEMP TRIGGER refuse_save BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'refused by the check'); END`,
    );
    const refused = await app.start(agentId, [draft.id]).then(
      () => false,
      () => true,
    );
    app.database.connection.exec("DROP TRIGGER refuse_save");
    return { refused, ...app.snapshot() };
  };
  const threadSaveFails = await failWhile("projection_agent_threads");
  const messageSaveFails = await failWhile("projection_mailbox_messages");
  const task = await app.start(agentId, [draft.id]);
  const repeated = await app.start(agentId, [draft.id]);
  await waitFor("the thread with an attachment", () => app.idle(agentId));
  const attachments = app.agents
    .readTask(agentId, task.id)
    .messages.flatMap((message) => message.attachments ?? [])
    .map((attachment) => attachment.name);
  const afterFaults = { ...app.snapshot(), attachments, repeatedGivesSameThread: repeated.id === task.id };

  for (let index = 1; index < INPUT_LIMITS.agentTasks; index += 1)
    app.threads.create({ agentId, origin: "user", title: `Filler ${index}`, titleSource: "auto" });
  const open = () => app.agents.listTasks(agentId).tasks.filter((entry) => entry.state !== "closed").length;
  const openBefore = open();
  const extra = await app.run(app.agents.startTask({ agentId, text: "One more thread." }));
  await waitFor("the extra thread", () => app.idle(agentId));
  const limit = {
    openBefore,
    openAfter: open(),
    extraOpen: app.agents.listTasks(agentId).tasks.some((entry) => entry.id === extra.id && entry.state !== "closed"),
  };
  await app.close();
  report({ threadSaveFails, messageSaveFails, afterFaults, limit });
}

async function refusedStart(root: string): Promise<void> {
  writeFileSync(join(root, "refuse"), "");
  const app = await openApp(root);
  await app.ready;
  const agentId = await waitFor("the agent", app.agentId);
  const error = await app.start(agentId).then(
    () => null,
    (cause: unknown) => (cause instanceof Error ? cause.message : String(cause)),
  );
  report({ error, ...app.snapshot() });
  await app.close();
}

async function child(root: string, ...step: string[]): Promise<Record<string, never>> {
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const codex = join(root, "codex");
  if (!existsSync(codex)) writeFileSync(codex, fakeCodex(root), { mode: 0o755 });
  const running = spawn(process.execPath, [import.meta.filename, root, ...step], {
    env: { ...process.env, HOME: home, CODEX_HOME: join(home, ".codex"), OPENBOT_CODEX_PATH: codex },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  for (const stream of [running.stdout, running.stderr])
    stream.on("data", (chunk) => {
      output += chunk;
    });
  await new Promise((done) => running.once("close", done));
  const line = output.split("\n").findLast((entry) => entry.startsWith(RESULT_MARK));
  if (!line) throw new Error(`The step ${step.join(" ")} gave no result:\n${output.slice(-4_000)}`);
  return JSON.parse(line.slice(RESULT_MARK.length));
}

const EMPTY: Snapshot = { threads: [], messageSaved: false };
const SAVED: Snapshot = { threads: [{ title: FIRST_MESSAGE, messages: [FIRST_MESSAGE] }], messageSaved: true };

const cases: Record<string, (root: string) => Promise<unknown>> = Object.fromEntries([
  ...(["kill", "stop"] as const).map((quit) => [
    `${quit} while the provider starts`,
    async (root: string) => {
      const { held } = await child(root, "send", "provider-start", quit);
      const { opened, sentAgain } = await child(root, "reopen");
      const detail = { held, opened, sentAgain };
      assert.deepEqual(detail, { held: { ...EMPTY, settled: false }, opened: EMPTY, sentAgain: SAVED });
      return detail;
    },
  ]),
  ...(["kill", "stop"] as const).map((quit) => [
    `${quit} after the message is saved`,
    async (root: string) => {
      const { held } = await child(root, "send", "turn-start", quit);
      const { opened, sentAgain } = await child(root, "reopen");
      const detail = { held, opened, sentAgain };
      assert.deepEqual(detail, { held: { ...SAVED, settled: true }, opened: SAVED, sentAgain: SAVED });
      return detail;
    },
  ]),
  [
    "slow provider without a quit",
    async (root: string) => {
      const { held } = await child(root, "send", "provider-start", "none");
      const { opened } = await child(root, "reopen");
      assert.deepEqual({ held, opened }, { held: { ...EMPTY, settled: false }, opened: SAVED });
      return { held, opened };
    },
  ],
  [
    "failed saves, a repeated send and the thread limit",
    async (root: string) => {
      const detail = await child(root, "faults");
      assert.deepEqual(detail, {
        threadSaveFails: { refused: true, ...EMPTY },
        messageSaveFails: { refused: true, ...EMPTY },
        afterFaults: { ...SAVED, attachments: ["notes.txt"], repeatedGivesSameThread: true },
        limit: { openBefore: INPUT_LIMITS.agentTasks, openAfter: INPUT_LIMITS.agentTasks, extraOpen: true },
      });
      return detail;
    },
  ],
  [
    "provider that does not start",
    async (root: string) => {
      const detail: { error?: string } = await child(root, "refused-start");
      assert.ok(detail.error);
      assert.deepEqual(detail, { error: detail.error, ...EMPTY });
      return detail;
    },
  ],
]);

async function runCase([name, check]: [string, (root: string) => Promise<unknown>]) {
  const root = await mkdtemp(join(tmpdir(), "openbot-new-thread-quit-"));
  try {
    await child(root, "seed");
    return { name, passed: true, detail: await check(root) };
  } catch (error) {
    return { name, passed: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const [root, step, moment, quit] = process.argv.slice(2);
if (root && step) {
  if (step === "seed") await seed(root);
  if (step === "send")
    await send(
      root,
      moment === "turn-start" ? "turn-start" : "provider-start",
      quit === "kill" || quit === "stop" ? quit : "none",
    );
  if (step === "reopen") await reopen(root);
  if (step === "faults") await faults(root);
  if (step === "refused-start") await refusedStart(root);
  process.exit(0);
}

const queue = Object.entries(cases);
const results: Awaited<ReturnType<typeof runCase>>[] = [];
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) results.push(await runCase(next));
  }),
);
const passed = results.every((result) => result.passed);
mkdirSync(OUT, { recursive: true });
writeFileSync(join(OUT, "report.json"), `${JSON.stringify({ passed, results }, null, 2)}\n`);
process.stdout.write(`${JSON.stringify({ passed, results }, null, 2)}\n`);
if (!passed) process.exitCode = 1;
