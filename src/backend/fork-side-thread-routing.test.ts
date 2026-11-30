import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { QueueControls } from "./agent/queue-controls";

function stubbed<T>(value: unknown): value is T {
  return value !== null;
}

function stub<T>(value: unknown): T {
  if (!stubbed<T>(value)) throw new Error("stub");
  return value;
}

describe("backend side-thread routing safeguards", () => {
  it("refuses to steer a side-thread delivery onto the main thread when the side thread is archived or gone", async () => {
    const clientRequest = vi.fn();
    const ensureSnapshot = vi.fn();
    const controls = new QueueControls({
      store: stub({
        existing: () =>
          Effect.succeed(
            stub({
              id: "agent-1",
              provider: "codex",
              model: "gpt-5",
              threadId: "main-thread-1",
            }),
          ),
      }),
      mailbox: stub({
        taskIdForDelivery: (deliveryId: string) => (deliveryId === "delivery-side-1" ? "task-archived" : null),
      }),
      conversation: stub({
        ensureSnapshot,
        routineSession: () => undefined,
      }),
      providers: stub({
        requireReadyClientForAgent: () =>
          stub({
            provider: "codex",
            request: clientRequest,
          }),
        configRevision: () => 1,
      }),
      endpoints: stub({
        available: () => [],
        servesClient: () => true,
      }),
      routines: stub({}),
      drain: stub({}),
      mailboxSync: stub({
        emitQueue: vi.fn(),
        syncMailboxMessages: vi.fn(),
      }),
      hooks: stub({
        // Side thread was archived or deleted, so taskThreadId resolves to null
        taskThreadId: () => null,
        channelAssignment: () => undefined,
        turnSession: () => undefined,
      }),
    });

    const exit = await Effect.runPromiseExit(
      controls.steer(
        {
          agentId: "agent-1",
          deliveryId: "delivery-side-1",
          expectedTurnId: "turn-main-1",
        },
        true,
      ),
    );

    expect(exit._tag).toBe("Failure");
    expect(ensureSnapshot).not.toHaveBeenCalled();
    expect(clientRequest).not.toHaveBeenCalled();
  });
});
