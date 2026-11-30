// Fork (docs/fork/FEATURES.md, WP-UNDO): mounts the window's one undo manager (WorkspaceShell) with the bots'
// names for toasts and "Open" for a step: the Tasks page for a task, the Calendar on the item's day for an
// event, the Collections page for a table.
import type { UndoStep } from "@openbot/contracts/app-undo";
import { onSettled } from "solid-js";
import { useAgents } from "../agents/agents-context";
import { usePlannerPreview } from "../planner/planner-preview-preference";
import { useWindowPage } from "../window/window-page-context";
import { installAppUndo } from "./app-undo";
import { requestCollectionOpen, requestPlannerOpen } from "./undo-open";

export function useAppUndo(): void {
  const { agentList } = useAgents();
  const preview = usePlannerPreview();
  const windowPage = useWindowPage();
  const open = (step: UndoStep) => {
    if (step.source === "collections") {
      if (step.table) requestCollectionOpen(step.table);
      windowPage.openPlannerPage("collections", null);
      return;
    }
    const ref = step.refs[0];
    if (!ref) return;
    if (ref.entity === "event") {
      void window.openbot.planner.items([ref]).then(([item]) => {
        requestPlannerOpen(ref, item && "start" in item ? item.start.slice(0, 10) : undefined);
        windowPage.openPlannerPage("calendar", null);
      });
      return;
    }
    requestPlannerOpen(ref);
    windowPage.openPlannerPage(
      ref.entity === "note" ? "notes" : ref.entity === "view" ? "views" : "planner-tasks",
      null,
    );
  };
  onSettled(() =>
    installAppUndo({
      agents: () => agentList().map((agent) => ({ id: agent.id, name: agent.name, avatar: agent })),
      enabled: preview,
      open,
    }),
  );
}
