import { EventEmitter } from "node:events";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  chatTagReferenceAt,
  chatTagReferences,
  encodeModelTagId,
  expandChatTagReferences,
  parseModelTagId,
  serializeChatTagReference,
} from "@openbot/contracts/chat-tag-references";
import {
  AGENT_PROVIDERS,
  type AgentModelOption,
  type AgentProviderId,
  type AgentSummary,
  isAgentTask,
  type ProviderAccountStatus,
} from "@openbot/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { Effect, Scope } from "effect";
import { afterEach, describe, expect, test } from "vitest";
import { ConversationRuntime } from "../agent/conversation-runtime";
import { DrainScheduler, type DrainSchedulerOptions } from "../agent/drain-scheduler";
import { MailboxSync } from "../agent/mailbox-sync";
import type { ProviderAccountStore, StoredProviderAccount } from "../agent/provider-account-store";
import { ProviderRuntime } from "../agent/provider-runtime";
import { resolveTaskModelOverride } from "../agent/resolve-task-model";
import type { OpenBotToolResponse } from "../agent/routine-tools";
import { effectiveAgentForThread } from "../agent/thread-model-override";
import { ThreadModels } from "../agent/thread-models";
import type { AgentClient } from "../agent-client";
import type { AgentStore } from "../agent-store";
import { AgentThreadStore, ensureAgentThreadModelColumns } from "../agent-threads/agent-thread-store";
import { runCauseEffect } from "../effect-boundary";
import { MailboxStore } from "../mailbox-store";
import { OpenBotDatabase } from "../openbot-database";
import type { ResponseDecoder } from "../protocol";
import { providerSync } from "../provider-client-effects";
import type { ProviderClientContext } from "../provider-drivers";
import { AgentTasks, START_TASK_TOOL } from "./agent-tasks";

const tempRoots: string[] = [];

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop();
    if (dir) rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
  }
});

function makeRoot(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

const PARENT_THREAD_ID = "thread-parent-main";
const ACCOUNT_AG = "a1111111111111111";
const ACCOUNT_CODEX_WORK = "a0123456789abcdef";

function makeAgent(overrides: Partial<AgentSummary> = {}): AgentSummary {
  const now = new Date().toISOString();
  return {
    id: "agent-parent",
    name: "Parent",
    title: "Lead",
    description: "Parent coordinator",
    provider: "antigravity",
    model: "gemini-3-pro",
    reasoningEffort: "high",
    providerAccountId: ACCOUNT_AG,
    workspacePath: makeRoot("openbot-at-model-ws-"),
    threadId: PARENT_THREAD_ID,
    notifications: true,
    preview: "",
    avatarSeed: "parent",
    avatarHue: null,
    avatarUrl: null,
    updatedAt: now,
    ...overrides,
  };
}

function fake<T>(value: unknown): T {
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: minimal test double for large service interfaces
  return value as T;
}

function toolText(response: OpenBotToolResponse | null | undefined): string {
  const first = response?.contentItems[0];
  return first && first.type === "inputText" ? first.text : "";
}

function parseToolJson(response: OpenBotToolResponse | null | undefined): DynamicRecord {
  const parsed = JSON.parse(toolText(response));
  if (!isDynamicRecord(parsed)) throw new Error("Expected JSON object in tool response.");
  return parsed;
}

const MODELS: AgentModelOption[] = [
  {
    id: "gemini-3-pro",
    name: "Gemini 3 Pro",
    description: "Gemini 3 Pro",
    provider: "antigravity",
    defaultReasoningEffort: "high",
    supportedReasoningEfforts: ["low", "medium", "high"],
  },
  {
    id: "gpt-5.3-codex",
    name: "GPT-5.3 Codex",
    description: "GPT-5.3 Codex",
    provider: "codex",
    defaultReasoningEffort: "high",
    supportedReasoningEfforts: ["low", "medium", "high", "xhigh"],
  },
  {
    id: "claude-opus-4-6",
    name: "Claude Opus 4.6",
    description: "Claude Opus 4.6",
    provider: "claude",
    defaultReasoningEffort: "high",
    supportedReasoningEfforts: ["low", "medium", "high"],
  },
  {
    id: "shared-model",
    name: "Shared Model",
    description: "Shared Model",
    provider: "codex",
    defaultReasoningEffort: "medium",
    supportedReasoningEfforts: ["medium", "high"],
  },
  {
    id: "shared-model",
    name: "Shared Model",
    description: "Shared Model",
    provider: "claude",
    defaultReasoningEffort: "medium",
    supportedReasoningEfforts: ["medium", "high"],
  },
  {
    id: "custom-gw/deepseek-r1",
    name: "DeepSeek R1",
    description: "DeepSeek R1",
    provider: "opencode",
    defaultReasoningEffort: "medium",
    supportedReasoningEfforts: ["medium"],
  },
];

describe("model chat tag references", () => {
  test("encodeModelTagId / parseModelTagId round-trips standard, colon, slash, pipe, and accountId values", () => {
    const cases = [
      { provider: "codex", model: "gpt-5" },
      { provider: "antigravity", model: "parakeet:v3" },
      { provider: "openrouter", model: "openai/gpt-5-codex" },
      { provider: "custom-1", model: "provider/model:latest", accountId: ACCOUNT_CODEX_WORK },
      { provider: "codex", model: "weird|pipe:model/v2", accountId: "team|primary" },
    ];
    for (const ref of cases) {
      const encoded = encodeModelTagId(ref);
      expect(parseModelTagId(encoded)).toEqual(ref);

      const serialized = serializeChatTagReference("model", `${ref.provider} ${ref.model}`, encoded);
      const parsedRefs = chatTagReferences(`Run with ${serialized} please`);
      expect(parsedRefs).toHaveLength(1);
      expect(parsedRefs[0]?.kind).toBe("model");
      expect(parseModelTagId(parsedRefs[0]?.id ?? "")).toEqual(ref);

      const atStart = chatTagReferenceAt(serialized);
      expect(atStart?.kind).toBe("model");
      expect(parseModelTagId(atStart?.id ?? "")).toEqual(ref);
    }
  });

  test("parseModelTagId rejects malformed inputs", () => {
    expect(parseModelTagId("")).toBeNull();
    expect(parseModelTagId("codex")).toBeNull();
    expect(parseModelTagId("|gpt-5")).toBeNull();
    expect(parseModelTagId("codex|")).toBeNull();
    expect(parseModelTagId("   |gpt-5")).toBeNull();
    expect(parseModelTagId("codex|gpt-5|")).toBeNull();
    expect(parseModelTagId("codex|gpt-5|acct|extra")).toBeNull();
    expect(parseModelTagId("%E0%A4%A|gpt-5")).toBeNull();
  });

  test("expandChatTagReferences expands model tags cleanly", () => {
    const id = encodeModelTagId({ provider: "claude", model: "claude-opus-4-6" });
    const serialized = serializeChatTagReference("model", "Opus 4.6", id);
    expect(expandChatTagReferences(`Ask ${serialized} to review`)).toBe("Ask @Opus 4.6 to review");
    expect(
      expandChatTagReferences(`Ask ${serialized} to review`, (ref) =>
        ref.kind === "model" ? "Claude Opus" : undefined,
      ),
    ).toBe("Ask @Claude Opus to review");
  });
});

describe("AgentThreadStore model override migration and persistence", () => {
  test("idempotently adds override columns to an existing table without them and persists overrides", async () => {
    const root = makeRoot("openbot-at-model-db-");
    const db = new OpenBotDatabase(root);
    await runCauseEffect(db.initialize());
    try {
      const colsBefore = db.connection
        .prepare("PRAGMA table_info(projection_agent_threads)")
        .all()
        .flatMap((row) => (isDynamicRecord(row) && isString(row.name) ? [row.name] : []));
      expect(colsBefore).not.toContain("provider");
      expect(colsBefore).not.toContain("model");
      expect(colsBefore).not.toContain("reasoning_effort");
      expect(colsBefore).not.toContain("provider_account_id");

      const now = new Date().toISOString();
      db.connection
        .prepare("INSERT INTO projection_threads VALUES (?, ?, ?, NULL, ?, ?, 1)")
        .run("legacy-thread-1", "agent-parent", "Legacy Task", now, now);
      db.connection
        .prepare(
          `INSERT INTO projection_agent_threads
             (thread_id, agent_id, legacy_task_id, origin, title, title_source, outcome, error, created_at,
              updated_at, archived_at, last_event_sequence, routine_id, workflow_id)
           VALUES (?, ?, NULL, 'agent', ?, 'agent', NULL, NULL, ?, ?, NULL, 1, NULL, NULL)`,
        )
        .run("legacy-thread-1", "agent-parent", "Legacy Task", now, now);

      const threadStore = new AgentThreadStore(db);
      const legacy = threadStore.task("legacy-thread-1");
      expect(legacy).not.toBeNull();
      expect(legacy?.provider).toBeUndefined();
      expect(legacy?.model).toBeUndefined();
      expect(legacy?.reasoningEffort).toBeUndefined();
      expect(legacy?.providerAccountId).toBeUndefined();

      ensureAgentThreadModelColumns(db.connection);

      const created = threadStore.create({
        agentId: "agent-parent",
        origin: "agent",
        title: "Codex review",
        titleSource: "agent",
        provider: "codex",
        model: "gpt-5.3-codex",
        reasoningEffort: "xhigh",
        providerAccountId: ACCOUNT_CODEX_WORK,
      });
      expect(created.provider).toBe("codex");
      expect(created.model).toBe("gpt-5.3-codex");
      expect(created.reasoningEffort).toBe("xhigh");
      expect(created.providerAccountId).toBe(ACCOUNT_CODEX_WORK);

      expect(threadStore.task(created.taskId)).toMatchObject({
        provider: "codex",
        model: "gpt-5.3-codex",
        reasoningEffort: "xhigh",
        providerAccountId: ACCOUNT_CODEX_WORK,
      });
      expect(threadStore.taskForThread(created.threadId)).toMatchObject({
        provider: "codex",
        model: "gpt-5.3-codex",
        reasoningEffort: "xhigh",
        providerAccountId: ACCOUNT_CODEX_WORK,
      });
      const listed = threadStore.list("agent-parent");
      expect(listed.find((t) => t.taskId === created.taskId)).toMatchObject({
        provider: "codex",
        model: "gpt-5.3-codex",
        reasoningEffort: "xhigh",
        providerAccountId: ACCOUNT_CODEX_WORK,
      });
    } finally {
      db.close();
    }
  });
});

describe("start_task cross-provider validation and persistence", () => {
  async function setupTasks(parent: AgentSummary) {
    const root = makeRoot("openbot-at-model-tasks-");
    const db = new OpenBotDatabase(root);
    await runCauseEffect(db.initialize());
    db.replaceAgents("seed", [parent], "agents.imported");
    const mailbox = new MailboxStore(root, join(root, "shared"), db);
    await runCauseEffect(mailbox.initialize());
    const store = fake<AgentStore>({
      database: db,
      sharedRoot: join(root, "shared"),
      get: (id: string) => (id === parent.id ? parent : undefined),
      list: () => [parent],
      ownsThread: (threadId: string) => threadId === parent.threadId,
      saveConversation: () => ({ revision: 1 }),
    });
    const conversation = new ConversationRuntime(
      store,
      () => {},
      () => [parent],
    );
    const threadStore = new AgentThreadStore(db);
    const statuses = [
      { id: "antigravity" as const, state: "available" as const, off: false, message: null },
      { id: "codex" as const, state: "available" as const, off: false, message: null },
      { id: "claude" as const, state: "sign-in-required" as const, off: false, message: "Sign in to Claude" },
      { id: "opencode" as const, state: "available" as const, off: false, message: null },
    ];
    const accounts: Record<string, ProviderAccountStatus[]> = {
      codex: [
        { id: "default", label: "Personal", email: null, state: "connected", message: null },
        { id: ACCOUNT_CODEX_WORK, label: "Work", email: null, state: "connected", message: null },
      ],
    };
    const tasks = new AgentTasks({
      models: new ThreadModels({
        database: db,
        hooks: {
          agent: (id) => (id === parent.id ? parent : undefined),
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
        emit: () => {},
        agent: (id) => (id === parent.id ? parent : undefined),
        defaultTaskLimit: () => 4,
        hold: () => null,
        queued: () => {},
        messagedTask: () => {},
        backgroundWork: () => false,
        waitsForUser: () => false,
        activeRoutineIds: () => new Set(),
        reportShown: () => Effect.void,
        turnActive: () => false,
        archived: () => Effect.void,
        turnAnswer: () => null,
        closeTask: () => Effect.void,
        fork: () => {},
        resolveTaskModel: (_agentId, request) =>
          resolveTaskModelOverride(parent, request, {
            listModels: () => MODELS,
            agentModels: ({ provider }) => MODELS.filter((m) => m.provider === provider),
            providerAccounts: (provider) => accounts[provider],
            providerStatuses: () => statuses,
            customEndpoints: () => [
              {
                id: "custom-gw",
                name: "Custom GW",
                provider: "opencode",
                loading: false,
                modelIds: ["custom-gw/deepseek-r1"],
              },
            ],
          }),
      },
    });
    return { db, threadStore, tasks };
  }

  test("persists cross-provider override on start_task and includes it in tool result and AgentTask snapshot", async () => {
    const parent = makeAgent();
    const { db, threadStore, tasks } = await setupTasks(parent);
    try {
      const response = await runCauseEffect(
        tasks.handleTool(
          {
            threadId: PARENT_THREAD_ID,
            turnId: "turn-1",
            callId: "call-1",
            namespace: "openbot",
            tool: START_TASK_TOOL,
            arguments: {
              title: "Audit code on Codex",
              brief: "Review the diff carefully.",
              provider: "codex",
              model: "gpt-5.3-codex",
              reasoningEffort: "xhigh",
              accountId: ACCOUNT_CODEX_WORK,
            },
          },
          {
            agentId: parent.id,
            inExecutionThread: false,
            laneTaskId: null,
            requestedModel: () => null,
            requesterIds: [],
          },
        ),
      );
      expect(response?.success).toBe(true);
      const payload = parseToolJson(response);
      expect(payload.provider).toBe("codex");
      expect(payload.model).toBe("gpt-5.3-codex");
      expect(payload.reasoningEffort).toBe("xhigh");
      expect(payload.providerAccountId).toBe(ACCOUNT_CODEX_WORK);

      const taskId = isString(payload.taskId) ? payload.taskId : "";
      const stored = threadStore.task(taskId);
      expect(stored).toMatchObject({
        provider: "codex",
        model: "gpt-5.3-codex",
        reasoningEffort: "xhigh",
        providerAccountId: ACCOUNT_CODEX_WORK,
      });

      const snapshot = tasks.snapshot(parent.id);
      const task = snapshot.tasks.find((t) => t.id === taskId);
      expect(task).toBeDefined();
      expect(isAgentTask(task)).toBe(true);
      expect(task).toMatchObject({
        provider: "codex",
        modelOverride: "gpt-5.3-codex",
        reasoningEffort: "xhigh",
        providerAccountId: ACCOUNT_CODEX_WORK,
      });
    } finally {
      db.close();
    }
  });

  test("default start_task without override leaves override fields undefined", async () => {
    const parent = makeAgent();
    const { db, threadStore, tasks } = await setupTasks(parent);
    try {
      const response = await runCauseEffect(
        tasks.handleTool(
          {
            threadId: PARENT_THREAD_ID,
            turnId: "turn-1",
            callId: "call-default",
            namespace: "openbot",
            tool: START_TASK_TOOL,
            arguments: { title: "Plain task", brief: "Do normal work." },
          },
          {
            agentId: parent.id,
            inExecutionThread: false,
            laneTaskId: null,
            requestedModel: () => null,
            requesterIds: [],
          },
        ),
      );
      expect(response?.success).toBe(true);
      const payload = parseToolJson(response);
      expect(payload.provider).toBeUndefined();
      expect(payload.model).toBeUndefined();
      const taskId = isString(payload.taskId) ? payload.taskId : "";
      const stored = threadStore.task(taskId);
      expect(stored?.provider).toBeUndefined();
      expect(stored?.model).toBeUndefined();
      expect(tasks.threadOverride(taskId)).toBeNull();
    } finally {
      db.close();
    }
  });

  test("rejects unknown, unavailable, and invalid account overrides with list_models hint", async () => {
    const parent = makeAgent();
    const { db, tasks } = await setupTasks(parent);
    try {
      const unknown = await runCauseEffect(
        tasks.handleTool(
          {
            threadId: PARENT_THREAD_ID,
            turnId: "turn-1",
            callId: "call-unknown",
            namespace: "openbot",
            tool: START_TASK_TOOL,
            arguments: { title: "Bad provider", brief: "Hello", provider: "nonexistent-provider" },
          },
          {
            agentId: parent.id,
            inExecutionThread: false,
            laneTaskId: null,
            requestedModel: () => null,
            requesterIds: [],
          },
        ),
      );
      expect(unknown?.success).toBe(false);
      expect(toolText(unknown)).toContain("list_models");

      const unavailable = await runCauseEffect(
        tasks.handleTool(
          {
            threadId: PARENT_THREAD_ID,
            turnId: "turn-1",
            callId: "call-unavail",
            namespace: "openbot",
            tool: START_TASK_TOOL,
            arguments: { title: "Signed out Claude", brief: "Hello", provider: "claude" },
          },
          {
            agentId: parent.id,
            inExecutionThread: false,
            laneTaskId: null,
            requestedModel: () => null,
            requesterIds: [],
          },
        ),
      );
      expect(unavailable?.success).toBe(false);
      expect(toolText(unavailable)).toContain("list_models");

      const badAccount = await runCauseEffect(
        tasks.handleTool(
          {
            threadId: PARENT_THREAD_ID,
            turnId: "turn-1",
            callId: "call-bad-acct",
            namespace: "openbot",
            tool: START_TASK_TOOL,
            arguments: { title: "Bad account", brief: "Hello", provider: "codex", accountId: "missing-acct" },
          },
          {
            agentId: parent.id,
            inExecutionThread: false,
            laneTaskId: null,
            requestedModel: () => null,
            requesterIds: [],
          },
        ),
      );
      expect(badAccount?.success).toBe(false);
      expect(toolText(badAccount)).toContain("list_models");

      const unambiguous = await runCauseEffect(
        tasks.handleTool(
          {
            threadId: PARENT_THREAD_ID,
            turnId: "turn-1",
            callId: "call-unambiguous",
            namespace: "openbot",
            tool: START_TASK_TOOL,
            arguments: { title: "Model only", brief: "Hello", model: "gpt-5.3-codex" },
          },
          {
            agentId: parent.id,
            inExecutionThread: false,
            laneTaskId: null,
            requestedModel: () => null,
            requesterIds: [],
          },
        ),
      );
      expect(unambiguous?.success).toBe(true);
      const unambiguousPayload = parseToolJson(unambiguous);
      expect(unambiguousPayload.provider).toBe("codex");
      expect(unambiguousPayload.model).toBe("gpt-5.3-codex");
      expect(unambiguousPayload.providerAccountId).toBeUndefined();

      const custom = await runCauseEffect(
        tasks.handleTool(
          {
            threadId: PARENT_THREAD_ID,
            turnId: "turn-1",
            callId: "call-custom",
            namespace: "openbot",
            tool: START_TASK_TOOL,
            arguments: { title: "Custom gw", brief: "Hello", provider: "custom-gw" },
          },
          {
            agentId: parent.id,
            inExecutionThread: false,
            laneTaskId: null,
            requestedModel: () => null,
            requesterIds: [],
          },
        ),
      );
      expect(custom?.success).toBe(true);
      const customPayload = parseToolJson(custom);
      expect(customPayload.provider).toBe("opencode");
      expect(customPayload.model).toBe("custom-gw/deepseek-r1");
    } finally {
      db.close();
    }
  });
});

describe("effectiveAgentForThread and DrainScheduler cross-provider routing", () => {
  test("effectiveAgentForThread returns parent unchanged without override and strips parent accountId on provider change", () => {
    const parent = makeAgent();
    expect(effectiveAgentForThread(parent, null)).toBe(parent);
    expect(effectiveAgentForThread(parent, {})).toBe(parent);

    const crossProvider = effectiveAgentForThread(parent, {
      provider: "codex",
      model: "gpt-5.3-codex",
      reasoningEffort: "xhigh",
    });
    expect(crossProvider.provider).toBe("codex");
    expect(crossProvider.model).toBe("gpt-5.3-codex");
    expect(crossProvider.reasoningEffort).toBe("xhigh");
    expect(crossProvider.providerAccountId).toBeUndefined();

    const sameProvider = effectiveAgentForThread(parent, {
      provider: "antigravity",
      model: "gemini-3-pro",
      reasoningEffort: "low",
    });
    expect(sameProvider.providerAccountId).toBe(ACCOUNT_AG);
  });

  test("DrainScheduler routes taskId delivery to overridden provider/model/account while main chat stays on parent", async () => {
    const root = makeRoot("openbot-at-model-drain-");
    const db = new OpenBotDatabase(root);
    await runCauseEffect(db.initialize());
    const parent = makeAgent({
      provider: "antigravity",
      model: "gemini-3-pro",
      reasoningEffort: "medium",
      providerAccountId: ACCOUNT_AG,
    });
    db.replaceAgents("seed", [parent], "agents.imported");
    const now = new Date().toISOString();
    db.connection
      .prepare("INSERT OR IGNORE INTO projection_threads VALUES (?, ?, ?, NULL, ?, ?, 0)")
      .run(PARENT_THREAD_ID, parent.id, "Main", now, now);

    const mailbox = new MailboxStore(root, join(root, "shared"), db);
    await runCauseEffect(mailbox.initialize());
    const store = fake<AgentStore>({
      database: db,
      sharedRoot: join(root, "shared"),
      providerOf: () => parent.provider,
      get: (id: string) => (id === parent.id ? parent : undefined),
      getOrCreate: () => Effect.succeed(parent),
      list: () => [parent],
      ensureThreadId: () => Effect.succeed(PARENT_THREAD_ID),
      ownsThread: (threadId: string) => threadId === PARENT_THREAD_ID,
      saveConversation: () => ({ revision: 1 }),
    });
    const conversation = new ConversationRuntime(
      store,
      () => {},
      () => [parent],
    );
    const threadStore = new AgentThreadStore(db);
    const scope = Effect.runSync(Scope.make());
    const mailboxSync = new MailboxSync({
      database: db,
      mailbox,
      conversation,
      routines: fake<DrainSchedulerOptions["routines"]>({ reconcileDeliveries: () => false, stateChanged: () => {} }),
      scope: () => scope,
      hooks: {
        emit: () => {},
        emitError: () => {},
        queueHold: () => null,
        channelRequests: () => [],
        threadRequestsChanged: () => {},
      },
    });

    const codexTask = threadStore.create({
      agentId: parent.id,
      origin: "agent",
      title: "Codex sub-task",
      titleSource: "agent",
      provider: "codex",
      model: "gpt-5.3-codex",
      reasoningEffort: "xhigh",
      providerAccountId: ACCOUNT_CODEX_WORK,
    });
    conversation.registerTaskThread(parent.id, codexTask.threadId);

    const tasks = new AgentTasks({
      models: new ThreadModels({
        database: db,
        hooks: {
          agent: (id) => (id === parent.id ? parent : undefined),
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
        emit: () => {},
        agent: (id) => (id === parent.id ? parent : undefined),
        defaultTaskLimit: () => 4,
        hold: () => null,
        queued: () => {},
        messagedTask: () => {},
        backgroundWork: () => false,
        waitsForUser: () => false,
        activeRoutineIds: () => new Set(),
        reportShown: () => Effect.void,
        turnActive: () => false,
        archived: () => Effect.void,
        turnAnswer: () => null,
        closeTask: () => Effect.void,
        fork: () => {},
      },
    });

    const startedClients: Array<{ provider: string; model: string; accountId: string | undefined }> = [];
    const startedTurns: Array<{
      provider: string;
      threadId: string;
      model: string;
      effort: string;
      accountId: string | undefined;
    }> = [];
    const servedChecks: Array<{ model: string; provider: string }> = [];
    let turnSeq = 0;

    const providers = {
      startsOwnProcess: () => false,
      agentProcessHoldsRetiredMcpServers: () => false,
      signInRecheckPending: () => false,
      isBlocked: () => false,
      isReady: () => true,
      isReplacingCli: () => false,
      agentClientCurrent: () => true,
      agentClientRunning: () => true,
      signInRequiredForAgent: () => false,
      signInRequired: () => false,
      ensureAgentClient: (agent: AgentSummary) => {
        startedClients.push({
          provider: agent.provider,
          model: agent.model,
          accountId: agent.providerAccountId,
        });
        return Effect.succeed(fake<AgentClient>({ provider: agent.provider }));
      },
      status: () => ({ providers: [] }),
      accountModels: () => [],
      listModels: () => [],
      refreshProvider: () => Effect.void,
      reloadPending: () => false,
      configRevision: () => 0,
      runningAgentClient: () => null,
    };

    const threads = {
      refusedFilesNote: () => null,
      withThreadFolders: (agent: AgentSummary) => agent,
      codexNetworkAccess: () => false,
      turnOffCodexNetwork: () => {},
      adoptCompactedSession: () => Effect.succeed(false),
      applyPendingRuntimeRefresh: () => Effect.void,
      holdRuntimeRefresh: () => () => {},
      ensureThread: (agent: AgentSummary, client: AgentClient, executionThreadId?: string) => {
        expect(client.provider).toBe(agent.provider);
        return Effect.succeed(executionThreadId ?? PARENT_THREAD_ID);
      },
      consumePendingHandoff: () => undefined,
      deletePendingHandoff: () => Effect.void,
      closeRoutineThread: () => Effect.void,
      approvalPolicy: () => "never" as const,
      writeAreas: () => [],
      writeAreasParam: () => ({}),
      failedTurnImages: () => [],
      forgetFailedTurnImages: () => {},
      takeSessionStart: () => null,
      logRecovery: () => {},
      requestWithArchivedThreadRecovery: (
        agent: AgentSummary,
        client: AgentClient,
        _method: string,
        params: { threadId: string; model: string; effort: string },
      ) => {
        turnSeq += 1;
        startedTurns.push({
          provider: client.provider,
          threadId: params.threadId,
          model: params.model,
          effort: params.effort,
          accountId: agent.providerAccountId,
        });
        return Effect.succeed({ turn: { id: `turn-${turnSeq}` } });
      },
    };

    const scheduler = new DrainScheduler({
      store,
      mailbox,
      mailboxSync,
      conversation,
      providers: fake<DrainSchedulerOptions["providers"]>(providers),
      duplication: fake<DrainSchedulerOptions["duplication"]>({ mayDrain: () => true }),
      profileSave: fake<DrainSchedulerOptions["profileSave"]>({ mayDrain: () => true }),
      compaction: fake<DrainSchedulerOptions["compaction"]>({
        heldThreads: () => [],
        preparedReady: () => false,
        mayDrain: () => true,
        expectInput: () => {},
        reserve: () => false,
      }),
      routines: fake<DrainSchedulerOptions["routines"]>({
        mayDrain: () => true,
        linkedRunForDelivery: () => null,
        forgottenWaits: () => [],
        endedRunOfWake: () => null,
        fromScheduledRun: () => false,
        sourceThreadId: () => null,
      }),
      threads: fake<DrainSchedulerOptions["threads"]>(threads),
      memory: fake<DrainSchedulerOptions["memory"]>({
        turnLimit: () => 8,
        mayDrain: () => true,
        held: () => {},
        reserveTurn: () => () => {},
      }),
      usageLimits: fake<DrainSchedulerOptions["usageLimits"]>({
        mayDrain: () => true,
        mayTry: () => true,
        tryStarted: () => {},
        reached: () => Effect.void,
        failed: () => {},
        notOffered: () => {},
        passesOver: () => false,
        movedUpTo: () => false,
        failureKey: () => null,
        atLimit: () => false,
        announceHeld: () => Effect.void,
      }),
      planContinuation: fake<DrainSchedulerOptions["planContinuation"]>({ claim: () => null, cancel: () => {} }),
      tasks,
      hooks: {
        emitError: () => {},
        isStopping: () => false,
        isDeleting: () => false,
        servesModel: (model, provider) => {
          servedChecks.push({ model, provider });
          return true;
        },
        redactMcp: (t) => t,
        tagReferences: () => ({ tab: () => null, thread: () => null }),
        liveVoiceRelayed: () => null,
        fromChrome: () => false,
        sendsVoiceAudio: () => false,
        sharedComputers: () => [],
        closedQuestions: () => [],
        requeueChannelDelivery: () => Effect.succeed(false),
        mayFailOver: () => false,
        followUsageLimit: () => false,
        apiReference: () => Effect.succeed(null),
        prepareGame: () => {},
        runsSubagents: () => false,
        hasMeetingTranscript: () => false,
        appChrome: () => false,
        senderRole: () => null,
        personAnswers: () => [],
        dropClosedTeammateQuestion: () => false,
        chatGuidance: () => null,
        reminderText: () => null,
        reminderFailed: () => {},
        blockedBackups: () => null,
        runAgent: (agent, taskId) =>
          effectiveAgentForThread(agent, taskId === null ? null : tasks.threadOverride(taskId)),
        runStarted: () => {},
        runFailsOver: () => false,
        forgetRequeuedProviderExit: () => {},
        startEnded: () => {},
        continuationsSettled: () => Effect.void,
        routineRunOpen: () => false,
        startRequestedChannelContext: () => Effect.void,
        newChatBeforeQueued: () => false,
        pendingRuntimeWaits: () => false,
        settleStaleTaskTurns: () => {},
        turnEndState: () => null,
        turnRunning: () => true,
        staleTurnSettlement: () => null,
        orphanedDeliveryRecovery: () => null,
        turnRestarting: () => {},
        stopNote: () => undefined,
        runsAgainAfterEmptyAnswer: () => false,
        clearStopNote: () => {},
        deliveriesStarting: () => {},
        startRequestedNewChat: () => Effect.void,
        dropRequestedNewChat: () => {},
        signInWait: () => {},
        stoppedTurnBlocks: () => false,
        waitsForStoppedTurn: () => false,
        waitsForPersonInTurn: () => false,
      },
    });

    try {
      const mainEnqueued = await runCauseEffect(
        mailbox.enqueue({
          sender: { kind: "user" },
          recipientAgentIds: [parent.id],
          text: "Main chat message",
          replyToMessageId: null,
        }),
      );
      const taskEnqueued = await runCauseEffect(
        mailbox.enqueue({
          sender: { kind: "agent", agentId: parent.id },
          taskId: codexTask.taskId,
          recipientAgentIds: [parent.id],
          text: "Run on Codex",
          replyToMessageId: null,
        }),
      );

      const mainDeliveryId = mainEnqueued.deliveries[0]?.id;
      const taskDeliveryId = taskEnqueued.deliveries[0]?.id;
      if (!mainDeliveryId || !taskDeliveryId) throw new Error("Missing enqueued deliveries.");
      const mainDelivery = mailbox.getDelivery(mainDeliveryId);
      const taskDelivery = mailbox.getDelivery(taskDeliveryId);
      if (!mainDelivery || !taskDelivery) throw new Error("Missing delivery contexts.");

      await runCauseEffect(scheduler.startDelivery(mainDelivery));
      await runCauseEffect(scheduler.startDelivery(taskDelivery));

      expect(startedClients).toEqual([
        { provider: "antigravity", model: "gemini-3-pro", accountId: ACCOUNT_AG },
        { provider: "codex", model: "gpt-5.3-codex", accountId: ACCOUNT_CODEX_WORK },
      ]);
      expect(startedTurns).toEqual([
        {
          provider: "antigravity",
          threadId: PARENT_THREAD_ID,
          model: "gemini-3-pro",
          effort: "medium",
          accountId: ACCOUNT_AG,
        },
        {
          provider: "codex",
          threadId: codexTask.threadId,
          model: "gpt-5.3-codex",
          effort: "xhigh",
          accountId: ACCOUNT_CODEX_WORK,
        },
      ]);
      expect(servedChecks).toContainEqual({ model: "gemini-3-pro", provider: "antigravity" });
      expect(servedChecks).toContainEqual({ model: "gpt-5.3-codex", provider: "codex" });
      expect(scheduler.modelForTurn(parent.id, "turn-1")).toBe("gemini-3-pro");
      expect(scheduler.modelForTurn(parent.id, "turn-2")).toBe("gpt-5.3-codex");
      expect(scheduler.accountForTurn(parent.id, "turn-1")).toEqual({
        provider: "antigravity",
        accountId: ACCOUNT_AG,
      });
      expect(scheduler.accountForTurn(parent.id, "turn-2")).toEqual({
        provider: "codex",
        accountId: ACCOUNT_CODEX_WORK,
      });
    } finally {
      scheduler.dispose();
      db.close();
    }
  });

  test("DrainScheduler fails overridden side-thread cleanly on plan-limit error without looping or touching parent usageLimits", async () => {
    const root = makeRoot("openbot-at-model-limit-");
    const db = new OpenBotDatabase(root);
    await runCauseEffect(db.initialize());
    const parent = makeAgent({
      provider: "antigravity",
      model: "gemini-3-pro",
      reasoningEffort: "medium",
      providerAccountId: ACCOUNT_AG,
    });
    db.replaceAgents("seed", [parent], "agents.imported");
    const now = new Date().toISOString();
    db.connection
      .prepare("INSERT OR IGNORE INTO projection_threads VALUES (?, ?, ?, NULL, ?, ?, 0)")
      .run(PARENT_THREAD_ID, parent.id, "Main", now, now);

    const mailbox = new MailboxStore(root, join(root, "shared"), db);
    await runCauseEffect(mailbox.initialize());
    const store = fake<AgentStore>({
      database: db,
      sharedRoot: join(root, "shared"),
      providerOf: () => parent.provider,
      get: (id: string) => (id === parent.id ? parent : undefined),
      getOrCreate: () => Effect.succeed(parent),
      list: () => [parent],
      ensureThreadId: () => Effect.succeed(PARENT_THREAD_ID),
      ownsThread: (threadId: string) => threadId === PARENT_THREAD_ID,
      saveConversation: () => ({ revision: 1 }),
    });
    const conversation = new ConversationRuntime(
      store,
      () => {},
      () => [parent],
    );
    const threadStore = new AgentThreadStore(db);
    const scope = Effect.runSync(Scope.make());
    let resolveFailed: (() => void) | null = null;
    const failedObserved = new Promise<void>((resolve) => {
      resolveFailed = resolve;
    });
    let watchedDeliveryId: string | null = null;
    const mailboxSync = new MailboxSync({
      database: db,
      mailbox,
      conversation,
      routines: fake<DrainSchedulerOptions["routines"]>({ reconcileDeliveries: () => false, stateChanged: () => {} }),
      scope: () => scope,
      hooks: {
        emit: () => {
          if (watchedDeliveryId && mailbox.getDelivery(watchedDeliveryId)?.delivery.status === "failed") {
            resolveFailed?.();
          }
        },
        emitError: () => {},
        queueHold: () => null,
        channelRequests: () => [],
        threadRequestsChanged: () => {},
      },
    });

    const codexTask = threadStore.create({
      agentId: parent.id,
      origin: "agent",
      title: "Codex limited sub-task",
      titleSource: "agent",
      provider: "codex",
      model: "gpt-5.3-codex",
      reasoningEffort: "high",
      providerAccountId: ACCOUNT_CODEX_WORK,
    });
    conversation.registerTaskThread(parent.id, codexTask.threadId);

    const tasks = new AgentTasks({
      models: new ThreadModels({
        database: db,
        hooks: {
          agent: (id) => (id === parent.id ? parent : undefined),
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
        emit: () => {},
        agent: (id) => (id === parent.id ? parent : undefined),
        defaultTaskLimit: () => 4,
        hold: () => null,
        queued: () => {},
        messagedTask: () => {},
        backgroundWork: () => false,
        waitsForUser: () => false,
        activeRoutineIds: () => new Set(),
        reportShown: () => Effect.void,
        turnActive: () => false,
        archived: () => Effect.void,
        turnAnswer: () => null,
        closeTask: () => Effect.void,
        fork: () => {},
      },
    });

    let tryStartedCalls = 0;
    let reachedCalls = 0;
    let turnStartAttempts = 0;

    const providers = {
      startsOwnProcess: () => false,
      agentProcessHoldsRetiredMcpServers: () => false,
      signInRecheckPending: () => false,
      isBlocked: () => false,
      isReady: () => true,
      isReplacingCli: () => false,
      agentClientCurrent: () => true,
      agentClientRunning: () => true,
      signInRequiredForAgent: () => false,
      signInRequired: () => false,
      ensureAgentClient: (agent: AgentSummary) => Effect.succeed(fake<AgentClient>({ provider: agent.provider })),
      status: () => ({ providers: [] }),
      accountModels: () => [],
      listModels: () => [],
      refreshProvider: () => Effect.void,
      reloadPending: () => false,
      configRevision: () => 0,
      runningAgentClient: () => null,
    };

    const threads = {
      refusedFilesNote: () => null,
      withThreadFolders: (agent: AgentSummary) => agent,
      codexNetworkAccess: () => false,
      turnOffCodexNetwork: () => {},
      adoptCompactedSession: () => Effect.succeed(false),
      applyPendingRuntimeRefresh: () => Effect.void,
      holdRuntimeRefresh: () => () => {},
      ensureThread: (_agent: AgentSummary, _client: AgentClient, executionThreadId?: string) =>
        Effect.succeed(executionThreadId ?? PARENT_THREAD_ID),
      consumePendingHandoff: () => undefined,
      deletePendingHandoff: () => Effect.void,
      closeRoutineThread: () => Effect.void,
      approvalPolicy: () => "never" as const,
      writeAreas: () => [],
      writeAreasParam: () => ({}),
      failedTurnImages: () => [],
      forgetFailedTurnImages: () => {},
      takeSessionStart: () => null,
      logRecovery: () => {},
      requestWithArchivedThreadRecovery: () => {
        turnStartAttempts += 1;
        return Effect.fail({ cause: new Error("You've hit your usage limit. Try again later.") });
      },
    };

    const scheduler = new DrainScheduler({
      store,
      mailbox,
      mailboxSync,
      conversation,
      providers: fake<DrainSchedulerOptions["providers"]>(providers),
      duplication: fake<DrainSchedulerOptions["duplication"]>({ mayDrain: () => true }),
      profileSave: fake<DrainSchedulerOptions["profileSave"]>({ mayDrain: () => true }),
      compaction: fake<DrainSchedulerOptions["compaction"]>({
        heldThreads: () => [],
        preparedReady: () => false,
        mayDrain: () => true,
        expectInput: () => {},
        reserve: () => false,
      }),
      routines: fake<DrainSchedulerOptions["routines"]>({
        mayDrain: () => true,
        linkedRunForDelivery: () => null,
        forgottenWaits: () => [],
        endedRunOfWake: () => null,
        fromScheduledRun: () => false,
        sourceThreadId: () => null,
      }),
      threads: fake<DrainSchedulerOptions["threads"]>(threads),
      memory: fake<DrainSchedulerOptions["memory"]>({
        turnLimit: () => 8,
        mayDrain: () => true,
        held: () => {},
        reserveTurn: () => () => {},
      }),
      usageLimits: fake<DrainSchedulerOptions["usageLimits"]>({
        mayDrain: () => true,
        mayTry: () => true,
        tryStarted: () => {
          tryStartedCalls += 1;
        },
        reached: () => {
          reachedCalls += 1;
          return Effect.void;
        },
        failed: () => {},
        notOffered: () => {},
        passesOver: () => false,
        movedUpTo: () => false,
        failureKey: () => null,
        atLimit: () => false,
        announceHeld: () => Effect.void,
      }),
      planContinuation: fake<DrainSchedulerOptions["planContinuation"]>({ claim: () => null, cancel: () => {} }),
      tasks,
      hooks: {
        emitError: () => {},
        isStopping: () => false,
        isDeleting: () => false,
        servesModel: () => true,
        redactMcp: (t) => t,
        tagReferences: () => ({ tab: () => null, thread: () => null }),
        liveVoiceRelayed: () => null,
        fromChrome: () => false,
        sendsVoiceAudio: () => false,
        sharedComputers: () => [],
        closedQuestions: () => [],
        requeueChannelDelivery: () => Effect.succeed(false),
        mayFailOver: () => false,
        followUsageLimit: () => false,
        apiReference: () => Effect.succeed(null),
        prepareGame: () => {},
        runsSubagents: () => false,
        hasMeetingTranscript: () => false,
        appChrome: () => false,
        senderRole: () => null,
        personAnswers: () => [],
        dropClosedTeammateQuestion: () => false,
        chatGuidance: () => null,
        reminderText: () => null,
        reminderFailed: () => {},
        blockedBackups: () => null,
        runAgent: (agent, taskId) =>
          effectiveAgentForThread(agent, taskId === null ? null : tasks.threadOverride(taskId)),
        runStarted: () => {},
        runFailsOver: () => false,
        forgetRequeuedProviderExit: () => {},
        startEnded: () => {},
        continuationsSettled: () => Effect.void,
        routineRunOpen: () => false,
        startRequestedChannelContext: () => Effect.void,
        newChatBeforeQueued: () => false,
        pendingRuntimeWaits: () => false,
        settleStaleTaskTurns: () => {},
        turnEndState: () => null,
        turnRunning: () => true,
        staleTurnSettlement: () => null,
        orphanedDeliveryRecovery: () => null,
        turnRestarting: () => {},
        stopNote: () => undefined,
        runsAgainAfterEmptyAnswer: () => false,
        clearStopNote: () => {},
        deliveriesStarting: () => {},
        startRequestedNewChat: () => Effect.void,
        dropRequestedNewChat: () => {},
        signInWait: () => {},
        stoppedTurnBlocks: () => false,
        waitsForStoppedTurn: () => false,
        waitsForPersonInTurn: () => false,
      },
    });

    try {
      const taskEnqueued = await runCauseEffect(
        mailbox.enqueue({
          sender: { kind: "agent", agentId: parent.id },
          taskId: codexTask.taskId,
          recipientAgentIds: [parent.id],
          text: "Run on limited Codex account",
          replyToMessageId: null,
        }),
      );
      const taskDeliveryId = taskEnqueued.deliveries[0]?.id;
      if (!taskDeliveryId) throw new Error("Missing enqueued task delivery.");
      watchedDeliveryId = taskDeliveryId;

      scheduler.scheduleDrain(parent.id);
      await failedObserved;
      await runCauseEffect(Effect.all(scheduler.pendingTasks(), { discard: true }));

      const finalDelivery = mailbox.getDelivery(taskDeliveryId)?.delivery;
      expect(finalDelivery?.status).toBe("failed");
      expect(finalDelivery?.error).toContain("usage limit");
      expect(turnStartAttempts).toBe(1);
      expect(tryStartedCalls).toBe(0);
      expect(reachedCalls).toBe(0);
    } finally {
      scheduler.dispose();
      db.close();
    }
  });
});

describe("ProviderRuntime confined multi-account and cross-provider isolation", () => {
  test("keeps concurrent confined clients for the same agentId isolated by (provider, accountId) and stops all on agent cleanup", async () => {
    const root = makeRoot("openbot-at-model-confined-");
    const sharedRoot = join(root, "shared");
    const codexBin = join(root, "fake-codex");
    const claudeBin = join(root, "fake-claude");
    writeFileSync(codexBin, '#!/bin/sh\necho "codex-cli 0.99.0"\n');
    writeFileSync(claudeBin, '#!/bin/sh\necho "2.99.0 (Claude Code)"\n');
    chmodSync(codexBin, 0o755);
    chmodSync(claudeBin, 0o755);

    const db = new OpenBotDatabase(root);
    await runCauseEffect(db.initialize());
    const parent = makeAgent({
      id: "agent-multi",
      provider: "codex",
      model: "gpt-5.3-codex",
      providerAccountId: ACCOUNT_CODEX_WORK,
    });
    const store = fake<AgentStore>({
      database: db,
      sharedRoot,
      get: (id: string) => (id === parent.id ? parent : undefined),
      list: () => [parent],
      ownsThread: (threadId: string) => threadId === parent.threadId,
      saveConversation: () => ({ revision: 1 }),
    });
    const conversation = new ConversationRuntime(
      store,
      () => {},
      () => [parent],
    );

    const ACCOUNT_CODEX_ALT = "a2222222222222222";
    const ACCOUNT_CLAUDE_WORK = "a3333333333333333";
    const storedAccounts: StoredProviderAccount[] = [
      { id: ACCOUNT_CODEX_WORK, provider: "codex", label: "Codex Work" },
      { id: ACCOUNT_CODEX_ALT, provider: "codex", label: "Codex Alt" },
      { id: ACCOUNT_CLAUDE_WORK, provider: "claude", label: "Claude Work" },
    ];
    const accountStore = fake<ProviderAccountStore>({
      list: (provider?: AgentProviderId) =>
        storedAccounts.filter((account) => !provider || account.provider === provider),
      get: (provider: AgentProviderId, accountId: string) =>
        storedAccounts.find((account) => account.provider === provider && account.id === accountId) ?? null,
      home: (account: StoredProviderAccount) => join(root, "accounts", account.provider, account.id),
      defaultLabel: () => null,
      pool: () => null,
      liveVoiceAccount: () => null,
    });

    class FakeConfinedClient extends EventEmitter {
      readonly provider: "codex" | "claude";
      readonly accountEnv: Readonly<Record<string, string>> | undefined;
      running = false;
      stopCount = 0;

      constructor(provider: "codex" | "claude", accountEnv?: Readonly<Record<string, string>>) {
        super();
        this.provider = provider;
        this.accountEnv = accountEnv;
      }

      start(): void {
        this.running = true;
      }

      stop(): Effect.Effect<void> {
        return Effect.sync(() => {
          this.running = false;
          this.stopCount += 1;
        });
      }

      request<T>(method: string, _params: unknown, decoder: ResponseDecoder<T>) {
        const provider = this.provider;
        return providerSync(() => {
          switch (method) {
            case "initialize":
              return decoder({});
            case "account/read":
              return decoder({
                account:
                  provider === "codex"
                    ? { type: "chatgpt", email: "codex@example.com", planType: "pro" }
                    : { type: "claude", email: "claude@example.com" },
              });
            case "account/rateLimits/read":
              return decoder({ rateLimits: null, rateLimitsByLimitId: null });
            case "model/list":
              return decoder({
                data: [
                  provider === "codex"
                    ? { model: "gpt-5.3-codex", displayName: "GPT-5.3 Codex" }
                    : { model: "claude-opus-4-6", displayName: "Claude Opus 4.6" },
                ],
              });
            default:
              return decoder({});
          }
        });
      }

      notify(): void {}
      respond(): void {}
      respondError(): void {}
    }

    const createdClients: FakeConfinedClient[] = [];
    const runtime = new ProviderRuntime({
      offProviders: AGENT_PROVIDERS.filter((provider) => provider !== "codex" && provider !== "claude"),
      conversation,
      hooks: {
        bindClient: () => {},
        onProvidersReady: () => Effect.void,
        onProviderLost: () => {},
        onClientStopped: () => Effect.void,
        isStopping: () => false,
        isProviderBusy: () => false,
        isAgentBusy: () => false,
        isProviderAssigned: () => true,
        onAgentClientLost: () => Effect.void,
        sharedRoot: () => sharedRoot,
        onProviderResumed: () => {},
        onProviderActivated: () => Effect.void,
        captureConfigRevision: () => 0,
      },
      emit: () => {},
      emitError: () => {},
      requestTimeoutMs: 5_000,
      preferredProvider: "codex",
      clientFactory: (provider, _cli, _confinement, accountEnvironment) => {
        if (provider !== "codex" && provider !== "claude") throw new Error(`Unexpected provider: ${provider}`);
        const client = new FakeConfinedClient(provider, accountEnvironment);
        createdClients.push(client);
        return fake<AgentClient>(client);
      },
      bundledExecutables: { codex: codexBin, claude: claudeBin },
      credentials: fake<ProviderClientContext>({
        apiKey: () => null,
        customProviders: { list: () => [] },
        mcpServers: { list: () => [] },
      }),
      redactMcp: (text) => text,
      accounts: accountStore,
    });

    try {
      const codexWorkAgent = parent;
      const codexAltAgent = effectiveAgentForThread(parent, {
        provider: "codex",
        model: "gpt-5.3-codex",
        providerAccountId: ACCOUNT_CODEX_ALT,
      });
      const claudeWorkAgent = effectiveAgentForThread(parent, {
        provider: "claude",
        model: "claude-opus-4-6",
        providerAccountId: ACCOUNT_CLAUDE_WORK,
      });

      const codexWorkClient = await runCauseEffect(runtime.ensureAgentClient(codexWorkAgent));
      const claudeWorkClient = await runCauseEffect(runtime.ensureAgentClient(claudeWorkAgent));
      const codexAltClient = await runCauseEffect(runtime.ensureAgentClient(codexAltAgent));

      expect(codexWorkClient).not.toBe(claudeWorkClient);
      expect(codexWorkClient).not.toBe(codexAltClient);
      expect(claudeWorkClient).not.toBe(codexAltClient);

      const workFake = fake<FakeConfinedClient>(codexWorkClient);
      const claudeFake = fake<FakeConfinedClient>(claudeWorkClient);
      const altFake = fake<FakeConfinedClient>(codexAltClient);
      expect(workFake.stopCount).toBe(0);
      expect(claudeFake.stopCount).toBe(0);
      expect(altFake.stopCount).toBe(0);

      expect(runtime.clientForAgent(codexWorkAgent)).toBe(codexWorkClient);
      expect(runtime.clientForAgent(claudeWorkAgent)).toBe(claudeWorkClient);
      expect(runtime.clientForAgent(codexAltAgent)).toBe(codexAltClient);
      expect(runtime.agentClientRunning(codexWorkAgent)).toBe(true);
      expect(runtime.agentClientRunning(claudeWorkAgent)).toBe(true);
      expect(runtime.agentClientRunning(codexAltAgent)).toBe(true);
      expect(runtime.runsOnOwnProcess(parent.id)).toBe(true);

      await runCauseEffect(runtime.stopAgentProcess(parent.id));
      expect(workFake.stopCount).toBe(1);
      expect(claudeFake.stopCount).toBe(1);
      expect(altFake.stopCount).toBe(1);
      expect(runtime.runsOnOwnProcess(parent.id)).toBe(false);
    } finally {
      await runCauseEffect(runtime.dispose());
      db.close();
    }
  });
});
