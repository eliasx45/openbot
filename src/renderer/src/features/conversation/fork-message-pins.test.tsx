// Fork (docs/fork/FEATURES.md, "Pin any message"): the header counts the pins, an unpinned entry leaves the
// list and then unpins, a pinned message carries a pin mark, and an agent's reply inside a turn (narration)
// has Pin in its "…" menu.
import type { AgentMessage } from "@openbot/ui/data";
import { ChatMessageRow } from "@openbot/ui/features/conversation/ChatMessageRow";
import { MessageActions, MessageMenuItems } from "@openbot/ui/features/conversation/MessageRendering";
import { type PinnedMessageItem, PinnedMessages } from "@openbot/ui/features/conversation/PinnedMessages";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { describe, expect, it, vi } from "vitest";

const narration: AgentMessage = {
  id: "turn-1:assistant:154",
  turnId: "turn-1",
  author: "agent",
  body: "Where to read them, and the honest migration status.",
  time: "13:20",
  createdAt: "2026-11-29T12:20:00.000Z",
  itemType: "commentary",
  kind: "text",
};

function item(id: string): PinnedMessageItem {
  return { id, author: "Vegapunk", time: "13:20", body: `Pinned ${id}`, thread: null, pinnedBy: null };
}

function row(pinned: () => boolean) {
  return (
    <ChatMessageRow
      message={narration}
      author={{ kind: "agent", name: "Vegapunk" }}
      agents={[]}
      pinned={pinned()}
      onSelectAgent={() => undefined}
      onOpenLink={() => undefined}
      onPreview={() => undefined}
      onAttachmentAction={() => undefined}
    />
  );
}

describe("pinned messages", () => {
  it("counts the pins on the header toggle and says so", () => {
    const [pins, setPins] = createSignal<PinnedMessageItem[]>([]);
    render(() => <PinnedMessages pins={pins()} agents={[]} onJump={vi.fn()} onUnpin={vi.fn()} />);
    const toggle = screen.getByRole("button", { name: "Pinned messages" });
    expect(toggle.textContent).toBe("");
    setPins([item("a"), item("b")]);
    flush();
    expect(toggle.getAttribute("aria-label")).toBe("Pinned messages: 2");
    expect(toggle.textContent).toBe("2");
  });

  it("jumps to an entry, and unpins an entry after it leaves the list", async () => {
    const onJump = vi.fn();
    const onUnpin = vi.fn();
    render(() => <PinnedMessages pins={[item("a"), item("b")]} agents={[]} onJump={onJump} onUnpin={onUnpin} />);
    fireEvent.click(screen.getByRole("button", { name: "Pinned messages: 2" }));
    const jump = await screen.findAllByRole("button", { name: "Go to the message from Vegapunk" });
    const second = jump[1];
    if (!second) throw new Error("No second pinned entry.");
    fireEvent.click(second);
    expect(onJump).toHaveBeenCalledWith("b");
    // The list plays its exit before it unmounts (Presence reads the exit in the next frame).
    await waitFor(() => expect(screen.queryAllByRole("button", { name: "Unpin" })).toHaveLength(0));
    fireEvent.click(screen.getByRole("button", { name: "Pinned messages: 2" }));
    const unpin = await screen.findAllByRole("button", { name: "Unpin" });
    const first = unpin[0];
    if (!first) throw new Error("No unpin button.");
    fireEvent.click(first);
    await waitFor(() => expect(onUnpin).toHaveBeenCalledWith("a"));
    expect(screen.getByRole("button", { name: "Pinned messages: 2" })).toBeTruthy();
  });

  it("marks a pinned message and drops the mark when it is unpinned", async () => {
    const [pinned, setPinned] = createSignal(false);
    render(() => row(pinned));
    expect(screen.queryByRole("img", { name: "Pinned" })).toBeNull();
    setPinned(true);
    flush();
    expect(screen.getByRole("img", { name: "Pinned" })).toBeTruthy();
    setPinned(false);
    flush();
    await waitFor(() => expect(screen.queryByRole("img", { name: "Pinned" })).toBeNull());
  });

  it("offers Pin and Unpin in the menu of an agent's reply inside a turn", async () => {
    const onToggle = vi.fn();
    const [pinned, setPinned] = createSignal(false);
    render(() => (
      <MessageActions
        message={narration}
        reactions={false}
        pickerOpen={false}
        expandedEmoji={false}
        onTogglePicker={() => undefined}
        onExpandEmoji={() => undefined}
        onReact={() => undefined}
        menu={() => (
          <MessageMenuItems
            message={narration}
            reactions={false}
            onReact={() => undefined}
            onCopy={() => undefined}
            pin={{ pinned: pinned(), onToggle }}
          />
        )}
      />
    ));
    const more = () => screen.getByRole("button", { name: "More actions" });
    fireEvent.pointerDown(more(), { button: 0, pointerType: "mouse" });
    fireEvent.pointerUp(await screen.findByRole("menuitem", { name: "Pin" }), { button: 0, pointerType: "mouse" });
    expect(onToggle).toHaveBeenCalledTimes(1);
    setPinned(true);
    flush();
    expect(await screen.findByRole("menuitem", { name: "Unpin" })).toBeTruthy();
  });
});
