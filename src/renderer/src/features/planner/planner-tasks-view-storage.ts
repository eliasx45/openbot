import { PLANNER_PRIORITIES, PLANNER_SOURCES } from "@openbot/contracts/planner";
import {
  DEFAULT_PLANNER_TASK_FILTER,
  PLANNER_TASK_GROUP_BYS,
  PLANNER_TASK_LAYOUTS,
  PLANNER_TASK_SHOWS,
  PLANNER_TASK_SORTS,
} from "@openbot/contracts/planner-task-groups";
import {
  DEFAULT_PLANNER_TASKS_VIEW,
  type PlannerTasksViewState,
} from "@openbot/ui/features/planner/planner-tasks-model";
import { z } from "zod";

const STORAGE_KEY = "openbot:fork-planner-tasks-view";
const text = z.string().max(200);

const filterSchema = z.object({
  show: z.enum(PLANNER_TASK_SHOWS).catch(DEFAULT_PLANNER_TASK_FILTER.show),
  priorities: z
    .array(z.union(PLANNER_PRIORITIES.map((priority) => z.literal(priority))))
    .max(4)
    .catch([]),
  tags: z.array(text).max(200).catch([]),
  owners: z.array(text).max(200).catch([]),
  sources: z.array(z.enum(PLANNER_SOURCES)).max(PLANNER_SOURCES.length).catch([]),
  includeDone: z.boolean().catch(true),
  text: text.catch(""),
});

const viewSchema = z.object({
  layout: z.enum(PLANNER_TASK_LAYOUTS).catch(DEFAULT_PLANNER_TASKS_VIEW.layout),
  groupBy: z.enum(PLANNER_TASK_GROUP_BYS).catch(DEFAULT_PLANNER_TASKS_VIEW.groupBy),
  sort: z.enum(PLANNER_TASK_SORTS).catch(DEFAULT_PLANNER_TASKS_VIEW.sort),
  filter: filterSchema.catch(DEFAULT_PLANNER_TASK_FILTER),
  collapsed: z.array(text).max(200).catch(DEFAULT_PLANNER_TASKS_VIEW.collapsed),
  pills: z.boolean().catch(false),
});

export function readPlannerTasksView(): PlannerTasksViewState {
  try {
    const parsed = viewSchema.safeParse(JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}"));
    return parsed.success ? parsed.data : DEFAULT_PLANNER_TASKS_VIEW;
  } catch {
    return DEFAULT_PLANNER_TASKS_VIEW;
  }
}

export function savePlannerTasksView(view: PlannerTasksViewState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(view));
  } catch {}
}
