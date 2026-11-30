import type { PlannerTask, PlannerTaskInput } from "@openbot/contracts/planner";
import { plannerAddDays, plannerLocalDate } from "@openbot/contracts/planner-task-groups";
import { PlannerTasksView } from "@openbot/ui/features/planner/PlannerTasksView";
import {
  DEFAULT_PLANNER_TASKS_VIEW,
  type PlannerTaskAgent,
  type PlannerTaskRun,
  type PlannerTasksViewState,
  plannerApplyLocal,
} from "@openbot/ui/features/planner/planner-tasks-model";
import { createMemo, createSignal, untrack } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { memoryNotesHost } from "../src/features/planner/notes-memory-host";
import { STORY_AGENTS } from "./fixtures";

const AGENTS: PlannerTaskAgent[] = STORY_AGENTS.slice(0, 4).map((agent) => ({
  id: agent.id,
  name: agent.name,
  avatar: agent,
}));
const WORDS = ["Draft", "Review", "Ship", "Call", "Plan", "Fix", "Write", "Book"];
const THINGS = ["report", "invoice", "slides", "export bug", "newsletter", "flight", "contract"];
const TAGS = ["work", "home", "filmcraft"];

function fakeTasks(count: number, today: string): PlannerTask[] {
  const at = new Date().toISOString();
  return Array.from({ length: count }, (_, index): PlannerTask => {
    const kind = index % 10;
    const status =
      kind === 8 ? "done" : kind === 7 ? "waiting" : kind < 2 ? "inbox" : kind === 6 ? "in_progress" : "todo";
    return {
      id: `story-task-${index}`,
      title: `${WORDS[index % WORDS.length]} ${THINGS[(index * 3) % THINGS.length]} ${index + 1}`,
      status,
      priority: index % 7 === 0 ? 3 : index % 5 === 0 ? 2 : index % 4 === 0 ? 1 : 0,
      ...(kind >= 2 && kind < 6 ? { due: { date: plannerAddDays(today, (index % 9) - 2) } } : {}),
      ...(kind === 9 ? { due: { period: "someday" as const } } : {}),
      ...(status === "waiting" ? { waitUntil: plannerAddDays(today, 1) } : {}),
      ...(index % 11 === 3 && index > 3 ? { parentId: `story-task-${index - 1}` } : {}),
      tags: index % 3 === 0 ? [TAGS[index % TAGS.length] ?? "work"] : [],
      order: index,
      owner: { kind: "user" },
      assignees: index % 4 === 0 ? [AGENTS[index % AGENTS.length]?.id ?? "chief"] : [],
      drafts: [],
      links: [],
      source: index % 6 === 0 ? "agent" : "ui",
      createdBy: { kind: "user" },
      createdAt: at,
      updatedAt: at,
      ...(status === "done" ? { completedAt: at } : {}),
    };
  });
}

function TasksStory(props: {
  count: number;
  view?: Partial<PlannerTasksViewState>;
  selectFirst?: boolean;
  blockNote?: boolean;
}) {
  const notesHost = untrack(() => props.blockNote) ? memoryNotesHost() : undefined;
  const today = plannerLocalDate();
  const [tasks, setTasks] = createSignal<ReadonlyMap<string, PlannerTask>>(
    new Map(
      fakeTasks(props.count, today).map((task) => [
        task.id,
        task.id === "story-task-4"
          ? { ...task, notes: "A plain note from before the block editor.\n- [ ] stays text" }
          : task,
      ]),
    ),
  );
  const [view, setView] = createSignal<PlannerTasksViewState>({ ...DEFAULT_PLANNER_TASKS_VIEW, ...props.view });
  const [selected, setSelected] = createSignal<string | null>(props.selectFirst ? "story-task-4" : null);
  const list = createMemo(() => [...tasks().values()]);
  const runs: PlannerTaskRun[] = [
    {
      key: "run-1",
      kind: "chat",
      agentId: AGENTS[0]?.id ?? "chief",
      threadId: "t1",
      title: "Plan the launch",
      state: "done",
    },
    {
      key: "run-2",
      kind: "draft",
      agentId: AGENTS[1]?.id ?? "research",
      threadId: "t2",
      title: "Draft by Research",
      state: "running",
    },
  ];
  const create = async (item: PlannerTaskInput) => {
    const id = `story-new-${tasks().size}`;
    const at = new Date().toISOString();
    const task: PlannerTask = {
      id,
      title: item.title,
      priority: item.priority ?? 0,
      tags: item.tags ?? [],
      assignees: item.assignees ?? [],
      ...(item.due ? { due: item.due } : {}),
      ...(item.parentId ? { parentId: item.parentId } : {}),
      ...(item.waitUntil ? { waitUntil: item.waitUntil } : {}),
      status: item.status ?? "inbox",
      order: tasks().size + 1,
      owner: { kind: "user" },
      drafts: [],
      links: [],
      source: "ui",
      createdBy: { kind: "user" },
      createdAt: at,
      updatedAt: at,
    };
    setTasks((current) => new Map(current).set(id, task));
    return id;
  };
  return (
    <div style={{ height: "100vh" }}>
      <PlannerTasksView
        tasks={list()}
        loaded
        today={today}
        agents={AGENTS}
        view={view()}
        onView={setView}
        selectedId={selected()}
        onSelect={setSelected}
        runs={selected() ? runs : []}
        onApply={(op) => {
          const next = new Map(tasks());
          if (plannerApplyLocal(next, op)) setTasks(next);
        }}
        onCreate={create}
        onOpenRun={() => undefined}
        notesHost={notesHost}
      />
    </div>
  );
}

const meta = {
  title: "Planner/Tasks page",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const List: Story = { render: () => <TasksStory count={60} /> };
export const Board: Story = { render: () => <TasksStory count={60} view={{ layout: "board" }} /> };
export const BoardByOwnerBot: Story = {
  render: () => <TasksStory count={60} view={{ layout: "board", groupBy: "owner" }} />,
};
export const BoardByStatus: Story = {
  render: () => <TasksStory count={60} view={{ layout: "board", groupBy: "status" }} />,
};
export const Table: Story = { render: () => <TasksStory count={60} view={{ layout: "table" }} /> };
export const FilterBar: Story = { render: () => <TasksStory count={60} view={{ pills: true }} /> };
export const DetailPane: Story = { render: () => <TasksStory count={60} selectFirst /> };
export const DetailPaneBlockNote: Story = { render: () => <TasksStory count={60} selectFirst blockNote /> };
export const FiveThousandTasks: Story = { render: () => <TasksStory count={5_000} /> };
export const Empty: Story = { render: () => <TasksStory count={0} /> };
