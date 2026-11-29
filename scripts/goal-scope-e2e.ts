// Fork (docs/fork/FEATURES.md, "/goal", "One goal per thread"): checks that a goal belongs to the thread
// where `/goal` was typed. 29 Nov 2026: Vegapunk's side-thread goal put "[Goal mode is on … (turn 1 of
// 25)]" into its own chat's prompts, both threads ran it, and after the own chat reported completed the
// next message carried "turn 1 of 25" again.
//
// Runs the real agent service, mailbox, drain scheduler, turn lifecycle and tool router on a temporary
// profile with a fake Codex app-server; no window, no real model. The fake answers each turn with the
// `goal_status` call of the first rule whose text the turn's prompt contains (`control.json`), else
// "Done.". A restart is `stop()` and a new service on the same profile.
// `bun scripts/goal-scope-e2e.ts`. Writes .openbot-build/goal-scope-e2e/report.json.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AGENT_PROVIDERS } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import type { AgentBrowserHost } from "../src/backend/agent/turn-lifecycle";

const OUT = resolve(import.meta.dirname, "../.openbot-build/goal-scope-e2e");
const root = await mkdtemp(join(tmpdir(), "openbot-goal-scope-"));
const userData = join(root, "user-data");
const home = join(root, "home");
const fakeCodex = join(root, "codex");
const fakeLog = join(root, "codex.jsonl");
const controlPath = join(root, "control.json");
const goalsPath = join(userData, "fork-goals.json");
const FOOTER = "[Goal mode is on";
const GOAL_PROMPT = "[Goal mode] The user gave you a goal.";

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
const finish = (threadId, turnId) => {
  const item = { type: "agentMessage", id: "message-" + turnId, text: "Done.", phase: "final_answer" };
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
};
/** The first rule whose text the prompt contains; it is used once. */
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
      const text = (params.input || []).map((item) => item.text || "").join("\\n");
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      const rule = takeRule(text);
      log({ turnStarted: turnId, threadId: params.threadId, text, rule: rule ? rule.match : null });
      if (!rule) return setTimeout(() => finish(params.threadId, turnId), 20);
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
          arguments: { name: "openbot.goal_status", arguments: rule.args },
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
        log({ toolResult: turn.turnId, threadId: turn.threadId, rule: turn.rule, result: message.result ?? null, error: message.error ?? null });
        finish(turn.threadId, turn.turnId);
      }
    }
    newline = buffer.indexOf("\\n");
  }
});
`;

interface GoalArgs {
  status: "continue" | "waiting" | "completed" | "needs-input" | "blocked";
  next?: string;
  detail?: string;
  proof?: string;
}
interface LogEntry {
  at: number;
  turnStarted?: string;
  toolResult?: string;
  threadId: string;
  text?: string;
  rule: string | null;
  result?: { success: boolean; contentItems: { type: string; text: string }[] } | null;
}
interface SavedGoal {
  agentId: string;
  taskId?: string | null;
  text: string;
  state: string;
  turn: number;
  maxTurns: number;
  startedBy: string;
}

const report: {
  checks: { name: string; passed: boolean; detail?: string }[];
  prompts: { threadId: string; rule: string | null; head: string; footer: boolean; goalPrompt: boolean }[];
  goals: SavedGoal[];
  passed: boolean;
  error?: string;
} = { checks: [], prompts: [], goals: [], passed: false };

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
  // GOAL_SCOPE_SOFT=1 records a failed check and goes on (for a before run on the old code).
  if (!process.env.GOAL_SCOPE_SOFT) assert.ok(condition, detail ? `${name}: ${detail}` : name);
}

/** A check on state that the turn's end writes a moment after the provider's last event. */
async function eventually(name: string, condition: () => boolean, detail: () => string, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (!condition() && Date.now() < deadline) await new Promise((done) => setTimeout(done, 100));
  pass(name, condition(), detail());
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

function setRules(rules: { match: string; args: GoalArgs }[]) {
  writeFileSync(controlPath, JSON.stringify({ rules }));
}

function savedGoals(): SavedGoal[] {
  try {
    const saved = JSON.parse(readFileSync(goalsPath, "utf8"));
    return Array.isArray(saved.goals) ? saved.goals : [];
  } catch {
    return [];
  }
}

const goalOf = (agentId: string, taskId: string | null) =>
  savedGoals().find((goal) => goal.agentId === agentId && (goal.taskId ?? null) === taskId) ?? null;

/** The prompt of the first turn started after `since` whose text contains `marker`. */
async function prompt(marker: string, since: number) {
  const entry = await waitFor(`a turn with "${marker}"`, () =>
    entries()
      .slice(since)
      .find((item) => item.turnStarted && item.text?.includes(marker)),
  );
  const text = entry.text ?? "";
  report.prompts.push({
    threadId: entry.threadId,
    rule: entry.rule,
    head: text.slice(0, 160),
    footer: text.includes(FOOTER),
    goalPrompt: text.includes(GOAL_PROMPT),
  });
  return { text, threadId: entry.threadId, turnId: entry.turnStarted ?? "" };
}

/** The goal_status result of the turn. */
async function toolResult(turnId: string) {
  const entry = await waitFor(`the goal_status result of ${turnId}`, () =>
    entries().find((item) => item.toolResult === turnId),
  );
  const text = entry.result?.contentItems.map((item) => item.text).join("\n") ?? "";
  return { success: entry.result?.success === true, text };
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
    busyMessageMode: () => "queue",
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

async function settle(instance: Instance, agentId: string) {
  // A continuation turn is requeued right after a turn ends: idle twice, a moment apart.
  await idle(instance, agentId);
  await new Promise((done) => setTimeout(done, 400));
  await idle(instance, agentId);
}

const send = (instance: Instance, agentId: string, text: string, taskId?: string) =>
  runCauseEffect(instance.agents.sendMessage({ agentId, text, ...(taskId ? { taskId } : {}) }));

let instance: Instance | null = null;
try {
  await writeFile(fakeCodex, FAKE_CODEX, { mode: 0o755 });
  setRules([]);
  instance = await start();
  const vega = await runCauseEffect(
    instance.agents.createAgent({
      name: "Vega",
      description: "Vega runs goals.",
      avatarSeed: "vega",
      avatarHue: null,
      initialMessage: "Hello.",
    }),
  );
  await settle(instance, vega.id);

  // 1. A goal in a side thread. Its first turn waits for teammates, so the goal stays active.
  setRules([
    { match: "This is goal turn 1 of 3", args: { status: "waiting", detail: "five subagents analyze" } },
    { match: "MAIN-CALLS-COMPLETED", args: { status: "completed", detail: "main says done", proof: "none: test" } },
    { match: "SIDE-GO-ON", args: { status: "continue", next: "write the report" } },
    { match: "This is goal turn 2 of 3", args: { status: "completed", detail: "20 ideas", proof: "none: text" } },
  ]);
  let mark = entries().length;
  const side = await runCauseEffect(
    instance.agents.startTask({ agentId: vega.id, text: "/goal --turns 3 SIDEGOAL analyze the repos" }),
  );
  const sideFirst = await prompt("SIDEGOAL", mark);
  pass("The side thread's /goal runs as goal turn 1 of 3", sideFirst.text.includes("This is goal turn 1 of 3"));
  await toolResult(sideFirst.turnId);
  await settle(instance, vega.id);
  await eventually(
    "The side thread's goal is saved for that thread, not the agent's own chat",
    () => goalOf(vega.id, side.id)?.state === "waiting" && goalOf(vega.id, null) === null,
    () => JSON.stringify(savedGoals()),
  );

  // 2. The own chat while the side goal runs: no footer, no goal prompt.
  mark = entries().length;
  await send(instance, vega.id, "MAIN-HELLO what about the Joseph video?");
  const mainHello = await prompt("MAIN-HELLO", mark);
  await settle(instance, vega.id);
  pass(
    "An own-chat message gets no goal footer while a side thread's goal runs",
    !mainHello.text.includes(FOOTER) && !mainHello.text.includes(GOAL_PROMPT),
    mainHello.text,
  );
  pass("The own chat runs in another provider thread", mainHello.threadId !== sideFirst.threadId);

  // 3. goal_status from the own chat does not end the side thread's goal.
  mark = entries().length;
  await send(instance, vega.id, "MAIN-CALLS-COMPLETED");
  const mainCall = await prompt("MAIN-CALLS-COMPLETED", mark);
  const mainResult = await toolResult(mainCall.turnId);
  await settle(instance, vega.id);
  pass(
    "goal_status in the own chat is refused: no goal runs there",
    !mainResult.success && mainResult.text.includes("No goal runs in this thread"),
    mainResult.text,
  );
  await eventually(
    "The side thread's goal still waits, at turn 1",
    () => goalOf(vega.id, side.id)?.state === "waiting" && goalOf(vega.id, side.id)?.turn === 1,
    () => JSON.stringify(savedGoals()),
  );

  // 4. The side thread goes on: footer there, a continuation turn in its own provider thread, completed.
  mark = entries().length;
  await send(instance, vega.id, "SIDE-GO-ON the teammates answered", side.id);
  const sideGoOn = await prompt("SIDE-GO-ON", mark);
  pass(
    "A message in the side thread carries its goal footer",
    sideGoOn.text.includes(FOOTER) && sideGoOn.text.includes("(turn 1 of 3)"),
    sideGoOn.text,
  );
  pass("The side message runs in the side provider thread", sideGoOn.threadId === sideFirst.threadId);
  const sideSecond = await prompt("This is goal turn 2 of 3", mark);
  pass("The goal continues by itself in the side thread", sideSecond.threadId === sideFirst.threadId);
  const sideDone = await toolResult(sideSecond.turnId);
  await settle(instance, vega.id);
  pass("The side thread reports completed", sideDone.success, sideDone.text);
  await eventually(
    "The side goal ended completed at turn 2",
    () => goalOf(vega.id, side.id)?.state === "completed" && goalOf(vega.id, side.id)?.turn === 2,
    () => JSON.stringify(savedGoals()),
  );

  // 5. Completed stays completed: the next message in the side thread and in the own chat.
  mark = entries().length;
  await send(instance, vega.id, "SIDE-AFTER thanks", side.id);
  const sideAfter = await prompt("SIDE-AFTER", mark);
  await settle(instance, vega.id);
  mark = entries().length;
  await send(instance, vega.id, "MAIN-AFTER and now?");
  const mainAfter = await prompt("MAIN-AFTER", mark);
  await settle(instance, vega.id);
  pass(
    "After completed, neither thread's next message gets a goal footer",
    !sideAfter.text.includes(FOOTER) && !mainAfter.text.includes(FOOTER),
    `${sideAfter.text}\n---\n${mainAfter.text}`,
  );
  pass(
    "No turn of the own chat ever had a goal prompt or footer",
    entries()
      .filter((entry) => entry.turnStarted && entry.threadId === mainHello.threadId)
      .every((entry) => !entry.text?.includes(FOOTER) && !entry.text?.includes(GOAL_PROMPT)),
  );

  // 6. Two goals at once: the own chat's and a second side thread's.
  setRules([
    { match: "This is goal turn 1 of 4", args: { status: "waiting", detail: "main waits" } },
    { match: "This is goal turn 1 of 5", args: { status: "continue", next: "other step 2" } },
    { match: "This is goal turn 2 of 5", args: { status: "completed", detail: "other done", proof: "none: test" } },
    { match: "MAIN-GOAL-DONE", args: { status: "completed", detail: "main done", proof: "none: test" } },
  ]);
  mark = entries().length;
  await send(instance, vega.id, "/goal --turns 4 MAINGOAL ship the page");
  const other = await runCauseEffect(
    instance.agents.startTask({ agentId: vega.id, text: "/goal --turns 5 OTHERGOAL compare the stacks" }),
  );
  const mainGoal = await prompt("MAINGOAL", mark);
  const otherFirst = await prompt("OTHERGOAL", mark);
  const otherSecond = await prompt("This is goal turn 2 of 5", mark);
  await toolResult(otherSecond.turnId);
  await settle(instance, vega.id);
  pass(
    "The own chat's goal and the second side thread's goal run in their own provider threads",
    mainGoal.threadId === mainHello.threadId &&
      otherFirst.threadId === otherSecond.threadId &&
      otherFirst.threadId !== mainGoal.threadId,
  );
  await eventually(
    "Each thread keeps its own goal and turn count",
    () =>
      goalOf(vega.id, null)?.state === "waiting" &&
      goalOf(vega.id, null)?.turn === 1 &&
      goalOf(vega.id, other.id)?.state === "completed" &&
      goalOf(vega.id, other.id)?.turn === 2 &&
      goalOf(vega.id, side.id)?.state === "completed",
    () => JSON.stringify(savedGoals()),
  );
  mark = entries().length;
  await send(instance, vega.id, "MAIN-GOAL-DONE");
  const mainDoneTurn = await prompt("MAIN-GOAL-DONE", mark);
  pass(
    "The own chat's message carries the own chat's goal footer",
    mainDoneTurn.text.includes(FOOTER) && mainDoneTurn.text.includes("MAINGOAL"),
    mainDoneTurn.text,
  );
  pass("The own chat's goal_status is recorded", (await toolResult(mainDoneTurn.turnId)).success);
  await settle(instance, vega.id);
  mark = entries().length;
  await send(instance, vega.id, "MAIN-NEXT one more question");
  const mainNext = await prompt("MAIN-NEXT", mark);
  await settle(instance, vega.id);
  pass("After the own chat's completed, its next message gets no footer", !mainNext.text.includes(FOOTER));

  // 7. A restart, with a goal row saved before goals were per thread (no taskId): the side thread's
  //    /goal message id is found in that side thread, so the row moves there, not to the own chat.
  const sideRow = goalOf(vega.id, side.id);
  assert.ok(sideRow, "the side goal row");
  await stop(instance);
  instance = null;
  writeFileSync(
    goalsPath,
    JSON.stringify({
      goals: [{ ...sideRow, taskId: undefined, state: "working", turn: 1, maxTurns: 25 }],
    }),
  );
  instance = await start();
  const migrated = savedGoals();
  pass(
    "A legacy row (no taskId) moves to the side thread whose /goal message started it",
    migrated.length === 1 && migrated[0]?.taskId === side.id,
    JSON.stringify(migrated),
  );
  mark = entries().length;
  await send(instance, vega.id, "MAIN-RESTARTED hello");
  const mainRestarted = await prompt("MAIN-RESTARTED", mark);
  await settle(instance, vega.id);
  pass(
    "After the restart, the own chat gets no footer of the side thread's goal",
    !mainRestarted.text.includes(FOOTER),
  );
  mark = entries().length;
  await send(instance, vega.id, "SIDE-RESTARTED hello", side.id);
  const sideRestarted = await prompt("SIDE-RESTARTED", mark);
  await settle(instance, vega.id);
  pass(
    "After the restart, the side thread's goal footer stays in the side thread",
    sideRestarted.text.includes(FOOTER) && sideRestarted.text.includes("SIDEGOAL"),
    sideRestarted.text,
  );

  report.passed = report.checks.every((check) => check.passed);
  if (!report.passed) process.exitCode = 1;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  report.goals = savedGoals();
  if (instance) await stop(instance);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  for (const check of report.checks) process.stdout.write(`${check.passed ? "ok  " : "FAIL"} ${check.name}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
