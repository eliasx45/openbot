// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSummary, ConversationMessage } from "@openbot/contracts/ipc";
import { Effect, Scope } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConversationRuntime } from "./agent/conversation-runtime";
import { MailboxSync } from "./agent/mailbox-sync";
import type { RoutineScheduler } from "./agent/routine-scheduler";
import { pinnedThreadMessageCount, pinnedThreadMessages, pinThreadMessage } from "./database/pinned-thread-messages";
import { runCauseEffect } from "./effect-boundary";
import { MailboxStore } from "./mailbox-store";
import { OpenBotDatabase } from "./openbot-database";

const roots: string[] = [];
const databases: OpenBotDatabase[] = [];

afterEach(async () => {
  for (const db of databases.splice(0)) db.close();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function createDatabase(prefix: string): Promise<{ root: string; database: OpenBotDatabase }> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  const database = new OpenBotDatabase(root);
  databases.push(database);
  await runCauseEffect(database.initialize());
  return { root, database };
}

function makeAgent(id = "chief", threadId = "openbot-thread-chief"): AgentSummary & { threadId: string } {
  return {
    id,
    provider: "codex",
    name: "Chief",
    title: "Coordinator",
    description: "",
    notifications: true,
    model: "gpt-5.6-luna",
    reasoningEffort: "medium",
    threadId,
    workspacePath: `/tmp/openbot-${id}`,
    preview: "Hello",
    updatedAt: "2026-11-30T09:00:00.000Z",
    avatarSeed: id,
    avatarHue: null,
    avatarUrl: null,
  };
}

function makeMessage(index: number, overrides: Partial<ConversationMessage> = {}): ConversationMessage {
  const second = String(index % 60).padStart(2, "0");
  const minute = String(Math.floor(index / 60) % 60).padStart(2, "0");
  return {
    id: `msg-${String(index).padStart(3, "0")}`,
    author: index % 2 === 0 ? "user" : "assistant",
    text: `Message ${index}`,
    createdAt: `2026-11-30T08:${minute}:${second}.000Z`,
    status: "completed",
    ...overrides,
  };
}

describe("chat-switching backend query optimizations", () => {
  it("drives pinnedThreadMessages from projection_pinned_thread_messages via CROSS JOIN", async () => {
    const { database } = await createDatabase("openbot-pins-plan-");
    const agent = makeAgent();
    database.replaceAgents("seed-agents", [agent], "agents.imported");
    const messages = Array.from({ length: 120 }, (_, i) => makeMessage(i));
    database.persistConversationChanges({
      agentId: agent.id,
      threadId: agent.threadId,
      activeTurnId: null,
      changedMessages: messages,
      eventType: "conversation.updated",
    });
    pinThreadMessage(database.connection, agent.threadId, "msg-010", "2026-11-30T09:01:00.000Z", {
      kind: "person",
      sender: null,
    });
    pinThreadMessage(database.connection, agent.threadId, "msg-099", "2026-11-30T09:02:00.000Z", {
      kind: "agent",
      agentId: agent.id,
    });

    const plan = database.connection
      .prepare(
        `EXPLAIN QUERY PLAN SELECT pins.thread_id, pins.pinned_at, pins.pinned_by_kind, pins.pinned_by_id, pins.pinned_by_name,
           messages.message_json
         FROM projection_pinned_thread_messages AS pins
         CROSS JOIN projection_thread_messages AS messages
           ON messages.thread_id = pins.thread_id AND messages.message_id = pins.message_id
         WHERE pins.thread_id IN (SELECT value FROM json_each(?))
         ORDER BY pins.pinned_at DESC, pins.rowid DESC
         LIMIT ?`,
      )
      .all(JSON.stringify([agent.threadId]), 50)
      .map((row) => String(row.detail));

    expect(plan[0]).toContain("SEARCH pins USING INDEX");
    expect(plan.some((line) => line.includes("thread_messages_ordinal"))).toBe(false);

    const pins = pinnedThreadMessages(database.connection, [agent.threadId], 50);
    expect(pins.map((pin) => pin.message.id)).toEqual(["msg-099", "msg-010"]);
    expect(pinnedThreadMessageCount(database.connection, agent.threadId)).toBe(2);
  });

  it("preserves exact pageInfo olderCount/oldestAt with caching and short-circuiting", async () => {
    const { database } = await createDatabase("openbot-page-bounds-");
    const agent = makeAgent();
    database.replaceAgents("seed-agents", [agent], "agents.imported");

    // Small thread: all rows fit in one page (hasOlder = false)
    const small = Array.from({ length: 10 }, (_, i) => makeMessage(i));
    const oldestCreatedAt = small[0]?.createdAt;
    if (!oldestCreatedAt) throw new Error("expected seed message");
    database.persistConversationChanges({
      agentId: agent.id,
      threadId: agent.threadId,
      activeTurnId: null,
      changedMessages: small,
      eventType: "conversation.updated",
    });
    const smallPage = database.readConversationPage(agent.id, agent.threadId, { type: "latest" }, 50);
    expect(smallPage.messages).toHaveLength(10);
    expect(smallPage.pageInfo).toEqual({
      hasOlder: false,
      olderCursor: null,
      oldestAt: oldestCreatedAt,
    });

    // Large thread: olderCount > 0, cached across repeated reads at same revision, updated after write
    const more = Array.from({ length: 70 }, (_, i) => makeMessage(i + 10));
    database.persistConversationChanges({
      agentId: agent.id,
      threadId: agent.threadId,
      activeTurnId: null,
      changedMessages: more,
      eventType: "conversation.updated",
    });
    const largeFirst = database.readConversationPage(agent.id, agent.threadId, { type: "latest" }, 50);
    const largeSecond = database.readConversationPage(agent.id, agent.threadId, { type: "latest" }, 50);
    expect(largeFirst.messages).toHaveLength(50);
    expect(largeFirst.pageInfo.hasOlder).toBe(true);
    expect(largeFirst.pageInfo.olderCount).toBe(30);
    expect(largeFirst.pageInfo.oldestAt).toBe(oldestCreatedAt);
    expect(largeSecond.pageInfo).toEqual(largeFirst.pageInfo);

    // Adding one more message advances thread revision and invalidates cached olderCount
    database.persistConversationChanges({
      agentId: agent.id,
      threadId: agent.threadId,
      activeTurnId: null,
      changedMessages: [makeMessage(80)],
      eventType: "conversation.updated",
    });
    const afterAppend = database.readConversationPage(agent.id, agent.threadId, { type: "latest" }, 50);
    expect(afterAppend.pageInfo.olderCount).toBe(31);
    expect(afterAppend.pageInfo.oldestAt).toBe(oldestCreatedAt);

    // readConversationLatestWindow returns the same messages without references/pageInfo overhead
    const latestWindow = database.readConversationLatestWindow(agent.id, agent.threadId, 50);
    expect(latestWindow.messages.map((m) => m.id)).toEqual(afterAppend.messages.map((m) => m.id));
    expect(latestWindow.revision).toBe(afterAppend.revision);
  });

  it("avoids spurious mailbox-reconciled writes on read-only open and caches clean reconciliations", async () => {
    const { root, database } = await createDatabase("openbot-mailbox-reconcile-noop-");
    const mailbox = new MailboxStore(root, root, database);
    await runCauseEffect(mailbox.initialize());
    const agent = makeAgent();
    database.replaceAgents("seed-agents", [agent], "agents.imported");
    const messages = Array.from({ length: 12 }, (_, i) => makeMessage(i));
    database.persistConversationChanges({
      agentId: agent.id,
      threadId: agent.threadId,
      activeTurnId: null,
      changedMessages: messages,
      eventType: "conversation.updated",
    });

    const scope = Effect.runSync(Scope.make());
    const stubConversation: Pick<
      ConversationRuntime,
      | "isExecutionThread"
      | "snapshot"
      | "snapshotToUpdate"
      | "snapshotWithTurn"
      | "emitConversation"
      | "hasPublishedConversation"
      | "publishConversation"
    > = {
      isExecutionThread: () => false,
      snapshot: () => undefined,
      snapshotToUpdate: () => undefined,
      snapshotWithTurn: () => undefined,
      emitConversation: () => undefined,
      hasPublishedConversation: () => false,
      publishConversation: () => undefined,
    };
    const stubRoutines: Pick<RoutineScheduler, "reconcileDeliveries" | "stateChanged"> = {
      reconcileDeliveries: () => false,
      stateChanged: () => undefined,
    };
    const sync = new MailboxSync({
      database,
      mailbox,
      // biome-ignore lint/nursery/noUnsafeTypeAssertion: minimal ConversationRuntime stub for unit test
      conversation: stubConversation as unknown as ConversationRuntime,
      // biome-ignore lint/nursery/noUnsafeTypeAssertion: minimal RoutineScheduler stub for unit test
      routines: stubRoutines as unknown as RoutineScheduler,
      scope: () => scope,
      hooks: {
        emit: () => undefined,
        emitError: () => undefined,
        queueHold: () => null,
        channelRequests: () => [],
        threadRequestsChanged: () => undefined,
      },
    });

    const latestWindowSpy = vi.spyOn(database, "readConversationLatestWindow");
    const persistSpy = vi.spyOn(database, "persistConversationChanges");

    // First reconcile: reads latest window once, sees no reaction/mailbox diff, writes NOTHING
    sync.reconcilePersistedMailboxMessages(agent);
    expect(latestWindowSpy).toHaveBeenCalledTimes(1);
    expect(persistSpy).not.toHaveBeenCalled();

    // Second reconcile with unchanged thread + mailbox: skips DB window read completely
    sync.reconcilePersistedMailboxMessages(agent);
    expect(latestWindowSpy).toHaveBeenCalledTimes(1);
    expect(persistSpy).not.toHaveBeenCalled();

    // Adding a reaction bumps mailbox.stateRevision -> next reconcile detects and persists it
    await runCauseEffect(mailbox.setReaction(agent.id, "msg-001", { kind: "user" }, "🔥"));
    sync.reconcilePersistedMailboxMessages(agent);
    expect(latestWindowSpy).toHaveBeenCalledTimes(2);
    expect(persistSpy).toHaveBeenCalledTimes(1);
    const withReaction = database.readConversationMessages(agent.id, agent.threadId, ["msg-001"])[0];
    expect(withReaction?.reaction).toBe("🔥");
    expect(withReaction?.reactions).toEqual([{ emoji: "🔥", actor: { kind: "user" } }]);

    // Removing the reaction clears it back to [] / null and persists the removal
    await runCauseEffect(mailbox.setReaction(agent.id, "msg-001", { kind: "user" }, null));
    sync.reconcilePersistedMailboxMessages(agent);
    expect(latestWindowSpy).toHaveBeenCalledTimes(3);
    expect(persistSpy).toHaveBeenCalledTimes(2);
    const cleared = database.readConversationMessages(agent.id, agent.threadId, ["msg-001"])[0];
    expect(cleared?.reaction).toBeNull();
    expect(cleared?.reactions).toEqual([]);

    // Next reconcile after clearing is a cached no-op again
    sync.reconcilePersistedMailboxMessages(agent);
    expect(latestWindowSpy).toHaveBeenCalledTimes(3);
    expect(persistSpy).toHaveBeenCalledTimes(2);
  });
});
