// Fork (docs/fork/FEATURES.md, "Sidebar previews from the chat"): chats written outside a turn (seeded
// test data, imports, restores) kept the stored preview "No messages yet" over fifty messages. On start
// the preview is filled from the chat, without moving the chat in a sidebar sorted by activity.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ConversationMessage } from "@openbot/contracts/ipc";
import { afterEach, describe, expect, it } from "vitest";
import { AgentStore } from "./agent-store";
import { runCauseEffect } from "./effect-boundary";
import { latestPreviewText } from "./fork-chat-preview-fill";
import { OpenBotDatabase } from "./openbot-database";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function message(id: string, patch: Partial<ConversationMessage>): ConversationMessage {
  return { id, author: "assistant", text: "", createdAt: "2026-11-29T10:00:00.000Z", status: "completed", ...patch };
}

describe("the preview text of a chat", () => {
  it("is the newest plain reply or request", () => {
    expect(
      latestPreviewText([
        message("u1", { author: "user", source: "user", text: "Draw it." }),
        message("a1", { itemType: "agentMessage", text: "Here is the chart." }),
        message("tool", { itemType: "commandExecution", text: "ls -la" }),
        message("empty", { itemType: "agentMessage", text: "  " }),
      ]),
    ).toBe("Here is the chart.");
    expect(latestPreviewText([message("u1", { author: "user", source: "user", text: "Hello?" })])).toBe("Hello?");
    expect(latestPreviewText([message("r", { author: "user", source: "routine", text: "Routine ran." })])).toBeNull();
    expect(latestPreviewText([])).toBeNull();
  });
});

describe("filling empty chat previews", () => {
  it("fills a chat written outside a turn and keeps its activity time", async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-preview-fill-"));
    roots.push(root);
    const userData = join(root, "user-data");
    const database = new OpenBotDatabase(userData);
    const store = new AgentStore(userData, join(root, "home"), database);
    try {
      await runCauseEffect(store.initialize());
      await runCauseEffect(store.getOrCreate("charts", "Charts", "Test agent"));
      await runCauseEffect(store.getOrCreate("empty", "Empty", "Test agent"));
      const threadId = await runCauseEffect(store.ensureThreadId("charts"));
      database.persistConversation(
        {
          agentId: "charts",
          threadId,
          activeTurnId: null,
          revision: 0,
          messages: [
            message("u0", { author: "user", source: "user", text: "Fifty charts, please." }),
            message("a49", { itemType: "agentMessage", text: "**50. Flow for the router billing**" }),
          ],
        },
        "test.seeded",
        {},
        "test:charts",
      );
      const before = new Map(store.list().map((agent) => [agent.id, agent]));
      expect(before.get("charts")?.preview).toBe("No messages yet");

      const filled = store.fillEmptyPreviews((agent) =>
        agent.threadId
          ? latestPreviewText(database.readConversationPage(agent.id, agent.threadId, { type: "latest" }, 20).messages)
          : null,
      );

      expect(filled).toBe(1);
      const after = new Map(store.list().map((agent) => [agent.id, agent]));
      expect(after.get("charts")?.preview).toBe("**50. Flow for the router billing**");
      expect(after.get("charts")?.updatedAt).toBe(before.get("charts")?.updatedAt);
      expect(after.get("empty")?.preview).toBe("No messages yet");
      expect(store.fillEmptyPreviews(() => "Other text")).toBe(1);
      expect(new Map(store.list().map((agent) => [agent.id, agent])).get("charts")?.preview).toBe(
        "**50. Flow for the router billing**",
      );
    } finally {
      database.close();
    }
  });
});
