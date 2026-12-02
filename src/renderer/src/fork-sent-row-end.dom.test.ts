// Fork (docs/fork/FEATURES.md, "#TBD A sent message never comes back at the end of the chat").
import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SendMessageResult } from "./features/conversation/conversation-types";
import { createPendingSendStore } from "./features/conversation/stores/pending-send-store";

const OWL = { agentId: "owl", serverId: "local" };
const OTHER = { agentId: "other", serverId: "local" };
const draft = { text: "I never asked for this", attachments: [], replyToMessageId: null };

afterEach(() => {
  vi.useRealTimers();
});

/** A send to Owl whose receipt resolves when `receive` is called. */
function sendToOwl(store: ReturnType<typeof createPendingSendStore>) {
  let receive: (result: SendMessageResult) => void = () => undefined;
  store.add(
    OWL,
    { draft, text: draft.text, retrySafe: true },
    () =>
      new Promise<SendMessageResult>((resolve) => {
        receive = resolve;
      }),
  );
  return (messageId: string) => receive({ messageId });
}

/** The store's published list (Solid applies store writes on flush). */
const listed = (store: ReturnType<typeof createPendingSendStore>) => {
  flush();
  return store.list(OWL);
};

const settled = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

describe("a send whose receipt came while its chat was in the background", () => {
  it("is settled when the chat opens again, though its message is above the loaded page", async () => {
    vi.useFakeTimers();
    const store = createPendingSendStore();
    const receive = sendToOwl(store);
    // The reader switched to another chat before the receipt: `settle` runs for the open chat only.
    receive("host-1");
    await settled();
    vi.advanceTimersByTime(3_500);
    expect(listed(store).map((send) => send.state)).toEqual(["sent"]);
    // Owl opens again with its latest page only; the stored message is above it.
    store.settle(OWL, new Set(["latest-1", "latest-2"]));
    expect(listed(store)).toHaveLength(1);
    store.settleReceived(OWL);
    expect(listed(store)).toEqual([]);
  });

  it("keeps a send that has no receipt yet, or is in its start grace, and other chats' sends", async () => {
    vi.useFakeTimers();
    const store = createPendingSendStore();
    const receive = sendToOwl(store);
    store.settleReceived(OWL);
    expect(listed(store).map((send) => send.state)).toEqual(["sending"]);
    receive("host-1");
    await settled();
    store.settleReceived(OWL);
    expect(listed(store).map((send) => send.state)).toEqual(["sent"]);
    store.settleReceived(OTHER);
    vi.advanceTimersByTime(3_500);
    expect(listed(store)).toHaveLength(1);
    store.settleReceived(OWL);
    expect(listed(store)).toEqual([]);
  });
});
