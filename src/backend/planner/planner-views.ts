// Fork (docs/fork/FEATURES.md, WP-VIEWS): saved views in the backend. Views are planner items (`planner_views`,
// written only through `PlannerStore.apply`); this runs one over the store's records with the shared runner
// (`runPlannerView`), so `plan_run_view`, the Views page, a note's view block and the Tasks tab agree.
import type { PlannerView } from "@openbot/contracts/planner";
import {
  missingPlannerViewRun,
  type PlannerViewContext,
  type PlannerViewData,
  type PlannerViewResult,
  type PlannerViewRun,
  type PlannerViewRunInput,
  type PlannerViewSpec,
  plannerViewRun,
  plannerViewTags,
  plannerViewTypes,
  runPlannerView,
} from "@openbot/contracts/planner-views";
import type { PlannerStore } from "./planner-store";

function plannerFolderViews(store: PlannerStore): Map<string, PlannerView> {
  return new Map(store.listViews({ scope: "folder" }).map((view) => [view.id, view]));
}

/** The records a view needs: every task (done ones too), and events and notes only when it looks at them. */
function plannerViewData(store: PlannerStore, spec: Pick<PlannerViewSpec, "query">): PlannerViewData {
  const types = plannerViewTypes(spec.query);
  return {
    tasks: types.has("task") ? store.all("task") : [],
    events: types.has("event") ? store.all("event") : [],
    notes: types.has("note") ? store.all("note") : [],
  };
}

export function plannerSavedView(store: PlannerStore, id: string): PlannerView | null {
  const item = store.get("view", id);
  return item && "query" in item && !item.trashedAt ? item : null;
}

export function runPlannerViewSpec(
  store: PlannerStore,
  spec: PlannerViewSpec,
  context: Omit<PlannerViewContext, "folders">,
): PlannerViewResult {
  return runPlannerView(spec, plannerViewData(store, spec), { ...context, folders: plannerFolderViews(store) });
}

/** `planner:run-view`: a saved view by id, or an unsaved spec (temporary edits), one page of rows. */
export function runPlannerViewRequest(
  store: PlannerStore,
  input: PlannerViewRunInput,
  timezone?: string,
): PlannerViewRun {
  const today = input.today ?? store.today(timezone);
  const saved = input.id === undefined ? null : plannerSavedView(store, input.id);
  if (input.id !== undefined && !saved && !input.view) return missingPlannerViewRun(input.id, today);
  const spec = input.view ?? saved;
  if (!spec) return missingPlannerViewRun(input.id ?? "", today);
  const data = plannerViewData(store, spec);
  const result = runPlannerView(spec, data, { today, folders: plannerFolderViews(store) });
  const run = plannerViewRun(result, { viewId: saved?.id ?? null, offset: input.offset, limit: input.limit });
  return (input.offset ?? 0) === 0 ? { ...run, tags: plannerViewTags(data).slice(0, 500) } : run;
}
