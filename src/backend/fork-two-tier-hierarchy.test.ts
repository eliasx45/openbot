// @vitest-environment node

import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentProviderId } from "@openbot/contracts/agent-providers";
import { type AgentSummary, DEFAULT_AGENT_DEFAULTS } from "@openbot/contracts/ipc";
import type { DynamicRecord } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { developerInstructions } from "./agent/developer-instructions";
import { OpenBotToolRouter, type OpenBotToolRouterOptions } from "./agent/openbot-tool-router";
import type { OpenBotToolResponse } from "./agent/routine-tools";
import {
  foldClaudeSubagentCall,
  foldCodexSubagentItem,
  newSubagentState,
  startSubagent,
} from "./agent/subagent-updates";
import { ThreadModels } from "./agent/thread-models";
import {
  discoverTools,
  TASK_TOOL_NAMES,
  toolCatalogNames,
  visibleDynamicTools,
  visibleToolDefinitions,
  withCatalogTools,
} from "./agent/tool-catalog";
import type { AgentClient } from "./agent-client";
import { AgentTasks, CLOSE_TASK_TOOL, MESSAGE_TASK_TOOL, START_TASK_TOOL } from "./agent-tasks/agent-tasks";
import { AgentThreadStore } from "./agent-threads/agent-thread-store";
import { CLAUDE_HOST_TOOLS, claudeOpenBotTools } from "./claude-client";
import { runCauseEffect } from "./effect-boundary";
import type { DynamicToolNamespace } from "./local-mcp-bridge";
import { MailboxStore } from "./mailbox-store";
import { OpenBotDatabase } from "./openbot-database";
import { OPENBOT_TOOL_DEFINITIONS } from "./openbot-tools";
import { type AppServerRequest, type DynamicToolCallParams, isRecord } from "./protocol";

/** A fake with only the members that the code under test calls. */
function fake<T>(value: unknown): T {
  // biome-ignore lint/nursery/noUnsafeTypeAssertion: the fake has only the members the code under test calls.
  return value as T;
}

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true, maxRetries: 4 })));
});

const PROVIDERS: readonly AgentProviderId[] = ["claude", "antigravity", "codex"];

function makeAgent(provider: AgentProviderId, threadId: string): AgentSummary {
  return {
    id: `agent-${provider}`,
    provider,
    name: `Tester (${provider})`,
    title: "Engineer",
    description: "",
    notifications: false,
    model: provider === "claude" ? "claude-sonnet-4-5" : provider === "antigravity" ? "gemini-3-pro" : "gpt-5.4",
    reasoningEffort: "medium",
    threadId,
    workspacePath: "/tmp/openbot-hierarchy-test",
    preview: "",
    updatedAt: "2026-11-30T10:00:00.000Z",
    avatarSeed: `agent-${provider}`,
    avatarHue: null,
    avatarUrl: null,
  };
}

function responseText(response: OpenBotToolResponse | null): string {
  if (!response) return "";
  return response.contentItems
    .filter((item): item is { type: "inputText"; text: string } => item.type === "inputText")
    .map((item) => item.text)
    .join("\n");
}

function parseJson(text: string): DynamicRecord | null {
  const parsed = JSON.parse(text);
  return isRecord(parsed) ? parsed : null;
}

function responseError(response: OpenBotToolResponse | null): string {
  const text = responseText(response);
  try {
    const parsed = parseJson(text);
    if (parsed && typeof parsed.error === "string") return parsed.error;
  } catch {}
  return text;
}

async function createTaskHarness(provider: AgentProviderId) {
  const root = await mkdtemp(join(tmpdir(), `openbot-hierarchy-${provider}-`));
  roots.push(root);
  const database = new OpenBotDatabase(root);
  await runCauseEffect(database.initialize());
  const mainThreadId = `openbot-thread-main-${provider}`;
  const agent = makeAgent(provider, mainThreadId);
  database.replaceAgents("seed", [agent], "agents.updated");
  const mailbox = new MailboxStore(root, join(root, "shared"), database);
  await runCauseEffect(mailbox.initialize());
  const threadStore = new AgentThreadStore(database);
  const executionThreads = new Set<string>();
  const taskThreads = new Set<string>();
  const conversation = {
    registerTaskThread: (_agentId: string, threadId: string) => {
      taskThreads.add(threadId);
      executionThreads.add(threadId);
    },
    forgetExecutionThread: (threadId: string) => {
      taskThreads.delete(threadId);
      executionThreads.delete(threadId);
    },
    isExecutionThread: (threadId: string | null) => threadId !== null && executionThreads.has(threadId),
    isTaskThread: (threadId: string | null) => threadId !== null && taskThreads.has(threadId),
    agentForThread: (threadId: string) =>
      threadId === mainThreadId || executionThreads.has(threadId) ? agent.id : undefined,
    publicThreadId: (_agentId: string, threadId: string) => threadId,
    ensureSnapshot: (_agentId: string, threadId: string) => ({
      agentId: agent.id,
      threadId,
      activeTurnId: null,
      revision: 0,
      messages: [],
    }),
    loadedSnapshot: () => undefined,
    loadedExecutionSnapshot: () => undefined,
  };

  let tasks!: AgentTasks;
  tasks = new AgentTasks({
    models: new ThreadModels({
      database: database,
      hooks: {
        agent: (id) => (id === agent.id ? agent : undefined),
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
    conversation: fake<ConstructorParameters<typeof AgentTasks>[0]["conversation"]>(conversation),
    hooks: {
      emit: () => {},
      agent: (id) => (id === agent.id ? agent : undefined),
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
      closeTask: (_agentId, taskId) =>
        Effect.sync(() => {
          const record = threadStore.task(taskId);
          if (record) tasks.close(record);
        }),
      fork: () => {},
    },
  });

  const subagentThreadId = `subagent-thread-${provider}`;
  const responses = new Map<string | number, unknown>();
  const client = fake<AgentClient>({
    provider,
    running: true,
    respond: (id: string | number, result: unknown) => {
      responses.set(id, result);
    },
  });

  let lastError: unknown;
  const router = new OpenBotToolRouter(
    fake<OpenBotToolRouterOptions>({
      store: {
        list: () => [agent],
        get: (id: string) => (id === agent.id ? agent : undefined),
        sharedRoot: join(root, "shared"),
      },
      mailbox,
      mailboxSync: {},
      conversation,
      attention: { cancelRequest: () => {}, takeOwnerCardHandOver: () => null },
      browser: {},
      browserUploads: {},
      attachments: {},
      channels: {
        store: { channelForThread: () => null },
      },
      messaging: {
        handleTool: () => Effect.succeed(null),
      },
      hostedSites: {
        handleTool: () => Effect.succeed(null),
      },
      routines: {
        handleTool: () => Effect.succeed(null),
      },
      memories: {
        handleTool: () => null,
      },
      waits: {
        handleTool: () => null,
      },
      tasks,
      messagePins: {
        handleTool: () => null,
      },
      drain: {},
      codexSubagentParent: (childThreadId: string) =>
        childThreadId === subagentThreadId
          ? { agentId: agent.id, threadId: mainThreadId, turnId: "turn-main-1" }
          : undefined,
      hooks: {
        listAgents: () => [agent],
        interrupt: () => Effect.succeed(false),
        redactMcp: (text: string) => text,
        redactMcpForAgent: (text: string) => text,
        turnUnfinished: () => false,
        toolSucceeded: () => {},
        startedTask: () => {},
        requestNewChat: () => {},
        agentDefaults: () => DEFAULT_AGENT_DEFAULTS,
        emit: () => {},
        emitError: (_code: string, error: unknown) => {
          lastError = error;
        },
        memberRequesterIds: () => [],
        deliveriesForTurn: () => [],
        schedule: () => {},
        isRoutineSession: () => false,
        noteAttachmentUsed: () => {},
        readAgent: () => agent,
      },
    }),
  );

  const dispatch = async (params: DynamicToolCallParams, subagent = false): Promise<OpenBotToolResponse> => {
    const id = randomUUID();
    const request: AppServerRequest = {
      id,
      method: "item/tool/call",
      params,
      ...(subagent ? { subagent: true as const } : {}),
    };
    await runCauseEffect(router.handle(client, request));
    const result = responses.get(id);
    if (!result) throw new Error(`No response recorded for tool call ${params.tool}: ${String(lastError)}`);
    return fake<OpenBotToolResponse>(result);
  };

  return {
    agent,
    mainThreadId,
    subagentThreadId,
    tasks,
    threadStore,
    dispatch,
  };
}

describe("2-tier hierarchy: direct AgentTasks.handleTool enforcement", () => {
  it("allows main thread to start, message, and close OpenBot tasks", async () => {
    const { agent, mainThreadId, tasks } = await createTaskHarness("claude");
    const started = await runCauseEffect(
      tasks.handleTool(
        {
          threadId: mainThreadId,
          turnId: "turn-1",
          callId: "call-start",
          namespace: "openbot",
          tool: START_TASK_TOOL,
          arguments: { title: "Audit API", brief: "Inspect the endpoints." },
        },
        { agentId: agent.id, inExecutionThread: false, laneTaskId: null, requestedModel: () => null, requesterIds: [] },
      ),
    );
    expect(started?.success).toBe(true);
    const parsed = parseJson(responseText(started));
    const taskId = isRecord(parsed) && typeof parsed.taskId === "string" ? parsed.taskId : "";
    const title = isRecord(parsed) && typeof parsed.title === "string" ? parsed.title : "";
    expect(taskId).toBeTruthy();
    expect(title).toBe("Audit API");

    const messaged = await runCauseEffect(
      tasks.handleTool(
        {
          threadId: mainThreadId,
          turnId: "turn-2",
          callId: "call-msg",
          namespace: "openbot",
          tool: MESSAGE_TASK_TOOL,
          arguments: { taskId, text: "Also check auth." },
        },
        { agentId: agent.id, inExecutionThread: false, laneTaskId: null, requestedModel: () => null, requesterIds: [] },
      ),
    );
    expect(messaged?.success).toBe(true);

    const closed = await runCauseEffect(
      tasks.handleTool(
        {
          threadId: mainThreadId,
          turnId: "turn-3",
          callId: "call-close",
          namespace: "openbot",
          tool: CLOSE_TASK_TOOL,
          arguments: { taskId },
        },
        { agentId: agent.id, inExecutionThread: false, laneTaskId: null, requestedModel: () => null, requesterIds: [] },
      ),
    );
    expect(closed?.success).toBe(true);
  });

  it("rejects start_task, message_task, and close_task from execution/side threads with clear subagent guidance", async () => {
    const { agent, tasks, threadStore } = await createTaskHarness("claude");
    const side = tasks.create(agent.id, "Side thread", "user");
    const beforeCount = threadStore.openTaskIds(agent.id).length;

    for (const [tool, args] of [
      [START_TASK_TOOL, { title: "Nested task", brief: "Should fail." }],
      [START_TASK_TOOL, {}],
      [MESSAGE_TASK_TOOL, { taskId: side.taskId, text: "Follow up" }],
      [CLOSE_TASK_TOOL, { taskId: side.taskId }],
    ] as const) {
      const result = await runCauseEffect(
        tasks.handleTool(
          {
            threadId: side.threadId,
            turnId: "turn-side-1",
            callId: `call-${tool}`,
            namespace: "openbot",
            tool,
            arguments: args,
          },
          {
            agentId: agent.id,
            inExecutionThread: true,
            laneTaskId: null,
            requestedModel: () => null,
            requesterIds: [],
          },
        ),
      );
      expect(result?.success).toBe(false);
      const message = responseError(result);
      expect(message).toBe(sourceText("error.backend.taskOwnChatOnly"));
      expect(message.toLowerCase()).toContain("main chat");
      expect(message.toLowerCase()).toContain("side thread");
      expect(message.toLowerCase()).toContain("subagent");
    }

    expect(threadStore.openTaskIds(agent.id).length).toBe(beforeCount);
  });
});

describe.each(PROVIDERS)("2-tier hierarchy: OpenBotToolRouter dispatch (%s)", (provider) => {
  it("allows main thread to call start_task and discover task tools", async () => {
    const { mainThreadId, dispatch } = await createTaskHarness(provider);

    const search = await dispatch({
      threadId: mainThreadId,
      turnId: "turn-main-search",
      callId: "call-search",
      namespace: "openbot",
      tool: "tool_search",
      arguments: { query: "start_task" },
    });
    expect(search.success).toBe(true);
    expect(responseText(search)).toContain("openbot.start_task");

    const started = await dispatch({
      threadId: mainThreadId,
      turnId: "turn-main-start",
      callId: "call-start",
      namespace: "openbot",
      tool: START_TASK_TOOL,
      arguments: { title: "Parallel research", brief: "Check docs." },
    });
    expect(started.success).toBe(true);
    expect(responseText(started)).toContain("Parallel research");
  });

  it("rejects direct and tool_call start_task/message_task/close_task from user side threads, agent tasks, routine threads, and subagents", async () => {
    const { agent, mainThreadId, subagentThreadId, tasks, dispatch } = await createTaskHarness(provider);
    const userSide = tasks.create(agent.id, "User side thread", "user");
    const agentTask = tasks.create(agent.id, "Agent task", "agent");
    const routineThread = tasks.routineThread(agent.id, "routine-1", "Daily check");
    expect(routineThread).not.toBeNull();
    if (!routineThread) return;

    // 1. Direct start_task from user side thread, agent task, routine thread
    for (const threadId of [userSide.threadId, agentTask.threadId, routineThread.threadId]) {
      const direct = await dispatch({
        threadId,
        turnId: "turn-side",
        callId: randomUUID(),
        namespace: "openbot",
        tool: START_TASK_TOOL,
        arguments: { title: "Nested", brief: "Must not start." },
      });
      expect(direct.success).toBe(false);
      expect(responseError(direct)).toBe(sourceText("error.backend.taskOwnChatOnly"));
    }

    // 2. Indirect tool_call("openbot.start_task") from side thread still gets the actionable error
    const viaToolCall = await dispatch({
      threadId: userSide.threadId,
      turnId: "turn-side-tc",
      callId: randomUUID(),
      namespace: "openbot",
      tool: "tool_call",
      arguments: {
        name: "openbot.start_task",
        arguments: { title: "Sneaky nested", brief: "Must not start via tool_call." },
      },
    });
    expect(viaToolCall.success).toBe(false);
    expect(responseError(viaToolCall)).toBe(sourceText("error.backend.taskOwnChatOnly"));

    // 3. message_task and close_task from side thread are also rejected
    const msgFromSide = await dispatch({
      threadId: userSide.threadId,
      turnId: "turn-side-msg",
      callId: randomUUID(),
      namespace: "openbot",
      tool: MESSAGE_TASK_TOOL,
      arguments: { taskId: agentTask.taskId, text: "Control from side" },
    });
    expect(msgFromSide.success).toBe(false);
    expect(responseError(msgFromSide)).toBe(sourceText("error.backend.taskOwnChatOnly"));

    const closeFromSide = await dispatch({
      threadId: userSide.threadId,
      turnId: "turn-side-close",
      callId: randomUUID(),
      namespace: "openbot",
      tool: CLOSE_TASK_TOOL,
      arguments: { taskId: agentTask.taskId },
    });
    expect(closeFromSide.success).toBe(false);
    expect(responseError(closeFromSide)).toBe(sourceText("error.backend.taskOwnChatOnly"));

    // 4. tool_search / tool_describe from side thread do NOT advertise task tools
    const sideSearch = await dispatch({
      threadId: userSide.threadId,
      turnId: "turn-side-search",
      callId: randomUUID(),
      namespace: "openbot",
      tool: "tool_search",
      arguments: { query: "start_task" },
    });
    expect(sideSearch.success).toBe(true);
    const searchJson = parseJson(responseText(sideSearch));
    const searchTools = isRecord(searchJson) && Array.isArray(searchJson.tools) ? searchJson.tools : [];
    const returnedNames = searchTools.flatMap((tool) =>
      isRecord(tool) && typeof tool.name === "string" ? [tool.name] : [],
    );
    for (const forbidden of TASK_TOOL_NAMES) {
      expect(returnedNames).not.toContain(`openbot.${forbidden}`);
    }

    const sideDescribe = await dispatch({
      threadId: userSide.threadId,
      turnId: "turn-side-describe",
      callId: randomUUID(),
      namespace: "openbot",
      tool: "tool_describe",
      arguments: { names: ["openbot.start_task"] },
    });
    expect(sideDescribe.success).toBe(false);

    // 5. Subagent of main thread (via subagent flag or Codex parent mapping) cannot start OpenBot tasks
    const fromCodexSubagent = await dispatch({
      threadId: subagentThreadId,
      turnId: "turn-sub",
      callId: randomUUID(),
      namespace: "openbot",
      tool: START_TASK_TOOL,
      arguments: { title: "Subagent task", brief: "Must not start." },
    });
    expect(fromCodexSubagent.success).toBe(false);
    expect(responseError(fromCodexSubagent)).toBe(sourceText("error.backend.taskOwnChatOnly"));

    const fromFlaggedSubagent = await dispatch(
      {
        threadId: mainThreadId,
        turnId: "turn-main-sub",
        callId: randomUUID(),
        namespace: "openbot",
        tool: START_TASK_TOOL,
        arguments: { title: "Flagged subagent task", brief: "Must not start." },
      },
      true,
    );
    expect(fromFlaggedSubagent.success).toBe(false);
    expect(responseError(fromFlaggedSubagent)).toBe(sourceText("error.backend.taskOwnChatOnly"));
  });
});

describe("2-tier hierarchy: tool registration & availability across providers", () => {
  it("Claude: advertises task tools on main thread, hides them on side thread, and keeps Agent/Task subagents allowed", () => {
    const noop = vi.fn(async () => ({ content: [] }));
    const mainTools = claudeOpenBotTools(noop, false, true);
    const sideTools = claudeOpenBotTools(noop, false, false);

    const mainNames = new Set(mainTools.map((tool) => tool.name));
    const sideNames = new Set(sideTools.map((tool) => tool.name));
    for (const taskTool of TASK_TOOL_NAMES) {
      expect(mainNames.has(taskTool)).toBe(true);
      expect(sideNames.has(taskTool)).toBe(false);
    }

    const sideToolSearch = sideTools.find((tool) => tool.name === "tool_search");
    expect(sideToolSearch?.description).not.toContain("start_task");
    expect(sideToolSearch?.description).not.toContain("message_task");
    expect(sideToolSearch?.description).not.toContain("close_task");

    // Claude native subagent tool (Agent / Task) is NOT blocked
    expect(CLAUDE_HOST_TOOLS).not.toContain("Agent");
    expect(CLAUDE_HOST_TOOLS).not.toContain("Task");

    // Subagent tracking works on a side thread session
    const sideSubagents = newSubagentState();
    const change = foldClaudeSubagentCall(
      sideSubagents,
      "turn-side-1",
      { id: "toolu_1", name: "Agent", input: { description: "Inspect image", prompt: "Analyze screenshot" } },
      "2026-11-30T10:00:00.000Z",
    );
    expect(change).not.toBeNull();
    expect(change?.subagents).toHaveLength(1);
    expect(change?.subagents[0]?.status).toBe("running");
  });

  it("Antigravity / Gemini: advertises task tools on main thread, hides them on side thread, and keeps invoke_subagent allowed", () => {
    const mainDynamic = visibleDynamicTools("antigravity", { taskTools: true });
    const sideDynamic = visibleDynamicTools("antigravity", { taskTools: false });
    const mainOpenBot = mainDynamic.find((ns) => ns.name === "openbot")?.tools.map((tool) => tool.name) ?? [];
    const sideOpenBot = sideDynamic.find((ns) => ns.name === "openbot")?.tools.map((tool) => tool.name) ?? [];

    for (const taskTool of TASK_TOOL_NAMES) {
      expect(mainOpenBot).toContain(taskTool);
      expect(sideOpenBot).not.toContain(taskTool);
    }

    // withCatalogTools also respects taskTools: false
    const expandedSide = withCatalogTools(fake<readonly DynamicToolNamespace[]>(sideDynamic), "antigravity", {
      taskTools: false,
    });
    const expandedNames = expandedSide.find((ns) => ns.name === "openbot")?.tools.map((tool) => tool.name) ?? [];
    for (const taskTool of TASK_TOOL_NAMES) {
      expect(expandedNames).not.toContain(taskTool);
    }

    // Antigravity toolCatalog prompt string excludes task tools on side threads
    expect(toolCatalogNames("antigravity", { taskTools: true })).toContain("start_task");
    expect(toolCatalogNames("antigravity", { taskTools: false })).not.toContain("start_task");
    expect(toolCatalogNames("antigravity", { taskTools: false })).not.toContain("message_task");
    expect(toolCatalogNames("antigravity", { taskTools: false })).not.toContain("close_task");

    // Antigravity subagent tracking works on a side thread session
    const sideSubagents = newSubagentState();
    const started = startSubagent(sideSubagents, "turn-side-1", {
      id: "ag-sub-1",
      title: "Vision analyst",
      agentType: "research",
      prompt: "Inspect the screenshot",
      status: "running",
      startedAt: "2026-11-30T10:00:00.000Z",
      endedAt: null,
      steps: [],
      error: null,
    });
    expect(started?.subagents).toHaveLength(1);
    expect(started?.subagents[0]?.status).toBe("running");
  });

  it("Codex: advertises task tools on main thread, hides them on side thread, and keeps collab subagents allowed", () => {
    const mainDynamic = visibleDynamicTools("codex", { taskTools: true });
    const sideDynamic = visibleDynamicTools("codex", { taskTools: false });
    const mainOpenBot = mainDynamic.find((ns) => ns.name === "openbot")?.tools.map((tool) => tool.name) ?? [];
    const sideOpenBot = sideDynamic.find((ns) => ns.name === "openbot")?.tools.map((tool) => tool.name) ?? [];

    for (const taskTool of TASK_TOOL_NAMES) {
      expect(mainOpenBot).toContain(taskTool);
      expect(sideOpenBot).not.toContain(taskTool);
    }

    const sideDefs = visibleToolDefinitions("codex", { taskTools: false });
    const toolSearch = sideDefs.find((def) => def.name === "tool_search");
    expect(toolSearch?.description).not.toContain("start_task");

    // Direct discoverTools excludes task tools when taskTools: false
    const search = discoverTools(
      {
        threadId: "t1",
        turnId: "turn-1",
        callId: "c1",
        namespace: "openbot",
        tool: "tool_search",
        arguments: { query: "start_task" },
      },
      "codex",
      { taskTools: false },
    );
    expect(search.tools.map((tool) => tool.name)).not.toContain("openbot.start_task");

    // Codex collab subagent tracking works on a side thread session
    const folded = foldCodexSubagentItem(
      [],
      {
        type: "collabAgentToolCall",
        id: "collab-1",
        tool: "spawnAgent",
        prompt: "Analyze log",
        receiverThreadIds: ["codex-child-1"],
      },
      "2026-11-30T10:00:00.000Z",
    );
    expect(folded).toHaveLength(1);
    expect(folded?.[0]?.status).toBe("running");
  });
});

describe("2-tier hierarchy: agent-context instructions and tool descriptions", () => {
  it("explains the 2-tier hierarchy in side thread developer instructions", () => {
    const agent = makeAgent("claude", "openbot-thread-main");
    const sidePrompt = developerInstructions(agent, "/tmp/shared", [], "/tmp/automation", DEFAULT_AGENT_DEFAULTS, {
      sideThread: true,
    });
    expect(sidePrompt).toContain("This conversation is a side thread.");
    expect(sidePrompt).toContain("Side threads cannot start or manage OpenBot threads");
    expect(sidePrompt).toContain("use subagents for parallel or short-lived work instead");

    const mainPrompt = developerInstructions(agent, "/tmp/shared", [], "/tmp/automation", DEFAULT_AGENT_DEFAULTS, {
      sideThread: false,
    });
    expect(mainPrompt).not.toContain("This conversation is a side thread.");
  });

  it("states the 2-tier rule in start_task tool description", () => {
    const startTask = OPENBOT_TOOL_DEFINITIONS.find((def) => def.name === START_TASK_TOOL);
    expect(startTask?.description).toContain("Main chat only");
    expect(startTask?.description).toContain("side threads use subagents");
  });
});
