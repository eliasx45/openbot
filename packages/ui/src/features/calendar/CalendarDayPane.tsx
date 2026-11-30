import { Button, CalendarDays, IconButton, X } from "@openbot/ui";
import { createMemo, For, Show, useContext } from "solid-js";
import { useText } from "../../text";
import { CalendarCard } from "./CalendarCard";
import { CalendarGridContext } from "./calendar-grid-context";
import { type CalendarItem, itemsByDay } from "./calendar-model";

/**
 * Fork (docs/fork/FEATURES.md, WP-CALENDAR): Woday's day pane in the right sidebar: everything on one day, all-day
 * items first, then by time. A click on a row opens it; "Day view" shows the day on the grid.
 */
export function CalendarDayPane(props: { day: string; items: readonly CalendarItem[]; onClose: () => void }) {
  const { t } = useText();
  const ctx = useContext(CalendarGridContext);
  const items = createMemo(() => itemsByDay(props.items, [props.day]).get(props.day) ?? []);
  return (
    <div class="cal-pane cal-day-pane">
      <div class="cal-pane-header">
        <h3 class="cal-pane-title">
          {props.day === ctx.today() ? t("app.calendar.today") : ctx.dayText(props.day, { weekday: "long" })}
          <span class="cal-pane-subtitle">
            {ctx.dayText(props.day, { month: "long", day: "numeric", year: "numeric" })}
          </span>
        </h3>
        <IconButton variant="ghost" size="icon-sm" label={t("app.calendar.closePane")} onClick={() => props.onClose()}>
          <X aria-hidden="true" />
        </IconButton>
      </div>
      <Show when={items().length > 0} fallback={<p class="cal-pane-empty">{t("app.calendar.dayEmpty")}</p>}>
        <ul class="cal-pane-list">
          <For each={items()} keyed={(item) => item.key}>
            {(item) => (
              <li class="cal-inbox-row">
                <CalendarCard item={item()} variant="chip" />
              </li>
            )}
          </For>
        </ul>
      </Show>
      <div class="cal-pane-actions">
        <Button variant="outline" size="sm" onClick={() => ctx.openDay(props.day)}>
          <CalendarDays aria-hidden="true" />
          {t("app.calendar.openDayView")}
        </Button>
      </div>
    </div>
  );
}
