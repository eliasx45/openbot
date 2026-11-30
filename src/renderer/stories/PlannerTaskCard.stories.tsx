import type { PlannerTask, TaskDraft } from "@openbot/contracts/planner";
import { PlannerApprovalCard } from "@openbot/ui/features/planner/PlannerApprovalCard";
import { TaskCard, type TaskCardAgent } from "@openbot/ui/features/planner/TaskCard";
import { TaskComposerBadge } from "@openbot/ui/features/planner/TaskComposerBadge";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

/** Fork (docs/fork/FEATURES.md #150): the `/task` card, its drafts, the composer badge and the approval card. */

const agents: TaskCardAgent[] = [
  {
    id: "agent-codey",
    name: "Codey",
    title: "Software engineer",
    avatarSeed: "codey",
    avatarHue: null,
    avatarUrl: null,
  },
  { id: "agent-filmy", name: "Filmy", title: "Video editor", avatarSeed: "filmy", avatarHue: null, avatarUrl: null },
  { id: "agent-penny", name: "Penny", title: "Bookkeeper", avatarSeed: "penny", avatarHue: null, avatarUrl: null },
];

const today = "2026-11-29";
const PRIORITIES = [0, 1, 2, 3] as const;

const draft = (fields: Partial<TaskDraft> & Pick<TaskDraft, "id" | "agentId" | "kind" | "state">): TaskDraft => ({
  taskId: "task-1",
  startedAt: "2026-11-29T09:00:00.000Z",
  ...fields,
});

const task: PlannerTask = {
  id: "task-1",
  title: "Ship export fix",
  status: "todo",
  priority: 3,
  due: { date: "2026-12-04" },
  tags: ["filmcraft"],
  order: 1,
  owner: { kind: "user" },
  assignees: ["agent-filmy"],
  assignment: {
    agentId: "agent-filmy",
    method: "auto",
    reason: 'Best fit: "export", "filmcraft" match Filmy\'s title "Video editor" (score 6.2, next Codey 1.1).',
    at: "2026-11-29T09:00:00.000Z",
  },
  links: [{ kind: "chat", agentId: "agent-codey", threadId: "thread-1", messageId: "m1", messageIds: ["m1", "m2"] }],
  drafts: [],
  source: "slash",
  createdBy: { kind: "user" },
  createdAt: "2026-11-29T09:00:00.000Z",
  updatedAt: "2026-11-29T09:00:00.000Z",
};

const meta = {
  title: "Planner/TaskCard",
  component: TaskCard,
  args: {
    task,
    agents,
    today,
    onToggleDone: fn(),
    onAssign: fn(),
    onDraft: fn(),
    onAccept: fn(),
    onOpenRun: fn(),
  },
  decorators: [
    (Story) => (
      <main class="foundation-story" style={{ padding: "24px", "max-width": "720px" }}>
        <Story />
      </main>
    ),
  ],
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof TaskCard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const JustAdded: Story = {};

export const Analyzing: Story = {
  args: {
    task: { ...task, drafts: [draft({ id: "a1", agentId: "agent-filmy", kind: "analysis", state: "running" })] },
  },
};

export const PlanReady: Story = {
  args: {
    task: {
      ...task,
      drafts: [
        draft({
          id: "a1",
          agentId: "agent-filmy",
          kind: "analysis",
          state: "ready",
          summary: "Re-encode the export preset, then test on the three failing clips.",
          estimateMin: 45,
          confidence: 0.7,
          contentMd: "1. Reproduce the broken export\n2. Fix the preset\n3. Test the three clips\n4. Ship",
        }),
      ],
    },
  },
};

export const TwoDraftsSideBySide: Story = {
  args: {
    task: {
      ...task,
      drafts: [
        draft({
          id: "a1",
          agentId: "agent-filmy",
          kind: "analysis",
          state: "ready",
          summary: "Fix the preset.",
          estimateMin: 45,
        }),
        draft({
          id: "d1",
          agentId: "agent-filmy",
          kind: "draft",
          state: "ready",
          summary: "New export preset, tested on 3 clips",
          confidence: 0.85,
          contentMd: "Changed the H.264 profile to High, set the keyframe interval to 2 s.",
          files: ["presets/export.json"],
        }),
        draft({ id: "d2", agentId: "agent-codey", kind: "draft", state: "running" }),
      ],
    },
  },
};

export const Accepted: Story = {
  args: {
    onUndo: fn(),
    task: {
      ...task,
      status: "done",
      drafts: [
        draft({ id: "d1", agentId: "agent-filmy", kind: "draft", state: "accepted", summary: "New export preset" }),
        draft({ id: "d2", agentId: "agent-codey", kind: "draft", state: "discarded", summary: "Rewrite the exporter" }),
      ],
    },
  },
};

export const ComposerBadge: StoryObj = {
  render: () => (
    <main class="foundation-story" style={{ padding: "24px" }}>
      <TaskComposerBadge value="/task fix pins tmr 3pm #client !high" />
      <TaskComposerBadge value="/task " />
    </main>
  ),
};

export const ApprovalCard: StoryObj = {
  render: () => (
    <main class="foundation-story" style={{ padding: "24px", "max-width": "640px" }}>
      <PlannerApprovalCard
        agentName="Codey"
        summary={'complete task "Ship export fix"'}
        reason="This complete changes an item that you do not own, so the user approves it first."
        onDecide={fn(async () => undefined)}
      />
      <PlannerApprovalCard
        agentName="Codey"
        summary="move 3 task(s) to tomorrow"
        alwaysAllowed={false}
        onDecide={fn(async () => undefined)}
      />
      <PlannerApprovalCard
        agentName="Codey"
        summary={'complete task "Ship export fix"'}
        outcome="applied"
        onDecide={fn(async () => undefined)}
      />
    </main>
  ),
};

/** 5,000 tasks would never sit in one chat; 200 cards check that a long chat of cards stays smooth. */
export const ManyCards: StoryObj = {
  render: () => (
    <main class="foundation-story" style={{ padding: "24px", display: "grid", gap: "8px", "max-width": "720px" }}>
      {Array.from({ length: 200 }, (_, index) => (
        <TaskCard
          task={{ ...task, id: `task-${index}`, title: `Task ${index}`, priority: PRIORITIES[index % 4] ?? 0 }}
          agents={agents}
          today={today}
          onToggleDone={fn()}
          onAssign={fn()}
          onDraft={fn()}
          onAccept={fn()}
        />
      ))}
    </main>
  ),
};
