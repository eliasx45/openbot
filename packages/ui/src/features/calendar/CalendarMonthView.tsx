import { Button } from "@openbot/ui";
import { createMemo, For, Show, useContext } from "solid-js";
import { useText } from "../../text";
import { CalendarCard } from "./CalendarCard";
import { CalendarDraftCard } from "./CalendarDraft";
import { CalendarGridContext } from "./calendar-grid-context";
import { type CalendarDay, type CalendarItem, isWeekendDay, itemsByDay, periodItems } from "./calendar-model";

/** Rows a month cell shows before "+N more". */
const MONTH_CELL_LIMIT = 3;

export function CalendarMonthView(props: {
  items: readonly CalendarItem[];
  anchor: CalendarDay;
  weekStartsOn: number;
}) {
  const { t } = useText();
  const ctx = useContext(CalendarGridContext);
  const days = () => ctx.days();
  const byDay = createMemo(() => itemsByDay(props.items, days()));
  const monthDays = createMemo(() => days().filter((day) => day.slice(0, 7) === props.anchor.slice(0, 7)));
  const monthTasks = createMemo(() => periodItems(props.items, "month", monthDays(), props.weekStartsOn));
  // Memos, so the 42 cells re-run only when the drop day changes, not on every pointer move.
  const dropDay = createMemo(() => {
    const timing = ctx.drag()?.timing;
    return timing && !timing.period ? timing.start.slice(0, 10) : null;
  });
  const stripTarget = createMemo(() => ctx.drag()?.timing?.period === "month");
  return (
    <div class="cal-month">
      <div class="cal-row cal-strip-row">
        <div class="cal-gutter cal-gutter-label">{t("app.calendar.thisMonth")}</div>
        <div
          class="cal-strip"
          data-cal-zone="month-strip"
          data-day={`${props.anchor.slice(0, 7)}-01`}
          data-target={stripTarget() ? "" : undefined}
        >
          <For each={monthTasks()} keyed={(item) => item.key}>
            {(item) => <CalendarCard item={item()} variant="chip" />}
          </For>
        </div>
      </div>
      <div class="cal-month-weekdays" aria-hidden="true">
        <For each={days().slice(0, 7)}>{(day) => <span>{ctx.dayText(day, { weekday: "short" })}</span>}</For>
      </div>
      <div class="cal-month-grid" style={{ "--cal-weeks": String(Math.ceil(days().length / 7)) }}>
        <For each={days()}>
          {(day) => {
            const items = () => byDay().get(day) ?? [];
            const hidden = () => Math.max(0, items().length - MONTH_CELL_LIMIT);
            return (
              // biome-ignore lint/a11y/noStaticElementInteractions: a mouse shortcut for a new item; the keyboard has N.
              // biome-ignore lint/a11y/useKeyWithClickEvents: the keyboard makes a new item with N (CalendarGrid).
              <div
                class="cal-month-cell"
                data-cal-zone="month"
                data-day={day}
                data-today={day === ctx.today() ? "" : undefined}
                data-outside={day.slice(0, 7) !== props.anchor.slice(0, 7) ? "" : undefined}
                data-weekend={isWeekendDay(day) ? "" : undefined}
                data-target={dropDay() === day ? "" : undefined}
                onClick={(event: MouseEvent) => {
                  if (event.target === event.currentTarget && ctx.canCreate())
                    ctx.setDraft({
                      kind: ctx.draft()?.kind ?? "event",
                      timing: { start: day, end: day, allDay: true },
                    });
                }}
              >
                <Button
                  variant="ghost"
                  size="xs"
                  class="cal-month-day"
                  aria-label={t("app.calendar.openDay", { day: ctx.longDay(day) })}
                  data-cuelume-tap="navigate"
                  onClick={() => ctx.openPane(`day:${day}`)}
                  onDblClick={() => ctx.openDay(day)}
                >
                  {ctx.dayText(day, { day: "numeric" })}
                </Button>
                <Show when={ctx.draft()?.timing.allDay && ctx.draft()?.timing.start === day}>
                  <CalendarDraftCard variant="chip" />
                </Show>
                <For each={items().slice(0, MONTH_CELL_LIMIT)} keyed={(item) => item.key}>
                  {(item) => <CalendarCard item={item()} variant="chip" />}
                </For>
                <Show when={hidden() > 0}>
                  <Button
                    variant="ghost"
                    size="xs"
                    class="cal-month-more"
                    aria-label={t("app.calendar.showAll", { count: items().length, day: ctx.longDay(day) })}
                    data-cuelume-tap="navigate"
                    onClick={() => ctx.openPane(`day:${day}`)}
                  >
                    {t("app.calendar.more", { count: hidden() })}
                  </Button>
                </Show>
              </div>
            );
          }}
        </For>
      </div>
    </div>
  );
}
