// Fork (WP-HABITS): fake habits with history and a fake month for the stories and the page tests.
import type { PlannerHabitEntry, PlannerRepeatRule, PlannerTask } from "@openbot/contracts/planner";
import {
  habitAddDays,
  habitAnchor,
  habitOccurrences,
  habitStats,
  type PlannerHabit,
  type PlannerHabitList,
  type PlannerMonthStats,
  plannerStatDelta,
} from "@openbot/contracts/planner-habits";

export const HABITS_TODAY = "2026-11-27"; // a Friday

function task(id: string, title: string, rule: PlannerRepeatRule, due: string, extra: Partial<PlannerTask> = {}) {
  return {
    id,
    title,
    status: "todo",
    priority: 0,
    tags: [],
    order: 1,
    assignees: [],
    drafts: [],
    owner: { kind: "user" },
    links: [],
    source: "ui",
    createdBy: { kind: "user" },
    createdAt: `${rule.start ?? "2026-09-01"}T08:00:00.000Z`,
    updatedAt: `${HABITS_TODAY}T08:00:00.000Z`,
    repeat: rule,
    due: { date: due },
    ...extra,
  } satisfies PlannerTask;
}

/** Every due day from the start until yesterday, done unless `skip` says so; today too when `doneToday`. */
function history(
  habit: PlannerTask,
  skip: (index: number, date: string) => boolean,
  doneToday = false,
): PlannerHabitEntry[] {
  const rule = habit.repeat;
  if (!rule) return [];
  const days = habitOccurrences(rule, habitAnchor(habit), rule.start ?? "2026-09-01", habitAddDays(HABITS_TODAY, -1));
  const entries = days
    .filter((date, index) => !skip(index, date))
    .map((date) => ({ date, at: `${date}T07:30:00.000Z` }));
  return doneToday ? [...entries, { date: HABITS_TODAY, at: `${HABITS_TODAY}T07:30:00.000Z` }] : entries;
}

export interface HabitFixture {
  list: PlannerHabitList;
  history: Map<string, PlannerHabitEntry[]>;
}

function listOf(entries: readonly [PlannerTask, PlannerHabitEntry[]][]): HabitFixture {
  const habits: PlannerHabit[] = entries.map(([habit, log]) => ({
    task: habit,
    stats: habitStats(habit, log, HABITS_TODAY),
  }));
  return {
    list: {
      today: HABITS_TODAY,
      habits,
      dueToday: habits.filter((habit) => habit.stats.state === "due" || habit.stats.state === "overdue").length,
      doneToday: habits.filter((habit) => habit.stats.doneToday).length,
    },
    history: new Map(entries.map(([habit, log]) => [habit.id, log])),
  };
}

export function fixtureHabits(): HabitFixture {
  const pushups = task(
    "h-pushups",
    "Pushups ×100",
    { every: "day", interval: 1, start: "2026-10-01", habit: { target: 100, remindAt: "07:30" } },
    HABITS_TODAY,
    {
      tags: ["Health"],
      due: { date: HABITS_TODAY, time: "07:30" },
    },
  );
  const stretch = task(
    "h-stretch",
    "Stretch",
    { every: "week", interval: 1, weekdays: [1, 2, 3, 4, 5], start: "2026-10-05" },
    "2026-11-30",
    {
      tags: ["Health"],
    },
  );
  const water = task(
    "h-water",
    "Water the plants",
    { every: "week", interval: 1, weekdays: [1, 4], start: "2026-09-03" },
    "2026-11-26",
    {
      tags: ["Home"],
    },
  );
  const rent = task(
    "h-rent",
    "Pay rent",
    { every: "month", interval: 1, monthDay: 1, start: "2026-09-01" },
    "2026-12-01",
    {
      tags: ["Home"],
    },
  );
  const read = task(
    "h-read",
    "Read 20 pages",
    { every: "day", interval: 1, start: "2026-11-01", habit: { agentCanComplete: true } },
    HABITS_TODAY,
  );
  const course = task(
    "h-course",
    "Spanish course",
    { every: "day", interval: 1, start: "2026-09-10", count: 30 },
    "2026-10-09",
    {
      status: "done",
      completedAt: "2026-10-09T09:00:00.000Z",
    },
  );
  return listOf([
    [pushups, history(pushups, (index) => index % 9 === 4)],
    [stretch, history(stretch, (index) => index === 12, true)],
    [water, history(water, (index, date) => index % 6 === 5 || date === "2026-11-26")],
    [rent, history(rent, () => false)],
    [read, history(read, (_, date) => date === "2026-11-25" || date === "2026-11-19")],
    [course, history(course, (_, date) => date > "2026-10-09")],
  ]);
}

/** Many habits, each with two years of history (the stories' and tests' big case). */
export function fixtureManyHabits(count: number): HabitFixture {
  const entries: [PlannerTask, PlannerHabitEntry[]][] = [];
  for (let index = 0; index < count; index += 1) {
    const rule: PlannerRepeatRule =
      index % 3 === 0
        ? { every: "day", interval: 1, start: "2024-11-27" }
        : index % 3 === 1
          ? { every: "week", interval: 1, weekdays: [1, 2, 3, 4, 5], start: "2024-11-27" }
          : { every: "week", interval: 1, weekdays: [1, 3, 5], start: "2024-11-27" };
    const habit = task(`h-${index}`, `Habit ${index + 1}`, rule, HABITS_TODAY, {
      tags: [`Area ${index % 5}`],
      order: index,
    });
    entries.push([habit, history(habit, (day) => (day + index) % 7 === 3)]);
  }
  return listOf(entries);
}

export function fixtureMonthStats(): PlannerMonthStats {
  const days = Array.from({ length: 30 }, (_, index) => {
    const date = `2026-11-${String(index + 1).padStart(2, "0")}`;
    const past = date <= HABITS_TODAY;
    return {
      date,
      created: past ? (index * 7) % 5 : 0,
      completed: past ? (index * 3) % 6 : 0,
      habits: past ? 2 + (index % 4) : 0,
      events: past ? index % 3 : 0,
    };
  });
  const tile = (
    key: PlannerMonthStats["tiles"][number]["key"],
    unit: "count" | "percent",
    value: number,
    previous: number,
  ) => ({
    key,
    unit,
    value,
    previous,
    delta: plannerStatDelta(value, previous),
  });
  return {
    month: "2026-11",
    from: "2026-11-01",
    to: "2026-11-30",
    through: HABITS_TODAY,
    tiles: [
      tile("tasksCreated", "count", 64, 52),
      tile("tasksCompleted", "count", 71, 80),
      tile("doneOnTime", "percent", 82, 75),
      tile("events", "count", 23, 23),
      tile("notesCreated", "count", 9, 6),
      tile("habitRate", "percent", 80, 72),
    ],
    days,
    highlights: {
      busiestDay: { date: "2026-11-18", count: 9 },
      bestWeekday: { weekday: 2, count: 31 },
      bestStreak: { taskId: "h-pushups", title: "Pushups ×100", streak: 12 },
      bestHabit: { taskId: "h-rent", title: "Pay rent", percent: 100 },
    },
    bots: [
      {
        agentId: "agent-chief",
        tasksClosed: 14,
        habitsTicked: 6,
        analysesRun: 9,
        draftsAccepted: 5,
        draftsDiscarded: 1,
        draftsOpen: 2,
      },
      {
        agentId: "agent-scout",
        tasksClosed: 3,
        habitsTicked: 0,
        analysesRun: 12,
        draftsAccepted: 2,
        draftsDiscarded: 4,
        draftsOpen: 0,
      },
    ],
  };
}
