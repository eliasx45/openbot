import type { PlannerPage } from "@openbot/contracts/planner";
import { PageHeader } from "@openbot/ui/features/window/PageHeader";
import { plannerRailPage } from "@openbot/ui/features/window/planner-rail-pages";
import { useText } from "@openbot/ui/text";
import { Dynamic } from "@solidjs/web";

export function PlannerStubPage(props: { page: PlannerPage }) {
  const { t } = useText();
  const page = () => plannerRailPage(props.page);
  return (
    <div class="planner-stub-page">
      <PageHeader title={t(page().label)} />
      <div class="planner-stub-body" role="status">
        <Dynamic component={page().icon} class="planner-stub-icon" aria-hidden="true" />
        <h2 class="planner-stub-title">{t("app.planner.stubTitle")}</h2>
        <p class="planner-stub-text">{t("app.planner.stubBody")}</p>
      </div>
    </div>
  );
}
