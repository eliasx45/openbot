// Fork (docs/fork/FEATURES.md #151, WP-TODAY): a briefing routine template, run with a fake provider, posts
// planner item cards; plan_carry_over through the real tool path is one undo step; plan_agenda's counts.
//
// Real AgentService and MCP tool path, a fake Codex app server, a throwaway HOME and userData.
// Run: tsx scripts/fork/planner-today-e2e.ts
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS } from "@openbot/contracts/ipc";
import type { PlannerTaskInput } from "@openbot/contracts/planner";
import {
  PLANNER_BRIEFING_TEMPLATES,
  PLANNER_ITEMS_FENCE,
  parsePlannerItemsBlock,
  plannerAddDays,
  plannerSummaryChips,
} from "@openbot/contracts/planner-today";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../../src/backend/agent/turn-lifecycle";

const OUT = resolve(import.meta.dirname, "../../.openbot-build/planner-today-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-planner-today-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
const fakeLog = join(root, "codex.jsonl");

// One clock for the test and the tools: "today" is the same day for both, also near midnight.
process.env.TZ = "UTC";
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
const { discoverTools } = await import("../../src/backend/agent/tool-catalog");

const CALL_MARK = "PLANNER-CALL";
const PERSON = { id: "local", name: "Alex" };

// A fake provider: a turn that holds "[planner-briefing:<kind>]" calls plan_briefing and answers with its message,
// as the template tells a real model to; a turn with PLANNER-CALL <<ARGS{...}ARGS>> calls that tool.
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
const finish = (threadId, turnId, text) => {
  const item = { type: "agentMessage", id: "message-" + turnId, text: text || "Done.", phase: "final_answer" };
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
};
const call = (threadId, turnId, tool, args, briefing) => {
  const id = "tool-" + turnId;
  waiting.set(id, { threadId, turnId, briefing });
  write({
    id,
    method: "item/tool/call",
    params: { threadId, turnId, callId: "call-" + turnId, namespace: "openbot", tool: "tool_call", arguments: { name: "openbot." + tool, arguments: args } },
  });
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
      log({ method: "turn/start", turnId, text });
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      const briefing = /\\[planner-briefing:(morning|evening|weekly)\\]/.exec(text);
      if (briefing) return call(params.threadId, turnId, "plan_briefing", { kind: briefing[1] }, true);
      const calls = text.includes(${JSON.stringify(CALL_MARK)}) ? [...text.matchAll(/<<ARGS([\\s\\S]*?)ARGS>>/g)] : [];
      const match = calls.at(-1);
      if (!match) return setTimeout(() => finish(params.threadId, turnId), 20);
      const { __tool, ...args } = JSON.parse(match[1].replace(/\\\\"/g, '"'));
      return call(params.threadId, turnId, __tool, args, false);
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
        let reply = "Done.";
        if (turn.briefing) {
          try {
            reply = JSON.parse(message.result.contentItems[0].text).message;
          } catch {
            reply = "The briefing failed.";
          }
        }
        finish(turn.threadId, turn.turnId, reply);
      }
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

interface ToolLog {
  turnId: string;
  method?: string;
  text?: string;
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

async function waitFor<T>(label: string, read: () => T | null | undefined | false, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

function logs(): ToolLog[] {
  try {
    return readFileSync(fakeLog, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}
const toolLogs = () => logs().filter((entry) => entry.method === undefined);

const report: {
  checks: { name: string; passed: boolean }[];
  briefing?: string;
  passed: boolean;
  error?: string;
} = { checks: [], passed: false };

function pass(name: string, condition: boolean, detail?: unknown) {
  report.checks.push({ name, passed: condition });
  assert.ok(condition, detail === undefined ? name : `${name}: ${JSON.stringify(detail).slice(0, 600)}`);
}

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
  channelRemotePerson: () => false,
  approvalAutomation: {
    autoApproves: () => true,
    set: () => Effect.succeed({ defaultAutoApprove: true, autoApproveOverrides: {} }),
  },
});

function idle(agentId: string) {
  return waitFor("the chat turn to end", () =>
    agents
      .listQueue(agentId)
      .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status)),
  );
}

async function call(agentId: string, tool: string, args: Record<string, string | number | boolean>) {
  const before = toolLogs().length;
  const text = `${CALL_MARK} <<ARGS${JSON.stringify({ __tool: tool, ...args })}ARGS>>`;
  await runCauseEffect(agents.sendMessage({ agentId, text }, PERSON));
  const entry = await waitFor(`${tool} result`, () => toolLogs()[before]);
  const output = entry.result?.contentItems.map((item) => item.text).join("\n") ?? JSON.stringify(entry.error);
  await idle(agentId);
  return { success: entry.result?.success === true, json: JSON.parse(output), turnId: entry.turnId };
}

function fenceBlocks(text: string) {
  return [...text.matchAll(new RegExp(`\`\`\`${PLANNER_ITEMS_FENCE}\\n([^\\n]+)\\n\`\`\``, "gu"))].map((match) =>
    parsePlannerItemsBlock(match[1] ?? ""),
  );
}

try {
  await runCauseEffect(sidebar.initialize());
  await runCauseEffect(library.initialize());
  await runCauseEffect(agents.initialize());
  const chief = await runCauseEffect(
    agents.createAgent({
      name: "Chief",
      description: "Chief keeps the plan.",
      avatarSeed: "chief",
      avatarHue: null,
      initialMessage: "Hello.",
    }),
  );
  await idle(chief.id);
  const planner = forkHub.planner;
  assert.ok(planner, "The planner store is running.");
  const today = planner.today("UTC");
  const yesterday = plannerAddDays(today, -1);
  const USER = { kind: "user" } as const;
  const created = (item: PlannerTaskInput) => {
    const result = planner.apply({ kind: "create", entity: "task", item }, USER);
    assert.equal(result.status, "applied");
    return result.status === "applied" ? (result.refs[0]?.id ?? "") : "";
  };
  const ship = created({ title: "Ship the export fix", due: { date: today, time: "15:00" }, priority: 3 });
  const habit = created({ title: "Pushups", due: { date: today }, repeat: { every: "day", interval: 1 } });
  const late = created({ title: "Send the Q3 report", due: { date: yesterday } });
  const late2 = created({ title: "Pick up dry cleaning", due: { date: yesterday, time: "09:30" } });
  const standup = planner.apply(
    { kind: "create", entity: "event", item: { title: "Standup", start: `${today}T09:00`, end: `${today}T09:15` } },
    USER,
  );
  const standupId = standup.status === "applied" ? standup.refs[0]?.id : undefined;

  const search = JSON.stringify(
    discoverTools(
      {
        threadId: "t",
        turnId: "t",
        callId: "c",
        namespace: "openbot",
        tool: "tool_search",
        arguments: { queries: ["move unfinished tasks to today", "planner briefing"] },
      },
      "codex",
    ),
  );
  pass(
    "tool_search finds plan_carry_over and plan_briefing",
    search.includes("openbot.plan_carry_over") && search.includes("openbot.plan_briefing"),
    search.slice(0, 400),
  );

  // (2) The counts match plan_agenda.
  const agenda = await call(chief.id, "plan_agenda", { date: today });
  pass("plan_agenda answers", agenda.success, agenda.json);
  pass(
    "plan_agenda's counts are the store's exact counts",
    JSON.stringify(agenda.json.counts) === JSON.stringify(planner.agendaCounts(today, today)),
    agenda.json.counts,
  );
  pass(
    "…and give Today's chips: 1 event, 1 habit, 1 important",
    JSON.stringify(plannerSummaryChips(agenda.json.counts)) ===
      JSON.stringify([
        { kind: "events", count: 1 },
        { kind: "habits", count: 1 },
        { kind: "important", count: 1 },
      ]),
    agenda.json.counts,
  );
  pass("plan_agenda returns the day hours", agenda.json.day?.end === "22:00", agenda.json.day);

  // (3) A briefing template run posts item cards.
  const template = PLANNER_BRIEFING_TEMPLATES.find((entry) => entry.kind === "morning");
  assert.ok(template);
  const routine = agents.createRoutine({
    agentId: chief.id,
    name: template.name,
    instruction: template.instruction,
    active: true,
    timezone: "UTC",
    schedule: template.schedule,
    missedPolicy: template.missedPolicy,
    runIn: template.runIn,
  });
  pass("The template makes an active daily 05:00 routine", routine.active && routine.trigger.schedule.kind === "daily");
  const before = (await runCauseEffect(agents.readConversation(chief.id))).messages.length;
  await runCauseEffect(agents.testRoutine({ agentId: chief.id, routineId: routine.id }));
  let briefingText = "";
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline && !briefingText) {
    const messages = (await runCauseEffect(agents.readConversation(chief.id))).messages.slice(before);
    briefingText =
      messages.find(
        (message) => message.author === "assistant" && message.text.includes(`\`\`\`${PLANNER_ITEMS_FENCE}`),
      )?.text ?? "";
    if (!briefingText) await new Promise((done) => setTimeout(done, 50));
  }
  report.briefing = briefingText;
  if (process.env.DEBUG_TODAY_E2E)
    process.stdout.write(
      `${JSON.stringify(
        {
          turns: logs().map((entry) => ({
            method: entry.method,
            turnId: entry.turnId,
            text: entry.text?.slice(0, 300),
          })),
          runs: agents.listRoutineRuns({ agentId: chief.id, routineId: routine.id }),
          messages: (await runCauseEffect(agents.readConversation(chief.id))).messages.map((message) =>
            message.text.slice(0, 120),
          ),
        },
        null,
        2,
      )}\n`,
    );
  const prompt = logs().find(
    (entry) => entry.method === "turn/start" && entry.text?.includes("[planner-briefing:morning]"),
  );
  pass("The routine run's prompt holds the template's instruction", prompt !== undefined);
  pass("The fake provider's plan_briefing call succeeded", toolLogs().at(-1)?.result?.success === true);
  pass("The briefing is posted in the bot's chat", briefingText.length > 0);
  const blocks = fenceBlocks(briefingText);
  const ids = blocks.flatMap((block) => block?.items.map((item) => `${item.entity}:${item.id}`) ?? []);
  pass("The briefing has item-card blocks that parse", blocks.length === 3 && blocks.every(Boolean), blocks);
  pass(
    "The cards are the day's event, today's tasks (important first) and the ones left from before",
    JSON.stringify(ids) ===
      JSON.stringify([`event:${standupId}`, `task:${ship}`, `task:${habit}`, `task:${late}`, `task:${late2}`]) ||
      JSON.stringify(ids) ===
        JSON.stringify([`event:${standupId}`, `task:${ship}`, `task:${habit}`, `task:${late2}`, `task:${late}`]),
    ids,
  );
  const changesBeforeCarry = planner.history({ limit: 200 }).length;

  // (1) Move all is one change and one undo — through the agent tool path; an agent's bulk move asks first.
  const carry = await call(chief.id, "plan_carry_over", { from: yesterday, to: today, reason: "Morning plan" });
  pass("An agent's Move all of 2 tasks waits for the user's approval", carry.json.status === "pending", carry.json);
  const decided = planner.decide({ proposalId: carry.json.proposalId, approve: true });
  pass("Approving moves both tasks in one change", decided?.status === "applied", decided);
  pass(
    "Both tasks are due today, the time kept",
    planner.task(late)?.due?.date === today &&
      planner.task(late2)?.due?.date === today &&
      planner.task(late2)?.due?.time === "09:30",
  );
  pass("One journal entry", planner.history({ limit: 200 }).length === changesBeforeCarry + 1);
  const undone = await call(chief.id, "plan_undo", {});
  pass("One plan_undo puts both back", undone.json.status === "done", undone.json);
  pass(
    "Both are due yesterday again",
    planner.task(late)?.due?.date === yesterday && planner.task(late2)?.due?.date === yesterday,
  );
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
