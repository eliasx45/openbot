// Fork (docs/fork/FEATURES.md #195 "Dismiss stale side-thread chips"): stopped and failed chips leave the strip after
// a day without activity, carry a × that archives the thread (with Undo), and a right-click gives Archive / Delete.
import type { AgentTask, AgentTasksSnapshot, ConversationSnapshot } from "@openbot/contracts/ipc";
import { Toaster } from "@openbot/ui";
import { SideThreadsStrip, visibleSideThreads } from "@openbot/ui/features/conversation/threads/SideThreadsStrip";
import { ThreadHeader } from "@openbot/ui/features/conversation/threads/ThreadHeader";
import { sideThreadItem } from "@openbot/ui/features/conversation/threads/thread-items";
import type { ThreadHeaderProps, ThreadItem } from "@openbot/ui/features/conversation/threads/thread-types";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { createRoot, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentTasksPort } from "./features/agent-tasks/agent-tasks-port";
import { createAgentTasks } from "./features/agent-tasks/agent-tasks-state";
import { createAgentThreadTabs } from "./features/agent-threads/agent-thread-tabs";
import { conversationThreads } from "./features/agent-threads/conversation-threads";

const AGENT_ID = "agent-dismiss";
const NOW = Date.parse("2026-12-04T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;
const ago = (ms: number) => new Date(NOW - ms).toISOString();

function makeTask(id: string, overrides: Partial<AgentTask> = {}): AgentTask {
  return {
    id,
    agentId: AGENT_ID,
    threadId: `thread-${id}`,
    origin: "user",
    title: `Thread ${id}`,
    state: "idle",
    outcome: "completed",
    hold: null,
    activeTurnId: null,
    progress: null,
    error: null,
    queuedMessages: [],
    createdAt: ago(100 * HOUR),
    updatedAt: ago(HOUR),
    closedAt: null,
    ...overrides,
  };
}

const item = (task: AgentTask, waits?: "approval") => sideThreadItem(task, waits, 0);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("visibleSideThreads aging", () => {
  it("drops stopped and failed threads after 24 h without activity, never live ones", () => {
    const threads: ThreadItem[] = [
      item(makeTask("stopped-3d", { outcome: "interrupted", updatedAt: ago(72 * HOUR) })),
      item(makeTask("stopped-1h", { outcome: "interrupted", updatedAt: ago(HOUR) })),
      item(makeTask("stopped-23h59", { outcome: "interrupted", updatedAt: ago(24 * HOUR - 60_000) })),
      item(makeTask("stopped-24h", { outcome: "interrupted", updatedAt: ago(24 * HOUR) })),
      item(makeTask("failed-25h", { outcome: "failed", updatedAt: ago(25 * HOUR) })),
      item(makeTask("failed-2h", { outcome: "failed", updatedAt: ago(2 * HOUR) })),
      item(makeTask("working-10d", { state: "running", outcome: null, updatedAt: ago(240 * HOUR) })),
      item(makeTask("waiting-10d", { state: "running", outcome: null, updatedAt: ago(240 * HOUR) }), "approval"),
      item(makeTask("queued-10d", { state: "queued", outcome: null, updatedAt: ago(240 * HOUR) })),
      item(makeTask("idle-1h", { outcome: "completed", updatedAt: ago(HOUR) })),
      item(makeTask("stopped-bad-date", { outcome: "interrupted", updatedAt: "not a date" })),
    ];
    expect(visibleSideThreads(threads, NOW).map((thread) => thread.id)).toEqual([
      "waiting-10d",
      "failed-2h",
      "working-10d",
      "queued-10d",
      "stopped-bad-date",
      "stopped-1h",
      "stopped-23h59",
    ]);
  });

  it("lets a chip go while the chat stays open, once it turns 24 h old", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.setSystemTime(NOW);
    const threads = [
      item(makeTask("stopped", { title: "Almost stale", outcome: "interrupted", updatedAt: ago(24 * HOUR - 30_000) })),
      item(makeTask("working", { title: "Still working", state: "running", outcome: null, updatedAt: ago(48 * HOUR) })),
    ];
    render(() => <SideThreadsStrip threads={threads} onOpen={() => {}} />);
    flush();
    expect(screen.queryByText("Almost stale")).not.toBeNull();
    vi.advanceTimersByTime(32_000);
    flush();
    expect(screen.queryByText("Almost stale")).toBeNull();
    expect(screen.queryByText("Still working")).not.toBeNull();
  });
});

describe("SideThreadsStrip dismiss", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });

  const threads = () => [
    item(makeTask("t-stop", { title: "Draft the launch post", outcome: "interrupted", updatedAt: ago(HOUR) })),
    item(makeTask("t-fail", { title: "Check broken links", outcome: "failed", error: "Auth expired" })),
    item(makeTask("t-work", { title: "Index the media", state: "running", outcome: null })),
    item(makeTask("t-queue", { title: "Next up", state: "queued", outcome: null })),
  ];

  it("puts a × on stopped and failed chips only; the × archives without opening", () => {
    const onOpen = vi.fn();
    const onArchive = vi.fn();
    render(() => <SideThreadsStrip threads={threads()} onOpen={onOpen} onArchive={onArchive} />);
    flush();
    const dismiss = screen.getAllByRole("button", { name: /^Archive / });
    expect(dismiss.map((button) => button.getAttribute("aria-label"))).toEqual([
      "Archive Check broken links",
      "Archive Draft the launch post",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Archive Draft the launch post" }));
    expect(onArchive).toHaveBeenCalledWith("t-stop");
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Index the media"));
    expect(onOpen).toHaveBeenCalledWith("t-work");
  });

  it("has no × without an archive action", () => {
    render(() => <SideThreadsStrip threads={threads()} onOpen={() => {}} />);
    flush();
    expect(screen.queryAllByRole("button", { name: /^Archive / })).toHaveLength(0);
  });

  it("right-click on a chip gives the tab's Archive and Delete", () => {
    const onArchive = vi.fn();
    const onDelete = vi.fn();
    render(() => <SideThreadsStrip threads={threads()} onOpen={() => {}} onArchive={onArchive} onDelete={onDelete} />);
    flush();
    fireEvent.contextMenu(screen.getByText("Check broken links"));
    flush();
    const remove = screen.getByRole("menuitem", { name: "Delete" });
    expect(screen.getByRole("menuitem", { name: "Archive" })).toBeTruthy();
    fireEvent.keyDown(remove, { key: "Enter" });
    flush();
    expect(onDelete).toHaveBeenCalledWith("t-fail");
    expect(onArchive).not.toHaveBeenCalled();
  });

  it("keeps Archive and Delete off for a working chip", () => {
    render(() => <SideThreadsStrip threads={threads()} onOpen={() => {}} onArchive={vi.fn()} onDelete={vi.fn()} />);
    flush();
    fireEvent.contextMenu(screen.getByText("Index the media"));
    flush();
    for (const name of ["Archive", "Delete"])
      expect(screen.getByRole("menuitem", { name }).hasAttribute("data-disabled")).toBe(true);
  });
});

describe("thread list rows", () => {
  function openRows() {
    const onArchive = vi.fn();
    const onDelete = vi.fn();
    const rows = [
      item(makeTask("row-done", { title: "Weekly summary" })),
      item(makeTask("row-queued", { title: "Next task", state: "queued", outcome: null })),
      { ...item(makeTask("row-meet", { title: "Live meeting" })), liveMeeting: true },
      item(makeTask("row-work", { title: "Index the media", state: "running", outcome: null })),
    ];
    const props: ThreadHeaderProps = {
      threads: rows,
      tabs: [],
      archived: [],
      activeId: "main",
      canStartNew: true,
      onOpen: vi.fn(),
      onNew: vi.fn(),
      onClose: vi.fn(),
      onCloseOthers: vi.fn(),
      onCloseToTheLeft: vi.fn(),
      onCloseToTheRight: vi.fn(),
      onMove: vi.fn(),
      onArchive,
      onRestore: vi.fn(),
      onDelete,
    };
    render(() => <ThreadHeader {...props} />);
    flush();
    fireEvent.pointerDown(screen.getByRole("button", { name: "All threads" }), { button: 0, pointerType: "mouse" });
    flush();
    const done = screen.getByRole("menuitem", { name: /Weekly summary/ });
    const work = screen.getByRole("menuitem", { name: /Index the media/ });
    return { props, done, work, onArchive, onDelete };
  }

  it("Shift+F10 archives the selected non-tab row exactly once", () => {
    const { props, done, onArchive, onDelete } = openRows();
    fireEvent.keyDown(done, { key: "F10", shiftKey: true });
    flush();
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Archive" }), { key: "Enter" });
    flush();
    expect(onArchive).toHaveBeenCalledExactlyOnceWith("row-done");
    expect(onDelete).not.toHaveBeenCalled();
    expect(props.onOpen).not.toHaveBeenCalled();
  });

  it.each([
    ["Index the media", true],
    ["Live meeting", true],
    ["Next task", false],
  ] as const)("right-click guards on %s", (title, archiveDisabled) => {
    openRows();
    fireEvent.contextMenu(screen.getByRole("menuitem", { name: new RegExp(title) }));
    flush();
    expect(screen.getByRole("menuitem", { name: "Archive" }).hasAttribute("data-disabled")).toBe(archiveDisabled);
    expect(screen.getByRole("menuitem", { name: "Delete" }).hasAttribute("data-disabled")).toBe(true);
  });

  it("archive from a row: right-click menu and the hover icon, none for a busy thread", async () => {
    const { props, done, work, onArchive, onDelete } = openRows();
    // The hover icon is for the pointer (as the tab's ×): its name is its tooltip.
    expect(within(work).queryByTitle("Archive")).toBeNull();
    fireEvent.click(within(done).getByTitle("Archive"));
    expect(onArchive).toHaveBeenCalledWith("row-done");
    expect(props.onOpen).not.toHaveBeenCalled();

    fireEvent.contextMenu(within(done).getByText("Weekly summary"));
    flush();
    // The row's menu keeps its pointer and keys to itself (Solid bubbles a portal's events to the dropdown row):
    // moving onto it leaves it open, and Enter on Delete deletes without choosing the row.
    fireEvent.pointerMove(screen.getByRole("menuitem", { name: "Archive" }), { pointerType: "mouse" });
    flush();
    expect(screen.getByRole("menuitem", { name: "Delete" })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("menuitem", { name: "Delete" }), { key: "Enter" });
    flush();
    // The row's menu acts once the menus have closed, so the row doesn't leave a list that is still fading.
    await vi.waitFor(() => {
      flush();
      expect(onDelete).toHaveBeenCalledWith("row-done");
    });
    expect(props.onOpen).not.toHaveBeenCalled();
  });
});

function makePort(tasks: AgentTask[]): AgentTasksPort {
  const snapshot: AgentTasksSnapshot = { agentId: AGENT_ID, tasks, limit: 2 };
  const conversation: ConversationSnapshot = {
    agentId: AGENT_ID,
    threadId: "thread-x",
    activeTurnId: null,
    revision: 0,
    messages: [],
  };
  return {
    listTasks: vi.fn(async () => snapshot),
    readTask: vi.fn(async () => conversation),
    startTask: vi.fn(async () => makeTask("started")),
    sendToTask: vi.fn(async () => ({ messageId: "m", deliveries: [] })),
    stopRoutineRun: vi.fn(async () => undefined),
    stopTask: vi.fn(async () => undefined),
    closeTask: vi.fn(async () => undefined),
    reopenTask: vi.fn(async () => undefined),
    renameTask: vi.fn(async () => undefined),
    deleteTask: vi.fn(async () => undefined),
    markTaskRead: vi.fn(async () => ({
      agentId: AGENT_ID,
      taskId: "t",
      throughMessageId: null,
      firstUnreadMessageId: null,
      unreadCount: 0,
    })),
  };
}

function setup(port: AgentTasksPort) {
  return createRoot((dispose) => {
    const tasks = createAgentTasks({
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
    const tabs = createAgentThreadTabs({ serverId: () => "local", activeAgentId: () => AGENT_ID, tasks });
    const header = () =>
      conversationThreads({
        canChat: true,
        canManage: true,
        agent: { id: AGENT_ID, updatedAt: ago(100 * HOUR) },
        tasks,
        tabs,
        approvals: [],
        prompts: [],
        takeovers: [],
        newThreadTitle: "New thread",
        onRespondApproval: async () => false,
      }).header;
    return { tasks, header, dispose };
  });
}

function renderStrip(header: () => ThreadHeaderProps) {
  render(() => (
    <>
      <Toaster />
      <SideThreadsStrip
        threads={header().threads}
        onOpen={header().onOpen}
        onArchive={header().onArchive}
        onDelete={header().onDelete}
      />
    </>
  ));
  flush();
}

describe("× → archive through the tab state", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  const stopped = () =>
    makeTask("t-stop", {
      title: "Draft the launch post",
      outcome: "interrupted",
      updatedAt: new Date(Date.now() - HOUR).toISOString(),
    });

  it("hides the chip at once, closes the task, lists it as archived, and Undo brings it back", async () => {
    let finishClose: () => void = () => {};
    const port = makePort([stopped()]);
    port.closeTask = vi.fn(() => new Promise<void>((done) => (finishClose = done)));
    const { tasks, header, dispose } = setup(port);
    try {
      await tasks.loadTasks(AGENT_ID);
      flush();
      renderStrip(header);
      fireEvent.click(screen.getByRole("button", { name: "Archive Draft the launch post" }));
      flush();
      // Gone before the backend answers.
      expect(screen.queryByText("Draft the launch post")).toBeNull();
      expect(port.closeTask).toHaveBeenCalledWith({ agentId: AGENT_ID, taskId: "t-stop" }, "local");
      finishClose();
      expect(await screen.findByText("Draft the launch post archived")).toBeTruthy();
      flush();
      expect(screen.queryByText("Draft the launch post")).toBeNull();
      expect(header().archived.map((thread) => thread.id)).toEqual(["t-stop"]);
      fireEvent.click(screen.getByRole("button", { name: "Undo" }));
      await vi.waitFor(() =>
        expect(port.reopenTask).toHaveBeenCalledWith({ agentId: AGENT_ID, taskId: "t-stop" }, "local"),
      );
      flush();
      await vi.waitFor(() => expect(screen.queryByText("Draft the launch post")).not.toBeNull());
      expect(header().archived).toHaveLength(0);
    } finally {
      dispose();
    }
  });

  it("brings the chip back, with no Undo toast, when the archive fails", async () => {
    const port = makePort([stopped()]);
    port.closeTask = vi.fn(async () => {
      throw new Error("offline");
    });
    const { tasks, header, dispose } = setup(port);
    try {
      await tasks.loadTasks(AGENT_ID);
      flush();
      renderStrip(header);
      fireEvent.click(screen.getByRole("button", { name: "Archive Draft the launch post" }));
      flush();
      expect(screen.queryByText("Draft the launch post")).toBeNull();
      await vi.waitFor(() => {
        flush();
        expect(screen.queryByText("Draft the launch post")).not.toBeNull();
      });
      expect(screen.queryByText("Draft the launch post archived")).toBeNull();
    } finally {
      dispose();
    }
  });
});
