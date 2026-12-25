import { PLANNER_PAGES } from "@openbot/contracts/planner";
import { isOneOf } from "@openbot/contracts/runtime-values";
import { useText } from "@openbot/ui/text";
import { createMemo, Loading, Match, Show, Switch } from "solid-js";
import {
  AgentUsagePanel,
  CrmPage,
  DashboardPage,
  EmailPage,
  GameStudioPage,
  LibraryPanel,
  PlannerNotesPage,
  PlannerTasksPage,
  SavedAppsPage,
  TablesPage,
  WorkflowsPage,
} from "../../lazy-views";
import { SkillsMarketplace } from "../../WorkspaceOverlays";
import { CalendarPage } from "../calendar/calendar-page";
import { CollectionsPage } from "../collections/CollectionsPage";
import type { FollowUpSearch } from "../follow-ups/FollowUps";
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
import { type SettingsKind, useWindowPage, type WindowPage, windowPageKind } from "./window-page-context";

interface ShownPage {
  page: WindowPage;
  serverId: string | null;
  agentId: string | undefined;
  view: ReturnType<typeof useUsage>["state"]["view"];
}

export function WindowPageView(props: { followUps: FollowUpSearch | undefined }) {
  const { t } = useText();
  const windowPage = useWindowPage();
  const usage = useUsage();
  const { servers } = useServers();
  // Fork (perf-pages): a closing page keeps what it showed while its exit plays (WorkspaceFrame keeps it mounted
  // for that), instead of turning into the page of the next state for those frames.
  const shown = createMemo<ShownPage>((previous) => {
    const page = windowPage.page();
    if (previous && windowPageKind(page) === "agents") return previous;
    return { page, serverId: usage.state.serverId, agentId: usage.state.agentId, view: usage.state.view };
  });
  const settingsKind = (): SettingsKind | null => {
    const page = shown().page;
    if (page === "settings") return "personal";
    return page === "server-settings" ? "server" : null;
  };
  const plannerPage = () => {
    const view = shown().view;
    return isOneOf(PLANNER_PAGES, view) ? view : false;
  };
  const hostName = (serverId: string) =>
    servers().find((server) => server.id === serverId)?.name ?? t("app.page.serverFallback");
  return (
    <Show
      when={shown().page !== "pricing"}
      fallback={<div class="window-page-portal" ref={windowPage.setPricingMount} />}
    >
      <Show when={shown().page !== "credits"} fallback={<CreditsPage />}>
        <Show
          when={settingsKind() ? null : shown().serverId}
          fallback={
            <Show when={settingsKind()} keyed fallback={<SkillsMarketplace />}>
              {(kind) => <SettingsPage kind={kind} followUps={props.followUps} />}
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
                    agentId={shown().agentId}
                    onBack={usage.closeUsage}
                    machine={<UsageMachine serverId={serverId()} />}
                  />
                </Loading>
              }
            >
              <Match when={shown().view === "schedule"}>
                <SchedulePanel serverId={serverId()} hostName={hostName(serverId())} onBack={usage.closeUsage} />
              </Match>
              <Match when={shown().view === "workflows"}>
                <Loading>
                  <WorkflowsPage serverId={serverId()} />
                </Loading>
              </Match>
              <Match when={shown().view === "library"}>
                <Loading>
                  <LibraryPanel serverId={serverId()} />
                </Loading>
              </Match>
              <Match when={shown().view === "apps"}>
                {/* Fork (docs/fork/FEATURES.md #123) */}
                <Loading>
                  <SavedAppsPage />
                </Loading>
              </Match>
              <Match when={shown().view === "planner-tasks"}>
                {/* Fork (docs/fork/FEATURES.md #147) */}
                <Loading>
                  <PlannerTasksPage />
                </Loading>
              </Match>
              <Match when={shown().view === "today"}>
                {/* Fork (docs/fork/FEATURES.md #151): not lazy, so the page shows in the click's frame. */}
                <TodayPage serverId={serverId()} />
              </Match>
              <Match when={shown().view === "calendar"}>
                {/* Fork (docs/fork/FEATURES.md #152): not lazy, so the page shows in the click's frame. */}
                <CalendarPage serverId={serverId()} />
              </Match>
              <Match when={shown().view === "collections"}>
                {/* Fork (docs/fork/FEATURES.md #154): not lazy, so the page shows in the click's frame. */}
                <CollectionsPage />
              </Match>
              <Match when={shown().view === "notes"}>
                {/* Fork (docs/fork/FEATURES.md #155) */}
                <Loading>
                  <PlannerNotesPage />
                </Loading>
              </Match>
              <Match when={shown().view === "views"}>
                {/* Fork (docs/fork/FEATURES.md, WP-VIEWS): not lazy, so the page shows in the click's frame. */}
                <PlannerViewsPage />
              </Match>
              <Match when={shown().view === "habits"}>
                {/* Fork (WP-HABITS): not lazy, so the page shows in the click's frame. */}
                <HabitsPage />
              </Match>
              <Match when={shown().view === "analytics"}>
                {/* Fork (WP-HABITS) */}
                <AnalyticsPage />
              </Match>
              <Match when={plannerPage()}>{(page) => <PlannerStubPage page={page()} />}</Match>
              <Match when={shown().view === "game-studio"}>
                <Show when={serverId()} keyed>
                  {(id) => (
                    <Loading>
                      <GameStudioPage serverId={id} />
                    </Loading>
                  )}
                </Show>
              </Match>
              <Match when={shown().view === "crm"}>
                <Loading>
                  <CrmPage serverId={serverId()} />
                </Loading>
              </Match>
              <Match when={shown().view === "tables"}>
                <Loading>
                  <TablesPage serverId={serverId()} />
                </Loading>
              </Match>
              <Match when={shown().view === "dashboard"}>
                <Loading>
                  <DashboardPage serverId={serverId()} />
                </Loading>
              </Match>
              <Match when={shown().view === "email"}>
                <Loading>
                  <EmailPage serverId={serverId()} />
                </Loading>
              </Match>
            </Switch>
          )}
        </Show>
      </Show>
    </Show>
  );
}
