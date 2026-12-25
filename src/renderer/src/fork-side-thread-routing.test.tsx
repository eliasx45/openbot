import type { AgentTask, AgentTasksSnapshot, ConversationSnapshot } from "@openbot/contracts/ipc";
import type { AgentProfile } from "@openbot/ui/data";
import { AgentThreadView } from "@openbot/ui/features/conversation/threads/AgentThreadView";
import { DRAFT_THREAD_ID, MAIN_THREAD_ID } from "@openbot/ui/features/conversation/threads/thread-types";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { createRoot, createSignal, flush } from "solid-js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentTasksPort } from "./features/agent-tasks/agent-tasks-port";
import { createAgentTasks } from "./features/agent-tasks/agent-tasks-state";
import { createAgentThreadTabs } from "./features/agent-threads/agent-thread-tabs";
import { conversationThreads } from "./features/agent-threads/conversation-threads";
import type { ComposerDraft, ConversationProps } from "./features/conversation/conversation-types";
import { createComposerActions } from "./features/conversation/stores/composer-actions";
import { createThreadComposerActions } from "./features/conversation/stores/thread-composer-actions";

function stubbed<T>(value: unknown): value is T {
  return value !== null;
}

function stub<T>(value: unknown): T {
  if (!stubbed<T>(value)) throw new Error("stub");
  return value;
}

const AGENT_ID = "agent-routing";
const SERVER_ID = "local";

function makeTask(id: string, overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id,
    agentId: AGENT_ID,
    threadId: `thread-${id}`,
    title: `Thread ${id}`,
    origin: "user",
    state: "idle",
    outcome: "completed",
    error: null,
    progress: null,
    activeTurnId: null,
    queuedMessages: [],
    createdAt: "2026-11-30T10:00:00.000Z",
    updatedAt: "2026-11-30T10:00:00.000Z",
    closedAt: null,
    hold: null,
    ...overrides,
  };
}

function makePort(overrides: Partial<AgentTasksPort> = {}): AgentTasksPort {
  const emptySnapshot: AgentTasksSnapshot = { agentId: AGENT_ID, tasks: [], limit: 2 };
  const emptyConversation: ConversationSnapshot = {
    agentId: AGENT_ID,
    threadId: "thread-x",
    activeTurnId: null,
    revision: 0,
    messages: [],
  };
  return {
    listTasks: vi.fn(async () => emptySnapshot),
    readTask: vi.fn(async () => emptyConversation),
    startTask: vi.fn(async ({ text }) => makeTask("started-1", { title: text })),
    sendToTask: vi.fn(async () => ({ messageId: "msg-1", deliveries: [] })),
    stopRoutineRun: vi.fn(async () => undefined),
    stopTask: vi.fn(async () => undefined),
    closeTask: vi.fn(async () => undefined),
    reopenTask: vi.fn(async () => undefined),
    renameTask: vi.fn(async () => undefined),
    deleteTask: vi.fn(async () => undefined),
    markTaskRead: vi.fn(async () => ({
      agentId: AGENT_ID,
      taskId: "t1",
      throughMessageId: null,
      firstUnreadMessageId: null,
      unreadCount: 0,
    })),
    ...overrides,
  };
}

function makeAgentTasks(port: AgentTasksPort) {
  return createAgentTasks({
    port: () => port,
    activeAgentId: () => undefined,
    queuedMessageMovable: () => false,
    available: () => true,
    editable: () => true,
    routineCards: () => false,
    archivable: () => true,
    modelsChoosable: () => false,
    readable: () => false,
    branchable: () => false,
    filesAccepted: () => true,
    repliable: () => true,
    messageDeletable: () => false,
    pageable: () => false,
    aroundReadable: () => false,
    archivedPageable: () => true,
    queuesListed: () => false,
    reloadKey: () => 0,
  });
}

describe("side-thread composer routing", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("keeps a reopened archived thread active immediately before agent-tasks-changed arrives", async () => {
    const archivedTask = makeTask("archived-1", { state: "closed" });
    const port = makePort({
      listTasks: vi.fn(async () => ({ agentId: AGENT_ID, tasks: [archivedTask], limit: 2 })),
      reopenTask: vi.fn(async () => undefined),
    });

    const { tasks, tabs, dispose } = createRoot((dispose) => {
      const tasks = makeAgentTasks(port);
      const tabs = createAgentThreadTabs({
        serverId: () => SERVER_ID,
        activeAgentId: () => AGENT_ID,
        tasks,
      });
      return { tasks, tabs, dispose };
    });
    try {
      await tasks.loadTasks(AGENT_ID);
      flush();
      expect(tabs.activeId(AGENT_ID)).toBe(MAIN_THREAD_ID);

      await tabs.restore(AGENT_ID, archivedTask.id);
      flush();
      expect(tabs.activeId(AGENT_ID)).toBe(archivedTask.id);
      expect(tasks.snapshot(AGENT_ID)?.tasks.find((t) => t.id === archivedTask.id)?.state).toBe("idle");

      const sent = await tabs.send(AGENT_ID, archivedTask.id, "hello reopened thread", []);
      expect(sent).toBe(true);
      expect(port.sendToTask).toHaveBeenCalledWith(
        expect.objectContaining({ agentId: AGENT_ID, taskId: archivedTask.id, text: "hello reopened thread" }),
      );
    } finally {
      dispose();
    }
  });

  it("keeps a newly created side thread active even when the agent task snapshot has not loaded yet", async () => {
    const started = makeTask("new-1", { title: "First prompt", state: "running" });
    const port = makePort({
      startTask: vi.fn(async () => started),
    });

    const { tasks, tabs, dispose } = createRoot((dispose) => {
      const tasks = makeAgentTasks(port);
      const tabs = createAgentThreadTabs({
        serverId: () => SERVER_ID,
        activeAgentId: () => AGENT_ID,
        tasks,
      });
      return { tasks, tabs, dispose };
    });
    try {
      tabs.startNew(AGENT_ID);
      flush();
      expect(tabs.activeId(AGENT_ID)).toBe(DRAFT_THREAD_ID);

      const ok = await tabs.sendDraft(AGENT_ID, "First prompt", []);
      flush();
      expect(ok).toBe(true);
      expect(tabs.activeId(AGENT_ID)).toBe(started.id);
      expect(tasks.snapshot(AGENT_ID)?.tasks.some((t) => t.id === started.id)).toBe(true);
    } finally {
      dispose();
    }
  });

  it("refuses to send from conversationThreads.onSend when main thread is active (no silent draft/main fallback)", async () => {
    const port = makePort();
    const { tasks, tabs, dispose } = createRoot((dispose) => {
      const tasks = makeAgentTasks(port);
      const tabs = createAgentThreadTabs({
        serverId: () => SERVER_ID,
        activeAgentId: () => AGENT_ID,
        tasks,
      });
      return { tasks, tabs, dispose };
    });
    try {
      const threads = conversationThreads({
        canChat: true,
        canManage: true,
        agent: { id: AGENT_ID, updatedAt: "2026-11-30T10:00:00.000Z" },
        tasks,
        tabs,
        approvals: [],
        prompts: [],
        takeovers: [],
        newThreadTitle: "New thread",
        onRespondApproval: async () => false,
      });
      expect(threads.open).toBeUndefined();
      const sent = await threads.onSend("should not send", [], null);
      expect(sent).toBe(false);
      expect(port.startTask).not.toHaveBeenCalled();
      expect(port.sendToTask).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it("blocks main composer submit/steer/queue when sideThreadOpen is true", async () => {
    const onSendMessage = vi.fn(async () => ({ messageId: "main-1" }));
    const addPending = vi.fn();

    const { actions, setSideOpen, dispose } = createRoot((dispose) => {
      const [sideOpen, setSideOpen] = createSignal(true);
      const [drafts, setDrafts] = createSignal<Record<string, ComposerDraft>>({
        [`${SERVER_ID}:${AGENT_ID}`]: { text: "stuck in main draft", attachments: [], replyToMessageId: null },
      });
      const props = stub<ConversationProps>({
        agent: stub({ id: AGENT_ID, name: "Bot", provider: "codex", model: "gpt-5" }),
        agents: [],
        server: stub({ id: SERVER_ID, kind: "local" }),
        agentStatus: stub({ phase: "ready", providers: [] }),
        onSendMessage,
        onSetTeamTyping: vi.fn(),
      });
      const actions = createComposerActions({
        props,
        refuseUpload: vi.fn(),
        voiceDownloading: () => false,
        dropVoiceStart: vi.fn(),
        leaveOldMessages: async () => undefined,
        agentReady: () => true,
        sideThreadOpen: sideOpen,
        attachmentBusy: () => false,
        uploadFailed: () => false,
        syncAttachmentImports: () => undefined,
        setPastePreviews: () => undefined,
        attachmentImports: new Map(),
        drafts,
        setDrafts,
        editingAgentId: () => null,
        setEditingAgentId: () => undefined,
        editingServerId: () => null,
        setEditingServerId: () => undefined,
        editingEditId: () => null,
        setEditingEditId: () => undefined,
        editingDeliveryId: () => null,
        setEditingDeliveryId: () => undefined,
        editingDraftBackup: () => null,
        setEditingDraftBackup: () => undefined,
        editingOriginalAttachmentIds: () => [],
        setEditingOriginalAttachmentIds: () => undefined,
        editingPendingSave: () => null,
        setEditingPendingSave: () => undefined,
        submitting: () => false,
        setSubmitting: () => undefined,
        voicePhase: () => "idle",
        voiceThreadKey: () => undefined,
        setComposerError: () => undefined,
        setComposerFocusRequest: () => undefined,
        setShowComposerActions: () => undefined,
        orderedQueuedDeliveries: () => [],
        presentedQueueDeliveries: () => [],
        typing: {
          idleTimer: undefined,
          agentId: null,
        },
        voice: {
          agentId: undefined,
          serverId: undefined,
          submitRequest: undefined,
        },
        stopComposerTyping: () => undefined,
        currentTarget: () => ({ agentId: AGENT_ID, serverId: SERVER_ID }),
        currentDraft: () =>
          drafts()[`${SERVER_ID}:${AGENT_ID}`] ?? { text: "", attachments: [], replyToMessageId: null },
        currentEditingDeliveryId: () => null,
        clearSubmittedDraft: () => undefined,
        clearConversationError: () => undefined,
        setConversationError: () => undefined,
        pendingSends: stub({ add: addPending, list: () => [] }),
        attachmentPicker: () => undefined,
        promptComposerAnswer: () => undefined,
        followSentMessage: () => undefined,
        stopVoiceRecording: () => undefined,
        persistQueueEdit: false,
        holdForUnsavedKey: () => false,
      });
      return { actions, setSideOpen, dispose };
    });

    try {
      actions.submitComposer();
      actions.steerComposer();
      actions.queueComposer();
      expect(await actions.submitMessage()).toBe(false);
      expect(addPending).not.toHaveBeenCalled();
      expect(onSendMessage).not.toHaveBeenCalled();

      setSideOpen(false);
      flush();
      expect(await actions.submitMessage()).toBe(true);
      expect(addPending).toHaveBeenCalledTimes(1);
    } finally {
      dispose();
    }
  });

  it("captures thread draft key and acceptsReplies before awaiting pending attachment imports", async () => {
    const keyA = `${SERVER_ID}:${AGENT_ID}:thread:task-a`;
    const onSendA = vi.fn(async () => true);

    const { threadComposer, setAcceptsReplies, dispose } = createRoot((dispose) => {
      const [threadDrafts, setThreadDrafts] = createSignal<Record<string, ComposerDraft>>({
        [keyA]: { text: "message for A", attachments: [], replyToMessageId: "msg-reply-a" },
      });
      const [acceptsReplies, setAcceptsReplies] = createSignal(true);
      const props = stub<ConversationProps>({
        agent: stub({ id: AGENT_ID, name: "Bot" }),
        server: stub({ id: SERVER_ID, kind: "local" }),
        get threads() {
          return stub({
            open: makeTask("task-a"),
            acceptsFiles: true,
            acceptsReplies: acceptsReplies(),
          });
        },
      });
      const threadComposer = createThreadComposerActions({
        props,
        draftThreads: (key) => (key === keyA ? props.threads : undefined),
        imports: new Map(),
        sendingDrafts: new Set(),
        refuseUpload: vi.fn(),
        threadDrafts,
        setThreadDrafts,
        pastePreviews: () => [],
        setPastePreviews: () => undefined,
      });
      return { threadComposer, setAcceptsReplies, dispose };
    });

    try {
      expect(threadComposer.claimImport("req-1", SERVER_ID, keyA)).toBe(keyA);
      const sendPromise = threadComposer.send({ onSend: onSendA }, "message for A", keyA);

      // User switches away while import is still pending
      setAcceptsReplies(false);
      flush();
      threadComposer.releaseImport("req-1");

      expect(await sendPromise).toBe(true);
      expect(onSendA).toHaveBeenCalledWith("message for A", [], "msg-reply-a");
    } finally {
      dispose();
    }
  });

  it("keeps side thread B composer unlocked while side thread A send is still in flight", async () => {
    const agent = stub<AgentProfile>({
      id: AGENT_ID,
      name: "Bot",
      title: "",
      description: "",
      provider: "codex",
      model: "gpt-5",
    });
    const taskA = makeTask("task-a", { title: "Thread A" });
    const taskB = makeTask("task-b", { title: "Thread B" });
    const [activeTask, setActiveTask] = createSignal<AgentTask>(taskA);
    const [drafts, setDrafts] = createSignal<Record<string, string>>({
      "task-a": "hello A",
      "task-b": "hello B",
    });
    let resolveA!: (value: boolean) => void;
    const sentCalls: Array<{ taskId: string; text: string }> = [];
    const onSend = vi.fn((text: string) => {
      const targetId = activeTask().id;
      sentCalls.push({ taskId: targetId, text });
      if (targetId === "task-a") {
        return new Promise<boolean>((resolve) => {
          resolveA = resolve;
        });
      }
      return Promise.resolve(true);
    });

    const { container } = render(() => (
      <AgentThreadView
        task={activeTask()}
        limit={2}
        agent={agent}
        agents={[agent]}
        messages={[]}
        draft={drafts()[activeTask().id] ?? ""}
        onDraftChange={(value) => setDrafts((current) => ({ ...current, [activeTask().id]: value }))}
        onSend={onSend}
        onStop={() => undefined}
        onOpenLink={() => undefined}
        onPreview={() => undefined}
        onAttachmentAction={() => undefined}
        onRespondApproval={async () => true}
      />
    ));

    const form = container.querySelector("form.agent-thread-composer");
    if (!form) throw new Error("Expected agent-thread-composer form");
    fireEvent.submit(form);
    flush();
    expect(sentCalls).toEqual([{ taskId: "task-a", text: "hello A" }]);

    // Rapidly switch to thread B while thread A's send is still in flight
    setActiveTask(taskB);
    flush();
    const submitButton = screen.getByRole("button", { name: /send/i });
    expect(submitButton.hasAttribute("disabled")).toBe(false);

    fireEvent.submit(form);
    flush();
    expect(sentCalls).toEqual([
      { taskId: "task-a", text: "hello A" },
      { taskId: "task-b", text: "hello B" },
    ]);

    resolveA(true);
  });
});
