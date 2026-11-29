import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Fork (docs/fork/FEATURES.md #143): a fake Codex app server for the chat-entry bench. Each turn thinks,
 * runs commands, starts three subagents that keep running, then streams a long Markdown answer.
 */
const ANSWER = [
  "## Progress",
  "",
  "I read the request and the config. The server checks each session and sends `json` back.",
  "",
  "1. Read the **config** file.",
  "2. Open the database.",
  "3. Start the listener.",
  "",
  "```ts",
  "export async function start(path: string): Promise<Server> {",
  "  const config = await readConfig(path);",
  "  return listen(config.port);",
  "}",
  "```",
  "",
  "| Route | Method | Result |",
  "| --- | --- | --- |",
  "| `/health` | GET | `200` |",
  "| `/agents` | GET | agent list |",
  "",
  "The cost is $O(n \\log n)$ for each pass.",
  "",
  "",
].join("\n");

const PIECES = ANSWER.match(/\S+\s*|\s+/gu) ?? [];

const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\\n");
  process.exit(0);
}
const LOG = process.env.OPENBOT_BENCH_CODEX_LOG;
const DELTA_MS = Number(process.env.OPENBOT_BENCH_CODEX_DELTA_MS || "60");
const DELTAS = Number(process.env.OPENBOT_BENCH_CODEX_DELTAS || "30000");
const PIECES = ${JSON.stringify(PIECES)};
const log = (entry) => fs.appendFileSync(LOG, JSON.stringify(entry) + "\\n");
const config = { config: { mcp_servers: {} }, layers: [{ name: { type: "user", file: "/fake/.codex/config.toml", profile: null }, version: "1", config: { mcp_servers: {} } }] };
const prefix = "p" + process.pid + "-";
const SHORT_TITLES = ["Audit the render path", "Profile scroll", "Check the image cache", "Read logs", "Fix the build", "Test", "Measure the dock", "Review the diff"];
const LONG_TITLES = ["Audit every render path of the chat timeline and write down each layout read", "Profile the scroll handler under a streaming answer with eight code blocks", "Check the image cache for posters that load after the first paint of a chat"];
const subagentTitles = (input) => {
  const text = (Array.isArray(input) ? input : []).map((part) => (part && part.text) || "").join(" ");
  const count = Number((/subagents:([0-9]+)/u.exec(text) || [])[1] || "3");
  const titles = /titles:long/u.test(text) ? LONG_TITLES : SHORT_TITLES;
  return Array.from({ length: count }, (_, index) => titles[index % titles.length] + (index >= titles.length ? " " + (index + 1) : ""));
};
let buffer = "";
let threads = 0;
let turns = 0;
let sideProcess = false;
const running = new Map();
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const write = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
const finish = (turnId, status) => {
  const turn = running.get(turnId);
  if (!turn) return;
  running.delete(turnId);
  clearInterval(turn.timer);
  write({ method: "item/completed", params: { threadId: turn.threadId, turnId, item: { type: "agentMessage", id: turn.itemId, text: turn.text, phase: "final_answer" } } });
  write({ method: "turn/completed", params: { threadId: turn.threadId, turn: { id: turnId, status } } });
  log({ turnEnded: turnId, status, at: Date.now() });
};
const steps = (threadId, turnId, titles) => {
  const list = [];
  const id = "reasoning-" + turnId;
  let summary = "";
  list.push(() => write({ method: "item/started", params: { threadId, turnId, item: { type: "reasoning", id, summary: [], content: [] } } }));
  for (let index = 0; index < 12; index += 1) {
    list.push(() => {
      const delta = ["Reading ", "the ", "request. ", "Next ", "I ", "check ", "the ", "tests. "][index % 8];
      summary += delta;
      write({ method: "item/reasoning/summaryTextDelta", params: { threadId, turnId, itemId: id, delta, summaryIndex: 0 } });
    });
  }
  list.push(() => write({ method: "item/completed", params: { threadId, turnId, item: { type: "reasoning", id, summary: [summary], content: [] } } }));
  for (let index = 0; index < 3; index += 1) {
    const command = { type: "commandExecution", id: "command-" + turnId + "-" + index, command: "rg -n render src", cwd: "/tmp", status: "inProgress" };
    list.push(() => write({ method: "item/started", params: { threadId, turnId, item: command } }));
    list.push(() => write({ method: "item/completed", params: { threadId, turnId, item: { ...command, status: "completed", aggregatedOutput: "src/a.ts:1: render\\n", exitCode: 0 } } }));
  }
  titles.forEach((title, index) => {
    const spawn = { type: "collabAgentToolCall", id: "spawn-" + turnId + "-" + index, tool: "spawnAgent", status: "inProgress", senderThreadId: threadId, receiverThreadIds: [], prompt: title + "\\nand report back.", model: "gpt-5.5", agentsStates: {} };
    const child = prefix + "child-" + turnId + "-" + index;
    list.push(() => write({ method: "item/started", params: { threadId, turnId, item: spawn } }));
    list.push(() => write({ method: "item/completed", params: { threadId, turnId, item: { ...spawn, status: "completed", receiverThreadIds: [child], agentsStates: { [child]: { status: "running", message: null } } } } }));
    list.push(() => write({ method: "item/completed", params: { threadId: child, turnId: "child-turn", item: { type: "commandExecution", id: "child-cmd-" + child, command: "bun test", status: "completed" } } }));
  });
  return list;
};
const stream = (threadId, turnId, input) => {
  const itemId = "message-" + turnId;
  const turn = { threadId, itemId, text: "", sent: 0, timer: undefined };
  running.set(turnId, turn);
  const titles = subagentTitles(input);
  const list = steps(threadId, turnId, titles);
  const text = (Array.isArray(input) ? input : []).map((part) => (part && part.text) || "").join(" ");
  const finishEvery = Number((/finish:([0-9]+)/u.exec(text) || [])[1] || "0");
  if (finishEvery > 0) {
    let next = 0;
    const done = setInterval(() => {
      if (next >= titles.length || !running.has(turnId)) return clearInterval(done);
      const child = prefix + "child-" + turnId + "-" + next;
      const wait = { type: "collabAgentToolCall", id: "wait-" + turnId + "-" + next, tool: "wait", status: "completed", senderThreadId: threadId, receiverThreadIds: [child], agentsStates: { [child]: { status: "completed", message: "Done." } } };
      write({ method: "item/started", params: { threadId, turnId, item: { ...wait, status: "inProgress", agentsStates: {} } } });
      write({ method: "item/completed", params: { threadId, turnId, item: wait } });
      next += 1;
    }, finishEvery * 1000);
  }
  list.push(() => write({ method: "item/started", params: { threadId, turnId, item: { type: "agentMessage", id: itemId, text: "", phase: "final_answer" } } }));
  log({ streamStarted: turnId, at: Date.now() });
  turn.timer = setInterval(() => {
    const step = list.shift();
    if (step) return step(turn);
    if (turn.sent >= DELTAS) return finish(turnId, "completed");
    const delta = PIECES[turn.sent % PIECES.length];
    turn.sent += 1;
    turn.text += delta;
    write({ method: "item/agentMessage/delta", params: { threadId, turnId, itemId, delta } });
  }, DELTA_MS);
};
const answerSideTurn = (threadId, turnId) => {
  const item = { type: "agentMessage", id: "message-" + turnId, text: "A short summary.", phase: "final_answer" };
  write({ method: "item/started", params: { threadId, turnId, item: { ...item, text: "" } } });
  write({ method: "item/agentMessage/delta", params: { threadId, turnId, itemId: item.id, delta: item.text } });
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
};
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize":
      sideProcess = (params.clientInfo || {}).name === "openbot-profile";
      return write({ id: message.id, result: {} });
    case "account/read": return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read": return write({ id: message.id, result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null } });
    case "model/list": return write({ id: message.id, result: { data: [{ model: "gpt-5.5", displayName: "GPT-5.5", supportedReasoningEfforts: [{ reasoningEffort: "low" }], defaultReasoningEffort: "low" }] } });
    case "plugin/list": return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read": return write({ id: message.id, result: config });
    case "config/batchWrite": return write({ id: message.id, result: {} });
    case "thread/start": return write({ id: message.id, result: { thread: { id: prefix + "thread-" + (++threads), turns: [] } } });
    case "thread/resume": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe": return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/name/set":
    case "thread/archive":
    case "thread/unarchive": return write({ id: message.id, result: {} });
    case "thread/backgroundTerminals/list":
    case "thread/turns/list":
    case "thread/items/list": return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read": return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      const turnId = prefix + "turn-" + (++turns);
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      if (sideProcess) return answerSideTurn(params.threadId, turnId);
      return stream(params.threadId, turnId, params.input);
    }
    case "turn/interrupt": {
      if (!running.has(params.turnId)) return write({ id: message.id, error: { code: -32600, message: "No active turn." } });
      write({ id: message.id, result: {} });
      return finish(params.turnId, "interrupted");
    }
    default:
      return write({ id: message.id, error: { code: -32601, message: "Method not found: " + message.method } });
  }
};
process.stdin.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  for (;;) {
    const newline = buffer.indexOf("\\n");
    if (newline < 0) break;
    const line = buffer.slice(0, newline).trim();
    buffer = buffer.slice(newline + 1);
    if (!line) continue;
    const message = JSON.parse(line);
    if (message.method && message.id !== undefined) answer(message);
  }
});
process.stdin.on("end", () => process.exit(0));
`;

export async function writeChatEntryCodex(directory: string): Promise<Record<string, string>> {
  await rm(directory, { recursive: true, force: true });
  await mkdir(join(directory, "codex-home"), { recursive: true });
  const path = join(directory, "codex");
  const logPath = join(directory, "codex.jsonl");
  await writeFile(path, FAKE_CODEX);
  await writeFile(join(directory, "package.json"), '{ "type": "commonjs" }\n');
  await chmod(path, 0o755);
  await writeFile(logPath, "");
  return {
    OPENBOT_CODEX_PATH: path,
    CODEX_HOME: join(directory, "codex-home"),
    OPENBOT_BENCH_CODEX_LOG: logPath,
  };
}
