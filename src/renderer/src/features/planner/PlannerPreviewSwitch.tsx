import { SwitchField } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { setPlannerPreview, usePlannerPreview } from "./planner-preview-preference";

export function PlannerPreviewSwitch() {
  const { t } = useText();
  const plannerPreview = usePlannerPreview();
  return (
    <SwitchField
      data-settings-row="settings.plannerPreview.title"
      checked={plannerPreview()}
      onChange={setPlannerPreview}
      label={t("settings.plannerPreview.title")}
      description={t("settings.plannerPreview.description")}
    />
  );
}
