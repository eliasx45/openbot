// Fork (docs/fork/FEATURES.md #141, "Steer chip"): a message the host already steers into the running turn
// looks different from one that waits in the queue, and a teammate's message held back by the person's own
// turn says why it waits.
import { personRunsTurn, type QueueDelivery } from "@openbot/contracts/ipc";
import { QueuePanel } from "@openbot/ui/features/conversation/QueuePanel";
import { render, screen } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { describe, expect, it, vi } from "vitest";

function delivery(id: string, overrides: Partial<QueueDelivery> = {}): QueueDelivery {
  return {
    id,
    messageId: id,
    recipientAgentId: "kizaru",
    sender: { kind: "user" },
    text: `Note ${id}`,
    attachments: [],
    replyToMessageId: null,
    status: "queued",
    position: 1,
    turnId: null,
    error: null,
    createdAt: "2026-11-30T10:23:24.400Z",
    ...overrides,
  };
}

const teammate = { kind: "agent", agentId: "vegapunk" } as const;

function panel(deliveries: () => QueueDelivery[], personTurn = false) {
  return render(() => (
    <QueuePanel
      deliveries={deliveries()}
      canSteer
      onSteer={vi.fn()}
      personTurn={personTurn}
      onCancel={vi.fn()}
      onEdit={vi.fn()}
      onReorder={vi.fn()}
    />
  ));
}

describe("the steer chip", () => {
  it("shows a queued message with its Steer, delete and edit buttons", () => {
    panel(() => [delivery("q", { sender: teammate, expectsReply: true })]);
    expect(screen.getByRole("button", { name: "Steer queued message 1" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Delete queued message 1" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Edit queued message 1" })).toBeEnabled();
    expect(screen.queryByText("Steering in at the next step…")).toBeNull();
  });

  it("shows a message that already steers as pending, with no Steer button", () => {
    const [deliveries, setDeliveries] = createSignal([delivery("s", { sender: teammate, expectsReply: true })]);
    const view = panel(deliveries);
    setDeliveries([
      delivery("s", { sender: teammate, expectsReply: true, status: "starting", position: null, turnId: "turn-1" }),
    ]);
    flush();
    expect(screen.getByText("Steering in at the next step…").closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByRole("button", { name: /Steer queued message/u })).toBeNull();
    expect(screen.queryByRole("button", { name: /Delete queued message/u })).toBeNull();
    expect(screen.queryByRole("button", { name: /Edit queued message/u })).toBeNull();
    const row = view.container.querySelector('[data-queue-delivery-id="s"]');
    expect(row).toHaveAttribute("draggable", "false");
  });

  it("gives the user's own steered message the same pending look", () => {
    panel(() => [delivery("u", { status: "starting", position: null, turnId: "turn-1" })]);
    expect(screen.getByText("Steering in at the next step…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Steer queued message/u })).toBeNull();
  });

  it("brings the Steer button back when the host returns the message to the queue", () => {
    const [deliveries, setDeliveries] = createSignal([
      delivery("r", { status: "starting", position: null, turnId: "turn-1" }),
    ]);
    panel(deliveries);
    setDeliveries([delivery("r", { steerFallback: "steer-failed" })]);
    flush();
    expect(screen.queryByText("Steering in at the next step…")).toBeNull();
    expect(screen.getByRole("button", { name: "Steer queued message 1" })).toBeEnabled();
    expect(screen.getByText("Not steered")).toBeInTheDocument();
  });

  it("says why a teammate's message waits during the person's own turn, and keeps Steer", () => {
    panel(() => [delivery("p", { sender: teammate, expectsReply: true })], true);
    expect(screen.getByText("After your turn")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Steer queued message 1" })).toBeEnabled();
  });

  it("does not put that note on the person's own queued message", () => {
    panel(() => [delivery("own")], true);
    expect(screen.queryByText("After your turn")).toBeNull();
  });
});

describe("personRunsTurn", () => {
  const userTurn = delivery("t", { status: "running", position: null, turnId: "turn-1" });
  it("is true when only the person's messages run the turn", () => {
    expect(personRunsTurn([userTurn], "turn-1")).toBe(true);
  });
  it("is false once a teammate's message joined the turn, or for another turn", () => {
    const joined = delivery("j", { sender: teammate, status: "running", position: null, turnId: "turn-1" });
    expect(personRunsTurn([userTurn, joined], "turn-1")).toBe(false);
    expect(personRunsTurn([userTurn], "turn-2")).toBe(false);
    expect(personRunsTurn([userTurn], null)).toBe(false);
    expect(personRunsTurn([], "turn-1")).toBe(false);
  });
});
