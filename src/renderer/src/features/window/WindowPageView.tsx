import { PLANNER_PAGES } from "@openbot/contracts/planner";
import { isOneOf } from "@openbot/contracts/runtime-values";
import { useText } from "@openbot/ui/text";
import { Loading, Match, Show, Switch } from "solid-js";
import {
  AgentUsagePanel,
  CrmPage,
  LibraryPanel,
  PlannerNotesPage,
  PlannerTasksPage,
  SavedAppsPage,
  WorkflowsPage,
} from "../../lazy-views";
import { SkillsMarketplace } from "../../WorkspaceOverlays";
import { CalendarPage } from "../calendar/calendar-page";
import { CollectionsPage } from "../collections/CollectionsPage";
import { AnalyticsPage } from "../planner/analytics-page";
import { HabitsPage } from "../planner/habits-page";
import { PlannerStubPage } from "../planner/PlannerStubPage";
import { TodayPage } from "../planner/today-page";
import { PlannerViewsPage } from "../planner/views-page";
import { SchedulePanel } from "../schedule/SchedulePanel";
import { useServers } from "../servers/servers-context";
import { UsageMachine } from "../usage/UsageMachine";
import { useUsage } from "../usage/usage-context";
import { CreditsPage } from "./CreditsPage";
import { SettingsPage } from "./SettingsPage";
import { type SettingsKind, useWindowPage } from "./window-page-context";

export function WindowPageView() {
  const { t } = useText();
  const windowPage = useWindowPage();
  const usage = useUsage();
  const { servers } = useServers();
  const settingsKind = (): SettingsKind | null => {
    const page = windowPage.page();
    if (page === "settings") return "personal";
    return page === "server-settings" ? "server" : null;
  };
  const hostName = (serverId: string) =>
    servers().find((server) => server.id === serverId)?.name ?? t("app.page.serverFallback");
  return (
    <Show
      when={windowPage.page() !== "pricing"}
      fallback={<div class="window-page-portal" ref={windowPage.setPricingMount} />}
    >
      <Show when={windowPage.page() !== "credits"} fallback={<CreditsPage />}>
        <Show
          when={settingsKind() ? null : usage.state.serverId}
          fallback={
            <Show when={settingsKind()} keyed fallback={<SkillsMarketplace />}>
              {(kind) => <SettingsPage kind={kind} />}
            </Show>
          }
        >
          {(serverId) => (
            <Switch
              fallback={
                <Loading>
                  <AgentUsagePanel
                    serverId={serverId()}
                    hostName={hostName(serverId())}
                    agentId={usage.state.agentId}
                    onBack={usage.closeUsage}
                    machine={<UsageMachine serverId={serverId()} />}
                  />
                </Loading>
              }
            >
              <Match when={usage.state.view === "schedule"}>
                <SchedulePanel serverId={serverId()} hostName={hostName(serverId())} onBack={usage.closeUsage} />
              </Match>
              <Match when={usage.state.view === "workflows"}>
                <Loading>
                  <WorkflowsPage serverId={serverId()} />
                </Loading>
              </Match>
              <Match when={usage.state.view === "library"}>
                <Loading>
                  <LibraryPanel serverId={serverId()} />
                </Loading>
              </Match>
              <Match when={usage.state.view === "apps"}>
                {/* Fork (docs/fork/FEATURES.md #123) */}
                <Loading>
                  <SavedAppsPage />
                </Loading>
              </Match>
              <Match when={usage.state.view === "planner-tasks"}>
                {/* Fork (docs/fork/FEATURES.md #147) */}
                <Loading>
                  <PlannerTasksPage />
                </Loading>
              </Match>
              <Match when={usage.state.view === "today"}>
                {/* Fork (docs/fork/FEATURES.md #151): not lazy, so the page shows in the click's frame. */}
                <TodayPage serverId={serverId()} />
              </Match>
              <Match when={usage.state.view === "calendar"}>
                {/* Fork (docs/fork/FEATURES.md #152): not lazy, so the page shows in the click's frame. */}
                <CalendarPage serverId={serverId()} />
              </Match>
              <Match when={usage.state.view === "collections"}>
                {/* Fork (docs/fork/FEATURES.md #154): not lazy, so the page shows in the click's frame. */}
                <CollectionsPage />
              </Match>
              <Match when={usage.state.view === "notes"}>
                {/* Fork (docs/fork/FEATURES.md #155) */}
                <Loading>
                  <PlannerNotesPage />
                </Loading>
              </Match>
              <Match when={usage.state.view === "views"}>
                {/* Fork (docs/fork/FEATURES.md, WP-VIEWS): not lazy, so the page shows in the click's frame. */}
                <PlannerViewsPage />
              </Match>
              <Match when={usage.state.view === "habits"}>
                {/* Fork (WP-HABITS): not lazy, so the page shows in the click's frame. */}
                <HabitsPage />
              </Match>
              <Match when={usage.state.view === "analytics"}>
                {/* Fork (WP-HABITS) */}
                <AnalyticsPage />
              </Match>
              <Match when={isOneOf(PLANNER_PAGES, usage.state.view) && usage.state.view}>
                {(page) => <PlannerStubPage page={page()} />}
              </Match>
              <Match when={usage.state.view === "crm"}>
                <Loading>
                  <CrmPage serverId={serverId()} />
                </Loading>
              </Match>
            </Switch>
          )}
        </Show>
      </Show>
    </Show>
  );
}
