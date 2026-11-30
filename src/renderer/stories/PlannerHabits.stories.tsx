// Fork (docs/fork/FEATURES.md "Habits and Analytics", WP-HABITS): the Habits page (rows, the detail pane with
// its history strip, the repeat editor) and the Analytics page, on fake data.
import type { PlannerRepeatRule } from "@openbot/contracts/planner";
import { AnalyticsPage, type AnalyticsPageProps } from "@openbot/ui/features/planner/AnalyticsPage";
import { HabitsPage, type HabitsPageProps } from "@openbot/ui/features/planner/HabitsPage";
import type { HabitGroupBy } from "@openbot/ui/features/planner/habits-model";
import { RepeatEditor } from "@openbot/ui/features/planner/RepeatEditor";
import { createSignal } from "solid-js";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import {
  fixtureHabits,
  fixtureManyHabits,
  fixtureMonthStats,
  type HabitFixture,
} from "../src/features/planner/habits-fixtures";
import { requireFixture, STORY_AGENTS } from "./fixtures";

const chief = requireFixture(STORY_AGENTS[0], "Story agent 0");

function HabitsStory(props: { fixture: HabitFixture; selected?: string; groupBy?: HabitGroupBy; tag?: string }) {
  const [groupBy, setGroupBy] = createSignal<HabitGroupBy>(props.groupBy ?? "date");
  const [tag, setTag] = createSignal<string | null>(props.tag ?? null);
  const [selected, setSelected] = createSignal<string | null>(props.selected ?? null);
  const [day, setDay] = createSignal<string | null>(null);
  const [end, setEnd] = createSignal("2026-11-29");
  const base: Omit<HabitsPageProps, "groupBy" | "tag" | "selectedId" | "history" | "stripEnd" | "selectedDay"> = {
    list: props.fixture.list,
    onGroupBy: setGroupBy,
    onTag: setTag,
    onSelect: (id) => {
      setSelected(id);
      setDay(null);
    },
    onStrip: setEnd,
    onSelectDay: setDay,
    onToggle: fn(),
    onToggleDay: fn(),
    onCreate: fn(),
    onRename: fn(),
    onSaveRule: fn(),
  };
  return (
    <div style={{ height: "720px" }}>
      <HabitsPage
        {...base}
        groupBy={groupBy()}
        tag={tag()}
        selectedId={selected()}
        history={selected() ? (props.fixture.history.get(selected() ?? "") ?? []) : null}
        stripEnd={end()}
        selectedDay={day()}
      />
    </div>
  );
}

const meta = {
  title: "Planner/Habits",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const Habits: Story = { render: () => <HabitsStory fixture={fixtureHabits()} /> };

export const WithDetail: Story = { render: () => <HabitsStory fixture={fixtureHabits()} selected="h-pushups" /> };

export const GroupedByTag: Story = { render: () => <HabitsStory fixture={fixtureHabits()} groupBy="tag" /> };

export const Ungrouped: Story = { render: () => <HabitsStory fixture={fixtureHabits()} groupBy="none" /> };

export const Empty: Story = {
  render: () => (
    <HabitsStory
      fixture={{ list: { today: "2026-11-27", habits: [], dueToday: 0, doneToday: 0 }, history: new Map() }}
    />
  ),
};

/** 500 habits with two years of history each: the list is virtual. */
export const ManyHabits: Story = { render: () => <HabitsStory fixture={fixtureManyHabits(500)} /> };

function EditorStory(props: { rule: PlannerRepeatRule | undefined }) {
  const [anchor, setAnchor] = createSignal<HTMLElement>();
  return (
    <div style={{ padding: "40px" }}>
      <span ref={setAnchor}>Anchor</span>
      <RepeatEditor open anchor={anchor()} rule={props.rule} onSave={fn()} onStop={fn()} onClose={fn()} />
    </div>
  );
}

export const RepeatEditorNew: Story = { render: () => <EditorStory rule={undefined} /> };

export const RepeatEditorWeekdays: Story = {
  render: () => (
    <EditorStory
      rule={{ every: "week", interval: 1, weekdays: [1, 2, 3, 4, 5], habit: { target: 100, remindAt: "07:30" } }}
    />
  ),
};

function analyticsProps(): AnalyticsPageProps {
  return {
    stats: fixtureMonthStats(),
    month: "2026-11",
    thisMonth: "2026-11",
    bot: (agentId) => (agentId === "agent-chief" ? { name: chief.name, agent: chief } : { name: "Scout" }),
    onMonth: fn(),
    onShift: fn(),
  };
}

export const Analytics: Story = {
  render: () => (
    <div style={{ height: "900px" }}>
      <AnalyticsPage {...analyticsProps()} />
    </div>
  ),
};

export const AnalyticsEmptyMonth: Story = {
  render: () => {
    const stats = fixtureMonthStats();
    return (
      <div style={{ height: "900px" }}>
        <AnalyticsPage
          {...analyticsProps()}
          stats={{
            ...stats,
            tiles: stats.tiles.map((tile) => ({ ...tile, value: tile.unit === "percent" ? null : 0, delta: null })),
            days: stats.days.map((day) => ({ ...day, created: 0, completed: 0, habits: 0, events: 0 })),
            highlights: { busiestDay: null, bestWeekday: null, bestStreak: null, bestHabit: null },
            bots: [],
          }}
        />
      </div>
    );
  },
};
