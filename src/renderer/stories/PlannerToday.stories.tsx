// Fork (docs/fork/FEATURES.md #151, WP-TODAY): the Today page with a fake day, and the chat's item cards.
import type { PlannerTask } from "@openbot/contracts/planner";
import {
  type PlannerCarryOverTarget,
  plannerCarryOverChips,
  plannerSummaryChips,
} from "@openbot/contracts/planner-today";
import { type PlannerCardItem, PlannerItemCards } from "@openbot/ui/features/planner/PlannerItemCards";
import { TodayPage, type TodayPageProps, todayTargets } from "@openbot/ui/features/planner/TodayPage";
import { carryOverTargets, stripDays } from "@openbot/ui/features/planner/today-agenda";
import { createSignal } from "solid-js";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { FIXTURE_TODAY, fixtureDay } from "../src/features/planner/today-fixtures";
import { requireFixture, STORY_AGENTS } from "./fixtures";

const chief = requireFixture(STORY_AGENTS[0], "Story agent 0");
const day = fixtureDay();
const label = (to: PlannerCarryOverTarget) => (to === "someday" ? "Move all to Someday" : `Move all to ${to}`);

function baseProps(): TodayPageProps {
  return {
    today: FIXTURE_TODAY,
    selected: FIXTURE_TODAY,
    strip: stripDays(FIXTURE_TODAY, 14),
    agenda: day.agenda,
    done: day.done,
    week: day.week,
    summary: {
      lead: "Good afternoon, you have",
      empty: "Good afternoon, nothing is planned yet.",
      chips: plannerSummaryChips(day.agenda.counts),
    },
    reveal: true,
    carry: {
      title: "From yesterday you still have",
      chips: plannerCarryOverChips(day.agenda.counts),
      tasks: day.agenda.overdue,
      total: day.agenda.counts.overdue,
      moveAllLabel: "Move all to today",
      moveOneLabel: (task: PlannerTask) => `Move ${task.title} to today`,
      targets: todayTargets(FIXTURE_TODAY, carryOverTargets(FIXTURE_TODAY, "2026-11-26"), label),
    },
    plate: null,
    busy: false,
    doneIds: new Set(),
    bots: [
      { agentId: chief.id, name: chief.name, agent: chief, activity: "working", worked: 3, waiting: [] },
      {
        agentId: "agent-scout",
        name: "Scout",
        activity: "idle",
        worked: 2,
        waiting: [
          { taskId: "t-1", title: "Plan the launch", kind: "analysis" },
          { taskId: "t-2", title: "Draft the newsletter", kind: "draft" },
        ],
      },
    ],
    briefings: [
      { kind: "morning", on: true },
      { kind: "evening", on: false },
      { kind: "weekly", on: false },
    ],
    briefingBusy: false,
    briefingBot: chief.id,
    botChoices: [{ id: chief.id, name: chief.name }],
    agentName: () => undefined,
    onSelect: fn(),
    onShiftStrip: fn(),
    onMoveAll: fn(),
    onMoveOne: fn(),
    onHide: fn(),
    onToggle: fn(),
    onAdd: fn(),
    onOpenBot: fn(),
    onBriefing: fn(),
    onBriefingBot: fn(),
  };
}

/** A live page: picking a day moves the red tile (the content stays the fixture's). */
function LiveToday(props: TodayPageProps) {
  const [selected, setSelected] = createSignal(props.selected);
  return (
    <main class="today-page-scroll" style={{ height: "100vh" }}>
      <TodayPage
        {...props}
        selected={selected()}
        agenda={{ ...day.agenda, from: selected() }}
        onSelect={(date) => {
          setSelected(date);
          props.onSelect(date);
        }}
      />
    </main>
  );
}

const meta = {
  title: "Planner/Today",
  component: TodayPage,
  render: (args) => <LiveToday {...args} />,
  args: baseProps(),
  parameters: { layout: "fullscreen", a11y: { test: "error" } },
} satisfies Meta<typeof TodayPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Today: Story = {};

export const StillOnYourPlate: Story = {
  args: {
    carry: null,
    plate: {
      title: "Still on your plate today",
      chips: plannerSummaryChips({ ...day.agenda.counts, events: 0 }),
      tasks: day.agenda.due,
      total: day.agenda.counts.due,
      moveAllLabel: "Move all to tomorrow",
      moveOneLabel: (task: PlannerTask) => `Move ${task.title} to tomorrow`,
      targets: todayTargets(FIXTURE_TODAY, carryOverTargets(FIXTURE_TODAY, "2026-11-27"), label),
    },
  },
};

export const EmptyDay: Story = {
  args: {
    agenda: {
      ...day.agenda,
      overdue: [],
      due: [],
      events: [],
      counts: { due: 0, tasks: 0, habits: 0, important: 0, overdue: 0, overdueImportant: 0, events: 0, done: 0 },
    },
    done: [],
    carry: null,
    summary: { lead: "Good morning, you have", empty: "Good morning, nothing is planned yet.", chips: [] },
    bots: [],
    week: { ...day.week, tasks: [] },
  },
};

const cardItems: PlannerCardItem[] = [
  ...day.agenda.events.map(
    (event): PlannerCardItem => ({ ref: { entity: "event", id: event.id }, kind: "event", event }),
  ),
  ...day.agenda.due.map((task): PlannerCardItem => ({ ref: { entity: "task", id: task.id }, kind: "task", task })),
  { ref: { entity: "task", id: "gone" }, kind: "missing" },
];

export const ChatItemCards: StoryObj<typeof PlannerItemCards> = {
  render: () => (
    <main style={{ width: "min(560px, 100vw)", padding: "var(--openbot-space-4)" }}>
      <PlannerItemCards title="Today" state="ready" items={cardItems} count={cardItems.length} onToggle={fn()} />
    </main>
  ),
};
