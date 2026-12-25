import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { AgentTask, ConversationMessage } from "@openbot/contracts/ipc";
import type { AgentProfile } from "@openbot/ui/data";
import { AgentThreadView, THREAD_ROW_BATCH } from "@openbot/ui/features/conversation/threads/AgentThreadView";
import { render } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { describe, expect, it } from "vitest";
import { toAgentMessages } from "./app-message-projection";

// Fork (docs/fork/FEATURES.md, perf-pages): pages, side threads and the Library open in the next frame.

function stubbed<T>(value: unknown): value is T {
  return value !== null;
}
function stub<T>(value: Partial<T>): T {
  if (!stubbed<T>(value)) throw new Error("stub");
  return value;
}

describe("a side thread draws its latest rows first", () => {
  const agent = stub<AgentProfile>({
    id: "agent-1",
    name: "Nova",
    title: "",
    description: "",
    provider: "codex",
    model: "gpt",
  });
  const task = stub<AgentTask>({
    id: "thread-1",
    agentId: agent.id,
    title: "side",
    origin: "user",
    activeTurnId: null,
    queuedMessages: [],
  });
  const rows: ConversationMessage[] = Array.from({ length: 60 }, (_, index) => ({
    id: `m-${index}`,
    turnId: `t-${Math.floor(index / 2)}`,
    author: index % 2 === 0 ? "user" : "assistant",
    text: `reply ${index}`,
    createdAt: new Date(Date.UTC(2026, 10, 29, 10, index)).toISOString(),
    status: "completed",
  }));

  it("draws its latest rows when it opens, not all of them, and every row to show a message above them", () => {
    const [focus, setFocus] = createSignal<{ messageId: string; nonce: number } | undefined>();
    const { container } = render(() => (
      <AgentThreadView
        task={task}
        limit={1}
        agent={agent}
        agents={[agent]}
        messages={toAgentMessages(rows, agent.id)}
        draft=""
        focusMessage={focus()}
        onDraftChange={() => undefined}
        onSend={async () => true}
        onStop={() => undefined}
        onOpenLink={() => undefined}
        onPreview={() => undefined}
        onAttachmentAction={() => undefined}
        onRespondApproval={async () => true}
      />
    ));
    const drawn = () =>
      [...container.querySelectorAll("[data-chat-search-message]")].map((row) =>
        row.getAttribute("data-chat-search-message"),
      );
    // jsdom lays nothing out, so the view counts as not filled and one more batch is drawn above.
    expect(drawn().length).toBeGreaterThanOrEqual(THREAD_ROW_BATCH);
    expect(drawn().length).toBeLessThanOrEqual(THREAD_ROW_BATCH * 2);
    expect(drawn().at(-1)).toBe("m-59");
    expect(drawn()).not.toContain("m-0");
    setFocus({ messageId: "m-0", nonce: 1 });
    flush();
    expect(drawn()).toContain("m-0");
    expect(drawn()).toHaveLength(60);
  });
});

describe("a page crossfades with the chat", () => {
  const css = (path: string) => readFileSync(resolve(__dirname, path), "utf8");
  it("keeps the chat drawn while a page moves, and gives the page an entry and an exit", () => {
    const usage = css("features/usage/usage.css");
    expect(usage).toContain(
      ".app-frame-page-open .app-frame-panes:not([data-under-page]) > * {\n  content-visibility: hidden;",
    );
    expect(usage).toMatch(/\.app-frame > \.window-page \{[^}]*transition:/u);
    expect(usage).toContain("@starting-style");
    expect(usage).toContain('.app-frame > .window-page[data-presence="closed"]');
    expect(usage).toContain('.app-frame > .app-frame-panes[data-under-page="enter"] > *');
    expect(usage).toContain('.app-frame > .app-frame-panes[data-under-page="leave"] > *');
    // No universal rule keyed on the frame's motion: it would restyle the whole page at every change.
    expect(usage).not.toMatch(/\[data-window-page-motion[^\]]*\][^{,]*\*/u);
    const window = css("features/window/window.css");
    expect(window).toContain(
      '.app-frame-edge-layout:not([data-window-page-kind="agents"]) > .sidebar:not([data-under-page]) > :not(.sidebar-topbar)',
    );
    // The chat's header and sidebar keep their chat look while the page moves.
    expect(window).toContain('.app-frame-edge-layout:is([data-window-page-kind="agents"], [data-window-page-motion])');
  });

  it("keeps a closing page mounted with its frame attributes until its exit has played", () => {
    const frame = readFileSync(resolve(__dirname, "WorkspaceFrame.tsx"), "utf8");
    expect(frame).toContain("createPresence(pageOpen)");
    expect(frame).toContain("data-window-page-motion");
    expect(frame).toContain("<Show when={page.present()}>");
  });
});
