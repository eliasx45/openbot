// @vitest-environment node
// Fork (docs/fork/FEATURES.md #196), Cloner sweep 2026-12-07:
// 1. Claude CLI `oauth_org_not_allowed` past-due subscription errors classify as `billing`.
// 2. A pooled account hitting `billing` is marked refused across all models so the pool passes over it,
//    while Fork #81 (backup models switch only at `usage_limit`) stays untouched.

import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { query } from "@anthropic-ai/claude-agent-sdk";
import type { AgentSummary, ConversationSnapshot } from "@openbot/contracts/ipc";
import { classifyFailure } from "@openbot/telemetry";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { forkSwitchesToBackup, TurnLifecycle, type TurnLifecycleOptions } from "./agent/turn-lifecycle";
import { UsageLimitGate } from "./agent/usage-limit-gate";
import type { AgentClient } from "./agent-client";
import type { ClaudeAgentClient as ClaudeAgentClientType } from "./claude-client";
import type { ClaudeCliInfo } from "./cli";
import { getRecord, getString } from "./protocol";

type Message = object;

function fake<T>(value: unknown): T {
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: minimal test double for unrelated lifecycle ports.
  return value as T;
}

const roots: string[] = [];
const clients: ClaudeAgentClientType[] = [];
const gates: UsageLimitGate[] = [];
const lifecycles: TurnLifecycle[] = [];

afterEach(async () => {
  for (const lifecycle of lifecycles.splice(0)) await Effect.runPromise(lifecycle.dispose());
  for (const gate of gates.splice(0)) await Effect.runPromise(gate.dispose());
  for (const client of clients.splice(0)) await Effect.runPromise(client.stop());
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true, maxRetries: 4 })));
});

function createPastDueClaudeStandIn(errorText: string) {
  return (params: Parameters<typeof query>[0]) => {
    const sessionId = params.options?.resume ?? params.options?.sessionId ?? randomUUID();
    let closed = false;
    const out: Message[] = [];
    const waiters: Array<(result: IteratorResult<Message>) => void> = [];
    const write = (message: Message) => {
      const waiter = waiters.shift();
      if (waiter) waiter({ value: message, done: false });
      else out.push(message);
    };
    const finish = () => {
      closed = true;
      for (const waiter of waiters.splice(0)) waiter({ value: undefined, done: true });
    };
    const prompt = params.prompt;
    void (async () => {
      if (typeof prompt === "string") return;
      for await (const _message of prompt) {
        write({
          type: "assistant",
          error: "oauth_org_not_allowed",
          message: {
            id: `msg_${randomUUID()}`,
            type: "message",
            role: "assistant",
            model: "<synthetic>",
            content: [{ type: "text", text: errorText }],
          },
          parent_tool_use_id: null,
          session_id: sessionId,
          uuid: randomUUID(),
        });
        write({
          type: "result",
          subtype: "success",
          is_error: true,
          result: errorText,
          session_id: sessionId,
          uuid: randomUUID(),
          duration_ms: 1,
          duration_api_ms: 1,
          num_turns: 1,
          total_cost_usd: 0,
          usage: { input_tokens: 0, output_tokens: 0 },
          permission_denials: [],
        });
      }
    })();
    return {
      [Symbol.asyncIterator]: () => ({
        next: () =>
          new Promise<IteratorResult<Message>>((resolve) => {
            const next = out.shift();
            if (next) resolve({ value: next, done: false });
            else if (closed) resolve({ value: undefined, done: true });
            else waiters.push(resolve);
          }),
      }),
      close: finish,
      interrupt: async () => undefined,
      setModel: async () => undefined,
      streamInput: async () => undefined,
      supportedModels: async () => [],
      initializationResult: async () => ({
        commands: [],
        agents: [],
        output_style: "default",
        available_output_styles: ["default"],
        models: [],
        account: {},
      }),
    };
  };
}

function createTurnHarness(options: {
  poolHasOtherAccount?: boolean;
  mayFailOver?: boolean;
  providerAccountId?: string;
}) {
  const agentId = "agent-cloner";
  const threadId = "thread-cloner";
  const model = "claude-opus-5-5";
  const accountId = options.providerAccountId ?? "a90213a93931f58d2";
  const agent: AgentSummary = fake<AgentSummary>({
    id: agentId,
    name: "Cloner",
    provider: "claude",
    model,
    providerAccountId: accountId,
    threadId,
  });
  const snapshot: ConversationSnapshot = {
    agentId,
    threadId,
    activeTurnId: null,
    revision: 0,
    messages: [],
  };
  const errors: Array<{ code: string; message: string; causeCode: string | undefined }> = [];
  const store = fake<TurnLifecycleOptions["store"]>({
    get: (id: string) => (id === agentId ? agent : undefined),
    list: () => [agent],
    updatePreview: () => Effect.void,
    database: {
      usage: { recordTurnUsage: () => undefined, readTurnTotals: () => null },
      listProviderSessions: () => [],
      saveTurnTrace: () => undefined,
      saveConversation: () => undefined,
      persistConversationChanges: () => undefined,
    },
  });
  const usageLimits = new UsageLimitGate({
    store,
    hooks: {
      emit: () => undefined,
      emitRuntimeSnapshot: () => undefined,
      scheduleDrain: () => undefined,
      readUsage: () => Effect.succeed(null),
      held: () => Effect.void,
      waits: () => false,
      released: () => Effect.void,
      signInCoversAccount: () => true,
      readsUsage: () => false,
      offeredNoMore: () => undefined,
    },
  });
  gates.push(usageLimits);

  const client = fake<AgentClient>({
    provider: "claude",
    holdsBackgroundWork: () => Effect.succeed(false),
    wakesAfterBackgroundWork: () => Effect.succeed(false),
    request: () => Effect.succeed({}),
  });

  const lifecycle = new TurnLifecycle({
    store,
    mailbox: fake<TurnLifecycleOptions["mailbox"]>({
      useTaskRunsInProvider: () => undefined,
      findDeliveriesByTurn: () => [],
      startingDeliveryForAgent: () => undefined,
      startingDeliveriesForAgent: () => [],
      completedDeliveriesOfTurn: () => [],
      hasOwnReplyFrom: () => false,
      answersHandledRequest: () => false,
      markTerminal: () => [],
      sentFromTurn: () => [],
      followsUpOwnAnswer: () => false,
      awaitsTeammate: () => false,
      laneQueuedIds: () => [],
      requestsHeldByTask: () => [],
      heldRequestIdsOf: () => [],
      moveSteerToTurn: () => Effect.succeed([]),
      releaseMainLaneAfterFinishCheck: () => undefined,
    }),
    mailboxSync: fake<TurnLifecycleOptions["mailboxSync"]>({
      emitQueue: () => undefined,
      syncDeliveryMessage: () => undefined,
      syncMailboxMessages: () => Effect.void,
      retryDeliveryReconciliation: () => Effect.void,
    }),
    conversation: fake<TurnLifecycleOptions["conversation"]>({
      onThreadReleased: () => {},
      agentForThread: (tid: string) => (tid === threadId ? agentId : undefined),
      publicThreadId: (_aid: string, tid: string) => tid,
      isRoutineSession: () => false,
      isExecutionThread: () => false,
      isTaskThread: () => false,
      channelForThread: () => null,
      ensureSnapshot: () => snapshot,
      snapshotToUpdate: () => snapshot,
      snapshotWithTurn: () => snapshot,
      emitConversation: () => undefined,
      publishConversation: () => undefined,
      setSnapshot: () => undefined,
    }),
    providers: fake<TurnLifecycleOptions["providers"]>({
      refreshUsageAfterLimit: () => Effect.void,
    }),
    memories: fake<TurnLifecycleOptions["memories"]>({
      finishTurn: () => new Map(),
    }),
    instructions: fake<TurnLifecycleOptions["instructions"]>({
      startTurn: () => Effect.void,
      finishTurn: () => Effect.succeed(false),
      dropTurn: () => undefined,
    }),
    attention: fake<TurnLifecycleOptions["attention"]>({
      hasAttentionForTurn: () => false,
      takeUserDecline: () => false,
      hasAttentionFor: () => false,
      clearForTurn: () => undefined,
    }),
    browser: fake<TurnLifecycleOptions["browser"]>({
      endControl: () => undefined,
    }),
    compaction: fake<TurnLifecycleOptions["compaction"]>({
      isCompactionTurn: () => false,
      claimTurn: () => false,
      beginTurn: () => undefined,
      finish: () => undefined,
      threadTurnEnded: () => undefined,
      threadIdle: () => undefined,
      requested: () => false,
      retrying: () => false,
      repeatsCompaction: () => false,
      reserve: () => false,
      dropReservation: () => undefined,
    }),
    images: fake<TurnLifecycleOptions["images"]>({
      forgetTurn: () => undefined,
      waitForOperations: () => Effect.void,
      takeTurnImages: () => [],
    }),
    deltas: fake<TurnLifecycleOptions["deltas"]>({
      flushTurn: () => undefined,
      flush: () => undefined,
      buffer: () => undefined,
    }),
    usageLimits,
    planContinuation: fake<TurnLifecycleOptions["planContinuation"]>({
      consider: () => ({ continue: false, reason: "none" }),
      cancel: () => undefined,
      waitsForCheck: () => false,
      limit: () => 0,
    }),
    hooks: {
      emit: () => undefined,
      emitError: (code, error, _aid, context) => {
        errors.push({ code, message: String(error), causeCode: context?.causeCode });
      },
      emitRuntimeSnapshot: () => undefined,
      scheduleDrain: () => undefined,
      steerAgentMessage: () => Effect.void,
      dropRefusedSession: () => Effect.void,
      listAgents: () => [agent],
      redactMcp: (text) => text,
      modelTextMask: () => ({ mask: (text: string) => text, holdBack: 0 }),
      awaitsChannelResult: () => false,
      emitToolUsage: () => undefined,
      turnModel: () => model,
      turnAccount: () => undefined,
      mayFailOver: () => options.mayFailOver ?? false,
      backupReadyAt: () => null,
      blockedBackups: () => null,
      poolHasOtherAccount: () => options.poolHasOtherAccount ?? false,
      poolMovesOffAccount: () => options.poolHasOtherAccount ?? false,
      mayContinueOnBackup: () => false,
      requeueChannelDelivery: () => Effect.succeed(false),
      keepChannelDelivery: () => Effect.succeed(false),
      quietRoutineDelivery: () => false,
      taskForThread: () => null,
      inMessagingLane: () => false,
      isRoutineThread: () => false,
      startedThread: () => false,
      taskOpen: () => false,
      taskBackgroundLost: () => undefined,
      taskReporting: () => false,
      taskFailed: () => undefined,
      conversationTurnEnded: () => Effect.void,
      turnStopped: () => false,
      newChatRequested: () => false,
      hasOpenWait: () => false,
      closeRoutineSession: () => Effect.void,
      releaseTaskQueue: () => {},
      forgetRefusedFiles: () => {},
      redactMcpKeepingUnscanned: (text) => text,
      finishGame: () => Effect.void,
      briefedTaskWorks: () => false,
      workflowRunWorks: () => false,
      waitOpenInChat: () => false,
      waitServesRequests: () => false,
      startedRoutineRun: () => false,
      followProviderModel: () => {},
      threadAgent: (agent) => agent,
      runsOnBackup: () => false,
      automaticBackupReady: () => false,
      channelResultPosted: () => false,
      channelAnswerMissing: () => false,
      channelDeliveredOrWaits: () => false,
      noUpdateCallTextEndsRun: () => false,
      routineRunCancelled: () => false,
      dropClosedTeammateQuestion: () => false,
      taskReportsLostWork: () => false,
      reportBriefs: () => ({ turnOfReport: () => null, stoppedTurns: [] }),
      keepTurnsRead: () => {},
      keepThreadTurnsRead: () => {},
      followUpMessages: () => {},
      followUpResults: () => {},
      reminderFailed: () => {},
      userStoppedTask: () => false,
      nextTurnWaits: () => false,
      continuesClosedWait: () => false,
      forgetRoutineSource: () => {},
      routineReportDue: () => {},
      answerStays: () => {},
      routineAnswered: () => Effect.succeed(null),
      attachAnswerFiles: () => Effect.void,
    },
  });
  lifecycles.push(lifecycle);

  return { agentId, threadId, model, accountId, snapshot, errors, usageLimits, client, lifecycle };
}

describe("Claude past-due billing classification and account-pool pass-over", () => {
  it("classifies oauth_org_not_allowed as billing even when prose lacks billing keywords", async () => {
    const { ClaudeAgentClient } = await import("./claude-client");
    const root = await mkdtemp(join(tmpdir(), "openbot-claude-billing-"));
    roots.push(root);
    const cli: ClaudeCliInfo = { executable: "/bin/echo", version: "2.1.337", source: "managed" };
    const client = new ClaudeAgentClient(
      cli,
      fake<ConstructorParameters<typeof ClaudeAgentClient>[1]>(
        createPastDueClaudeStandIn("Organization access restricted."),
      ),
    );
    clients.push(client);
    client.start();
    const errors: Array<{ causeCode: string | null; message: string | null }> = [];
    const completed: string[] = [];
    client.on("notification", (notification) => {
      if (notification.method === "error") {
        errors.push({
          causeCode: getString(notification.params, "causeCode"),
          message: getString(notification.params, "message"),
        });
      }
      if (notification.method === "turn/completed") completed.push("done");
    });

    const thread = await Effect.runPromise(
      client.request("thread/start", { cwd: root }, (value) => getString(getRecord(value, "thread"), "id")),
    );
    expect(thread).toBeTruthy();
    await Effect.runPromise(
      client.request("turn/start", { threadId: thread, input: [{ type: "text", text: "hi" }] }, (value) => value),
    );
    await expect.poll(() => completed.length, { timeout: 5_000 }).toBe(1);
    expect(errors).toEqual([{ causeCode: "billing", message: "Organization access restricted." }]);
  });

  it("reads the real Claude CLI past-due text as billing without switching backup models (#81)", () => {
    const pastDue =
      "Claude Code can't use your Claude subscription, usually because a payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly), or use an Anthropic API key instead";
    expect(classifyFailure(pastDue)).toBe("billing");
    expect(forkSwitchesToBackup("billing")).toBe(false);
  });

  it("marks a pooled account refused across all models on billing error, while surfacing the error", async () => {
    const { agentId, threadId, model, accountId, errors, usageLimits, client, lifecycle } = createTurnHarness({
      poolHasOtherAccount: true,
      mayFailOver: true,
    });
    const pastDue =
      "Claude Code can't use your Claude subscription, usually because a payment is past due · Pay or renew at https://claude.ai/settings/billing";

    await Effect.runPromise(
      lifecycle.handleNotification(
        {
          method: "turn/started",
          params: { threadId, turn: { id: "turn-1", status: "inProgress" } },
        },
        client,
      ),
    );
    await Effect.runPromise(
      lifecycle.handleNotification(
        {
          method: "error",
          params: { threadId, turnId: "turn-1", message: pastDue, causeCode: "billing" },
        },
        client,
      ),
    );

    // Account is marked failed across all Claude models so pooled agents pass over it.
    expect(usageLimits.isFailed({ provider: "claude", accountId, model }, agentId)).toBe(true);
    expect(usageLimits.isFailed({ provider: "claude", accountId, model: "claude-sonnet-5-5" }, agentId)).toBe(true);
    // Healthy sibling account in the pool stays ready.
    expect(usageLimits.isFailed({ provider: "claude", accountId: null, model }, agentId)).toBe(false);
    // Error is still surfaced immediately (not silently swallowed or moved to a backup model).
    expect(errors).toHaveLength(1);
    expect(errors[0]?.causeCode).toBe("billing");
  });

  it("does not mark an account failed on billing error when there is no other pooled account", async () => {
    const { agentId, threadId, model, accountId, errors, usageLimits, client, lifecycle } = createTurnHarness({
      poolHasOtherAccount: false,
      mayFailOver: true,
    });
    await Effect.runPromise(
      lifecycle.handleNotification(
        {
          method: "turn/started",
          params: { threadId, turn: { id: "turn-solo", status: "inProgress" } },
        },
        client,
      ),
    );
    await Effect.runPromise(
      lifecycle.handleNotification(
        {
          method: "error",
          params: { threadId, turnId: "turn-solo", message: "Payment is past due.", causeCode: "billing" },
        },
        client,
      ),
    );
    expect(usageLimits.isFailed({ provider: "claude", accountId, model }, agentId)).toBe(false);
    expect(errors).toHaveLength(1);
  });
});
