// Fork (docs/fork/FEATURES.md, "⌥Space launcher", WP-LAUNCHER): the main window's side of the launcher.
// - An item opened in the launcher comes forward here: a task opens its pane on the Tasks page, an event or a
//   day its day in the Calendar, a note the Notes page, a bot, message, channel or routine its chat, and an
//   action or setting runs from the main window's own ⌘K sources (`useGlobalSearchSources`).
// - The launcher is a planner surface: Settings › General › Planner (preview) turns its hotkey on and off.

import type { LauncherOpenItem } from "@openbot/contracts/planner-launcher";
import { createEffect, onSettled } from "solid-js";
import { usePlannerPreview } from "../features/planner/planner-preview-preference";
import { useServers } from "../features/servers/servers-context";
import { requestPlannerOpen } from "../features/undo/undo-open";
import { useWindowPage } from "../features/window/window-page-context";
import { useGlobalSearchSources } from "../global-search-sources";
import { useNavigation } from "../navigation";

export function LauncherBridge() {
  const navigation = useNavigation();
  const windowPage = useWindowPage();
  const { servers } = useServers();
  const sources = useGlobalSearchSources(
    () => false,
    () => servers().length > 0,
  );
  const plannerPreview = usePlannerPreview();
  const api = typeof window === "undefined" ? undefined : window.openbot?.launcher;

  createEffect(plannerPreview, (on) => {
    void api?.configure({ plannerPreview: on }).catch(() => undefined);
  });

  const eventDate = async (id: string, fallback: string): Promise<string> => {
    const [event] = await window.openbot.planner.items([{ entity: "event", id }]).catch(() => []);
    return event && "start" in event ? event.start.slice(0, 10) : fallback;
  };

  const open = (item: LauncherOpenItem) => {
    switch (item.kind) {
      case "task":
        requestPlannerOpen({ entity: "task", id: item.id });
        windowPage.openPlannerPage("planner-tasks", null);
        return;
      case "event":
        void eventDate(item.id, item.date).then((date) => {
          requestPlannerOpen({ entity: "event", id: item.id }, date);
          windowPage.openPlannerPage("calendar", null);
        });
        return;
      case "day":
        // Calendar reads only the day of a request.
        requestPlannerOpen({ entity: "event", id: `day:${item.date}` }, item.date);
        windowPage.openPlannerPage("calendar", null);
        return;
      case "note":
        requestPlannerOpen({ entity: "note", id: item.id });
        windowPage.openPlannerPage("notes", null);
        return;
      case "page":
        windowPage.openPlannerPage(item.page, null);
        return;
      case "agent":
        windowPage.showAgents();
        navigation.selectAgent(item.agentId);
        return;
      case "thread":
        windowPage.showAgents();
        navigation.selectAgent(item.agentId, item.agentTaskId);
        return;
      case "message":
        windowPage.showAgents();
        navigation.selectGlobalSearchMessage(item.agentId, item.messageId);
        return;
      case "channel":
        windowPage.showAgents();
        sources.openChannel(item.channelId);
        return;
      case "routine":
        sources.selectRoutine({ id: item.routineId, name: item.name, agentId: item.agentId, detail: "" });
        return;
      case "search-action":
        sources
          .actions()
          .find((action) => action.id === item.id)
          ?.run();
        return;
    }
  };

  onSettled(() => api?.onItemOpened(open));
  return null;
}
