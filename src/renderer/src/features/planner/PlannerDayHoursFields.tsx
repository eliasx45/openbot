// Fork (docs/fork/FEATURES.md #151, WP-TODAY): Settings > General > Planner: when the user's day starts and
// ends. Stored in the planner settings (`day`), so `plan_agenda` returns them to agents too. Today shows
// "Still on your plate" from 2 hours before the day ends.

import { DEFAULT_PLANNER_DAY, type PlannerDayHours, plannerDayHours } from "@openbot/contracts/planner";
import { Input, Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@openbot/ui";
import { useText } from "@openbot/ui/text";
import { createSignal, onSettled, Show } from "solid-js";

export function PlannerDayHoursFields() {
  const { t } = useText();
  const [day, setDay] = createSignal<PlannerDayHours>(DEFAULT_PLANNER_DAY);
  const [invalid, setInvalid] = createSignal(false);
  onSettled(() => {
    void window.openbot?.planner
      ?.settings()
      .then((settings) => setDay(plannerDayHours(settings)))
      .catch(() => undefined);
  });
  const save = (next: PlannerDayHours) => {
    if (!/^\d{2}:\d{2}$/u.test(next.start) || !/^\d{2}:\d{2}$/u.test(next.end) || next.start >= next.end) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setDay(next);
    const planner = window.openbot.planner;
    void planner
      .settings()
      .then((settings) => planner.setSettings({ ...settings, day: next }))
      .catch(() => setInvalid(true));
  };
  return (
    <Item data-settings-row="settings.plannerDay.start" class="planner-day-hours">
      <ItemContent>
        <ItemTitle>
          {t("settings.plannerDay.start")} / {t("settings.plannerDay.end")}
        </ItemTitle>
        <ItemDescription>
          <Show when={invalid()} fallback={t("settings.plannerDay.description")}>
            <span role="alert">{t("settings.plannerDay.invalid")}</span>
          </Show>
        </ItemDescription>
      </ItemContent>
      <ItemActions class="planner-day-hours-fields">
        <Input
          type="time"
          aria-label={t("settings.plannerDay.start")}
          value={day().start}
          onChange={(event) => save({ ...day(), start: event.currentTarget.value })}
        />
        <Input
          type="time"
          aria-label={t("settings.plannerDay.end")}
          value={day().end}
          onChange={(event) => save({ ...day(), end: event.currentTarget.value })}
        />
      </ItemActions>
    </Item>
  );
}
