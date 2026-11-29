// @vitest-environment node
// Fork (docs/fork/FEATURES.md, "Pin any message"): a person pins any shown message of a chat or a side
// thread (their own, an agent's answer, and an agent's reply inside a turn), and the pins outlive a restart.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AgentSummary,
  type ConversationMessage,
  MESSAGE_PINS_LIMIT,
  type PinnedMessagesSnapshot,
} from "@openbot/contracts/ipc";
import { Effect, Result } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runCauseEffect } from "../effect-boundary";
import { MessagePinRefused } from "../message-pins";
import { OpenBotDatabase } from "../openbot-database";
import { MessagePins } from "./message-pins";

const AGENT = "agent-pins";
const MAIN = "thread-main";
const SIDE = "thread-side";
const TASK = "task-side";
const TURN = "turn-1";
const PERSON = { kind: "person", sender: null } as const;

let root: string;
let database: OpenBotDatabase;
let changes: string[];

function message(
  id: string,
  author: ConversationMessage["author"],
  index: number,
  extra: Partial<ConversationMessage> = {},
): ConversationMessage {
  return {
    id,
    author,
    text: `Message ${id}`,
    createdAt: new Date(Date.UTC(2026, 10, 29, 9, 0, index)).toISOString(),
    status: "completed",
    ...extra,
  };
}

const AGENT_SUMMARY: AgentSummary = {
  id: AGENT,
  provider: "antigravity",
  name: "Vega",
  title: "Lead",
  description: "",
  notifications: true,
  model: "gemini-3-pro",
  reasoningEffort: "medium",
  threadId: MAIN,
  workspacePath: "/tmp/openbot-pins",
  preview: "",
  updatedAt: "2026-11-29T09:00:00.000Z",
  avatarSeed: "vega",
  avatarHue: null,
  avatarUrl: null,
};

function seed(db: OpenBotDatabase): void {
  db.replaceAgents("seed-pins", [AGENT_SUMMARY], "agents.updated");
  db.connection
    .prepare(
      `INSERT INTO projection_threads
         (thread_id, agent_id, title, active_turn_id, created_at, updated_at, last_event_sequence)
       VALUES (?, ?, 'Research thread', NULL, '2026-11-29', '2026-11-29', 0)`,
    )
    .run(SIDE, AGENT);
  db.persistConversation(
    {
      agentId: AGENT,
      threadId: MAIN,
      activeTurnId: null,
      revision: 0,
      messages: [
        message("user-1", "user", 0, { source: "user" }),
        message(`${TURN}:assistant:3`, "assistant", 1, { turnId: TURN, itemType: "commentary" }),
        message("answer-1", "assistant", 2, { turnId: TURN, itemType: "final_answer" }),
        message("streaming-1", "assistant", 3, { status: "streaming" }),
        message("system-1", "system", 4),
        ...Array.from({ length: MESSAGE_PINS_LIMIT + 1 }, (_, index) => message(`filler-${index}`, "user", 10 + index)),
      ],
    },
    "test.seeded",
  );
  db.persistConversation(
    {
      agentId: AGENT,
      threadId: SIDE,
      activeTurnId: null,
      revision: 0,
      messages: [message("side-1", "assistant", 0, { turnId: "turn-side", itemType: "commentary" })],
    },
    "test.seeded",
  );
}

function pins(db: OpenBotDatabase): MessagePins {
  return new MessagePins({
    store: { list: () => [{ id: AGENT, threadId: MAIN }], database: db },
    tasks: {
      threadIdsForAgent: (agentId) => (agentId === AGENT ? [SIDE] : []),
      taskForThread: (threadId) => (threadId === SIDE ? TASK : null),
      has: (agentId, taskId) => agentId === AGENT && taskId === TASK,
      require: () => ({ threadId: SIDE, title: "Research thread" }),
    },
    changed: (agentId) => changes.push(agentId),
  });
}

async function setPin(
  target: MessagePins,
  messageId: string,
  pinned: boolean,
  taskId?: string,
): Promise<PinnedMessagesSnapshot | MessagePinRefused["reason"]> {
  const input =
    taskId === undefined ? { agentId: AGENT, messageId, pinned } : { agentId: AGENT, taskId, messageId, pinned };
  const result = await Effect.runPromise(Effect.result(target.set(input, PERSON)));
  if (Result.isSuccess(result)) return result.success;
  if (result.failure instanceof MessagePinRefused) return result.failure.reason;
  throw result.failure;
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "openbot-message-pins-"));
  database = new OpenBotDatabase(root);
  await runCauseEffect(database.initialize());
  seed(database);
  changes = [];
});

afterEach(() => {
  database.close();
  rmSync(root, { recursive: true, force: true });
});

describe("MessagePins", () => {
  it("pins a person's message, an agent's answer and an agent's reply inside a turn", async () => {
    const target = pins(database);
    await setPin(target, "user-1", true);
    await setPin(target, "answer-1", true);
    const snapshot = await setPin(target, `${TURN}:assistant:3`, true);
    expect(snapshot).not.toBeTypeOf("string");
    const listed = target.list(AGENT).pins;
    expect(listed.map((pin) => [pin.messageId, pin.author, pin.taskId])).toEqual(
      expect.arrayContaining([
        ["user-1", "user", null],
        ["answer-1", "agent", null],
        [`${TURN}:assistant:3`, "agent", null],
      ]),
    );
    expect(listed).toHaveLength(3);
    expect(listed.every((pin) => pin.pinnedBy.kind === "person")).toBe(true);
    expect(changes).toEqual([AGENT, AGENT, AGENT]);
  });

  it("pins an agent's reply in a side thread under its task", async () => {
    const target = pins(database);
    await setPin(target, "side-1", true, TASK);
    expect(target.list(AGENT).pins).toEqual([
      expect.objectContaining({ messageId: "side-1", taskId: TASK, threadTitle: "Research thread", author: "agent" }),
    ]);
  });

  it("unpins, and pinning twice or unpinning twice changes nothing more", async () => {
    const target = pins(database);
    await setPin(target, "answer-1", true);
    await setPin(target, "answer-1", true);
    expect(target.list(AGENT).pins).toHaveLength(1);
    await setPin(target, "answer-1", false);
    await setPin(target, "answer-1", false);
    expect(target.list(AGENT).pins).toEqual([]);
    expect(changes).toEqual([AGENT, AGENT]);
  });

  it("refuses a message that is still streaming, a system line, and a message of another chat", async () => {
    const target = pins(database);
    expect(await setPin(target, "streaming-1", true)).toBe("not-found");
    expect(await setPin(target, "system-1", true)).toBe("not-found");
    expect(await setPin(target, "side-1", true)).toBe("not-found");
    expect(await setPin(target, "user-1", true, "task-other")).toBe("not-found");
    expect(target.list(AGENT).pins).toEqual([]);
  });

  it("refuses a pin over the limit of one chat", async () => {
    const target = pins(database);
    for (let index = 0; index < MESSAGE_PINS_LIMIT; index += 1) await setPin(target, `filler-${index}`, true);
    expect(await setPin(target, `filler-${MESSAGE_PINS_LIMIT}`, true)).toBe("limit");
    expect(target.list(AGENT).pins).toHaveLength(MESSAGE_PINS_LIMIT);
  });

  it("keeps the pins after the database is opened again (an app restart)", async () => {
    await setPin(pins(database), `${TURN}:assistant:3`, true);
    await setPin(pins(database), "side-1", true, TASK);
    database.close();
    database = new OpenBotDatabase(root);
    await runCauseEffect(database.initialize());
    expect(
      pins(database)
        .list(AGENT)
        .pins.map((pin) => pin.messageId)
        .sort(),
    ).toEqual(["side-1", `${TURN}:assistant:3`]);
  });
});
