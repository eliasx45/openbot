import type {
  AgentSummary,
  ConversationPage,
  ConversationReadState,
  PinnedMessagesSnapshot,
  ScopedAgentWireEvent,
} from "@openbot/contracts/ipc";
import { LOCAL_SERVER_ID } from "@openbot/contracts/ipc";
import type { AgentProfile } from "@openbot/ui/data";
import { Sidebar } from "@openbot/ui/features/sidebar/Sidebar";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal, createStore, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STORY_AGENTS } from "../../preview/fixtures";

interface TestServer {
  id: string;
  kind: "local" | "remote";
  state: "online" | "offline";
  connectionSequence: number;
}

const mocks = vi.hoisted(() => {
  const defaultServer: TestServer = {
    id: "local",
    kind: "local",
    state: "online",
    connectionSequence: 1,
  };
  const emptyAgents: AgentSummary[] = [];
  const noAgentId: string | null = null;
  const noopSetString = (_value: string): void => undefined;
  const noopSetAgents = (_value: AgentSummary[]): void => undefined;
  const noopSetRevision = (_value: number | ((current: number) => number)): void => undefined;
  return {
    activeAgentId: (): string => "",
    setActiveAgentId: noopSetString,
    agentList: (): AgentSummary[] => emptyAgents,
    setAgentList: noopSetAgents,
    agentChatOpenRevision: (): number => 0,
    setAgentChatOpenRevision: noopSetRevision,
    explicitlyOpenedAgentChatId: (): string | null => noAgentId,
    activeServer: (): TestServer => defaultServer,
    activeServerId: (): string => "local",
    agentChatsToMarkRead: new Set<string>(),
    agentChatsToRetryRead: new Set<string>(),
    autoReadAgentMessages: new Map(),
    readConversationPage: vi.fn(),
    markConversationRead: vi.fn(),
    listPinnedMessages: vi.fn(),
    setMessagePinned: vi.fn(),
    scopedListeners: new Set<(event: ScopedAgentWireEvent) => void>(),
    signedInAccount: () => ({ status: "signed_out" as const }),
  };
});

vi.mock("../window/window-page-context", () => ({
  useWindowPage: () => ({ conversationCovered: () => false }),
}));

vi.mock("../../platform", () => ({
  usePlatform: () => ({ appFocused: () => true, chatWindow: undefined }),
}));

vi.mock("../servers/servers-context", () => ({
  useServers: () => ({
    activeServerId: () => mocks.activeServerId(),
    activeServer: () => mocks.activeServer(),
  }),
}));

vi.mock("../agents/agent-read-tracking", () => ({
  useAgentReadTracking: () => ({
    agentChatsToMarkRead: mocks.agentChatsToMarkRead,
    agentChatsToRetryRead: mocks.agentChatsToRetryRead,
    autoReadAgentMessages: mocks.autoReadAgentMessages,
  }),
}));

vi.mock("../agent-tasks/agent-tasks-context", () => ({
  useAgentTasks: () => ({
    unreadTotals: () => ({}),
    markAllTasksRead: vi.fn().mockResolvedValue(undefined),
  }),
}));

vi.mock("./direct-messages-context", () => ({
  useDirectMessages: () => ({ activeDirectMemberId: () => null }),
}));

vi.mock("../channels/channels-context", () => ({
  useChannels: () => ({ state: { selectedId: null } }),
}));

vi.mock("../agents/agents-context", () => ({
  useAgents: () => ({
    activeAgent: () => mocks.agentList().find((agent) => agent.id === mocks.activeAgentId()),
    activeAgentId: () => mocks.activeAgentId(),
    agentList: () => mocks.agentList(),
    agentStatus: () => ({ phase: "ready" }),
    agentChatOpenRevision: () => mocks.agentChatOpenRevision(),
    setAgentChatOpenRevision: (update: number | ((current: number) => number)) =>
      mocks.setAgentChatOpenRevision(update),
    appendUiError: vi.fn(),
    analyticsAgentProperties: () => ({}),
    agentSetupOpen: () => false,
    explicitlyOpenedAgentChatId: () => mocks.explicitlyOpenedAgentChatId(),
    uiErrors: () => ({}),
    setUiErrors: vi.fn(),
  }),
}));

vi.mock("../../turns", () => ({
  useTurns: () => {
    const [activeTurns, setActiveTurns] = createSignal<Record<string, string | null>>({});
    const [pendingPrompts, setPendingPrompts] = createSignal<Record<string, undefined>>({});
    const [presentedPromptResolutions, setPresentedPromptResolutions] = createSignal<
      Record<string, string | undefined>
    >({});
    const [submittedPromptRequests, setSubmittedPromptRequests] = createSignal<Record<string, string | undefined>>({});
    const [, setTurnProgress] = createStore<Record<string, { turnId: string }>>({});
    return {
      activeTurns,
      completedTurnByAgent: new Map<string, string>(),
      pendingPrompts,
      setPendingPrompts,
      presentedPromptResolutions,
      setPresentedPromptResolutions,
      submittedPromptRequests,
      setSubmittedPromptRequests,
      setActiveTurns,
      setTurnProgress,
    };
  },
}));

vi.mock("../../ui-errors", () => ({
  isConnectionDrop: () => false,
  useUiErrors: () => ({ clearUiErrors: vi.fn() }),
}));

vi.mock("../account/account-context", () => ({
  useAuth: () => ({ centralAuth: () => mocks.signedInAccount() }),
}));

vi.mock("./conversation-port", () => {
  const port = {
    agent: {
      readConversationPage: (...args: unknown[]) => mocks.readConversationPage(...args),
      markConversationRead: (...args: unknown[]) => mocks.markConversationRead(...args),
      listPinnedMessages: (...args: unknown[]) => mocks.listPinnedMessages(...args),
      setMessagePinned: (...args: unknown[]) => mocks.setMessagePinned(...args),
      onScopedEvent: (listener: (event: ScopedAgentWireEvent) => void) => {
        mocks.scopedListeners.add(listener);
        return () => {
          mocks.scopedListeners.delete(listener);
        };
      },
    },
  };
  return { conversationPort: () => port };
});

import { ConversationProvider, useConversation } from "./conversation-context";

function makeAgent(id: string, updatedAt: string): AgentSummary {
  return {
    id,
    provider: "codex",
    name: `Agent ${id}`,
    title: "",
    description: "",
    notifications: true,
    model: "gpt-5.6-luna",
    reasoningEffort: "medium",
    threadId: `thread-${id}`,
    workspacePath: `/tmp/${id}`,
    preview: `Preview ${id}`,
    updatedAt,
    avatarSeed: id,
    avatarHue: null,
    avatarUrl: null,
  };
}

function makePage(
  agentId: string,
  options: { revision?: number; unreadCount?: number; messageText?: string } = {},
): ConversationPage {
  const unreadCount = options.unreadCount ?? 0;
  const messageId = `${agentId}-msg-1`;
  return {
    agentId,
    threadId: `thread-${agentId}`,
    activeTurnId: null,
    revision: options.revision ?? 5,
    messages: [
      {
        id: messageId,
        author: "assistant",
        text: options.messageText ?? `Hello from ${agentId}`,
        createdAt: "2026-11-30T09:00:00.000Z",
        status: "completed",
      },
    ],
    references: {},
    pageInfo: { hasOlder: true, olderCursor: `cursor-${agentId}`, olderCount: 10 },
    readState: {
      unreadCount,
      firstUnreadMessageId: unreadCount > 0 ? messageId : null,
      throughMessageId: unreadCount > 0 ? null : messageId,
    },
  };
}

describe("local conversation prefetch and revisit caching", () => {
  let idleCallbacks: Array<() => void> = [];
  const originalRequestIdleCallback = window.requestIdleCallback;
  const originalCancelIdleCallback = window.cancelIdleCallback;

  beforeEach(() => {
    idleCallbacks = [];
    mocks.agentChatsToMarkRead.clear();
    mocks.agentChatsToRetryRead.clear();
    mocks.autoReadAgentMessages.clear();
    mocks.scopedListeners.clear();
    mocks.readConversationPage.mockReset();
    mocks.markConversationRead.mockReset();
    mocks.listPinnedMessages.mockReset();
    mocks.setMessagePinned.mockReset();
    mocks.activeServerId = () => LOCAL_SERVER_ID;
    mocks.activeServer = () => ({
      id: LOCAL_SERVER_ID,
      kind: "local",
      state: "online",
      connectionSequence: 1,
    });
    window.requestIdleCallback = (callback: IdleRequestCallback) => {
      idleCallbacks.push(() => callback({ didTimeout: false, timeRemaining: () => 50 }));
      return idleCallbacks.length;
    };
    window.cancelIdleCallback = vi.fn();
  });

  afterEach(() => {
    window.requestIdleCallback = originalRequestIdleCallback;
    window.cancelIdleCallback = originalCancelIdleCallback;
    vi.useRealTimers();
  });

  function mountConversation(agents: AgentSummary[], initialAgentId: string) {
    const [activeId, setActiveId] = createSignal(initialAgentId);
    const [list, setList] = createSignal(agents);
    const [openRevision, setOpenRevision] = createSignal(0);
    mocks.activeAgentId = activeId;
    mocks.setActiveAgentId = (value: string) => {
      setActiveId(value);
    };
    mocks.agentList = list;
    mocks.setAgentList = (value: AgentSummary[]) => {
      setList(value);
    };
    mocks.agentChatOpenRevision = openRevision;
    mocks.setAgentChatOpenRevision = (value: number | ((current: number) => number)) => {
      setOpenRevision(value);
    };

    let capturedApi: ReturnType<typeof useConversation> | undefined;
    function Harness() {
      capturedApi = useConversation();
      return null;
    }
    render(() => (
      <ConversationProvider>
        <Harness />
      </ConversationProvider>
    ));
    if (!capturedApi) throw new Error("ConversationProvider did not render");
    const api = capturedApi;
    return {
      api,
      switchTo: (agentId: string) => {
        setActiveId(agentId);
        api.requestConversationRead(agentId, true);
        flush();
      },
      setAgents: setList,
    };
  }

  it("prefetches unvisited local agents at idle, applies them instantly on switch, and marks unread read", async () => {
    const pages: Record<string, ConversationPage> = {
      a: makePage("a"),
      b: makePage("b", { unreadCount: 1 }),
    };
    mocks.readConversationPage.mockImplementation(async (input: { agentId: string }) => {
      const page = pages[input.agentId];
      if (!page) throw new Error(`unexpected agent ${input.agentId}`);
      return page;
    });
    mocks.markConversationRead.mockImplementation(
      async (input: { throughMessageId: string | null }): Promise<ConversationReadState> => ({
        unreadCount: 0,
        firstUnreadMessageId: null,
        throughMessageId: input.throughMessageId,
      }),
    );

    const { api, switchTo } = mountConversation(
      [makeAgent("a", "2026-11-30T09:00:00.000Z"), makeAgent("b", "2026-11-30T09:05:00.000Z")],
      "a",
    );

    await waitFor(() => expect(api.conversations.a?.loaded).toBe(true));
    expect(mocks.readConversationPage).toHaveBeenCalledTimes(1);
    expect(idleCallbacks.length).toBeGreaterThan(0);

    // Run idle prefetch for agent B
    idleCallbacks.shift()?.();
    await waitFor(() => expect(mocks.readConversationPage).toHaveBeenCalledTimes(2));
    expect(mocks.readConversationPage).toHaveBeenLastCalledWith(
      { agentId: "b", anchor: { type: "latest" }, limit: 50 },
      LOCAL_SERVER_ID,
    );

    // Switching to prefetched local agent B marks it loaded synchronously with ZERO extra readConversationPage IPC
    switchTo("b");
    expect(api.conversations.b?.loaded).toBe(true);
    expect(api.conversations.b?.loading).not.toBe(true);
    expect(api.conversations.b?.messages.map((m) => m.body)).toEqual(["Hello from b"]);
    expect(mocks.readConversationPage).toHaveBeenCalledTimes(2);
    await waitFor(() =>
      expect(mocks.markConversationRead).toHaveBeenCalledWith(
        { agentId: "b", throughMessageId: "b-msg-1" },
        LOCAL_SERVER_ID,
      ),
    );
  });

  it("skips redundant IPC when revisiting a loaded local chat while preserving live updates and invalidation", async () => {
    mocks.readConversationPage.mockImplementation(async (input: { agentId: string }) =>
      makePage(input.agentId, { revision: 10 }),
    );
    mocks.markConversationRead.mockResolvedValue({
      unreadCount: 0,
      firstUnreadMessageId: null,
      throughMessageId: "a-msg-1",
    });

    const { api, switchTo } = mountConversation(
      [makeAgent("a", "2026-11-30T09:00:00.000Z"), makeAgent("b", "2026-11-30T08:00:00.000Z")],
      "a",
    );

    await waitFor(() => expect(api.conversations.a?.loaded).toBe(true));
    switchTo("b");
    await waitFor(() => expect(api.conversations.b?.loaded).toBe(true));
    expect(mocks.readConversationPage).toHaveBeenCalledTimes(2);

    // Live delta arrives for A while viewing B
    api.applyConversationDelta({
      type: "conversation-delta",
      agentId: "a",
      threadId: "thread-a",
      turnId: "turn-2",
      messageId: "a-msg-stream",
      delta: "Live chunk",
      createdAt: "2026-11-30T09:10:00.000Z",
      revision: 11,
    });
    api.flushConversationDeltas();

    // Switching back to A reuses loaded local state (0 extra readConversationPage IPC) and keeps live delta
    switchTo("a");
    expect(mocks.readConversationPage).toHaveBeenCalledTimes(2);
    expect(api.conversations.a?.loaded).toBe(true);
    expect(api.conversations.a?.messages.some((m) => m.id === "a-msg-stream" && m.body === "Live chunk")).toBe(true);

    // Same-revision conversation-invalidated (read-state sync) does NOT invalidate cached chat B
    api.invalidateConversation("b", 10);
    switchTo("b");
    expect(mocks.readConversationPage).toHaveBeenCalledTimes(2);

    // Newer-revision conversation-invalidated DOES force a fresh fetch on revisit
    api.invalidateConversation("a", 15);
    switchTo("a");
    await waitFor(() => expect(mocks.readConversationPage).toHaveBeenCalledTimes(3));

    // noteQueueChanged also invalidates cached chat B
    api.noteQueueChanged("b");
    switchTo("b");
    await waitFor(() => expect(mocks.readConversationPage).toHaveBeenCalledTimes(4));

    // Explicit retryConversation forces a fresh fetch even while active
    api.retryConversation();
    flush();
    await waitFor(() => expect(mocks.readConversationPage).toHaveBeenCalledTimes(5));
  });

  it("reuses an in-flight prefetch promise when the user clicks before prefetch resolves", async () => {
    let resolveB: ((page: ConversationPage) => void) | undefined;
    const pendingB = new Promise<ConversationPage>((resolve) => {
      resolveB = resolve;
    });
    mocks.readConversationPage.mockImplementation((input: { agentId: string }) => {
      if (input.agentId === "b") return pendingB;
      return Promise.resolve(makePage(input.agentId));
    });

    const { api, switchTo } = mountConversation(
      [makeAgent("a", "2026-11-30T09:00:00.000Z"), makeAgent("b", "2026-11-30T08:00:00.000Z")],
      "a",
    );
    await waitFor(() => expect(api.conversations.a?.loaded).toBe(true));

    // Pointer-down starts prefetch for B
    api.prefetchAgentConversation("b");
    expect(mocks.readConversationPage).toHaveBeenCalledTimes(2);

    // Click happens while B's prefetch is still in flight -> reuses the same promise, NO 3rd IPC!
    switchTo("b");
    expect(mocks.readConversationPage).toHaveBeenCalledTimes(2);

    resolveB?.(makePage("b"));
    await waitFor(() => expect(api.conversations.b?.loaded).toBe(true));
    expect(mocks.readConversationPage).toHaveBeenCalledTimes(2);
  });

  it("caches local message pins per agent and invalidates on message-pins-changed", async () => {
    mocks.readConversationPage.mockImplementation(async (input: { agentId: string }) => makePage(input.agentId));
    const snapshot: PinnedMessagesSnapshot = { agentId: "a", pins: [] };
    mocks.listPinnedMessages.mockResolvedValue(snapshot);

    const { api } = mountConversation([makeAgent("a", "2026-11-30T09:00:00.000Z")], "a");
    await waitFor(() => expect(api.conversations.a?.loaded).toBe(true));

    await api.messagePins().list("a");
    await api.messagePins().list("a");
    expect(mocks.listPinnedMessages).toHaveBeenCalledTimes(1);

    for (const listener of mocks.scopedListeners) {
      listener({ serverId: LOCAL_SERVER_ID, event: { type: "message-pins-changed", agentId: "a" } });
    }
    await api.messagePins().list("a");
    expect(mocks.listPinnedMessages).toHaveBeenCalledTimes(2);
  });

  it("prefetches sidebar agent rows on primary pointerDown and debounced hover", () => {
    vi.useFakeTimers();
    const template = STORY_AGENTS[0];
    if (!template) throw new Error("no story agent");
    const makeProfile = (id: string): AgentProfile => ({
      ...template,
      id,
      name: `Agent ${id}`,
      threadId: `thread-${id}`,
    });
    const onPrefetchAgent = vi.fn();
    render(() => (
      <Sidebar
        serverName="Local"
        agents={[makeProfile("active"), makeProfile("hoverable"), makeProfile("pinned")]}
        activeAgentId="active"
        people={[]}
        directThreads={[]}
        activeDirectMemberId={null}
        agentStates={{}}
        agentMoods={{}}
        layout={{
          revision: 1,
          sections: [],
          order: ["people", "unassigned"],
          agentAssignments: {},
          agentOrder: ["active", "hoverable", "pinned"],
        }}
        collapsedSectionIds={[]}
        onMutateLayout={async () => undefined}
        onToggleSection={() => undefined}
        pinnedItems={[{ kind: "agent", id: "pinned" }]}
        peopleOrder={[]}
        onPin={() => undefined}
        onUnpin={() => undefined}
        onReorderPinned={() => undefined}
        onReorderPeople={() => undefined}
        onSelectAgent={() => undefined}
        onPrefetchAgent={onPrefetchAgent}
        onSelectPerson={() => undefined}
        onCreateAgent={() => undefined}
        onEditAgent={() => undefined}
        onDeleteAgent={async () => undefined}
        compact={false}
        onExpand={() => undefined}
        onOpenSearch={() => undefined}
        onOpenMarketplace={() => undefined}
      />
    ));

    const activeRow = screen.getByRole("button", { name: /Agent active/ });
    const hoverableRow = screen.getByRole("button", { name: /Agent hoverable/ });
    const pinnedRow = screen.getByRole("button", { name: /Agent pinned/ });

    // Active row never prefetches
    fireEvent.pointerDown(activeRow, { button: 0 });
    expect(onPrefetchAgent).not.toHaveBeenCalled();

    // Hover cancelled before debounce does not prefetch
    fireEvent.pointerEnter(hoverableRow);
    vi.advanceTimersByTime(30);
    fireEvent.pointerLeave(hoverableRow);
    vi.advanceTimersByTime(100);
    expect(onPrefetchAgent).not.toHaveBeenCalled();

    // Sustained hover triggers prefetch after 60ms debounce
    fireEvent.pointerEnter(hoverableRow);
    vi.advanceTimersByTime(60);
    expect(onPrefetchAgent).toHaveBeenCalledTimes(1);
    expect(onPrefetchAgent).toHaveBeenLastCalledWith("hoverable");

    // Primary pointerDown on pinned agent triggers immediate prefetch
    fireEvent.pointerDown(pinnedRow, { button: 0 });
    expect(onPrefetchAgent).toHaveBeenCalledTimes(2);
    expect(onPrefetchAgent).toHaveBeenLastCalledWith("pinned");
  });
});
