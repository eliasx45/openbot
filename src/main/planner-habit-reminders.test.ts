// Fork (WP-HABITS): habit reminders fire at their minute on the habit's days, once a day, never late.
import type { PlannerTask } from "@openbot/contracts/planner";
import { type HabitStats, habitStats, type PlannerHabitList } from "@openbot/contracts/planner-habits";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dueHabitReminders, startPlannerHabitReminders } from "./planner-habit-reminders";

function habit(id: string, remindAt: string | undefined, weekdays = [1, 2, 3, 4, 5]): PlannerTask {
  return {
    id,
    title: id,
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
    createdAt: "2026-11-01T08:00:00.000Z",
    updatedAt: "2026-11-01T08:00:00.000Z",
    due: { date: "2026-11-27" },
    repeat: {
      every: "week",
      interval: 1,
      weekdays,
      start: "2026-11-02",
      ...(remindAt ? { habit: { remindAt } } : {}),
    },
  };
}

function list(...tasks: PlannerTask[]): PlannerHabitList {
  return {
    today: "2026-11-27",
    dueToday: tasks.length,
    doneToday: 0,
    habits: tasks.map((task) => ({ task, stats: habitStats(task, [], "2026-11-27") satisfies HabitStats })),
  };
}

const at = (time: string, date = "2026-11-27") => new Date(`${date}T${time}:00`);

afterEach(() => vi.useRealTimers());

describe("habit reminders", () => {
  it("picks habits whose time passed since the last check, on their days only", () => {
    const habits = list(
      habit("gym", "07:30"),
      habit("read", "21:00"),
      habit("weekend", "07:30", [0, 6]),
      habit("none", undefined),
    );
    expect(dueHabitReminders(habits, at("07:29"), at("07:30"), new Set()).map((entry) => entry.task.id)).toEqual([
      "gym",
    ]);
    expect(dueHabitReminders(habits, at("07:30"), at("07:31"), new Set())).toEqual([]);
    expect(dueHabitReminders(habits, at("07:29"), at("07:30"), new Set(["gym@2026-11-27"]))).toEqual([]);
  });

  it("notifies once at the minute, not when off, and not late after a sleep", () => {
    vi.useFakeTimers();
    let now = at("07:29");
    const notify = vi.fn();
    let enabled = true;
    const stop = startPlannerHabitReminders({
      habits: () => list(habit("gym", "07:30"), habit("read", "07:45")),
      enabled: () => enabled,
      notify,
      now: () => now,
    });
    now = at("07:30");
    vi.advanceTimersByTime(20_000);
    vi.advanceTimersByTime(20_000);
    expect(notify.mock.calls.map(([entry]) => entry.task.id)).toEqual(["gym"]);
    enabled = false;
    now = at("07:45");
    // A 15-minute jump is a sleep: nothing late.
    vi.advanceTimersByTime(20_000);
    expect(notify).toHaveBeenCalledTimes(1);
    stop();
  });
});
