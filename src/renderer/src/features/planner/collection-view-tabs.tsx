// Fork (docs/fork/FEATURES.md, WP-VIEWS): saved-view tabs on the Collections page. A tab is a saved view
// (`scope: "page"`, `page: "collections"`) holding a copy of one table's view settings. Choosing a tab applies
// them to the table; changing the table's settings while a tab is chosen is a temporary edit until Save (Revert
// applies the tab's copy again). The first tab gives back what the table showed before a tab was chosen.
import { type CollectionViews, isCollectionViews } from "@openbot/contracts/collections";
import type { PlannerView } from "@openbot/contracts/planner";
import { ViewTabs } from "@openbot/ui/features/planner/ViewTabs";
import { useText } from "@openbot/ui/text";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, Show, untrack } from "solid-js";
import {
  createPlannerView,
  deletePlannerView,
  duplicatePlannerView,
  plannerPageViews,
  plannerSavedViews,
  plannerTabRequest,
  takePlannerTabRequest,
  updatePlannerView,
} from "./planner-views-port";

function parseViews(view: PlannerView): CollectionViews | null {
  try {
    const parsed = JSON.parse(view.collection?.viewsJson ?? "null");
    return isCollectionViews(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function createCollectionViewTabs(options: {
  table: () => string | null;
  views: () => CollectionViews | null;
  apply: (views: CollectionViews) => void;
}): { element: () => JSX.Element } {
  const { t } = useText();
  const saved = plannerSavedViews();
  const [active, setActive] = createSignal<Record<string, string>>({});
  const before = new Map<string, CollectionViews>();
  const key = (table: string) => table.toLowerCase();
  const tabs = createMemo(() => {
    saved.views();
    const table = options.table();
    if (!table) return [];
    return plannerPageViews("collections").filter((view) => view.collection?.table.toLowerCase() === key(table));
  });
  const activeView = createMemo(() => {
    const table = options.table();
    const id = table ? active()[key(table)] : undefined;
    return id ? (tabs().find((view) => view.id === id) ?? null) : null;
  });
  const dirty = () => {
    const view = activeView();
    const current = options.views();
    return view !== null && current !== null && JSON.stringify(current) !== view.collection?.viewsJson;
  };
  const choose = (id: string | null) => {
    const table = untrack(options.table);
    const current = untrack(options.views);
    if (!table || !current) return;
    const previous = untrack(active)[key(table)];
    if (!previous && id) before.set(key(table), current);
    setActive((map) => {
      const next = { ...map };
      if (id) next[key(table)] = id;
      else delete next[key(table)];
      return next;
    });
    const target = id ? untrack(tabs).find((view) => view.id === id) : null;
    const views = target ? parseViews(target) : before.get(key(table));
    if (views) options.apply(views);
  };
  const snapshot = (name: string) => {
    const table = untrack(options.table);
    const views = untrack(options.views);
    if (!table || !views) return null;
    return {
      name,
      scope: "page" as const,
      page: "collections" as const,
      layout: "table" as const,
      query: {},
      collection: { table, viewsJson: JSON.stringify(views) },
    };
  };
  createEffect(
    () => (plannerTabRequest()?.page === "collections" ? tabs().length : -1),
    () => {
      const request = untrack(plannerTabRequest);
      if (!request || !untrack(tabs).some((view) => view.id === request.id)) return;
      const id = takePlannerTabRequest("collections");
      if (id) choose(id);
    },
  );
  const element = () => (
    <Show when={options.table()}>
      <ViewTabs
        defaultLabel={t("app.planner.views.defaultTab")}
        tabs={tabs()}
        active={activeView()?.id ?? null}
        dirty={dirty()}
        addMenu="current"
        onSelect={choose}
        onAdd={() => {
          const layout = untrack(options.views)?.layout ?? "table";
          const spec = snapshot(t(`app.collections.layout.${layout}`));
          if (spec) void createPlannerView(spec).then((id) => id && choose(id));
        }}
        onRename={(id, name) => {
          const view = tabs().find((entry) => entry.id === id);
          if (view) void updatePlannerView(view, { name });
        }}
        onDuplicate={(id) => {
          const view = tabs().find((entry) => entry.id === id);
          if (view) void duplicatePlannerView(view).then((copy) => copy && choose(copy));
        }}
        onDelete={(id) => {
          const view = tabs().find((entry) => entry.id === id);
          if (!view) return;
          if (activeView()?.id === id) choose(null);
          void deletePlannerView(view);
        }}
        onSave={() => {
          const view = activeView();
          const spec = view ? snapshot(view.name) : null;
          if (view && spec) void updatePlannerView(view, { collection: spec.collection });
        }}
        onSaveAsNew={() => {
          const view = activeView();
          const spec = view ? snapshot(t("app.planner.views.copyName", { name: view.name })) : null;
          if (spec) void createPlannerView(spec).then((id) => id && choose(id));
        }}
        onRevert={() => {
          const view = activeView();
          const views = view ? parseViews(view) : null;
          if (views) options.apply(views);
        }}
      />
    </Show>
  );
  return { element };
}
