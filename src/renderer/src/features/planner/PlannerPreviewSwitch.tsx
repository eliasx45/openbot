import { SwitchField } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { Show } from "solid-js";
import { PlannerDayHoursFields } from "./PlannerDayHoursFields";
import { PlannerMagicLinesFields } from "./PlannerMagicLinesFields";
import { setPlannerPreview, usePlannerPreview } from "./planner-preview-preference";

export function PlannerPreviewSwitch() {
  const { t } = useText();
  const plannerPreview = usePlannerPreview();
  return (
    <>
      <SwitchField
        data-settings-row="settings.plannerPreview.title"
        checked={plannerPreview()}
        onChange={setPlannerPreview}
        label={t("settings.plannerPreview.title")}
        description={t("settings.plannerPreview.description")}
      />
      {/* Fork (docs/fork/FEATURES.md #151): the day's start and end, for Today. */}
      <Show when={plannerPreview()}>
        <PlannerDayHoursFields />
        {/* Fork (WP-MAGIC): Magic Lines everywhere, the default bot, the per-note AI budget. */}
        <PlannerMagicLinesFields />
      </Show>
    </>
  );
}
