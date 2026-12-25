// @vitest-environment node
// Fork (docs/fork/FEATURES.md #197, repeat-wake-quiet-per-task):
// Once an unprompted wake for a specific (thread, origin, taskId) has settled visibly,
// repeat/interim notifications for that same taskId may end quiet with `routine_no_update`,
// while a second parallel subagent launched from the same user turn still requires showing
// its first result (`"shown"`).

import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { query } from "@anthropic-ai/claude-agent-sdk";
import type { AgentSummary, ConversationSnapshot } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { TurnLifecycle, type TurnLifecycleOptions } from "./agent/turn-lifecycle";
import { UsageLimitGate } from "./agent/usage-limit-gate";
import type { AgentClient } from "./agent-client";
import type { ClaudeAgentClient as ClaudeAgentClientType } from "./claude-client";
import type { ClaudeCliInfo } from "./cli";
import { getArray, getRecord, getString } from "./protocol";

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
  for (const client of clients.splice(0)) await Effect.runPromise(Effect.ignore(client.stop()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function createParallelSubagentStandIn(created: Array<{ write: (msg: Message) => void }>) {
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
    created.push({ write });
    const base = () => ({ parent_tool_use_id: null, session_id: sessionId, uuid: randomUUID() });
    const prompt = params.prompt;
    void (async () => {
      if (typeof prompt === "string") return;
      for await (const _message of prompt) {
        for (const id of ["task-A", "task-B"]) {
          write({
            type: "system",
            subtype: "task_started",
            task_id: id,
            tool_use_id: `toolu_${id}`,
            task_type: "local_agent",
            description: `Subagent ${id}`,
            ...base(),
          });
        }
        write({
          type: "assistant",
          message: {
            id: `msg_${randomUUID()}`,
            type: "message",
            role: "assistant",
            model: "claude-test",
            content: [{ type: "text", text: "Started both subagents." }],
          },
          ...base(),
        });
        write({
          type: "result",
          subtype: "success",
          is_error: false,
          result: "Started both subagents.",
          session_id: sessionId,
          uuid: randomUUID(),
          duration_ms: 1,
          duration_api_ms: 1,
          num_turns: 1,
          total_cost_usd: 0,
          usage: { input_tokens: 1, output_tokens: 1 },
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
      interrupt: async () => undefined,
      supportedModels: async () => [],
      setModel: async () => undefined,
      applyFlagSettings: async () => undefined,
      close: finish,
    };
  };
}

function createTurnHarness() {
  const agentId = "agent-cloner";
  const threadId = "thread-cloner";
  const model = "claude-opus-5-5";
  const agent: AgentSummary = fake<AgentSummary>({
    id: agentId,
    name: "Cloner",
    description: "",
    provider: "claude",
    model,
    threadId,
  });
  const snapshot: ConversationSnapshot = {
    agentId,
    threadId,
    activeTurnId: null,
    revision: 0,
    messages: [],
  };
  const errors: Array<{ code: string; message: string }> = [];
  const store = fake<TurnLifecycleOptions["store"]>({
    get: (id: string) => (id === agentId ? agent : undefined),
    list: () => [agent],
    updatePreview: () => Effect.void,
    studioHistory: { finishTurn: () => Effect.void, startTurn: () => Effect.void },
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
      planWaitedForUser: () => false,
      isReminderDelivery: () => false,
      reminderReference: () => null,
      ownRequestOfResult: () => null,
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
      takeUserDecline: () => false,
      hasAttentionForTurn: () => false,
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
      contextUsage: () => null,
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
      hideAnswer: () => false,
      consider: () => ({ continue: false, reason: "none" }),
      cancel: () => undefined,
      waitsForCheck: () => false,
      limit: () => 0,
    }),
    hooks: {
      emit: () => undefined,
      emitError: (code, error) => {
        errors.push({ code, message: String(error) });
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
      mayFailOver: () => false,
      backupReadyAt: () => null,
      blockedBackups: () => null,
      poolHasOtherAccount: () => false,
      poolMovesOffAccount: () => false,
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

  return { agentId, threadId, snapshot, errors, client, lifecycle };
}

describe("per-taskId repeat-wake quiet guard (fork #197)", () => {
  it("emits paired taskIds alongside continues on Claude wake turns and openbot/turn-continues", async () => {
    const { ClaudeAgentClient } = await import("./claude-client");
    const root = await mkdtemp(join(tmpdir(), "openbot-repeat-wake-"));
    roots.push(root);
    const created: Array<{ write: (msg: Message) => void }> = [];
    const cli: ClaudeCliInfo = { executable: "/bin/false", version: "2.1.337", source: "managed" };
    const client = new ClaudeAgentClient(
      cli,
      fake<ConstructorParameters<typeof ClaudeAgentClient>[1]>(createParallelSubagentStandIn(created)),
    );
    clients.push(client);
    client.start();

    const started: Array<{ turnId: string; continues: string[]; taskIds: string[] }> = [];
    const joined: Array<{ turnId: string; continues: string | null; taskId: string | null }> = [];
    const completed: string[] = [];
    client.on("notification", (notification) => {
      if (notification.method === "turn/started") {
        started.push({
          turnId: getString(getRecord(notification.params, "turn"), "id") ?? "",
          continues: getArray(notification.params, "continues").filter((v): v is string => typeof v === "string"),
          taskIds: getArray(notification.params, "taskIds").filter((v): v is string => typeof v === "string"),
        });
      }
      if (notification.method === "openbot/turn-continues") {
        joined.push({
          turnId: getString(notification.params, "turnId") ?? "",
          continues: getString(notification.params, "continues"),
          taskId: getString(notification.params, "taskId"),
        });
      }
      if (notification.method === "turn/completed") completed.push("done");
    });

    const threadId = await Effect.runPromise(
      client.request("thread/start", { cwd: root }, (value) => getString(getRecord(value, "thread"), "id")),
    );
    expect(threadId).toBeTruthy();

    await Effect.runPromise(
      client.request("turn/start", { threadId, input: [{ type: "text", text: "launch A and B" }] }, (value) => value),
    );
    await expect.poll(() => completed.length, { timeout: 5_000 }).toBe(1);
    const origin = started[0]?.turnId ?? "";
    expect(origin).toBeTruthy();

    const write = (msg: Message) =>
      created[0]?.write({ parent_tool_use_id: null, session_id: threadId, uuid: randomUUID(), ...msg });

    const runWake = async (taskId: string, runId: string, midTurnTaskId?: string) => {
      const before = completed.length;
      write({ type: "system", subtype: "task_notification", task_id: taskId, run_id: runId, status: "completed" });
      write({
        type: "assistant",
        message: {
          id: `msg_${randomUUID()}`,
          type: "message",
          role: "assistant",
          model: "claude-test",
          content: [{ type: "text", text: `Handled ${taskId}` }],
        },
      });
      if (midTurnTaskId) {
        write({
          type: "system",
          subtype: "task_notification",
          task_id: midTurnTaskId,
          run_id: `${runId}-mid`,
          status: "completed",
        });
      }
      write({
        type: "result",
        subtype: "success",
        is_error: false,
        result: `Handled ${taskId}`,
        duration_ms: 1,
        duration_api_ms: 1,
        num_turns: 1,
        total_cost_usd: 0,
        usage: { input_tokens: 1, output_tokens: 1 },
        permission_denials: [],
      });
      await expect.poll(() => completed.length, { timeout: 5_000 }).toBeGreaterThan(before);
      return started.at(-1);
    };

    expect(await runWake("task-A", "run-a1")).toMatchObject({ continues: [origin], taskIds: ["task-A"] });
    expect(await runWake("task-A", "run-a2", "task-B")).toMatchObject({ continues: [origin], taskIds: ["task-A"] });
    expect(joined).toHaveLength(1);
    expect(joined[0]).toMatchObject({ continues: origin, taskId: "task-B" });
  });

  it("allows quiet on a repeat wake of subagent A, while parallel subagent B still requires showing its first result", async () => {
    const { agentId, threadId, snapshot, errors, client, lifecycle } = createTurnHarness();

    // One user turn launches two parallel subagents: task-A and task-B.
    await Effect.runPromise(
      lifecycle.handleNotification(
        { method: "turn/started", params: { threadId, turn: { id: "turn-user", status: "inProgress" } } },
        client,
      ),
    );
    await Effect.runPromise(
      lifecycle.handleNotification(
        { method: "turn/completed", params: { threadId, turn: { id: "turn-user", status: "completed" } } },
        client,
      ),
    );

    // 1) Subagent A's first wake: must show (#11090).
    await Effect.runPromise(
      lifecycle.handleNotification(
        {
          method: "turn/started",
          params: {
            threadId,
            turn: { id: "turn-wake-a1", status: "inProgress" },
            unprompted: true,
            continues: ["turn-user"],
            taskIds: ["task-A"],
          },
        },
        client,
      ),
    );
    expect(lifecycle.requestNoUpdate(agentId, threadId, "turn-wake-a1")).toBe("shown");
    snapshot.messages.push({
      id: "turn-wake-a1:assistant",
      turnId: "turn-wake-a1",
      author: "assistant",
      itemType: "final_answer",
      status: "completed",
      text: "Subagent A reported.",
      createdAt: new Date().toISOString(),
    });
    await Effect.runPromise(
      lifecycle.handleNotification(
        { method: "turn/completed", params: { threadId, turn: { id: "turn-wake-a1", status: "completed" } } },
        client,
      ),
    );

    // 2) Repeat/interim wake for Subagent A's SAME taskId: quiet is allowed.
    await Effect.runPromise(
      lifecycle.handleNotification(
        {
          method: "turn/started",
          params: {
            threadId,
            turn: { id: "turn-wake-a2", status: "inProgress" },
            unprompted: true,
            continues: ["turn-user"],
            taskIds: ["task-A"],
          },
        },
        client,
      ),
    );
    expect(lifecycle.requestNoUpdate(agentId, threadId, "turn-wake-a2")).toBe("quiet");
    await Effect.runPromise(
      lifecycle.handleNotification(
        { method: "turn/completed", params: { threadId, turn: { id: "turn-wake-a2", status: "completed" } } },
        client,
      ),
    );

    // 3) Parallel Subagent B's FIRST wake (different taskId, same continues: ["turn-user"]):
    //    Someone still waits for Subagent B's answer!
    await Effect.runPromise(
      lifecycle.handleNotification(
        {
          method: "turn/started",
          params: {
            threadId,
            turn: { id: "turn-wake-b1", status: "inProgress" },
            unprompted: true,
            continues: ["turn-user"],
            taskIds: ["task-B"],
          },
        },
        client,
      ),
    );
    expect(lifecycle.requestNoUpdate(agentId, threadId, "turn-wake-b1")).toBe("shown");
    snapshot.messages.push({
      id: "turn-wake-b1:assistant",
      turnId: "turn-wake-b1",
      author: "assistant",
      itemType: "final_answer",
      status: "completed",
      text: "Subagent B reported.",
      createdAt: new Date().toISOString(),
    });
    await Effect.runPromise(
      lifecycle.handleNotification(
        { method: "turn/completed", params: { threadId, turn: { id: "turn-wake-b1", status: "completed" } } },
        client,
      ),
    );

    // 4) Repeat wake for Subagent B after B's first wake settled: quiet is now allowed.
    await Effect.runPromise(
      lifecycle.handleNotification(
        {
          method: "turn/started",
          params: {
            threadId,
            turn: { id: "turn-wake-b2", status: "inProgress" },
            unprompted: true,
            continues: ["turn-user"],
            taskIds: ["task-B"],
          },
        },
        client,
      ),
    );
    expect(lifecycle.requestNoUpdate(agentId, threadId, "turn-wake-b2")).toBe("quiet");
    await Effect.runPromise(
      lifecycle.handleNotification(
        { method: "turn/completed", params: { threadId, turn: { id: "turn-wake-b2", status: "completed" } } },
        client,
      ),
    );

    // 5) Later wake of Subagent A that DOES write a real answer without calling routine_no_update still shows.
    await Effect.runPromise(
      lifecycle.handleNotification(
        {
          method: "turn/started",
          params: {
            threadId,
            turn: { id: "turn-wake-a3", status: "inProgress" },
            unprompted: true,
            continues: ["turn-user"],
            taskIds: ["task-A"],
          },
        },
        client,
      ),
    );
    snapshot.messages.push({
      id: "turn-wake-a3:assistant",
      turnId: "turn-wake-a3",
      author: "assistant",
      itemType: "final_answer",
      status: "completed",
      text: "Subagent A final render ready.",
      createdAt: new Date().toISOString(),
    });
    await Effect.runPromise(
      lifecycle.handleNotification(
        { method: "turn/completed", params: { threadId, turn: { id: "turn-wake-a3", status: "completed" } } },
        client,
      ),
    );
    const a3 = snapshot.messages.find((m) => m.id === "turn-wake-a3:assistant");
    expect(errors).toEqual([]);
    expect(a3?.itemType).toBe("final_answer");
    expect(a3?.text).toBe("Subagent A final render ready.");
  });

  it("stays shown when an unreported task joins a repeat wake mid-turn, or when the same taskId resumes under a new user turn", async () => {
    const { agentId, threadId, errors, client, lifecycle } = createTurnHarness();

    // First wake of task-A under turn-user-1 settles visibly.
    await Effect.runPromise(
      lifecycle.handleNotification(
        {
          method: "turn/started",
          params: {
            threadId,
            turn: { id: "turn-a1", status: "inProgress" },
            unprompted: true,
            continues: ["turn-user-1"],
            taskIds: ["task-A"],
          },
        },
        client,
      ),
    );
    await Effect.runPromise(
      lifecycle.handleNotification(
        { method: "turn/completed", params: { threadId, turn: { id: "turn-a1", status: "completed" } } },
        client,
      ),
    );

    // Repeat wake of task-A starts, then unreported task-C joins the same turn via openbot/turn-continues.
    await Effect.runPromise(
      lifecycle.handleNotification(
        {
          method: "turn/started",
          params: {
            threadId,
            turn: { id: "turn-a2-plus-c", status: "inProgress" },
            unprompted: true,
            continues: ["turn-user-1"],
            taskIds: ["task-A"],
          },
        },
        client,
      ),
    );
    await Effect.runPromise(
      lifecycle.handleNotification(
        {
          method: "openbot/turn-continues",
          params: { threadId, turnId: "turn-a2-plus-c", continues: "turn-user-1", taskId: "task-C" },
        },
        client,
      ),
    );
    expect(lifecycle.requestNoUpdate(agentId, threadId, "turn-a2-plus-c")).toBe("shown");
    await Effect.runPromise(
      lifecycle.handleNotification(
        { method: "turn/completed", params: { threadId, turn: { id: "turn-a2-plus-c", status: "completed" } } },
        client,
      ),
    );

    // Resuming task-A from a new user turn (turn-user-2) requires showing its first result again.
    await Effect.runPromise(
      lifecycle.handleNotification(
        {
          method: "turn/started",
          params: {
            threadId,
            turn: { id: "turn-a-resumed", status: "inProgress" },
            unprompted: true,
            continues: ["turn-user-2"],
            taskIds: ["task-A"],
          },
        },
        client,
      ),
    );
    expect(lifecycle.requestNoUpdate(agentId, threadId, "turn-a-resumed")).toBe("shown");
    await Effect.runPromise(
      lifecycle.handleNotification(
        { method: "turn/completed", params: { threadId, turn: { id: "turn-a-resumed", status: "completed" } } },
        client,
      ),
    );
    expect(errors).toEqual([]);
  });
});
