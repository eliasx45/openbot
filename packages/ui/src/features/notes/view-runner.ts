/**
 * Fork (WP-NOTES): what a View block shows. A saved view runs through WP-VIEWS' runner when the host has one
 * (`host.runView`); until then (or for the built-in views) the block maps the view's query onto
 * `planner.listTasks` itself. Built-in views work without any saved view, so `/view` is useful on day one.
 */
import {
  isPlannerView,
  type PlannerItem,
  type PlannerTask,
  type PlannerTaskQuery,
  type PlannerViewQuery,
} from "@openbot/contracts/planner";
import type { AppTextKey } from "@openbot/i18n";
import type { NotesHost } from "./notes-host";

const VIEW_PAGE = 200;

export interface BuiltinView {
  id: string;
  label: AppTextKey;
  query: (today: string) => PlannerTaskQuery;
}

function addDays(date: string, days: number): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

export const BUILTIN_VIEWS: readonly BuiltinView[] = [
  { id: "builtin:today", label: "app.notes.viewToday", query: (today) => ({ dueTo: today }) },
  { id: "builtin:overdue", label: "app.notes.viewOverdue", query: (today) => ({ overdueOn: today }) },
  {
    id: "builtin:upcoming",
    label: "app.notes.viewUpcoming",
    query: (today) => ({ dueFrom: addDays(today, 1), dueTo: addDays(today, 7) }),
  },
  { id: "builtin:inbox", label: "app.notes.viewInbox", query: () => ({ status: ["inbox"] }) },
  { id: "builtin:open", label: "app.notes.viewOpen", query: () => ({}) },
  { id: "builtin:done", label: "app.notes.viewDone", query: () => ({ status: ["done"] }) },
];

export function builtinView(id: string): BuiltinView | undefined {
  return BUILTIN_VIEWS.find((view) => view.id === id);
}

function viewQueryToTasks(query: PlannerViewQuery, today: string): PlannerTaskQuery {
  const tasks: PlannerTaskQuery = {};
  if (query.status?.length) tasks.status = query.status;
  if (query.includeDone) tasks.includeDone = true;
  if (query.due?.overdue) tasks.overdueOn = today;
  if (query.due?.none) tasks.noDue = true;
  if (query.due?.fromDays !== undefined) tasks.dueFrom = addDays(today, query.due.fromDays);
  if (query.due?.toDays !== undefined) tasks.dueTo = addDays(today, query.due.toDays);
  const [tag] = query.tags ?? [];
  if (tag) tasks.tag = tag;
  const [owner] = query.owners ?? [];
  if (owner) tasks.owner = owner;
  const [assignee] = query.assignees ?? [];
  if (assignee) tasks.assignee = assignee;
  if (query.text) tasks.text = query.text;
  return tasks;
}

export type ViewRun =
  | { status: "ready"; tasks: PlannerTask[]; more: boolean }
  | { status: "missing" }
  | { status: "failed"; message: string };

function isTask(item: PlannerItem): item is PlannerTask {
  return "drafts" in item;
}

export async function runNoteView(host: NotesHost, viewId: string): Promise<ViewRun> {
  try {
    const today = host.today();
    const builtin = builtinView(viewId);
    if (builtin) {
      const page = await host.listTasks({ ...builtin.query(today), limit: VIEW_PAGE });
      return { status: "ready", tasks: page.tasks, more: page.next !== null };
    }
    const fromRunner = await host.runView?.(viewId, VIEW_PAGE);
    if (fromRunner) return { status: "ready", tasks: fromRunner.filter(isTask), more: fromRunner.length >= VIEW_PAGE };
    const [view] = await host.items([{ entity: "view", id: viewId }]);
    if (!view || view.trashedAt || !isPlannerView(view)) return { status: "missing" };
    const page = await host.listTasks({ ...viewQueryToTasks(view.query, today), limit: VIEW_PAGE });
    return { status: "ready", tasks: page.tasks, more: page.next !== null };
  } catch (error) {
    return { status: "failed", message: error instanceof Error ? error.message : String(error) };
  }
}
