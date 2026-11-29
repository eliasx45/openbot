import {
  CONVERSATION_SUBAGENTS_ITEM_TYPE,
  type ConversationSubagent,
  conversationSubagentsText,
  type QueueDelivery,
} from "@openbot/contracts/ipc";
import { ComposerNotice } from "@openbot/ui/features/conversation/ComposerNotice";
import { ComposerStackCard } from "@openbot/ui/features/conversation/ComposerStackCard";
import { type OpenWaitItem, OpenWaits } from "@openbot/ui/features/conversation/OpenWaits";
import { Portal } from "@solidjs/web";
import { createSignal, onSettled, Show, untrack } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { openChat, PrototypeApp } from "./prototype-support";

/**
 * Fork: every mix of the things that stack above the composer (the live-work pills, quote notes, the
 * queue, a notice, open waits, attachments), in the real chat. The args pick the mix, so a
 * headless check can open one URL per mix (`&args=pills:6;notes:1`).
 */
interface SpacingArgs {
  pills: number;
  notes: number;
  queue: number;
  notice: boolean;
  waits: boolean;
  awaiting: boolean;
}

const meta = {
  title: "Conversation/Composer spacing",
  parameters: { layout: "fullscreen" },
  args: { pills: 3, notes: 1, queue: 0, notice: false, waits: false, awaiting: false },
  argTypes: {
    pills: { control: { type: "number", min: 0, max: 12 } },
    notes: { control: { type: "number", min: 0, max: 4 } },
    queue: { control: { type: "number", min: 0, max: 3 } },
    notice: { control: "boolean" },
    waits: { control: "boolean" },
    awaiting: { control: "boolean" },
  },
} satisfies Meta<SpacingArgs>;

export default meta;
type Story = StoryObj<typeof meta>;

const DRAFTS_KEY = "openbot:composer-drafts";
const STARTED = Date.now();

const TITLES = [
  "OpenBot perf harness + baseline",
  "Crash/freeze forensics + hardening",
  "Chat entry stability + pill row",
  "Side panel smooth open/close",
  "Streaming smooth reveal",
  "Mermaid copy and export",
  "Charts fast at high data",
  "Overlay motion for dialogs",
  "Thread bugs in side threads",
  "CSS diet and compositing",
  "Race flicker in the timeline",
  "Composer spacing",
];

function runningSubagent(index: number): ConversationSubagent {
  const title = TITLES[index % TITLES.length] ?? "Subagent";
  return {
    id: `spacing-${index}`,
    title,
    agentType: "general-purpose",
    prompt: title,
    status: "running",
    startedAt: new Date(STARTED - (9_000 - index * 60) * 1_000).toISOString(),
    endedAt: null,
    steps: [{ id: `spacing-${index}:0`, kind: "read", text: "README.md" }],
    error: null,
  };
}

function queued(index: number): QueueDelivery {
  const texts = [
    "Add an owner to each milestone.",
    "Also check that the pricing link in the launch plan points to the new page.",
    "Then send the plan to Sales Outbound.",
  ];
  return {
    id: `spacing-delivery-${index}`,
    messageId: `spacing-message-${index}`,
    recipientAgentId: "chief",
    sender: { kind: "user" },
    text: texts[index % texts.length] ?? "",
    attachments: [],
    replyToMessageId: null,
    status: "queued",
    position: index + 1,
    turnId: null,
    error: null,
    createdAt: "2026-08-19T09:46:00.000Z",
    expectsReply: false,
  };
}

const WAITS: OpenWaitItem[] = [
  {
    id: "wait-release",
    note: "Release build of 2.14, then upload the DMG and send the link",
    request: "Ship 2.14 and tell me when the DMG is up.",
    openedAt: "2026-08-19T09:32:00.000Z",
    state: "waiting",
  },
];

function seedDraft(args: SpacingArgs): void {
  const notes = Array.from({ length: args.notes }, (_, index) => ({
    id: `spacing-note-${index}`,
    quoteId: "spacing-quote",
    quote:
      "mes with a test so a shown message never disappears again. The agent tests on a separate copy of OpenBot, with screenshots of before and after.",
    note: index === 0 ? "eaez" : `note ${index + 1}`,
  }));
  window.localStorage.setItem(
    DRAFTS_KEY,
    JSON.stringify({
      agents: notes.length ? { chief: { text: "", selectionNotes: notes } } : {},
      channels: {},
      threads: {},
    }),
  );
}

function ComposerSpacingPlayground(props: SpacingArgs) {
  let root: HTMLDivElement | undefined;
  const args = untrack(() => ({ ...props }));
  const [stack, setStack] = createSignal<Element | null>(null);
  // The notice can be shown and hidden after load, to watch a card come and go (`toggleNotice()` in devtools).
  const [notice, setNotice] = createSignal(args.notice);
  Object.assign(window, { toggleNotice: () => setNotice((shown) => !shown) });
  seedDraft(args);
  onSettled(() => {
    let frame = 0;
    let opened = false;
    const open = () => {
      if (root && !opened) opened = openChat(root, "chief");
      const element = root?.querySelector(".composer-wrap > .composer-stack") ?? null;
      if (element) {
        setStack(element);
        return;
      }
      frame = requestAnimationFrame(open);
    };
    open();
    return () => cancelAnimationFrame(frame);
  });
  return (
    <div style={{ display: "contents" }} ref={root}>
      <PrototypeApp
        setup={(mock) => {
          // The chief's story chat messaged two agents and waits for their replies ("Waiting for replies").
          if (!args.awaiting)
            mock.updateConversationSnapshot("chief", (snapshot) => {
              snapshot.messages = snapshot.messages.filter((message) => message.exchange?.direction !== "outgoing");
            });
          if (args.pills > 0) {
            const subagents = Array.from({ length: args.pills }, (_, index) => runningSubagent(index));
            mock.updateConversationSnapshot("chief", (snapshot) => {
              snapshot.messages = [
                ...snapshot.messages,
                {
                  id: "spacing-subagents",
                  turnId: "spacing-turn",
                  author: "assistant",
                  source: "assistant",
                  itemType: CONVERSATION_SUBAGENTS_ITEM_TYPE,
                  text: conversationSubagentsText(subagents),
                  subagents,
                  createdAt: new Date(STARTED - 9_000_000).toISOString(),
                  status: "completed",
                },
              ];
            });
          }
          mock.setQueueSnapshot(
            "chief",
            Array.from({ length: args.queue }, (_, index) => queued(index)),
          );
        }}
      />
      <Show when={stack()} keyed>
        {(element) => (
          <Portal mount={element}>
            <ComposerStackCard when={args.waits}>
              {() => <OpenWaits items={WAITS} onCancel={() => undefined} />}
            </ComposerStackCard>
            <ComposerStackCard when={notice()}>
              {() => <ComposerNotice body="Codex has not answered for 3 minutes. It may still be working." />}
            </ComposerStackCard>
          </Portal>
        )}
      </Show>
    </div>
  );
}

export const Playground: Story = { render: (args) => <ComposerSpacingPlayground {...args} /> };
