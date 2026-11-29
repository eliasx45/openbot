import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS } from "@openbot/contracts/ipc";
import type { PlannerChangedEvent } from "@openbot/contracts/planner";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../../src/backend/agent/turn-lifecycle";

const OUT = resolve(import.meta.dirname, "../../.openbot-build/planner-core-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-planner-core-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
const fakeLog = join(root, "codex.jsonl");

process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.OPENBOT_CODEX_PATH = fakeCodex;
mkdirSync(home, { recursive: true });

const { AgentService } = await import("../../src/backend/agent-service");
const { AgentStore } = await import("../../src/backend/agent-store");
const { runCauseEffect } = await import("../../src/backend/effect-boundary");
const { forkHub } = await import("../../src/backend/fork-hub");
const { MailboxStore } = await import("../../src/backend/mailbox-store");
const { OpenBotDatabase } = await import("../../src/backend/openbot-database");
const { SidebarLayoutStore } = await import("../../src/backend/sidebar-layout-store");
const { LibraryFoldersStore } = await import("../../src/backend/library-folders-store");
const { discoverTools, visibleToolDefinitions } = await import("../../src/backend/agent/tool-catalog");

const CALL_MARK = "PLANNER-CALL";
const PERSON = { id: "local", name: "Alex" };
const MEMBER = { id: "member-remote", name: "Sam" };

const FAKE_CODEX = `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const LOG = ${JSON.stringify(fakeLog)};
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
let buffer = "";
let threads = 0;
let turns = 0;
const waiting = new Map();
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const log = (entry) => appendFileSync(LOG, JSON.stringify(entry) + "\\n");
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const finish = (threadId, turnId) => {
  const item = { type: "agentMessage", id: "message-" + turnId, text: "Done.", phase: "final_answer" };
  write({ method: "item/completed", params: { threadId, turnId, item } });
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
      const text = (params.input || []).map((item) => item.text || "").join("\\n");
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      const calls = text.includes(${JSON.stringify(CALL_MARK)}) ? [...text.matchAll(/<<ARGS([\\s\\S]*?)ARGS>>/g)] : [];
      const match = calls.at(-1);
      if (!match) return setTimeout(() => finish(params.threadId, turnId), 20);
      const id = "tool-" + turnId;
      waiting.set(id, { threadId: params.threadId, turnId });
      const { __tool, ...args } = JSON.parse(match[1].replace(/\\\\"/g, '"'));
      return write({
        id,
        method: "item/tool/call",
        params: {
          threadId: params.threadId,
          turnId,
          callId: "call-" + turnId,
          namespace: "openbot",
          tool: "tool_call",
          arguments: { name: "openbot." + __tool, arguments: args },
        },
      });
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
        log({ turnId: turn.turnId, result: message.result ?? null, error: message.error ?? null });
        finish(turn.threadId, turn.turnId);
      }
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

interface ToolLog {
  turnId: string;
  result: { success: boolean; contentItems: { type: string; text: string }[] } | null;
  error: unknown;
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

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

function toolLogs(): ToolLog[] {
  let text = "";
  try {
    text = readFileSync(fakeLog, "utf8");
  } catch {
    return [];
  }
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function pass(name: string, condition: boolean, detail?: string) {
  report.checks.push({ name, passed: condition });
  assert.ok(condition, detail ? `${name}: ${detail}` : name);
}

const report: {
  calls: { name: string; turnId: string; success: boolean | null; text: string }[];
  checks: { name: string; passed: boolean }[];
  events: number;
  passed: boolean;
  error?: string;
} = { calls: [], checks: [], events: 0, passed: false };

await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
const database = new OpenBotDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const sidebar = new SidebarLayoutStore(join(userData, "sidebar-layout.json"));
const library = new LibraryFoldersStore(join(userData, "library-folders.json"));
const agents = new AgentService({
  store,
  mailbox,
  browser,
  sidebarLayout: sidebar,
  libraryFolders: {
    getSnapshot: () => library.getSnapshot(),
    placeInPath: (agentId, names, fileIds, context) => library.placeInPath(agentId, names, fileIds, context),
    mutate: (action, context) => library.mutate(action, context),
    removeAgent: (agentId) => library.removeAgent(agentId),
    fileAgents: () => Effect.succeed(new Map<string, string | null>()),
    fileWorkflows: () => Effect.succeed(new Map()),
  },
  preferredProvider: "codex",
  offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex"),
  timezone: () => "UTC",
  channelRemotePerson: (personId) => personId === MEMBER.id,
  approvalAutomation: {
    autoApproves: () => true,
    set: () => Effect.succeed({ defaultAutoApprove: true, autoApproveOverrides: {} }),
  },
});

const plannerEvents: PlannerChangedEvent[] = [];
agents.on("event", (event) => {
  if (event.type === "planner-changed") plannerEvents.push(event);
});

function idle(agentId: string) {
  return waitFor("the chat turn to end", () =>
    agents
      .listQueue(agentId)
      .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status)),
  );
}

async function call(name: string, agentId: string, tool: string, args: object, sender = PERSON) {
  const before = toolLogs().length;
  const text = `${CALL_MARK} <<ARGS${JSON.stringify({ __tool: tool, ...args })}ARGS>>`;
  await runCauseEffect(agents.sendMessage({ agentId, text }, sender));
  const entry = await waitFor(`${name} tool result`, () => toolLogs()[before]);
  const output = entry.result?.contentItems.map((item) => item.text).join("\n") ?? JSON.stringify(entry.error);
  report.calls.push({ name, turnId: entry.turnId, success: entry.result?.success === true, text: output });
  await idle(agentId);
  return { success: entry.result?.success === true, json: JSON.parse(output), text: output, turnId: entry.turnId };
}

try {
  await runCauseEffect(sidebar.initialize());
  await runCauseEffect(library.initialize());
  await runCauseEffect(agents.initialize());
  const chief = await runCauseEffect(
    agents.createAgent({
      name: "Chief",
      description: "Chief organizes the team.",
      avatarSeed: "chief",
      avatarHue: null,
      initialMessage: "Hello.",
    }),
  );
  await idle(chief.id);
  const planner = forkHub.planner;
  assert.ok(planner, "The planner store is running.");
  const search = JSON.stringify(
    discoverTools(
      {
        threadId: "t",
        turnId: "t",
        callId: "c",
        namespace: "openbot",
        tool: "tool_search",
        arguments: { queries: ["planner task", "undo planner"] },
      },
      "codex",
    ),
  );
  pass(
    "tool_search finds the planner tools",
    search.includes("openbot.plan_create_task") && search.includes("openbot.plan_undo"),
    search.slice(0, 400),
  );
  pass(
    "The planner tools are deferred, not visible up front",
    !visibleToolDefinitions("codex").some((tool) => tool.name.startsWith("plan_")),
  );

  const created = await call("create", chief.id, "plan_create_task", {
    title: "Ship export fix",
    due: { date: "2026-12-01", time: "15:00" },
    tags: ["filmcraft"],
    priority: 3,
  });
  const taskId = created.json.item?.id;
  pass(
    "plan_create_task through the real tool path creates a task",
    created.success && created.json.status === "done" && typeof taskId === "string",
    created.text,
  );
  const task = planner.task(taskId);
  pass(
    "The task is in the store, owned by the user, assigned to the agent",
    task?.owner.kind === "user" && task.assignees[0] === chief.id,
    JSON.stringify(task),
  );
  pass(
    "The task links the agent's chat",
    task?.links.some((link) => link.kind === "chat" && link.agentId === chief.id && link.threadId !== undefined) ===
      true,
    JSON.stringify(task?.links),
  );
  pass(
    "The change is in the agent's turn group",
    created.json.groupId === `turn:${chief.id}:${created.turnId}`,
    created.json.groupId,
  );
  const eventsAfterCreate = plannerEvents.length;
  pass("One planner-changed event for the create", eventsAfterCreate === 1, String(eventsAfterCreate));

  const listed = await call("list", chief.id, "plan_list_tasks", {});
  pass(
    "plan_list_tasks lists it",
    listed.success && listed.json.tasks.some((entry: { id: string }) => entry.id === taskId),
    listed.text,
  );

  const update = await call("update", chief.id, "plan_update_task", {
    id: taskId,
    title: "Ship the export fix",
    reason: "Clearer",
  });
  pass("Updating the user's task waits for approval", update.success && update.json.status === "pending", update.text);
  pass("The pending update changed nothing", planner.task(taskId)?.title === "Ship export fix");
  pass(
    "The proposal is listed for the user",
    planner.proposals().some((proposal) => proposal.id === update.json.proposalId),
  );

  const fromMember = await call("member", chief.id, "plan_create_task", { title: "From a member" }, MEMBER);
  pass(
    "A team member's message cannot use the planner",
    !fromMember.success && fromMember.text.includes("team member"),
    fromMember.text,
  );

  const undo = await call("undo", chief.id, "plan_undo", {});
  pass("plan_undo reverts the agent's last turn", undo.success && undo.json.status === "done", undo.text);
  pass("The task is gone after the undo", planner.task(taskId) === null);
  const history = await call("history", chief.id, "plan_history", { mine: true });
  pass(
    "plan_history shows the create as undone",
    history.success &&
      history.json.changes.some(
        (change: { undone: boolean; summary: string }) => change.undone && change.summary.includes("Ship export fix"),
      ),
    history.text,
  );

  const userTask = planner.apply({ kind: "create", entity: "task", item: { title: "User's own" } }, { kind: "user" });
  const userChange = userTask.status === "applied" ? userTask.change.id : "";
  const foreign = await call("undo user", chief.id, "plan_undo", { changeId: userChange });
  pass(
    "An agent cannot undo the user's change",
    !foreign.success && foreign.text.includes("only your own"),
    foreign.text,
  );

  // Fork (docs/fork/FEATURES.md #155): the note tools on the same real tool path.
  const noteSearch = JSON.stringify(
    discoverTools(
      {
        threadId: "t",
        turnId: "t",
        callId: "c",
        namespace: "openbot",
        tool: "tool_search",
        arguments: { queries: ["planner note"] },
      },
      "codex",
    ),
  );
  pass(
    "tool_search finds the note tools",
    noteSearch.includes("openbot.plan_note_create") && noteSearch.includes("openbot.plan_note_replace"),
    noteSearch.slice(0, 400),
  );
  const note = await call("note create", chief.id, "plan_note_create", {
    title: "Shopping",
    content: "- [ ] Buy milk #shop",
  });
  const noteId = note.json.note?.id;
  pass(
    "plan_note_create makes a note whose to-do is a real task",
    note.success && note.json.status === "done" && planner.listTasks({ text: "Buy milk" }).tasks.length === 1,
    note.text,
  );
  const appended = await call("note append", chief.id, "plan_note_append", { id: noteId, content: "- [ ] Bread" });
  pass("plan_note_append adds lines without approval", appended.json.status === "done", appended.text);
  const read = await call("note read", chief.id, "plan_note_read", { id: noteId });
  pass(
    "plan_note_read returns the Markdown with bound to-dos",
    /- \[ \] Bread @task:/u.test(read.json.markdown),
    read.text,
  );
  const replaced = await call("note replace", chief.id, "plan_note_replace", { id: noteId, content: "Only text" });
  pass("plan_note_replace waits for the user's approval", replaced.json.status === "pending", replaced.text);
  pass("The pending rewrite changed nothing", planner.note({ id: noteId })?.bodyMd.includes("Bread") === true);
  report.events = plannerEvents.length;
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  await runCauseEffect(agents.stop()).catch(() => {});
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
