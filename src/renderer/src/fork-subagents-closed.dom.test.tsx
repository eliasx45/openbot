// Fork (#168): the "Running N subagents" card is closed until the reader opens it, and keeps the
// reader's choice when its row is drawn again (a virtualized chat unmounts rows out of view).
import type { ConversationSubagent } from "@openbot/contracts/ipc";
import { SubagentGroup } from "@openbot/ui/features/conversation/Subagents";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";

const subagent = (id: string, status: ConversationSubagent["status"]): ConversationSubagent => ({
  id,
  title: `Worker ${id}`,
  agentType: null,
  prompt: "Do the work",
  status,
  startedAt: new Date(Date.now() - 60_000).toISOString(),
  endedAt: status === "running" ? null : new Date().toISOString(),
  steps: [],
  error: null,
});

const header = () => screen.getByRole("button", { expanded: false });

describe("SubagentGroup (fork #168)", () => {
  afterEach(cleanup);

  it("stays closed while subagents run, until the reader opens it", () => {
    render(() => (
      <SubagentGroup subagents={[subagent("a1", "running"), subagent("a2", "completed")]} onOpen={vi.fn()} />
    ));
    expect(header().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Worker a1")).toBeNull();
    fireEvent.click(header());
    flush();
    expect(screen.getByText("Worker a1")).toBeTruthy();
  });

  it("keeps the reader's choice when the row is drawn again", () => {
    const list = [subagent("b1", "running")];
    const first = render(() => <SubagentGroup subagents={list} onOpen={vi.fn()} />);
    fireEvent.click(header());
    flush();
    first.unmount();
    render(() => <SubagentGroup subagents={list} onOpen={vi.fn()} />);
    expect(screen.getByText("Worker b1")).toBeTruthy();
  });

  it("a finished group is closed too", () => {
    render(() => <SubagentGroup subagents={[subagent("c1", "completed")]} onOpen={vi.fn()} />);
    expect(header().getAttribute("aria-expanded")).toBe("false");
  });
});
