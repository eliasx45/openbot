// Fork (perf F5, "Chat events send only what changed"): a chat event copies only the messages that changed
// since the thread's last event; the others keep the copy that event held.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, AgentSummary, ConversationMessage, ConversationSnapshot } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { ConversationRuntime } from "./agent/conversation-runtime";
import { conversationContentSignature } from "./agent/delivery-content";
import { AgentStore } from "./agent-store";
import { runCauseEffect } from "./effect-boundary";
import { OpenBotDatabase } from "./openbot-database";

const AGENT_ID = "agent-copies";
const THREAD_ID = "openbot-thread-agent-copies";

function agentSummary(): AgentSummary {
  return {
    id: AGENT_ID,
    provider: "codex",
    name: "Copies",
    title: "Copies",
    description: "",
    notifications: true,
    model: "gpt-5.5",
    reasoningEffort: "medium",
    threadId: THREAD_ID,
    workspacePath: "/tmp/openbot-fork-copies",
    preview: "",
    updatedAt: "2026-11-29T09:00:00.000Z",
    avatarSeed: "copies",
    avatarHue: null,
    avatarUrl: null,
  };
}

/** A fake with only the members that the code under test calls. */
function fake<T>(value: unknown): T {
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: the fake has only the members the code under test calls.
  return value as T;
}

class OneAgentStore extends AgentStore {
  readonly #agent: AgentSummary;

  constructor(root: string, database: OpenBotDatabase, agent: AgentSummary) {
    super(root, root, database);
    this.#agent = agent;
    this.getOrCreate = fake<AgentStore["getOrCreate"]>(() => Effect.succeed(this.#agent));
  }

  override list(): AgentSummary[] {
    return [this.#agent];
  }

  override get(id: string): AgentSummary | undefined {
    return id === this.#agent.id ? this.#agent : undefined;
  }

  override ensureThreadIdNow(): string {
    return THREAD_ID;
  }

  override ownsThread(threadId: string): boolean {
    return threadId === THREAD_ID;
  }
}

const roots: string[] = [];
const databases: OpenBotDatabase[] = [];

afterEach(async () => {
  for (const database of databases.splice(0)) database.close();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function setUp() {
  const root = await mkdtemp(join(tmpdir(), "openbot-fork-copies-"));
  roots.push(root);
  const database = new OpenBotDatabase(root);
  databases.push(database);
  await runCauseEffect(database.initialize());
  const agent = agentSummary();
  database.replaceAgents("seed-fork-copies", [agent], "agents.imported");
  const now = new Date().toISOString();
  database.connection
    .prepare("INSERT OR IGNORE INTO projection_threads VALUES (?, ?, ?, NULL, ?, ?, 0)")
    .run(THREAD_ID, AGENT_ID, "Copies", now, now);
  const events: AgentEvent[] = [];
  const conversation = new ConversationRuntime(
    new OneAgentStore(root, database, agent),
    (event) => events.push(event),
    () => [agent],
  );
  const chats = () =>
    events.flatMap((event): ConversationSnapshot[] => (event.type === "conversation" ? [event.snapshot] : []));
  return { conversation, chats };
}

function message(id: string, text: string, extra: Partial<ConversationMessage> = {}): ConversationMessage {
  return {
    id,
    turnId: "turn-1",
    author: "assistant",
    text,
    createdAt: `2026-11-29T10:00:0${id}.000Z`,
    status: "completed",
    ...extra,
  };
}

describe("chat event copies", () => {
  it("copies only the changed messages, and an event never shares the live objects", async () => {
    const { conversation, chats } = await setUp();
    const live = conversation.ensureSnapshot(AGENT_ID, THREAD_ID);
    live.messages.push(message("1", "first"), message("2", "second", { status: "streaming" }));
    conversation.emitConversation(live);
    const [first] = chats();
    expect(first?.messages).toHaveLength(2);
    expect(first?.messages[0]).not.toBe(live.messages[0]);

    // In place, as the turn code changes a streamed message.
    const streamed = live.messages[1];
    if (!streamed) throw new Error("missing message");
    streamed.text += " and more";
    streamed.status = "completed";
    conversation.emitConversation(live);
    const second = chats()[1];
    expect(second?.messages[0]).toBe(first?.messages[0]);
    expect(second?.messages[1]).not.toBe(first?.messages[1]);
    expect(second?.messages[1]).toMatchObject({ text: "second and more", status: "completed" });
    expect(first?.messages[1]).toMatchObject({ text: "second", status: "streaming" });

    // A new message is copied; the held ones stay.
    live.messages.push(message("3", "third"));
    conversation.emitConversation(live, "turn.completed", { turnId: "turn-1" });
    const third = chats()[2];
    expect(third?.messages.map((item) => item.id)).toEqual(["1", "2", "3"]);
    expect(third?.messages[0]).toBe(first?.messages[0]);
    expect(third?.messages[1]).toBe(second?.messages[1]);
    expect(third).toEqual(structuredClone(live));
  });

  it("freezes event copies under tests, so a listener that changes one fails here", async () => {
    const { conversation, chats } = await setUp();
    const live = conversation.ensureSnapshot(AGENT_ID, THREAD_ID);
    live.messages.push(message("1", "first", { attachments: [] }));
    conversation.emitConversation(live);
    const copy = chats()[0]?.messages[0];
    expect(Object.isFrozen(copy)).toBe(true);
    expect(Object.isFrozen(copy?.attachments)).toBe(true);
    expect(Object.isFrozen(live.messages[0])).toBe(false);
  });

  it("sends nothing when the chat did not change, and sends a queue position change", async () => {
    const { conversation, chats } = await setUp();
    const live = conversation.ensureSnapshot(AGENT_ID, THREAD_ID);
    live.messages.push(
      message("1", "queued", {
        author: "user",
        turnId: undefined,
        delivery: { id: "delivery-1", status: "queued", position: 2 },
      }),
    );
    conversation.emitConversation(live);
    conversation.emitConversation(live);
    expect(chats()).toHaveLength(1);
    const queued = live.messages[0];
    if (!queued?.delivery) throw new Error("missing delivery");
    queued.delivery = { ...queued.delivery, position: 1 };
    conversation.emitConversation(live);
    expect(chats()).toHaveLength(2);
    expect(chats()[1]?.messages[0]?.delivery?.position).toBe(1);
  });

  it("signs a chat by its messages' content, the same way for every caller", () => {
    const one = { agentId: "a", threadId: "t", activeTurnId: null, revision: 1, messages: [message("1", "x")] };
    const same = structuredClone(one);
    expect(conversationContentSignature(one)).toBe(conversationContentSignature(same));
    same.revision = 9;
    expect(conversationContentSignature(one)).toBe(conversationContentSignature(same));
    const changed = structuredClone(one);
    const first = changed.messages[0];
    if (first) first.text = "y";
    expect(conversationContentSignature(one)).not.toBe(conversationContentSignature(changed));
    expect(conversationContentSignature({ ...one, activeTurnId: "turn" })).not.toBe(conversationContentSignature(one));
  });
});
