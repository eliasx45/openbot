// Fork (docs/fork/FEATURES.md #141, "Steer chip"): the queue rows above the composer while an agent works.
import type { QueueDelivery } from "@openbot/contracts/ipc";
import { QueuePanel } from "@openbot/ui/features/conversation/QueuePanel";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

const TEAMMATE = { kind: "agent", agentId: "vegapunk" } as const;

function row(id: string, text: string, overrides: Partial<QueueDelivery> = {}): QueueDelivery {
  return {
    id,
    messageId: id,
    recipientAgentId: "kizaru",
    sender: { kind: "user" },
    text,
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

const REQUEST =
  "Elias directly requested that you and your parallel subagents investigate, implement, and test the following OpenBot fork upgrades in isolated git worktrees.";

const meta = {
  title: "Fork/Queue steer chip",
  component: QueuePanel,
  render: (args) => (
    <main style={{ width: "min(1100px, 100vw)", padding: "var(--openbot-space-6) var(--openbot-space-4)" }}>
      <QueuePanel {...args} />
    </main>
  ),
  args: {
    deliveries: [],
    canSteer: true,
    onSteer: fn(),
    onCancel: fn(),
    onEdit: fn(),
    onReorder: fn(),
    onRunAsTask: fn(),
  },
  parameters: { layout: "fullscreen", a11y: { test: "error" } },
} satisfies Meta<typeof QueuePanel>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A teammate's request and the user's own message, both already steering in at the agent's next step. */
export const SteeringIn: Story = {
  args: {
    deliveries: [
      row("request", REQUEST, {
        sender: TEAMMATE,
        expectsReply: true,
        status: "starting",
        position: null,
        turnId: "turn-1",
      }),
      row("own", "Also keep the benchmark numbers for the before run.", {
        status: "starting",
        position: null,
        turnId: "turn-1",
      }),
    ],
  },
};

/** Queued with ⌘↩ or deliver "queue": waits for the next turn, with its Steer button. */
export const Queued: Story = {
  args: {
    deliveries: [
      row("queued", "When you are done, send me the side-by-side video.", { position: 1 }),
      row("status", "FYI: the switch-2x worktree is merged.", { sender: TEAMMATE, expectsReply: false, position: 2 }),
    ],
  },
};

/** A teammate's request while the agent works on the user's own message: it waits for that turn to end. */
export const AfterYourTurn: Story = {
  args: {
    personTurn: true,
    deliveries: [row("held", REQUEST, { sender: TEAMMATE, expectsReply: true })],
  },
};

/** All three, as they can stand together. */
export const Together: Story = {
  args: {
    personTurn: true,
    deliveries: [
      row("held", REQUEST, { sender: TEAMMATE, expectsReply: true, position: 1 }),
      row("queued", "When you are done, send me the side-by-side video.", { position: 2 }),
      row("own", "Also keep the benchmark numbers for the before run.", {
        status: "starting",
        position: null,
        turnId: "turn-1",
      }),
    ],
  },
};
