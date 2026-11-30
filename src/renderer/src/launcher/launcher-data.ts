// Fork (docs/fork/FEATURES.md, "⌥Space launcher", WP-LAUNCHER): what each launcher tab lists, read from the
// planner through the same queries as the agent tools (`plan_agenda`, `plan_list_tasks`, `plan_list_events`,
// `plan_search`). Every list is capped, so a planner with thousands of tasks costs the same as a small one; the
// rest is one click away on the planner page ("All tasks").

import type { PlannerEvent, PlannerNote, PlannerSearchHit, PlannerTask } from "@openbot/contracts/planner";
import type { LauncherOpenItem, LauncherTab } from "@openbot/contracts/planner-launcher";
import { plannerAddDays } from "@openbot/contracts/planner-today";

/** Rows per group; more opens the planner page. */
const LAUNCHER_GROUP_LIMIT = 30;
/** Rows of one day in the Calendar tab; more opens the day in the Calendar. */
const LAUNCHER_DAY_LIMIT = 120;

export type LauncherRowData =
  | { kind: "task"; key: string; task: PlannerTask; late: boolean }
  | { kind: "event"; key: string; event: PlannerEvent }
  | { kind: "note"; key: string; note: PlannerNote }
  | { kind: "hit"; key: string; hit: PlannerSearchHit }
  | { kind: "more"; key: string; label: string; item: LauncherOpenItem };

export interface LauncherGroup {
  key: string;
  label: string | null;
  rows: LauncherRowData[];
  /** Shown when the group is empty. */
  empty?: string | undefined;
}

export interface LauncherLabels {
  events: string;
  overdue: string;
  today: string;
  next: string;
  inbox: string;
  recent: string;
  planner: string;
  allTasks: string;
  allDay: string;
  emptyToday: string;
  emptyTasks: string;
  emptyDay: string;
  emptyNotes: string;
  day: (date: string) => string;
}

export interface LauncherPlannerPort {
  agenda: (query: { date?: string; days?: number }) => Promise<{
    overdue: PlannerTask[];
    due: PlannerTask[];
    events: PlannerEvent[];
  }>;
  listTasks: (query: {
    overdueOn?: string;
    dueFrom?: string;
    dueTo?: string;
    noDue?: boolean;
    limit?: number;
  }) => Promise<{ tasks: PlannerTask[]; next: string | null }>;
  listEvents: (query: { from: string; to: string }) => Promise<PlannerEvent[]>;
  calendar: (query: { from: string; to: string }) => Promise<{ events: PlannerEvent[]; tasks: PlannerTask[] }>;
  search: (query: { text: string; limit?: number }) => Promise<PlannerSearchHit[]>;
  recentNotes: () => Promise<PlannerNote[]>;
}

const taskRow = (task: PlannerTask, late = false): LauncherRowData => ({
  kind: "task",
  key: `task:${task.id}`,
  task,
  late,
});
const eventRow = (event: PlannerEvent): LauncherRowData => ({ kind: "event", key: `event:${event.id}`, event });

function eventsInOrder(events: readonly PlannerEvent[]): PlannerEvent[] {
  return [...events].sort(
    (left, right) =>
      Number(right.allDay) - Number(left.allDay) ||
      left.start.localeCompare(right.start) ||
      left.id.localeCompare(right.id),
  );
}

/** Tasks by time of day (timed first), then importance, then title. */
function tasksInOrder(tasks: readonly PlannerTask[]): PlannerTask[] {
  return [...tasks].sort(
    (left, right) =>
      (left.due?.time ?? "99:99").localeCompare(right.due?.time ?? "99:99") ||
      right.priority - left.priority ||
      left.order - right.order ||
      left.title.localeCompare(right.title),
  );
}

function more(group: string, count: number, labels: LauncherLabels): LauncherRowData[] {
  return count > LAUNCHER_GROUP_LIMIT
    ? [{ kind: "more", key: `more:${group}`, label: labels.allTasks, item: { kind: "page", page: "planner-tasks" } }]
    : [];
}

/** Today: today's events, then overdue, then today's tasks (Woday's launcher). */
export async function loadToday(
  port: LauncherPlannerPort,
  today: string,
  labels: LauncherLabels,
): Promise<LauncherGroup[]> {
  const agenda = await port.agenda({ date: today, days: 1 });
  const groups: LauncherGroup[] = [];
  const events = eventsInOrder(agenda.events);
  if (events.length > 0)
    groups.push({ key: "events", label: labels.events, rows: events.slice(0, LAUNCHER_GROUP_LIMIT).map(eventRow) });
  if (agenda.overdue.length > 0)
    groups.push({
      key: "overdue",
      label: labels.overdue,
      rows: [
        ...agenda.overdue.slice(0, LAUNCHER_GROUP_LIMIT).map((task) => taskRow(task, true)),
        ...more("overdue", agenda.overdue.length, labels),
      ],
    });
  groups.push({
    key: "today",
    label: labels.today,
    rows: [
      ...tasksInOrder(agenda.due)
        .slice(0, LAUNCHER_GROUP_LIMIT)
        .map((task) => taskRow(task)),
      ...more("today", agenda.due.length, labels),
    ],
    empty: groups.length === 0 ? labels.emptyToday : undefined,
  });
  return groups.filter((group) => group.rows.length > 0 || group.empty !== undefined);
}

/** Tasks: overdue, today, the next two weeks, and the Inbox (no date). */
export async function loadTasks(
  port: LauncherPlannerPort,
  today: string,
  labels: LauncherLabels,
): Promise<LauncherGroup[]> {
  const limit = LAUNCHER_GROUP_LIMIT + 1;
  const [overdue, due, next, inbox] = await Promise.all([
    port.listTasks({ overdueOn: today, limit }),
    port.listTasks({ dueFrom: today, dueTo: today, limit }),
    port.listTasks({ dueFrom: plannerAddDays(today, 1), dueTo: plannerAddDays(today, 14), limit }),
    port.listTasks({ noDue: true, limit }),
  ]);
  const group = (key: string, label: string, tasks: PlannerTask[], late = false, sort = true): LauncherGroup => ({
    key,
    label,
    rows: [
      ...(sort ? tasksInOrder(tasks) : tasks).slice(0, LAUNCHER_GROUP_LIMIT).map((task) => taskRow(task, late)),
      ...more(key, tasks.length, labels),
    ],
  });
  const groups = [
    group("overdue", labels.overdue, overdue.tasks, true),
    group("today", labels.today, due.tasks),
    group("next", labels.next, next.tasks, false, false),
    group(
      "inbox",
      labels.inbox,
      inbox.tasks.filter((task) => task.status !== "done"),
    ),
  ].filter((entry) => entry.rows.length > 0);
  return groups.length > 0 ? groups : [{ key: "empty", label: null, rows: [], empty: labels.emptyTasks }];
}

/** Events: one day's events (the day strip picks the day). */
export async function loadEvents(
  port: LauncherPlannerPort,
  day: string,
  labels: LauncherLabels,
): Promise<LauncherGroup[]> {
  const events = eventsInOrder(await port.listEvents({ from: day, to: day }));
  return [
    {
      key: "events",
      label: labels.day(day),
      rows: events.slice(0, LAUNCHER_GROUP_LIMIT).map(eventRow),
      empty: labels.emptyDay,
    },
  ];
}

export interface LauncherMonthData {
  month: string;
  events: PlannerEvent[];
  tasks: PlannerTask[];
}

function monthRange(month: string): { from: string; to: string } {
  const [year = 2000, number = 1] = month.split("-").map(Number);
  const last = new Date(Date.UTC(year, number, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}

export async function loadMonth(port: LauncherPlannerPort, month: string): Promise<LauncherMonthData> {
  const range = await port.calendar(monthRange(month));
  return { month, events: range.events, tasks: range.tasks };
}

/** The days of the month that have an event or a task (the grid's dots). */
export function markedDays(data: LauncherMonthData): Set<string> {
  const marked = new Set<string>();
  const { from, to } = monthRange(data.month);
  for (const event of data.events) {
    let day = event.start.slice(0, 10) < from ? from : event.start.slice(0, 10);
    const last = event.end.slice(0, 10) > to ? to : event.end.slice(0, 10);
    for (let guard = 0; day <= last && guard < 32; guard += 1) {
      marked.add(day);
      day = plannerAddDays(day, 1);
    }
  }
  for (const task of data.tasks) {
    const date = task.due?.date;
    if (date && date >= from && date <= to && task.due?.period === undefined) marked.add(date);
  }
  return marked;
}

/** Calendar: the picked day's events and tasks, in time order. */
export function calendarDay(data: LauncherMonthData, day: string, labels: LauncherLabels): LauncherGroup[] {
  const events = eventsInOrder(
    data.events.filter((event) => event.start.slice(0, 10) <= day && event.end.slice(0, 10) >= day),
  );
  const tasks = tasksInOrder(data.tasks.filter((task) => task.due?.date === day && task.due.period === undefined));
  const rows = [...events.map(eventRow), ...tasks.map((task) => taskRow(task))];
  return [
    {
      key: "day",
      label: labels.day(day),
      rows: [
        ...rows.slice(0, LAUNCHER_DAY_LIMIT),
        ...(rows.length > LAUNCHER_DAY_LIMIT
          ? [
              {
                kind: "more" as const,
                key: "more:day",
                label: labels.allDay,
                item: { kind: "day" as const, date: day },
              },
            ]
          : []),
      ],
      empty: labels.emptyDay,
    },
  ];
}

export async function loadNotes(port: LauncherPlannerPort, labels: LauncherLabels): Promise<LauncherGroup[]> {
  const notes = await port.recentNotes();
  return [
    {
      key: "recent",
      label: labels.recent,
      rows: notes.map((note) => ({ kind: "note", key: `note:${note.id}`, note })),
      empty: labels.emptyNotes,
    },
  ];
}

export async function loadPlannerHits(
  port: LauncherPlannerPort,
  text: string,
  labels: LauncherLabels,
): Promise<LauncherGroup[]> {
  if (text.trim() === "") return [];
  const hits = await port.search({ text: text.trim(), limit: 8 });
  const rows = hits
    .filter((hit) => hit.entity !== "view")
    .map((hit): LauncherRowData => ({ kind: "hit", key: `hit:${hit.entity}:${hit.id}`, hit }));
  return rows.length > 0 ? [{ key: "planner", label: labels.planner, rows }] : [];
}

/** Where opening a planner row brings the main window. */
export function openItemOf(row: LauncherRowData, today: string): LauncherOpenItem | null {
  switch (row.kind) {
    case "task":
      return { kind: "task", id: row.task.id };
    case "event":
      return { kind: "event", id: row.event.id, date: row.event.start.slice(0, 10) };
    case "note":
      return { kind: "note", id: row.note.id };
    case "hit":
      if (row.hit.entity === "task") return { kind: "task", id: row.hit.id };
      if (row.hit.entity === "note") return { kind: "note", id: row.hit.id };
      if (row.hit.entity === "event") return { kind: "event", id: row.hit.id, date: today };
      return null;
    case "more":
      return row.item;
  }
}

/** The tabs whose rows can change when the planner changes. */
export const PLANNER_TABS: ReadonlySet<LauncherTab> = new Set([
  "today",
  "tasks",
  "events",
  "calendar",
  "notes",
  "search",
]);

type RowOf<Kind extends LauncherRowData["kind"]> = Extract<LauncherRowData, { kind: Kind }>;

export const taskRowOf = (row: LauncherRowData): RowOf<"task"> | null => (row.kind === "task" ? row : null);
export const eventRowOf = (row: LauncherRowData): RowOf<"event"> | null => (row.kind === "event" ? row : null);
export const noteRowOf = (row: LauncherRowData): RowOf<"note"> | null => (row.kind === "note" ? row : null);
export const hitRowOf = (row: LauncherRowData): RowOf<"hit"> | null => (row.kind === "hit" ? row : null);
export const moreRowOf = (row: LauncherRowData): RowOf<"more"> | null => (row.kind === "more" ? row : null);
