// @vitest-environment node

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AgentContextState,
  AgentEvent,
  AgentSummary,
  ConversationMessage,
  ConversationSnapshot,
} from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { ThreadPersonWait } from "../agent/attention-registry";
import type { ConversationRuntime } from "../agent/conversation-runtime";
import { deliveryPromptInput } from "../agent/delivery-content";
import { HistoryTools } from "../agent/history-tools";
import { ThreadModels } from "../agent/thread-models";
import { AgentStore } from "../agent-store";
import { AgentThreadStore } from "../agent-threads/agent-thread-store";
import { runCauseEffect } from "../effect-boundary";
import { MailboxStore } from "../mailbox-store";
import { OpenBotDatabase } from "../openbot-database";
import { AgentTasks, LIST_TASKS_TOOL, READ_TASK_TOOL, START_TASK_TOOL } from "./agent-tasks";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true, maxRetries: 4 })));
});

const AGENT_ID = "agent-main";
const MAIN_THREAD_ID = "thread-main";

const taskSummarySchema = z.object({
  taskId: z.string(),
  title: z.string(),
  status: z.string(),
  outcome: z.string().nullable(),
  progress: z.string().nullable(),
  waitingFor: z.array(z.string()).optional(),
  waitingDetail: z.string().optional(),
  hold: z.string().nullable(),
  error: z.string().nullable(),
  queuedMessages: z.number(),
  turnCount: z.number(),
  contextUsage: z
    .object({
      usedTokens: z.number(),
      windowTokens: z.number(),
      percent: z.number(),
    })
    .nullable(),
  ageMs: z.number(),
});

const listTasksResponseSchema = z.object({
  now: z.string(),
  tasks: z.array(taskSummarySchema),
});

const readTaskResponseSchema = z.object({
  task: taskSummarySchema,
  order: z.string(),
  totalMessages: z.number(),
  offset: z.number(),
  hasMore: z.boolean(),
  messages: z.array(
    z.object({
      messageId: z.string(),
      author: z.string(),
      status: z.string(),
      text: z.string(),
      workSteps: z.string().optional(),
    }),
  ),
});

const historyReadResponseSchema = z.object({
  messages: z.array(
    z.object({
      messageId: z.string(),
      author: z.string(),
      status: z.string().optional(),
      text: z.string(),
      workSteps: z.string().optional(),
    }),
  ),
});

const startTaskResponseSchema = z.object({
  taskId: z.string(),
  title: z.string(),
});

function stubbed<T>(value: unknown): value is T {
  return value !== null;
}

function stub<T>(value: Partial<T>): T {
  if (!stubbed<T>(value)) throw new Error("stub");
  return value;
}

function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(`Expected ${label}`);
  return value;
}

function makeAgent(): AgentSummary {
  return {
    id: AGENT_ID,
    provider: "codex",
    name: "MainBot",
    title: "",
    description: "",
    notifications: false,
    model: "gpt-5.5",
    reasoningEffort: "medium",
    threadId: MAIN_THREAD_ID,
    workspacePath: "/workspace",
    preview: "",
    updatedAt: null,
    avatarSeed: AGENT_ID,
    avatarHue: null,
    avatarUrl: null,
  };
}

function parseToolJson<T>(
  result: { success: boolean; contentItems: Array<{ type: string; text?: string }> } | null,
  schema: z.ZodType<T>,
): T {
  const present = requireValue(result, "tool response");
  expect(present.success).toBe(true);
  const first = present.contentItems[0];
  expect(first?.type).toBe("inputText");
  return schema.parse(JSON.parse(first?.text ?? "{}"));
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "openbot-agent-tasks-vis-"));
  roots.push(root);
  const database = new OpenBotDatabase(root);
  await runCauseEffect(database.initialize());
  const agent = makeAgent();
  database.replaceAgents("seed", [agent], "agents.updated");
  const mailbox = new MailboxStore(root, join(root, "shared"), database);
  await runCauseEffect(mailbox.initialize());
  const threadStore = new AgentThreadStore(database);

  const snapshots = new Map<string, ConversationSnapshot>();
  const registeredThreads = new Set<string>();
  const waitsByThread = new Map<string, ThreadPersonWait[]>();
  const contextByThread = new Map<string, AgentContextState>();
  const holdsByTask = new Map<string, string>();
  const answersByTurn = new Map<string, string>();
  const events: AgentEvent[] = [];
  const forked: Promise<void>[] = [];

  const conversation = stub<ConversationRuntime>({
    registerTaskThread: (_agentId: string, threadId: string) => {
      registeredThreads.add(threadId);
    },
    isTaskThread: (threadId: string) => registeredThreads.has(threadId),
    loadedExecutionSnapshot: (threadId: string) => snapshots.get(threadId),
    ensureSnapshot: (agentId: string, threadId: string | null) => {
      const key = threadId ?? MAIN_THREAD_ID;
      const existing = snapshots.get(key);
      if (existing) return existing;
      const created: ConversationSnapshot = {
        agentId,
        threadId: key,
        activeTurnId: null,
        revision: 1,
        messages: [],
      };
      snapshots.set(key, created);
      return created;
    },
    forgetExecutionThread: (threadId: string) => {
      registeredThreads.delete(threadId);
      snapshots.delete(threadId);
    },
    publishConversation: () => {},
    emitConversation: () => {},
  });

  const tasks = new AgentTasks({
    models: new ThreadModels({
      database: database,
      hooks: {
        agent: (id) => (id === AGENT_ID ? agent : undefined),
        allowed: () => true,
        offered: () => true,
        held: () => false,
        mayTryRefused: () => false,
        ready: () => true,
        account: (_agent, choice) => choice,
        effort: (_choice, wanted) => wanted,
        changed: () => {},
      },
    }),
    store: threadStore,
    mailbox,
    conversation,
    hooks: {
      emit: (event) => events.push(event),
      agent: (id) => (id === AGENT_ID ? agent : undefined),
      defaultTaskLimit: () => 8,
      hold: (_agentId, taskId) => holdsByTask.get(taskId) ?? null,
      queued: () => {},
      messagedTask: () => {},
      backgroundWork: () => false,
      waitsForUser: () => false,
      activeRoutineIds: () => new Set(),
      reportShown: () => Effect.void,
      turnActive: (_agentId, threadId) => Boolean(snapshots.get(threadId)?.activeTurnId),
      archived: () => Effect.void,
      turnAnswer: (_agentId, _threadId, turnId) => answersByTurn.get(turnId) ?? null,
      closeTask: (_agentId, taskId) =>
        Effect.sync(() => {
          const found = threadStore.task(taskId);
          if (found) tasks.close(found);
        }),
      fork: (work) => {
        forked.push(runCauseEffect(work));
      },
      waitingFor: (_agentId, threadId) => waitsByThread.get(threadId) ?? [],
      contextState: (_agentId, threadId) => contextByThread.get(threadId) ?? null,
    },
  });

  const drainForks = async () => {
    while (forked.length > 0) {
      const batch = forked.splice(0);
      await Promise.all(batch);
    }
  };

  return {
    root,
    database,
    mailbox,
    threadStore,
    tasks,
    snapshots,
    waitsByThread,
    contextByThread,
    holdsByTask,
    answersByTurn,
    events,
    drainForks,
  };
}

describe("AgentTasks visibility, reading, and subagent-parity notifications", () => {
  it("lists all side threads with status, progress, waiting state, hold, turn count, context usage, and age", async () => {
    const ctx = await setup();
    const caller = {
      agentId: AGENT_ID,
      inExecutionThread: false,
      laneTaskId: null,
      requestedModel: () => null,
      requesterIds: [],
    };

    const running = ctx.tasks.create(AGENT_ID, "Build API", "agent");
    ctx.snapshots.set(running.threadId, {
      agentId: AGENT_ID,
      threadId: running.threadId,
      activeTurnId: "turn-run-1",
      revision: 2,
      messages: [
        {
          id: "m-1",
          author: "user",
          text: "Build the API",
          createdAt: "2026-11-30T10:00:00.000Z",
          status: "completed",
        },
        {
          id: "m-2",
          author: "assistant",
          text: "Working on routes...",
          createdAt: "2026-11-30T10:00:05.000Z",
          status: "streaming",
          turnId: "turn-run-1",
        },
      ],
    });
    ctx.tasks.event({
      type: "turn-progress",
      agentId: AGENT_ID,
      threadId: running.threadId,
      turnId: "turn-run-1",
      detail: "Running unit tests",
    });
    ctx.contextByThread.set(running.threadId, {
      agentId: AGENT_ID,
      threadId: running.threadId,
      usage: {
        usedTokens: 45_000,
        windowTokens: 200_000,
        nativeManaged: true,
        autoCompactAt: null,
        estimated: false,
      },
      compaction: null,
    });

    const waiting = ctx.tasks.create(AGENT_ID, "Deploy service", "agent");
    ctx.snapshots.set(waiting.threadId, {
      agentId: AGENT_ID,
      threadId: waiting.threadId,
      activeTurnId: "turn-wait-1",
      revision: 1,
      messages: [],
    });
    ctx.waitsByThread.set(waiting.threadId, [{ kind: "approval", summary: "rm -rf dist && bun run deploy" }]);

    const queued = ctx.tasks.create(AGENT_ID, "Queued audit", "agent");
    await runCauseEffect(
      ctx.mailbox.enqueue({
        sender: { kind: "agent", agentId: AGENT_ID },
        requesterIds: [],
        taskId: queued.taskId,
        recipientAgentIds: [AGENT_ID],
        text: "Audit the repo",
        replyToMessageId: null,
        idempotencyKey: "q-1",
      }),
    );
    ctx.holdsByTask.set(queued.taskId, "task-limit");

    const failed = ctx.tasks.create(AGENT_ID, "Broken build", "agent");
    ctx.threadStore.setOutcome(failed.taskId, "failed");
    ctx.tasks.failed(failed.taskId, "TypeScript compilation failed");

    const stopped = ctx.tasks.create(AGENT_ID, "Cancelled scan", "agent");
    ctx.threadStore.setOutcome(stopped.taskId, "interrupted");

    const finished = ctx.tasks.create(AGENT_ID, "Done review", "agent");
    ctx.threadStore.setOutcome(finished.taskId, "completed");

    const archived = ctx.tasks.create(AGENT_ID, "Old research", "agent");
    ctx.tasks.close(archived);

    const response = await runCauseEffect(
      ctx.tasks.handleTool(
        {
          namespace: "openbot",
          tool: LIST_TASKS_TOOL,
          callId: "c-1",
          threadId: MAIN_THREAD_ID,
          turnId: "t-1",
          arguments: {},
        },
        caller,
      ),
    );
    const data = parseToolJson(response, listTasksResponseSchema);
    const byId = new Map(data.tasks.map((entry) => [entry.taskId, entry]));

    expect(byId.get(running.taskId)).toMatchObject({
      taskId: running.taskId,
      title: "Build API",
      status: "working",
      progress: "Running unit tests",
      turnCount: 1,
      contextUsage: { usedTokens: 45_000, windowTokens: 200_000, percent: 23 },
    });
    expect(typeof byId.get(running.taskId)?.ageMs).toBe("number");

    expect(byId.get(waiting.taskId)).toMatchObject({
      taskId: waiting.taskId,
      status: "waiting",
      waitingFor: ["approval"],
      waitingDetail: "rm -rf dist && bun run deploy",
    });

    expect(byId.get(queued.taskId)).toMatchObject({
      taskId: queued.taskId,
      status: "queued",
      hold: "task-limit",
      queuedMessages: 1,
    });

    expect(byId.get(failed.taskId)).toMatchObject({
      taskId: failed.taskId,
      status: "failed",
      error: "TypeScript compilation failed",
    });

    expect(byId.get(stopped.taskId)).toMatchObject({
      taskId: stopped.taskId,
      status: "stopped",
      outcome: "interrupted",
    });

    expect(byId.get(finished.taskId)).toMatchObject({
      taskId: finished.taskId,
      status: "finished",
      outcome: "completed",
    });

    expect(byId.get(archived.taskId)).toMatchObject({
      taskId: archived.taskId,
      status: "archived",
    });

    const openOnly = await runCauseEffect(
      ctx.tasks.handleTool(
        {
          namespace: "openbot",
          tool: LIST_TASKS_TOOL,
          callId: "c-2",
          threadId: MAIN_THREAD_ID,
          turnId: "t-1",
          arguments: { includeArchived: false },
        },
        caller,
      ),
    );
    const openData = parseToolJson(openOnly, listTasksResponseSchema);
    expect(openData.tasks.some((entry) => entry.taskId === archived.taskId)).toBe(false);
    expect(openData.tasks.some((entry) => entry.taskId === running.taskId)).toBe(true);

    const refused = await runCauseEffect(
      ctx.tasks.handleTool(
        {
          namespace: "openbot",
          tool: LIST_TASKS_TOOL,
          callId: "c-3",
          threadId: running.threadId,
          turnId: "t-2",
          arguments: {},
        },
        { agentId: AGENT_ID, inExecutionThread: true, laneTaskId: null, requestedModel: () => null, requesterIds: [] },
      ),
    );
    expect(refused?.success).toBe(false);
  });

  it("reads live mid-turn, finished, and archived side-thread transcripts via read_task and history_read", async () => {
    const ctx = await setup();
    const caller = {
      agentId: AGENT_ID,
      inExecutionThread: false,
      laneTaskId: null,
      requestedModel: () => null,
      requesterIds: [],
    };

    const liveTask = ctx.tasks.create(AGENT_ID, "Live investigation", "agent");
    const liveMessages: ConversationMessage[] = [
      {
        id: "live-u-1",
        author: "user",
        text: "Check the logs",
        createdAt: "2026-11-30T10:10:00.000Z",
        status: "completed",
      },
      {
        id: "live-a-1",
        author: "assistant",
        text: "Inspecting error spikes in auth.log...",
        createdAt: "2026-11-30T10:10:03.000Z",
        status: "streaming",
        turnId: "turn-live-1",
        trace: {
          startedAt: "2026-11-30T10:10:01.000Z",
          endedAt: null,
          steps: [
            {
              id: "step-1",
              kind: "tool",
              command: "rg ERROR auth.log",
              startedAt: "2026-11-30T10:10:01.000Z",
              endedAt: null,
            },
          ],
        },
      },
    ];
    ctx.snapshots.set(liveTask.threadId, {
      agentId: AGENT_ID,
      threadId: liveTask.threadId,
      activeTurnId: "turn-live-1",
      revision: 3,
      messages: liveMessages,
    });

    const readLive = await runCauseEffect(
      ctx.tasks.handleTool(
        {
          namespace: "openbot",
          tool: READ_TASK_TOOL,
          callId: "r-1",
          threadId: MAIN_THREAD_ID,
          turnId: "t-1",
          arguments: { taskId: liveTask.taskId, includeWorkSteps: true },
        },
        caller,
      ),
    );
    const liveData = parseToolJson(readLive, readTaskResponseSchema);
    expect(liveData.task).toMatchObject({ taskId: liveTask.taskId, status: "working" });
    expect(liveData.order).toBe("chronological");
    expect(liveData.messages).toHaveLength(2);
    expect(liveData.messages[1]).toMatchObject({
      messageId: "live-a-1",
      status: "streaming",
      text: "Inspecting error spikes in auth.log...",
    });
    expect(String(liveData.messages[1]?.workSteps)).toContain("$ rg ERROR auth.log (running)");

    ctx.tasks.close(liveTask);
    const readArchived = await runCauseEffect(
      ctx.tasks.handleTool(
        {
          namespace: "openbot",
          tool: READ_TASK_TOOL,
          callId: "r-2",
          threadId: MAIN_THREAD_ID,
          turnId: "t-1",
          arguments: { taskId: liveTask.taskId },
        },
        caller,
      ),
    );
    const archivedData = parseToolJson(readArchived, readTaskResponseSchema);
    expect(archivedData.task).toMatchObject({ taskId: liveTask.taskId, status: "archived" });
    expect(archivedData.messages).toHaveLength(2);

    const agentStore = new AgentStore(ctx.root, join(ctx.root, "shared"), ctx.database);
    const historyTools = new HistoryTools({
      store: agentStore,
      redact: (text) => text,
      capturedSteps: () => Effect.succeed(null),
      pageText: () => Effect.succeed(null),
      recentThreads: (agentId, after, limit, last) => ctx.tasks.recent(agentId, after, limit, last),
      liveSnapshot: (threadId) => ctx.snapshots.get(threadId),
    });
    const historyLive = await runCauseEffect(
      historyTools.call(AGENT_ID, liveTask.threadId, "history_read", { includeWorkSteps: true }),
    );
    const historyData = parseToolJson(historyLive, historyReadResponseSchema);
    expect(historyData.messages[0]).toMatchObject({
      messageId: "live-a-1",
      status: "streaming",
      text: "Inspecting error spikes in auth.log...",
    });
    expect(String(historyData.messages[0]?.workSteps)).toContain("$ rg ERROR auth.log (unfinished)");

    const byId = await runCauseEffect(
      historyTools.call(AGENT_ID, liveTask.threadId, "history_read", { messageId: "live-a-1" }),
    );
    const byIdData = parseToolJson(byId, historyReadResponseSchema);
    expect(byIdData.messages).toHaveLength(1);
    expect(byIdData.messages[0]?.messageId).toBe("live-a-1");
  });

  it("delivers deduplicated main-chat notifications for completion, failure, waiting, and user-stop", async () => {
    const ctx = await setup();
    const caller = {
      agentId: AGENT_ID,
      inExecutionThread: false,
      laneTaskId: null,
      requestedModel: () => null,
      requesterIds: [],
    };

    const startedRes = await runCauseEffect(
      ctx.tasks.handleTool(
        {
          namespace: "openbot",
          tool: START_TASK_TOOL,
          callId: "s-1",
          threadId: MAIN_THREAD_ID,
          turnId: "main-turn-1",
          arguments: { title: "Audit deps", brief: "Check outdated packages" },
        },
        caller,
      ),
    );
    const taskId = parseToolJson(startedRes, startTaskResponseSchema).taskId;
    const task = requireValue(ctx.threadStore.task(taskId), "started task");
    for (const queued of ctx.mailbox.queuedTaskMessages(AGENT_ID, taskId, { teammateAnswers: false })) {
      ctx.mailbox.cancelNow(AGENT_ID, queued.deliveryId);
    }

    const mainDeliveries = () =>
      ctx.mailbox
        .queuedDeliveryIds(AGENT_ID)
        .flatMap((id) => ctx.mailbox.getDelivery(id) ?? [])
        .filter((item) => item.senderTaskId === taskId);

    const approvalEvent: AgentEvent = {
      type: "approval",
      approval: {
        requestId: "apr-1",
        agentId: AGENT_ID,
        threadId: task.threadId,
        turnId: "side-turn-1",
        kind: "command",
        command: "npm audit fix",
        cwd: "/workspace",
        reason: "Run audit fix",
        grantRoot: null,
        permissions: null,
      },
    };
    expect(ctx.tasks.event(approvalEvent)).toBe(false);
    expect(ctx.tasks.event(approvalEvent)).toBe(false);
    await ctx.drainForks();

    const afterApproval = mainDeliveries();
    expect(afterApproval).toHaveLength(1);
    const approvalDelivery = requireValue(afterApproval[0], "approval delivery");
    const approvalPrompt = deliveryPromptInput(approvalDelivery, {
      agentNames: new Map([[AGENT_ID, "MainBot"]]),
      snapshot: { agentId: AGENT_ID, threadId: MAIN_THREAD_ID, activeTurnId: null, revision: 1, messages: [] },
      routineRun: null,
      taskReport: ctx.tasks.taskReport(taskId, approvalDelivery.delivery.messageId),
    });
    const approvalText = approvalPrompt[0]?.type === "text" ? approvalPrompt[0].text : "";
    expect(approvalText).toContain("waiting for user approval");
    expect(approvalText).toContain("npm audit fix");
    expect(approvalText).not.toContain("ended its turn");

    const promptEvent: AgentEvent = {
      type: "prompt",
      requestId: "prm-1",
      agentId: AGENT_ID,
      threadId: task.threadId,
      turnId: "side-turn-1",
      questions: [
        { id: "q1", header: "Target branch", question: "Which branch should I audit?", isSecret: false, options: [] },
      ],
    };
    expect(ctx.tasks.event(promptEvent)).toBe(false);
    await ctx.drainForks();
    expect(mainDeliveries()).toHaveLength(2);
    const questionDelivery = requireValue(mainDeliveries()[1], "question delivery");
    const questionPrompt = deliveryPromptInput(questionDelivery, {
      agentNames: new Map([[AGENT_ID, "MainBot"]]),
      snapshot: { agentId: AGENT_ID, threadId: MAIN_THREAD_ID, activeTurnId: null, revision: 1, messages: [] },
      routineRun: null,
      taskReport: ctx.tasks.taskReport(taskId, questionDelivery.delivery.messageId),
    });
    const questionText = questionPrompt[0]?.type === "text" ? questionPrompt[0].text : "";
    expect(questionText).toContain("waiting for user input");
    expect(questionText).toContain("Target branch");

    ctx.tasks.failed(taskId, "Registry returned 503");
    ctx.answersByTurn.set("side-turn-1", "Checked 12 of 20 packages before registry timeout.");
    expect(
      ctx.tasks.event({
        type: "turn-completed",
        agentId: AGENT_ID,
        threadId: task.threadId,
        turnId: "side-turn-1",
        status: "failed",
        origin: "agent",
      }),
    ).toBe(true);
    await ctx.drainForks();
    const failDelivery = requireValue(mainDeliveries().at(-1), "failure delivery");
    expect(failDelivery.delivery.text).toContain("Error: Registry returned 503");
    expect(failDelivery.delivery.text).toContain("Checked 12 of 20 packages");
    const failPrompt = deliveryPromptInput(failDelivery, {
      agentNames: new Map([[AGENT_ID, "MainBot"]]),
      snapshot: { agentId: AGENT_ID, threadId: MAIN_THREAD_ID, activeTurnId: null, revision: 1, messages: [] },
      routineRun: null,
      taskReport: ctx.tasks.taskReport(taskId, failDelivery.delivery.messageId),
    });
    expect(failPrompt[0]?.type === "text" ? failPrompt[0].text : "").toContain("failed");

    ctx.answersByTurn.set("side-turn-2", "All 20 packages audited; 0 vulnerabilities.");
    expect(
      ctx.tasks.event({
        type: "turn-completed",
        agentId: AGENT_ID,
        threadId: task.threadId,
        turnId: "side-turn-2",
        status: "completed",
        origin: "agent",
      }),
    ).toBe(true);
    await ctx.drainForks();
    const mainMessages = ctx.snapshots.get(MAIN_THREAD_ID)?.messages ?? [];
    const doneMessage = requireValue(mainMessages.at(-1), "completion report shown in main chat");
    expect(doneMessage.text).toBe("All 20 packages audited; 0 vulnerabilities.");

    ctx.tasks.markStopped(taskId, "side-turn-3", true);
    ctx.answersByTurn.set("side-turn-3", "Stopped halfway.");
    expect(
      ctx.tasks.event({
        type: "turn-completed",
        agentId: AGENT_ID,
        threadId: task.threadId,
        turnId: "side-turn-3",
        status: "interrupted",
        origin: "agent",
      }),
    ).toBe(true);
    await ctx.drainForks();
    const stopDelivery = requireValue(mainDeliveries().at(-1), "user-stop delivery");
    const stopPrompt = deliveryPromptInput(stopDelivery, {
      agentNames: new Map([[AGENT_ID, "MainBot"]]),
      snapshot: { agentId: AGENT_ID, threadId: MAIN_THREAD_ID, activeTurnId: null, revision: 1, messages: [] },
      routineRun: null,
      taskReport: ctx.tasks.taskReport(taskId, stopDelivery.delivery.messageId),
    });
    expect(stopPrompt[0]?.type === "text" ? stopPrompt[0].text : "").toContain("the user stopped task");

    const queuedTask = ctx.tasks.create(AGENT_ID, "Queued job", "agent");
    await runCauseEffect(ctx.tasks.reportUserStop(queuedTask.taskId));
    const queuedStopDeliveries = ctx.mailbox
      .queuedDeliveryIds(AGENT_ID)
      .flatMap((id) => ctx.mailbox.getDelivery(id) ?? [])
      .filter((item) => item.senderTaskId === queuedTask.taskId);
    expect(queuedStopDeliveries).toHaveLength(1);
    expect(
      ctx.tasks.taskReport(
        queuedTask.taskId,
        requireValue(queuedStopDeliveries[0], "queued stop delivery").delivery.messageId,
      )?.outcome,
    ).toBe("stopped");
  });
});
