import type { HostTurnLimits, HostTurnLimitsInput } from "@openbot/contracts/ipc";
import { ThreadHeader } from "@openbot/ui/features/conversation/threads/ThreadHeader";
import { MAIN_THREAD_ID, type ThreadItem } from "@openbot/ui/features/conversation/threads/thread-types";
import { render, screen, waitFor } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";
import { type HostTurnLimitsCalls, ServerTurnLimitsSetting } from "./features/servers/ServerTurnLimitsSetting";

function makeThreads(count: number): ThreadItem[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `thread-${index + 1}`,
    kind: "side" as const,
    title: `Thread ${index + 1}`,
    updatedAt: `2026-11-30T10:${String(index).padStart(2, "0")}:00.000Z`,
    status: { kind: "working" as const },
  }));
}

describe("agent thread limit 20 UI", () => {
  it("renders ServerTurnLimitsSetting with 20 selected when host agentTaskLimit is 20", async () => {
    let current: HostTurnLimits = {
      turnLimit: null,
      automaticTurnLimit: 8,
      agentTaskLimit: 20,
      defaultAgentTaskLimit: 4,
    };
    const calls: HostTurnLimitsCalls = {
      getTurnLimits: vi.fn(async () => current),
      setTurnLimits: vi.fn(async (input: HostTurnLimitsInput) => {
        current = { ...current, ...input };
        return current;
      }),
    };

    render(() => (
      <ServerTurnLimitsSetting
        serverId="local"
        disabled={false}
        menuMount={document.body}
        calls={calls}
        onChanged={() => () => {}}
        run={async (_key, action) => {
          await action();
          return true;
        }}
      />
    ));

    await waitFor(() => {
      expect(screen.getByText("20")).toBeInTheDocument();
    });
    expect(calls.getTurnLimits).toHaveBeenCalledWith("local");
  });

  it("renders all 20 concurrent side thread tabs without truncation", () => {
    const threads = makeThreads(20);
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.classList.contains("agent-threads-icon-button")) return new DOMRect(0, 0, 28, 28);
      if (this.classList.contains("agent-threads-header")) return new DOMRect(0, 0, 800, 40);
      return new DOMRect(0, 0, 1200, 40);
    });

    try {
      const { container } = render(() => (
        <ThreadHeader
          threads={threads}
          tabs={threads}
          archived={[]}
          activeId={MAIN_THREAD_ID}
          canStartNew={true}
          onOpen={() => {}}
          onNew={() => {}}
          onClose={() => {}}
          onCloseOthers={() => {}}
          onCloseToTheLeft={() => {}}
          onCloseToTheRight={() => {}}
          onMove={() => {}}
          onRestore={() => {}}
        />
      ));

      const sideTabs = container.querySelectorAll('[data-thread-id^="thread-"]');
      expect(sideTabs).toHaveLength(20);
      expect(screen.getByText("Thread 1")).toBeInTheDocument();
      expect(screen.getByText("Thread 20")).toBeInTheDocument();
    } finally {
      rectSpy.mockRestore();
    }
  });
});
