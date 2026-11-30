// Fork (WP-MAGIC, docs/fork/FEATURES.md "Magic Lines ✦"): a fake Codex app-server for scripts/fork/magic-lines/e2e.ts.
// A Magic Lines call ("You are Magic Lines…") is answered by the deterministic fake provider from the prompt's
// own lines (src/renderer/src/features/planner/magic-memory-host.ts), after MAGIC_FAKE_DELAY_MS, so the skeleton
// shows. Every call is logged to MAGIC_FAKE_LOG. Run by bun (it imports TypeScript).
import { appendFileSync } from "node:fs";
import { fakeMagicReply } from "@openbot/contracts/planner-magic-fake";

if (process.argv.includes("--version")) {
  process.stdout.write("codex-cli 0.160.1\n");
  process.exit(0);
}

const LOG = process.env.MAGIC_FAKE_LOG;
const DELAY = Number(process.env.MAGIC_FAKE_DELAY_MS ?? 520);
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

const log = (entry: object) => {
  if (LOG) appendFileSync(LOG, `${JSON.stringify({ at: Date.now(), ...entry })}\n`);
};
const write = (message: object) => process.stdout.write(`${JSON.stringify(message)}\n`);
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") process.exit(0);
  throw error;
});

function finish(threadId: string, turnId: string, text: string) {
  write({
    method: "item/completed",
    params: { threadId, turnId, item: { type: "agentMessage", id: `message-${turnId}`, text, phase: "final_answer" } },
  });
  write({
    method: "turn/completed",
    params: {
      threadId,
      turn: { id: turnId, status: "completed" },
    },
  });
}

interface RpcParams {
  threadId?: string;
  turnId?: string;
  input?: { text?: string }[];
  outputSchema?: object;
}

function answer(message: { id: number | string; method: string; params?: RpcParams }) {
  const params = message.params ?? {};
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
      const threadId = String(params.threadId ?? "");
      const text = (params.input ?? []).map((item) => item.text ?? "").join("\n");
      write({ id: message.id, result: { turn: { id: turnId, status: "inProgress", items: [] } } });
      write({ method: "turn/started", params: { threadId, turn: { id: turnId } } });
      const magic = text.includes("You are Magic Lines");
      log({
        kind: "turn",
        magic,
        schema: Boolean(params.outputSchema),
        lines: magic ? (text.match(/"id":/gu)?.length ?? 0) : 0,
      });
      const reply = magic ? fakeMagicReply(text) : "Done.";
      return setTimeout(() => finish(threadId, turnId, reply), magic ? DELAY : 20);
    }
    case "turn/interrupt":
      write({ id: message.id, result: {} });
      return write({
        method: "turn/completed",
        params: { threadId: params.threadId, turn: { id: params.turnId, status: "interrupted" } },
      });
    default:
      log({ kind: "unknown", method: message.method });
      return write({ id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } });
  }
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let newline = buffer.indexOf("\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line) {
      const message = JSON.parse(line);
      if (message.method && message.id !== undefined) answer(message);
    }
    newline = buffer.indexOf("\n");
  }
});
