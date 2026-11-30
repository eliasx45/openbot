// Fork (docs/fork/FEATURES.md, WP-VIEWS): the saved views' UI on an in-memory planner that runs the real view
// runner: the Views page (list and an open view in each layout), page tabs with temporary edits, the note block.
import type {
  PlannerApplyResult,
  PlannerChangedEvent,
  PlannerEvent,
  PlannerOp,
  PlannerTask,
  PlannerView,
} from "@openbot/contracts/planner";
import { plannerAddDays, plannerLocalDate } from "@openbot/contracts/planner-task-groups";
import {
  type PlannerViewSpec,
  type PlannerViewTemplate,
  plannerViewRun,
  plannerViewTemplate,
  runPlannerView,
} from "@openbot/contracts/planner-views";
import type { PlannerTaskAgent } from "@openbot/ui/features/planner/planner-tasks-model";
import type { PlannerViewsHost } from "@openbot/ui/features/planner/planner-views-model";
import { ViewBlock } from "@openbot/ui/features/planner/ViewBlock";
import { ViewsPage } from "@openbot/ui/features/planner/ViewsPage";
import { ViewTabs } from "@openbot/ui/features/planner/ViewTabs";
import { createSignal } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { STORY_AGENTS } from "./fixtures";

const AGENTS: PlannerTaskAgent[] = STORY_AGENTS.slice(0, 4).map((agent) => ({
  id: agent.id,
  name: agent.name,
  avatar: agent,
}));
const WORDS = ["Draft", "Review", "Ship", "Call", "Plan", "Fix", "Write", "Book"];
const THINGS = ["report", "invoice", "slides", "export bug", "newsletter", "flight", "contract"];
const AT = "2026-11-29T09:00:00.000Z";

function fakeTasks(count: number, today: string): PlannerTask[] {
  return Array.from({ length: count }, (_, index): PlannerTask => {
    const kind = index % 10;
    const bot = AGENTS[index % AGENTS.length]?.id ?? "chief";
    return {
      id: `view-task-${index}`,
      title: `${WORDS[index % WORDS.length]} ${THINGS[(index * 3) % THINGS.length]} ${index + 1}`,
      status: kind === 8 ? "done" : kind === 7 ? "waiting" : kind < 2 ? "inbox" : "todo",
      priority: index % 7 === 0 ? 3 : index % 5 === 0 ? 2 : 0,
      ...(kind >= 2 && kind < 7 ? { due: { date: plannerAddDays(today, (index % 9) - 2) } } : {}),
      tags: index % 3 === 0 ? ["work"] : index % 4 === 0 ? ["home"] : [],
      order: index,
      owner: { kind: "user" },
      assignees: index % 4 === 0 ? [bot] : [],
      drafts:
        index % 6 === 0
          ? [
              {
                id: `d${index}`,
                taskId: `view-task-${index}`,
                kind: "draft",
                agentId: bot,
                state: "ready",
                startedAt: AT,
              },
            ]
          : index % 6 === 3
            ? [
                {
                  id: `d${index}`,
                  taskId: `view-task-${index}`,
                  kind: "draft",
                  agentId: bot,
                  state: "running",
                  startedAt: AT,
                },
              ]
            : [],
      links: [],
      source: index % 6 === 0 ? "agent" : "ui",
      createdBy: { kind: "user" },
      createdAt: AT,
      updatedAt: AT,
    };
  });
}

function fakeEvents(today: string): PlannerEvent[] {
  return [
    ["Standup", 0, "09:30", "09:45"],
    ["Design review", 0, "14:00", "15:00"],
    ["Dentist", 2, "10:00", "11:00"],
  ].map(([title, days, start, end], index) => ({
    id: `view-event-${index}`,
    title: String(title),
    start: `${plannerAddDays(today, Number(days))}T${start}`,
    end: `${plannerAddDays(today, Number(days))}T${end}`,
    allDay: false,
    attendees: [],
    owner: { kind: "user" },
    links: [],
    source: "ui",
    createdBy: { kind: "user" },
    createdAt: AT,
    updatedAt: AT,
  }));
}

function savedView(
  id: string,
  name: string,
  spec: Omit<PlannerViewSpec, "name" | "scope">,
  order: number,
): PlannerView {
  return {
    ...spec,
    id,
    name,
    scope: "global",
    order,
    owner: { kind: "user" },
    links: [],
    source: "ui",
    createdBy: { kind: "user" },
    createdAt: AT,
    updatedAt: AT,
  };
}

const TEMPLATES: [PlannerViewTemplate, string][] = [
  ["today", "Today"],
  ["this_week", "This week"],
  ["waiting_on_bots", "Waiting on bots"],
  ["drafts_to_review", "Drafts to review"],
  ["overdue", "Overdue"],
];

/** An in-memory planner that runs the real view runner. */
function storyHost(count: number) {
  const today = plannerLocalDate();
  let tasks = fakeTasks(count, today);
  const events = fakeEvents(today);
  const [views, setViews] = createSignal<PlannerView[]>(
    TEMPLATES.map(([template, name], index) =>
      savedView(`view-${template}`, name, plannerViewTemplate(template), index),
    ),
  );
  const listeners = new Set<(event: PlannerChangedEvent) => void>();
  let revision = 0;
  const emit = () => {
    revision += 1;
    for (const listener of listeners)
      listener({
        type: "planner-changed",
        revision,
        changeId: `c${revision}`,
        proposalId: null,
        groupId: null,
        refs: [],
      });
  };
  const applied = (): PlannerApplyResult => ({
    status: "applied",
    change: {
      id: `c${revision}`,
      seq: revision,
      at: AT,
      actor: { kind: "user" },
      groupId: "story",
      op: { kind: "batch", ops: [] },
      inverse: { kind: "batch", ops: [] },
      summary: "",
      refs: [],
      undoable: true,
    },
    refs: [],
  });
  const apply = (op: PlannerOp) => {
    if (op.kind === "complete")
      tasks = tasks.map((task) => (task.id === op.id ? { ...task, status: op.done ? "done" : "todo" } : task));
    if (op.kind === "update" && op.entity === "view")
      setViews((list) =>
        list.map((view) => (view.id === op.id ? { ...view, name: op.patch.name ?? view.name } : view)),
      );
    if (op.kind === "delete" && op.entity === "view")
      setViews((list) => list.filter((view) => !op.ids.includes(view.id)));
    queueMicrotask(emit);
    return applied();
  };
  const host: PlannerViewsHost = {
    listViews: async () => views(),
    runView: async (input) => {
      const view = input.view ?? views().find((entry) => entry.id === input.id);
      if (!view)
        return {
          viewId: input.id ?? null,
          missing: true,
          today,
          total: 0,
          groups: [],
          rows: [],
          offset: 0,
          more: false,
        };
      const result = runPlannerView(view, { tasks, events }, { today, bots: AGENTS.map((agent) => agent.id) });
      return {
        ...plannerViewRun(result, { viewId: input.id ?? null, offset: input.offset, limit: input.limit }),
        tags: ["home", "work"],
      };
    },
    apply: async (op) => apply(op),
    onChanged: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    today: () => today,
  };
  return { host, views, setViews };
}

function PageStory(props: { count: number; open?: string; layout?: PlannerViewSpec["layout"] }) {
  const { host, views, setViews } = storyHost(props.count);
  if (props.layout) setViews((list) => list.map((view) => ({ ...view, layout: props.layout ?? view.layout })));
  const [open, setOpen] = createSignal<string | null>(props.open ?? null);
  return (
    <div style={{ height: "100vh" }}>
      <ViewsPage
        host={host}
        views={views()}
        loaded
        agents={AGENTS}
        openId={open()}
        onOpen={setOpen}
        actions={{
          onCreate: async () => null,
          onSave: () => undefined,
          onSaveAsNew: async () => null,
          onRename: (view, name) => void host.apply({ kind: "update", entity: "view", id: view.id, patch: { name } }),
          onDuplicate: async () => null,
          onDelete: (view) => void host.apply({ kind: "delete", entity: "view", ids: [view.id] }),
          onToggleTask: (task, done) => void host.apply({ kind: "complete", id: task.id, done }),
          onOpenItem: () => undefined,
        }}
      />
    </div>
  );
}

function TabsStory(props: { dirty: boolean }) {
  const [active, setActive] = createSignal<string | null>("view-today");
  return (
    <div style={{ padding: "24px" }}>
      <ViewTabs
        defaultLabel="All"
        tabs={TEMPLATES.map(([template, name]) => ({
          id: `view-${template}`,
          name,
          icon: plannerViewTemplate(template).icon,
        }))}
        active={active()}
        dirty={props.dirty}
        onSelect={setActive}
        onAdd={() => undefined}
        onRename={() => undefined}
        onDuplicate={() => undefined}
        onDelete={() => undefined}
        onSave={() => undefined}
        onSaveAsNew={() => undefined}
        onRevert={() => undefined}
      />
    </div>
  );
}

function BlockStory(props: { viewId: string }) {
  const { host } = storyHost(80);
  return (
    <div style={{ padding: "32px", "max-width": "720px" }}>
      <ViewBlock
        host={host}
        viewId={props.viewId}
        title="Old view"
        agents={AGENTS}
        onOpenItem={() => undefined}
        onOpenView={() => undefined}
        onPick={() => undefined}
        onRemove={() => undefined}
      />
    </div>
  );
}

const meta = {
  title: "Planner/Saved views",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const ViewsList: Story = { render: () => <PageStory count={60} /> };
export const TodayView: Story = { render: () => <PageStory count={60} open="view-today" /> };
export const ThisWeekGrouped: Story = { render: () => <PageStory count={60} open="view-this_week" /> };
export const WaitingOnBots: Story = { render: () => <PageStory count={60} open="view-waiting_on_bots" /> };
export const Cards: Story = { render: () => <PageStory count={60} open="view-this_week" layout="cards" /> };
export const Table: Story = { render: () => <PageStory count={60} open="view-this_week" layout="table" /> };
export const Board: Story = { render: () => <PageStory count={60} open="view-this_week" layout="board" /> };
export const FiveThousandTasks: Story = { render: () => <PageStory count={5_000} open="view-this_week" /> };
export const Tabs: Story = { render: () => <TabsStory dirty={false} /> };
export const TabsWithUnsavedEdits: Story = { render: () => <TabsStory dirty /> };
export const NoteBlock: Story = { render: () => <BlockStory viewId="view-drafts_to_review" /> };
export const NoteBlockDeletedView: Story = { render: () => <BlockStory viewId="gone" /> };
