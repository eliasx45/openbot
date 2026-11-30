// Fork (docs/fork/FEATURES.md, WP-VIEWS): the Views page in the window (replaces the stub): every saved view, and
// an open view as its own page. A task opens in the Tasks page's detail pane, an event on the Calendar, a note on
// the Notes page.
import type { PlannerViewEntry } from "@openbot/contracts/planner-views";
import type { PlannerTaskAgent } from "@openbot/ui/features/planner/planner-tasks-model";
import { ViewsPage } from "@openbot/ui/features/planner/ViewsPage";
import { currentText } from "@openbot/ui/text";
import { createMemo } from "solid-js";
import { playTaskCompletionSound } from "../../completion-sound";
import { useAgents } from "../agents/agents-context";
import { createPageHeaderFrame } from "../window/page-header-frame";
import { useWindowPage } from "../window/window-page-context";
import {
  createPlannerView,
  deletePlannerView,
  desktopPlannerViewsHost,
  duplicatePlannerView,
  openPlannerViewWhereItLives,
  plannerNewViewSpec,
  plannerOpenViewId,
  plannerSavedViews,
  requestPlannerTask,
  savePlannerView,
  setPlannerOpenViewId,
  updatePlannerView,
} from "./planner-views-port";

export function plannerOpenEntry(
  entry: PlannerViewEntry,
  openPage: (page: "planner-tasks" | "calendar" | "notes") => void,
): void {
  if (entry.entity === "task") {
    requestPlannerTask(entry.item.id);
    openPage("planner-tasks");
  } else openPage(entry.entity === "event" ? "calendar" : "notes");
}

export function PlannerViewsPage() {
  const host = desktopPlannerViewsHost();
  const saved = plannerSavedViews();
  const windowPage = useWindowPage();
  const { agentList } = useAgents();
  const frame = createPageHeaderFrame();
  const agents = createMemo((): PlannerTaskAgent[] =>
    agentList().map((agent) => ({ id: agent.id, name: agent.name, avatar: agent })),
  );
  return (
    <ViewsPage
      host={host}
      views={saved.views()}
      loaded={saved.loaded()}
      agents={agents()}
      openId={plannerOpenViewId()}
      onOpen={(id) => {
        const view = id ? saved.views().find((entry) => entry.id === id) : undefined;
        // A page tab opens on its page; global, folder and tag views open here.
        if (view && view.scope === "page")
          openPlannerViewWhereItLives(view, (page) => windowPage.openPlannerPage(page, null));
        else setPlannerOpenViewId(id);
      }}
      frame={frame()}
      actions={{
        onCreate: (from) => createPlannerView(plannerNewViewSpec(from, {})),
        onSave: (view, draft) => void savePlannerView(view, draft),
        onSaveAsNew: (draft) =>
          createPlannerView({ ...draft, name: currentText().t("app.planner.views.copyName", { name: draft.name }) }),
        onRename: (view, name) => void updatePlannerView(view, { name }),
        onDuplicate: duplicatePlannerView,
        onDelete: (view) => {
          if (plannerOpenViewId() === view.id) setPlannerOpenViewId(null);
          void deletePlannerView(view);
        },
        onToggleTask: (task, done) => {
          if (done) playTaskCompletionSound();
          void host.apply({ kind: "complete", id: task.id, done });
        },
        onOpenItem: (entry) => plannerOpenEntry(entry, (page) => windowPage.openPlannerPage(page, null)),
      }}
    />
  );
}
