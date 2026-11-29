import type { PlannerPage } from "@openbot/contracts/planner";
import { CalendarDays, ChartColumn, Eye, Flame, ListTodo, NotebookPen, Sun, TableIcon } from "@openbot/ui";

export const PLANNER_RAIL_PAGES = [
  { id: "today", label: "app.rail.today", icon: Sun },
  { id: "planner-tasks", label: "app.rail.plannerTasks", icon: ListTodo },
  { id: "calendar", label: "app.rail.calendar", icon: CalendarDays },
  { id: "habits", label: "app.rail.habits", icon: Flame },
  { id: "analytics", label: "app.rail.analytics", icon: ChartColumn },
  { id: "notes", label: "app.rail.notes", icon: NotebookPen },
  { id: "collections", label: "app.rail.collections", icon: TableIcon },
  { id: "views", label: "app.rail.views", icon: Eye },
] as const satisfies readonly { id: PlannerPage; label: string; icon: unknown }[];

export function plannerRailPage(page: PlannerPage) {
  const found = PLANNER_RAIL_PAGES.find((entry) => entry.id === page);
  if (!found) throw new Error(`Unknown planner page ${page}.`);
  return found;
}
