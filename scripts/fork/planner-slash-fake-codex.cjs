#!/usr/bin/env node
// Fork (docs/fork/FEATURES.md #150): a fake Codex app-server for scripts/fork/planner-slash-e2e.ts.
// It logs every turn (input text, sandbox policy) and tool result to PLANNER_FAKE_LOG, and plays scripted
// tool calls: "PLANNER-CALL <<ARGS{...}ARGS>>" in a user message, and the planner briefs (an analysis run tries
// a write first, which must be refused, then hands in its plan).
const { appendFileSync } = require("node:fs");

if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\n");
  process.exit(0);
}
const LOG = process.env.PLANNER_FAKE_LOG;
const config = {
  config: { mcp_servers: {} },
  layers: [
    {
      name: { type: "user", file: "/fake/.codex/config.toml", profile: null },
      version: "1",
      config: { mcp_servers: {} },
    },
  ],
};
let buffer = "";
let threads = 0;
let turns = 0;
let callCount = 0;
let draftTurns = 0;
const waiting = new Map();
const queued = new Map();
process.stdout.on("error", (error) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});
const log = (entry) => LOG && appendFileSync(LOG, `${JSON.stringify(entry)}\n`);
const write = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const finish = (threadId, turnId, text) => {
  const item = { type: "agentMessage", id: `message-${turnId}`, text, phase: "final_answer" };
  write({ method: "item/completed", params: { threadId, turnId, item } });
  write({ method: "turn/completed", params: { threadId, turn: { id: turnId, status: "completed" } } });
};
const next = (turnId) => {
  const turn = queued.get(turnId);
  const call = turn.calls.shift();
  if (!call) {
    queued.delete(turnId);
    return finish(turn.threadId, turnId, turn.answerFrom ? turn.answerFrom(turn.lastResult) : turn.answer);
  }
  callCount += 1;
  const id = `tool-${callCount}`;
  const { __tool, ...args } = call;
  waiting.set(id, { threadId: turn.threadId, turnId, tool: __tool });
  write({
    id,
    method: "item/tool/call",
    params: {
      threadId: turn.threadId,
      turnId,
      callId: `call-${callCount}`,
      namespace: "openbot",
      tool: "tool_call",
      arguments: { name: `openbot.${__tool}`, arguments: args },
    },
  });
};
const plan = (text) => {
  const marked = [...text.matchAll(/<<ARGS([\s\S]*?)ARGS>>/g)].at(-1);
  if (text.includes("PLANNER-CALL") && marked) return { calls: [JSON.parse(marked[1])], answer: "Done." };
  // Fork ("⌥Space launcher"): an Ask reads the agenda and answers with the items as live rows.
  if (text.includes("[Launcher ask]"))
    return {
      calls: [{ __tool: "plan_agenda" }],
      answerFrom: (result) => {
        let agenda = {};
        try {
          agenda = JSON.parse(result?.contentItems?.[0]?.text ?? "{}");
        } catch {}
        const items = [
          ...(agenda.events ?? []).map((event) => ({ entity: "event", id: event.id })),
          ...(agenda.overdue ?? []),
          ...(agenda.due ?? []),
        ]
          .slice(0, 6)
          .map((item) => (item.entity ? item : { entity: "task", id: item.id }));
        return `Here is your day:\n\n\`\`\`openbot-planner\n${JSON.stringify({ title: "Today", items })}\n\`\`\`\n\nStart with the first one.`;
      },
    };
  if (text.includes("[Planner analysis"))
    return {
      calls: [
        { __tool: "plan_create_task", title: "A side effect the analysis must not make" },
        {
          __tool: "plan_submit_draft",
          summary: "Plan: fix the preset, then test the three clips",
          contentMd: "1. Reproduce\n2. Fix the preset\n3. Test",
          estimateMin: 45,
          confidence: 0.7,
        },
      ],
      answer: "I sent the plan.",
    };
  if (text.includes("[Planner draft]") && ++draftTurns % 2 === 1)
    return {
      calls: [
        {
          __tool: "plan_submit_draft",
          summary: "First draft: a new preset",
          contentMd: "New H.264 preset",
          confidence: 0.9,
        },
      ],
      answer: "Draft sent.",
    };
  if (text.includes("[Planner draft]"))
    return { calls: [], answer: "The other draft: rewrite the exporter.\n\nDetails…" };
  return { calls: [], answer: "Done." };
};
const answer = (message) => {
  const params = message.params || {};
  switch (message.method) {
    case "initialize":
      return write({ id: message.id, result: {} });
    case "account/read":
      return write({ id: message.id, result: { account: { type: "chatgpt", email: "codex@example.com" } } });
    case "account/rateLimits/read":
      return write({
        id: message.id,
        result: { rateLimits: { limitId: "codex", primary: null, secondary: null }, rateLimitsByLimitId: null },
      });
    case "model/list":
      return write({
        id: message.id,
        result: {
          data: [
            { model: "gpt-6-luna", displayName: "GPT-6 Luna" },
            { model: "gpt-5.5", displayName: "GPT-5.5" },
          ],
        },
      });
    case "plugin/list":
      return write({ id: message.id, result: { marketplaces: [] } });
    case "config/read":
      return write({ id: message.id, result: config });
    case "config/batchWrite":
      return write({ id: message.id, result: {} });
    case "thread/start":
      threads += 1;
      return write({ id: message.id, result: { thread: { id: `thread-${threads}`, turns: [] } } });
    case "thread/resume":
      return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "thread/unsubscribe":
      return write({ id: message.id, result: { status: "Unsubscribed" } });
    case "thread/turns/list":
    case "thread/items/list":
      return write({ id: message.id, result: { data: [], nextCursor: null } });
    case "thread/read":
      return write({ id: message.id, result: { thread: { id: params.threadId, turns: [] } } });
    case "turn/start": {
      turns += 1;
      const turnId = `turn-${turns}`;
      const text = (params.input || []).map((item) => item.text || "").join("\n");
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId: params.threadId, turn: { id: turnId } } });
      log({ kind: "turn", threadId: params.threadId, turnId, text, sandbox: params.sandboxPolicy ?? null });
      queued.set(turnId, { threadId: params.threadId, ...plan(text) });
      // PLANNER_FAKE_DELAY_MS slows the planner runs down, so a recording shows them working.
      const slow = /\[Planner (analysis|draft)/u.test(text) ? Number(process.env.PLANNER_FAKE_DELAY_MS ?? 20) : 20;
      return setTimeout(() => next(turnId), slow);
    }
    case "turn/interrupt":
      write({ id: message.id, result: {} });
      return write({
        method: "turn/completed",
        params: { threadId: params.threadId, turn: { id: params.turnId, status: "interrupted" } },
      });
    default:
      return write({ id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } });
  }
};
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let newline = buffer.indexOf("\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line) {
      const message = JSON.parse(line);
      if (message.method && message.id !== undefined) answer(message);
      else if (!message.method && waiting.has(message.id)) {
        const turn = waiting.get(message.id);
        waiting.delete(message.id);
        const queuedTurn = queued.get(turn.turnId);
        if (queuedTurn) queuedTurn.lastResult = message.result ?? null;
        log({
          kind: "tool",
          tool: turn.tool,
          threadId: turn.threadId,
          turnId: turn.turnId,
          result: message.result ?? null,
          error: message.error ?? null,
        });
        next(turn.turnId);
      }
    }
    newline = buffer.indexOf("\n");
  }
});
