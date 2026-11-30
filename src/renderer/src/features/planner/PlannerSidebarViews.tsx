// Fork (docs/fork/FEATURES.md, WP-VIEWS): the sidebar's Views section (Woday "The Views section"): five saved views,
// "View all (N)" for the Views page, and "+" for a new global view. Shown only with Planner (preview) on.
import type { PlannerView } from "@openbot/contracts/planner";
import { Button, Plus } from "@openbot/ui";
import { ViewIcon } from "@openbot/ui/features/planner/ViewTabs";
import { useText } from "@openbot/ui/text";
import { createMemo, For, Show } from "solid-js";
import { useUsage } from "../usage/usage-context";
import { useWindowPage } from "../window/window-page-context";
import { usePlannerPreview } from "./planner-preview-preference";
import {
  createPlannerView,
  openPlannerViewWhereItLives,
  plannerNewViewSpec,
  plannerOpenViewId,
  plannerSavedViews,
  setPlannerOpenViewId,
} from "./planner-views-port";

const SHOWN = 5;

export function PlannerSidebarViews() {
  const preview = usePlannerPreview();
  return (
    <Show when={preview()}>
      <ViewsSection />
    </Show>
  );
}

function ViewsSection() {
  const { t } = useText();
  const saved = plannerSavedViews();
  const windowPage = useWindowPage();
  const usage = useUsage();
  const listed = createMemo(() => saved.views().slice(0, SHOWN));
  const open = (view: PlannerView | null) => {
    if (view) openPlannerViewWhereItLives(view, (page) => windowPage.openPlannerPage(page, null));
    else {
      setPlannerOpenViewId(null);
      windowPage.openPlannerPage("views", null);
    }
  };
  const current = (view: PlannerView) => usage.state.view === "views" && plannerOpenViewId() === view.id;
  return (
    <section class="planner-sidebar-views" aria-label={t("app.planner.views.sidebar")}>
      <div class="planner-sidebar-views-head">
        <span>{t("app.planner.views.sidebar")}</span>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t("app.planner.views.newView")}
          onClick={() =>
            void createPlannerView(plannerNewViewSpec("blank", {})).then((id) => {
              if (!id) return;
              setPlannerOpenViewId(id);
              windowPage.openPlannerPage("views", null);
            })
          }
        >
          <Plus aria-hidden="true" />
        </Button>
      </div>
      <For each={listed()}>
        {(view) => (
          <Button
            variant="ghost"
            size="xs"
            class="planner-sidebar-view"
            data-view-id={view.id}
            aria-current={current(view) ? "page" : undefined}
            onClick={() => open(view)}
          >
            <ViewIcon icon={view.icon} />
            <span>{view.name}</span>
          </Button>
        )}
      </For>
      <Show when={saved.views().length > 0}>
        <Button variant="ghost" size="xs" class="planner-sidebar-views-all" onClick={() => open(null)}>
          {t("app.planner.views.viewAll", { count: saved.views().length })}
        </Button>
      </Show>
    </section>
  );
}
