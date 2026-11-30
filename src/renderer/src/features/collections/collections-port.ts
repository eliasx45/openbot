import type { CollectionLinkType, SharedTablesChangedEvent } from "@openbot/contracts/collections";
import { LOCAL_SERVER_ID } from "@openbot/contracts/ipc";
import type { CollectionLink } from "@openbot/ui/features/collections/collection-model";
import { onScopedAgentEvent } from "../../agent-event-hub";

export type CollectionsApi = typeof window.openbot.collections;

export function collectionsApi(): CollectionsApi {
  return window.openbot.collections;
}

export function onSharedTablesChanged(listener: (event: SharedTablesChangedEvent) => void): () => void {
  return onScopedAgentEvent(window.openbot.agent, (scoped) => {
    if (scoped.serverId === LOCAL_SERVER_ID && scoped.event.type === "shared-tables-changed") listener(scoped.event);
  });
}

function localDay(offset = 0): string {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export async function searchPlannerLinks(
  type: Exclude<CollectionLinkType, "relation">,
  text: string,
): Promise<CollectionLink[]> {
  const planner = window.openbot.planner;
  const query = text.trim();
  if (query.length > 0) {
    const entity = type === "tasks" ? "task" : type === "events" ? "event" : "note";
    const hits = await planner.search({ text: query, entities: [entity], limit: 20 });
    return hits.map((hit) => ({ id: hit.id, title: hit.title }));
  }
  if (type === "tasks") {
    const page = await planner.listTasks({ limit: 20 });
    return page.tasks.map((task) => ({ id: task.id, title: task.title }));
  }
  if (type === "events") {
    const events = await planner.listEvents({ from: localDay(-7), to: localDay(60) });
    return events.slice(0, 20).map((event) => ({ id: event.id, title: event.title }));
  }
  return [];
}
