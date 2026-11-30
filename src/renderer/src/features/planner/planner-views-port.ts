// Fork (docs/fork/FEATURES.md, WP-VIEWS): saved views on the desktop: the host the view surfaces talk to
// (`window.openbot.planner`, actor = the user), one live list of views shared by the sidebar, the tabs and the
// Views page, the view writes (each its own undo group; Delete shows an Undo toast), and the requests that
// open a view, a task or an event on its page.
import { LOCAL_SERVER_ID } from "@openbot/contracts/ipc";
import type { PlannerChangedEvent, PlannerPage, PlannerView, PlannerViewPatch } from "@openbot/contracts/planner";
import { plannerLocalDate } from "@openbot/contracts/planner-task-groups";
import {
  type PlannerViewSpec,
  type PlannerViewTemplate,
  plannerBlankView,
  plannerViewPatch,
  plannerViewSpec,
  plannerViewTemplate,
} from "@openbot/contracts/planner-views";
import type { PlannerViewsHost } from "@openbot/ui/features/planner/planner-views-model";
import { VIEW_TEMPLATE_LABEL } from "@openbot/ui/features/planner/planner-views-model";
import { currentText } from "@openbot/ui/text";
import { createRoot, createSignal } from "solid-js";
import { actionToast } from "../../action-toast";
import { onScopedAgentEvent } from "../../agent-event-hub";

export function desktopPlannerViewsHost(): PlannerViewsHost {
  const api = () => window.openbot.planner;
  return {
    listViews: () => api().listViews({}),
    runView: (input) => api().runView(input),
    apply: (op, groupId) => api().apply({ op, ...(groupId ? { groupId } : {}) }),
    onChanged(listener: (event: PlannerChangedEvent) => void) {
      return onScopedAgentEvent(window.openbot.agent, (scoped) => {
        if (scoped.serverId === LOCAL_SERVER_ID && scoped.event.type === "planner-changed") listener(scoped.event);
      });
    },
    today: () => plannerLocalDate(),
  };
}

/* ------------------------------------------------------------ one live list */

const [views, setViews] = createRoot(() => createSignal<PlannerView[]>([]));
const [viewsLoaded, setViewsLoaded] = createRoot(() => createSignal(false));
let listening = false;
let timer: ReturnType<typeof setTimeout> | undefined;

async function refreshViews(): Promise<void> {
  try {
    setViews(await window.openbot.planner.listViews({}));
  } catch {
    // Keeps what it showed; the next change tries again.
  }
  setViewsLoaded(true);
}

/** Every saved view, live (an agent's new view shows at once). One listener for the whole window. */
export function plannerSavedViews(): { views: () => PlannerView[]; loaded: () => boolean } {
  if (!listening && typeof window !== "undefined" && window.openbot?.planner) {
    listening = true;
    void refreshViews();
    onScopedAgentEvent(window.openbot.agent, (scoped) => {
      if (scoped.serverId !== LOCAL_SERVER_ID || scoped.event.type !== "planner-changed") return;
      const event = scoped.event;
      if (event.changeId === null) return;
      if (event.refs.length > 0 && !event.refs.some((ref) => ref.entity === "view")) return;
      clearTimeout(timer);
      timer = setTimeout(() => void refreshViews(), 40);
    });
  }
  return { views, loaded: viewsLoaded };
}

/** A page's tabs: its saved views in order. */
export function plannerPageViews(page: PlannerPage): PlannerView[] {
  return views().filter((view) => view.scope === "page" && view.page === page);
}

/* ------------------------------------------------------------ writes */

function groupId(): string {
  return `views:${crypto.randomUUID()}`;
}

function failed(error: unknown): void {
  const { t, errorMessage } = currentText();
  actionToast.error(errorMessage(error, t("app.planner.views.changeFailed")));
}

/** A new view's spec: blank (everything), a template, or a given spec; named after the template. */
export function plannerNewViewSpec(
  from: "blank" | PlannerViewTemplate,
  place: { page?: PlannerPage | undefined },
): PlannerViewSpec {
  const { t } = currentText();
  const start = from === "blank" ? plannerBlankView(place.page) : plannerViewTemplate(from);
  const query = place.page === "planner-tasks" ? { ...start.query, entities: ["task" as const] } : { ...start.query };
  return {
    ...start,
    query,
    name: from === "blank" ? t("app.planner.views.untitled") : t(VIEW_TEMPLATE_LABEL[from]),
    scope: place.page ? "page" : "global",
    ...(place.page ? { page: place.page } : {}),
    ...(place.page === "calendar" ? { layout: "calendar" as const, calendar: start.calendar ?? { view: "week" } } : {}),
  };
}

export async function createPlannerView(spec: PlannerViewSpec): Promise<string | null> {
  try {
    const result = await window.openbot.planner.apply({
      op: { kind: "create", entity: "view", item: { ...plannerViewSpec(spec), source: "ui" } },
      groupId: groupId(),
    });
    if (result.status !== "applied") return null;
    const id = result.refs.find((ref) => ref.entity === "view")?.id ?? null;
    await refreshViews();
    return id;
  } catch (error) {
    failed(error);
    return null;
  }
}

export async function updatePlannerView(view: PlannerView, patch: PlannerViewPatch): Promise<void> {
  if (Object.keys(patch).length === 0) return;
  // Shown at once; the list reloads from the store when the change event comes.
  setViews((current) => current.map((entry) => (entry.id === view.id ? { ...entry, ...withoutNulls(patch) } : entry)));
  try {
    await window.openbot.planner.apply({
      op: { kind: "update", entity: "view", id: view.id, patch },
      groupId: groupId(),
    });
  } catch (error) {
    failed(error);
  }
  await refreshViews();
}

function withoutNulls(patch: PlannerViewPatch): Partial<PlannerView> {
  const next: Partial<PlannerView> = {};
  for (const [key, value] of Object.entries(patch)) if (value !== null) Object.assign(next, { [key]: value });
  return next;
}

/** Save: the draft's differences from the saved view, as one change. */
export function savePlannerView(view: PlannerView, draft: PlannerViewSpec): Promise<void> {
  return updatePlannerView(view, plannerViewPatch(view, draft));
}

export function duplicatePlannerView(view: PlannerView): Promise<string | null> {
  const { t } = currentText();
  return createPlannerView({ ...plannerViewSpec(view), name: t("app.planner.views.copyName", { name: view.name }) });
}

export async function deletePlannerView(view: PlannerView): Promise<void> {
  const { t } = currentText();
  const id = groupId();
  setViews((current) => current.filter((entry) => entry.id !== view.id));
  try {
    await window.openbot.planner.apply({ op: { kind: "delete", entity: "view", ids: [view.id] }, groupId: id });
    actionToast.success(t("app.planner.views.deleted"), {
      description: view.name,
      action: {
        label: t("menu.undo"),
        onClick: () => void window.openbot.planner.undo({ groupId: id }).then(() => refreshViews(), failed),
      },
    });
  } catch (error) {
    failed(error);
  }
  await refreshViews();
}

/* ------------------------------------------------------------ open requests */

const [openViewRequest, setOpenViewRequest] = createRoot(() => createSignal<string | null>(null));
const [taskRequest, setTaskRequest] = createRoot(() => createSignal<{ id: string; at: number } | null>(null));

/** The view the Views page shows (null: the list). */
export { openViewRequest as plannerOpenViewId, setOpenViewRequest as setPlannerOpenViewId };

/** Ask the Tasks page to open a task's detail pane (it takes the request when it shows). */
export function requestPlannerTask(id: string): void {
  setTaskRequest({ id, at: Date.now() });
}

export function takePlannerTaskRequest(): string | null {
  const request = taskRequest();
  if (!request) return null;
  setTaskRequest(null);
  return request.id;
}

export { taskRequest as plannerTaskRequest };

const [tabRequest, setTabRequest] = createRoot(() =>
  createSignal<{ page: PlannerPage; id: string; at: number } | null>(null),
);

/** A page tab asked for from elsewhere (the sidebar, the Views page); the page selects it. */
export { tabRequest as plannerTabRequest };

/** The page takes its tab request once (a later visit keeps the tab the user chose). */
export function takePlannerTabRequest(page: PlannerPage): string | null {
  const request = tabRequest();
  if (request?.page !== page) return null;
  setTabRequest(null);
  return request.id;
}

/**
 * Opens a view where it lives: a page tab on its page (selected), a Collections tab on the Collections page,
 * any other view on the Views page.
 */
export function openPlannerViewWhereItLives(view: PlannerView, openPage: (page: PlannerPage) => void): void {
  if (view.scope === "page" && view.page && view.page !== "views") {
    setTabRequest({ page: view.page, id: view.id, at: Date.now() });
    openPage(view.page);
    return;
  }
  setOpenViewRequest(view.id);
  openPage("views");
}
