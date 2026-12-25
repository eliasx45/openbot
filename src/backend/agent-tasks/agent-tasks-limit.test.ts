// @vitest-environment node
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  AGENT_TASK_LIMIT_DEFAULT,
  AGENT_TASK_LIMIT_MAX,
  type AgentProviderId,
  type AgentSummary,
  type AgentTasksSnapshot,
  agentTaskLimit,
  HOST_AGENT_TASK_LIMIT_MAX,
  isAgentTaskLimit,
  isAgentTasksSnapshot,
  isHostAgentTaskLimit,
} from "@openbot/contracts/ipc";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { AGENT_TASK_LIMIT_CODECS, AGENT_TASK_LIMIT_ROUTES } from "@openbot/contracts/team-protocol/agent-task-limit-v1";
import { AGENT_TASKS_CAPABILITY, agentTasksEvent } from "@openbot/contracts/team-protocol/agent-tasks-v1";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { agentTasksWireSnapshot } from "../../main/team-api/route-agent-tasks";
import type { ConversationRuntime } from "../agent/conversation-runtime";
import { ThreadModels } from "../agent/thread-models";
import { AgentThreadStore } from "../agent-threads/agent-thread-store";
import { MailboxStore } from "../mailbox-store";
import { OpenBotDatabase } from "../openbot-database";
import { AgentTasks, START_TASK_TOOL } from "./agent-tasks";

const tempDirs: string[] = [];
const openDatabases: OpenBotDatabase[] = [];

afterEach(() => {
  for (const database of openDatabases.splice(0)) database.close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function stubbed<T>(value: unknown): value is T {
  return value !== null;
}

function stub<T>(value: Partial<T>): T {
  if (!stubbed<T>(value)) throw new Error("stub");
  return value;
}

async function createHarness(provider: AgentProviderId, taskLimit?: number) {
  const dir = mkdtempSync(join(tmpdir(), "openbot-agent-tasks-limit-"));
  tempDirs.push(dir);
  const database = new OpenBotDatabase(dir);
  await Effect.runPromise(database.initialize());
  openDatabases.push(database);
  const store = new AgentThreadStore(database);
  const mailbox = new MailboxStore(dir, join(dir, "shared"), database);
  await Effect.runPromise(mailbox.initialize());
  const mainThreadId = "thread-main";
  const agent = stub<AgentSummary>({
    id: "agent-1",
    name: "Worker",
    provider,
    threadId: mainThreadId,
    ...(taskLimit === undefined ? {} : { taskLimit }),
  });

  const conversation = stub<ConversationRuntime>({
    registerTaskThread: () => {},
    loadedExecutionSnapshot: () => undefined,
    ensureSnapshot: () => ({
      agentId: agent.id,
      threadId: mainThreadId,
      messages: [],
      activeTurnId: null,
      revision: 0,
      updatedAt: new Date().toISOString(),
    }),
  });

  const tasks = new AgentTasks({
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
    store,
    mailbox,
    conversation,
    hooks: {
      emit: () => {},
      agent: (id) => (id === agent.id ? agent : undefined),
      defaultTaskLimit: () => AGENT_TASK_LIMIT_DEFAULT,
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

  return { agent, mainThreadId, tasks, store };
}

describe("agent thread limit 20", () => {
  it("validates agent task limits up to 20 across contracts and team admin codec", () => {
    expect(AGENT_TASK_LIMIT_MAX).toBe(20);
    expect(AGENT_TASK_LIMIT_DEFAULT).toBe(4);
    expect(HOST_AGENT_TASK_LIMIT_MAX).toBe(64);
    expect(INPUT_LIMITS.agentTasks).toBeGreaterThanOrEqual(20);

    expect(isAgentTaskLimit(1)).toBe(true);
    expect(isAgentTaskLimit(20)).toBe(true);
    expect(isAgentTaskLimit(0)).toBe(false);
    expect(isAgentTaskLimit(21)).toBe(false);
    expect(isAgentTaskLimit(2.5)).toBe(false);
    expect(isHostAgentTaskLimit(20)).toBe(true);

    const updateCodec = AGENT_TASK_LIMIT_CODECS.get(AGENT_TASK_LIMIT_ROUTES.update);
    expect(updateCodec).toBeDefined();
    expect(updateCodec?.request({ agentId: "agent-1", taskLimit: 20 })).toEqual({
      agentId: "agent-1",
      taskLimit: 20,
    });
    expect(updateCodec?.response(200, { taskLimit: 20 })).toEqual({ taskLimit: 20 });
    expect(() => updateCodec?.request({ agentId: "agent-1", taskLimit: 21 })).toThrow("Invalid agent task limit.");
  });

  it("applies limit 20 for Claude, Antigravity, and Codex while keeping non-concurrent ACP at 1", async () => {
    for (const provider of ["claude", "antigravity", "codex"] as const) {
      expect(agentTaskLimit({ provider, taskLimit: 20 })).toBe(20);
      expect(agentTaskLimit({ provider }, 20)).toBe(20);
      const { tasks, agent } = await createHarness(provider, 20);
      expect(tasks.limit(agent.id)).toBe(20);
    }

    expect(agentTaskLimit({ provider: "acp", taskLimit: 20 })).toBe(1);
    const { tasks: acpTasks, agent: acpAgent } = await createHarness("acp", 20);
    expect(acpTasks.limit(acpAgent.id)).toBe(1);
  });

  it("clamps frozen agent-tasks-v1 wire snapshots to 4 while local IPC accepts 20", () => {
    const localSnapshot: AgentTasksSnapshot = {
      agentId: "agent-1",
      tasks: [],
      limit: 20,
    };
    expect(isAgentTasksSnapshot(localSnapshot)).toBe(true);

    const wireSnapshot = agentTasksWireSnapshot(localSnapshot, new Set([AGENT_TASKS_CAPABILITY]), undefined, "user-1");
    expect(wireSnapshot.limit).toBe(4);
    expect(agentTasksEvent({ type: "agent-tasks-changed", snapshot: wireSnapshot })).toEqual({
      type: "agent-tasks-changed",
      snapshot: wireSnapshot,
    });
  });

  it("allows starting 20 unfinished agent tasks, refuses the 21st, and reports all 19 other running tasks", async () => {
    const { tasks, agent, mainThreadId } = await createHarness("antigravity", 20);
    const createdIds: string[] = [];

    for (let index = 1; index <= 20; index += 1) {
      const result = await Effect.runPromise(
        tasks.handleTool(
          {
            threadId: mainThreadId,
            turnId: "turn-1",
            callId: `call-${index}`,
            namespace: "openbot",
            tool: START_TASK_TOOL,
            arguments: { title: `Task ${index}`, brief: `Do independent work #${index}` },
          },
          {
            agentId: agent.id,
            inExecutionThread: false,
            laneTaskId: null,
            requestedModel: () => null,
            requesterIds: ["user-1"],
          },
        ),
      );
      expect(result).not.toBeNull();
      if (!result) throw new Error("Expected start_task response");
      expect(result.success).toBe(true);
      const parsed = JSON.parse(result.contentItems[0]?.text ?? "{}");
      const taskId = isDynamicRecord(parsed) && typeof parsed.taskId === "string" ? parsed.taskId : null;
      expect(taskId).toBeTruthy();
      if (taskId) createdIds.push(taskId);
    }

    expect(tasks.openTaskIds(agent.id)).toHaveLength(20);
    const listed = tasks.snapshot(agent.id);
    expect(listed.limit).toBe(20);
    expect(listed.tasks).toHaveLength(20);
    expect(isAgentTasksSnapshot(listed)).toBe(true);

    const firstTaskId = createdIds[0];
    expect(firstTaskId).toBeDefined();
    const report = firstTaskId ? tasks.taskReport(firstTaskId, "first-report") : null;
    expect(report?.stillRunning).toHaveLength(19);

    const overflow = await Effect.runPromise(
      tasks.handleTool(
        {
          threadId: mainThreadId,
          turnId: "turn-1",
          callId: "call-21",
          namespace: "openbot",
          tool: START_TASK_TOOL,
          arguments: { title: "Task 21", brief: "Should exceed unfinished limit" },
        },
        {
          agentId: agent.id,
          inExecutionThread: false,
          laneTaskId: null,
          requestedModel: () => null,
          requesterIds: ["user-1"],
        },
      ),
    );
    expect(overflow).not.toBeNull();
    if (!overflow) throw new Error("Expected overflow response");
    expect(overflow.success).toBe(false);
    expect(overflow.contentItems[0]?.text).toContain(sourceText("error.backend.taskUnfinishedLimit", { count: 20 }));
  });
});
