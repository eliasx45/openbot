import type { AgentTask } from "@openbot/contracts/ipc";
import { SideThreadsStrip, visibleSideThreads } from "@openbot/ui/features/conversation/threads/SideThreadsStrip";
import { agentTaskThreadStatus, sideThreadItem } from "@openbot/ui/features/conversation/threads/thread-items";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function makeTask(overrides: Partial<AgentTask>): AgentTask {
  return {
    id: "task-1",
    agentId: "agent-1",
    threadId: "thread-1",
    origin: "agent",
    title: "Default task",
    state: "idle",
    outcome: null,
    hold: null,
    activeTurnId: null,
    progress: null,
    error: null,
    queuedMessages: [],
    queue: [],
    awaitedReplies: [],
    createdAt: "2026-11-30T10:00:00.000Z",
    updatedAt: "2026-11-30T10:00:00.000Z",
    closedAt: null,
    branch: null,
    routineId: null,
    ...overrides,
  };
}

describe("SideThreadsStrip main-chat live visibility", () => {
  // Fork #195: stopped and failed chips leave after 24 h, so the clock sits just after the fixtures' time.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-30T12:00:00.000Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("maps interrupted tasks to stopped status and carries progress and error", () => {
    const stopped = makeTask({ id: "t-stop", title: "Stopped scan", state: "idle", outcome: "interrupted" });
    expect(agentTaskThreadStatus(stopped, undefined)).toEqual({ kind: "stopped" });

    const running = makeTask({
      id: "t-run",
      title: "Build",
      state: "running",
      progress: "Compiling contracts",
    });
    expect(sideThreadItem(running, undefined, 0)).toMatchObject({
      status: { kind: "working" },
      progress: "Compiling contracts",
    });

    const failed = makeTask({
      id: "t-fail",
      title: "Tests",
      state: "idle",
      outcome: "failed",
      error: "2 assertions failed",
    });
    expect(sideThreadItem(failed, undefined, 0)).toMatchObject({
      status: { kind: "failed" },
      error: "2 assertions failed",
    });
  });

  it("renders waiting, failed, working, queued, and stopped side threads in priority order and opens on click", () => {
    const items = [
      sideThreadItem(makeTask({ id: "t-idle", title: "Done task", state: "idle", outcome: "completed" }), undefined, 0),
      sideThreadItem(
        makeTask({ id: "t-stop", title: "Stopped job", state: "idle", outcome: "interrupted" }),
        undefined,
        0,
      ),
      sideThreadItem(
        makeTask({ id: "t-work", title: "Indexer", state: "running", progress: "Scanning 42 files" }),
        undefined,
        0,
      ),
      sideThreadItem(
        makeTask({ id: "t-fail", title: "Deploy", state: "idle", outcome: "failed", error: "Auth expired" }),
        undefined,
        0,
      ),
      sideThreadItem(makeTask({ id: "t-wait", title: "Migration", state: "running" }), "approval", 0),
    ];

    expect(visibleSideThreads(items).map((item) => item.id)).toEqual(["t-wait", "t-fail", "t-work", "t-stop"]);

    const onOpen = vi.fn();
    render(() => <SideThreadsStrip threads={items} onOpen={onOpen} />);

    expect(screen.queryByText("Done task")).toBeNull();
    expect(screen.getByText("Migration")).toBeTruthy();
    expect(screen.getByText("Deploy")).toBeTruthy();
    expect(screen.getByText("Auth expired")).toBeTruthy();
    expect(screen.getByText("Indexer")).toBeTruthy();
    expect(screen.getByText("Scanning 42 files")).toBeTruthy();
    expect(screen.getByText("Stopped job")).toBeTruthy();

    fireEvent.click(screen.getByText("Migration"));
    expect(onOpen).toHaveBeenCalledWith("t-wait");
  });

  it("renders nothing when all side threads are idle", () => {
    const items = [
      sideThreadItem(makeTask({ id: "t-idle", title: "Done task", state: "idle", outcome: "completed" }), undefined, 0),
    ];
    render(() => <SideThreadsStrip threads={items} onOpen={() => {}} />);
    expect(screen.queryByRole("region")).toBeNull();
  });
});
