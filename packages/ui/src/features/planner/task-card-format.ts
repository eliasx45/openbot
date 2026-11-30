import type { PlannerDue, PlannerPriority, PlannerTask, TaskDraft } from "@openbot/contracts/planner";

/** Fork (docs/fork/FEATURES.md #150): the words on a task card, without the i18n layer (keys are passed in). */

function dayDiff(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export type DueLabel =
  | { kind: "today" | "tomorrow" | "yesterday" | "someday"; overdue: boolean; time?: string }
  | { kind: "date"; text: string; overdue: boolean; time?: string };

/** "Today", "Tomorrow", "Fri 4 Dec" (and the year when it is not this year), with the time if set. */
export function plannerDueLabel(due: PlannerDue | undefined, today: string, locale?: string): DueLabel | null {
  if (!due) return null;
  if (due.period === "someday" && !due.date) return { kind: "someday", overdue: false };
  if (!due.date) return null;
  const diff = dayDiff(today, due.date);
  const overdue = diff < 0;
  const time = due.time ? { time: due.time } : {};
  if (diff === 0) return { kind: "today", overdue, ...time };
  if (diff === 1) return { kind: "tomorrow", overdue, ...time };
  if (diff === -1) return { kind: "yesterday", overdue, ...time };
  const date = new Date(`${due.date}T12:00:00Z`);
  const sameYear = due.date.slice(0, 4) === today.slice(0, 4);
  const text = new Intl.DateTimeFormat(locale, {
    weekday: diff > 0 && diff < 7 ? "short" : undefined,
    day: "numeric",
    month: "short",
    year: sameYear ? undefined : "numeric",
    timeZone: "UTC",
  }).format(date);
  return { kind: "date", text, overdue, ...time };
}

export const PRIORITY_KEYS = {
  1: "app.plannerTask.priorityLow",
  2: "app.plannerTask.priorityMedium",
  3: "app.plannerTask.priorityHigh",
} as const satisfies Record<Exclude<PlannerPriority, 0>, string>;

export function plannerPriorityKey(priority: PlannerPriority) {
  return priority === 0 ? null : PRIORITY_KEYS[priority];
}

/** Minutes as "45 min", "1 h 30 min", "2 d". */
export function plannerEstimate(minutes: number | undefined): string | null {
  if (minutes === undefined || !Number.isFinite(minutes) || minutes <= 0) return null;
  if (minutes < 60) return `${Math.round(minutes)} min`;
  if (minutes < 60 * 24) {
    const hours = Math.floor(minutes / 60);
    const rest = Math.round(minutes % 60);
    return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
  }
  return `${Math.round(minutes / (60 * 24))} d`;
}

/** The newest analysis of the task by its assigned bot (or by anyone when no bot is assigned). */
export function plannerAnalysis(task: PlannerTask): TaskDraft | undefined {
  const assignee = task.assignees[0];
  const analyses = task.drafts.filter((draft) => draft.kind === "analysis" && draft.state !== "discarded");
  return (
    analyses.filter((draft) => draft.agentId === assignee).at(-1) ??
    (assignee === undefined ? analyses.at(-1) : undefined)
  );
}

export function plannerDrafts(task: PlannerTask): TaskDraft[] {
  return task.drafts.filter((draft) => draft.kind === "draft");
}

export function draftActive(draft: TaskDraft): boolean {
  return draft.state === "queued" || draft.state === "running";
}
