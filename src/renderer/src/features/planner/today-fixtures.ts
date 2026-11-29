// Fork (docs/fork/FEATURES.md #151, WP-TODAY): a fake Today for stories and tests.

import type { PlannerAgenda, PlannerEvent, PlannerTask } from "@openbot/contracts/planner";
import type { PlannerWeek } from "@openbot/contracts/planner-today";

export const FIXTURE_TODAY = "2026-11-25";
const FIXTURE_YESTERDAY = "2026-11-24";

let next = 0;

function fixtureTask(input: {
  title: string;
  status?: PlannerTask["status"];
  priority?: PlannerTask["priority"];
  due?: PlannerTask["due"];
  tags?: string[];
  repeat?: PlannerTask["repeat"];
}): PlannerTask {
  next += 1;
  return {
    id: `task-${next}`,
    owner: { kind: "user" },
    links: [],
    source: "ui",
    createdBy: { kind: "user" },
    createdAt: "2026-11-20T09:00:00.000Z",
    updatedAt: "2026-11-20T09:00:00.000Z",
    title: input.title,
    status: input.status ?? "todo",
    priority: input.priority ?? 0,
    tags: input.tags ?? [],
    order: next,
    assignees: [],
    drafts: [],
    ...(input.due ? { due: input.due } : {}),
    ...(input.repeat ? { repeat: input.repeat } : {}),
  };
}

function fixtureEvent(title: string, start: string, end: string, allDay = false): PlannerEvent {
  next += 1;
  return {
    id: `event-${next}`,
    owner: { kind: "user" },
    links: [],
    source: "ui",
    createdBy: { kind: "user" },
    createdAt: "2026-11-20T09:00:00.000Z",
    updatedAt: "2026-11-20T09:00:00.000Z",
    title,
    start,
    end,
    allDay,
    attendees: [],
  };
}

/** The day of Woday's screenshot: 2 events, 1 habit, 2 important, 1 left from yesterday and 1 important. */
export function fixtureDay(): { agenda: PlannerAgenda; done: PlannerTask[]; week: PlannerWeek } {
  const overdue = [
    fixtureTask({ title: "Pick up dry cleaning", due: { date: FIXTURE_YESTERDAY } }),
    fixtureTask({
      title: "Send the Q3 report to finance",
      due: { date: FIXTURE_YESTERDAY, time: "15:00" },
      priority: 3,
    }),
  ];
  const due = [
    fixtureTask({
      title: "Review Mark's pull request",
      due: { date: FIXTURE_TODAY, time: "17:00" },
      priority: 3,
      status: "in_progress",
      tags: ["work"],
    }),
    fixtureTask({
      title: "Reply to Anna about the kickoff",
      due: { date: FIXTURE_TODAY, time: "16:00" },
      priority: 3,
      tags: ["work"],
    }),
    fixtureTask({
      title: "Pushups ×100",
      due: { date: FIXTURE_TODAY, time: "07:30" },
      repeat: { every: "day", interval: 1 },
      tags: ["fitness"],
    }),
  ];
  const done = [fixtureTask({ title: "Make pasta for dinner", due: { date: FIXTURE_TODAY }, status: "done" })];
  const events = [
    fixtureEvent("Design review · Anna", `${FIXTURE_TODAY}T10:00`, `${FIXTURE_TODAY}T11:00`),
    fixtureEvent("Dinner with Pete", `${FIXTURE_TODAY}T19:00`, `${FIXTURE_TODAY}T21:00`),
  ];
  return {
    agenda: {
      from: FIXTURE_TODAY,
      to: FIXTURE_TODAY,
      overdue,
      due,
      undated: 4,
      inbox: 3,
      events,
      counts: { due: 3, tasks: 0, habits: 1, important: 2, overdue: 2, overdueImportant: 1, events: 2, done: 1 },
    },
    done,
    week: {
      from: "2026-11-26",
      to: "2026-11-29",
      tasks: [
        fixtureTask({ title: "Book the meeting room", due: { date: "2026-11-27" } }),
        fixtureTask({ title: "Read last year's brief", due: { period: "week" } }),
      ],
      more: 0,
    },
  };
}
