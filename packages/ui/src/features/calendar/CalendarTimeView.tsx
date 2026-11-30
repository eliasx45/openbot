import { Button } from "@openbot/ui";
import { createEffect, createMemo, For, Show, useContext } from "solid-js";
import { useText } from "../../text";
import { CalendarCard } from "./CalendarCard";
import { CalendarDraftCard } from "./CalendarDraft";
import { CalendarGridContext } from "./calendar-grid-context";
import {
  CALENDAR_HOUR_PX,
  CALENDAR_MIN_VISIBLE_MIN,
  type CalendarDay,
  type CalendarItem,
  type CalendarOverflow,
  type CalendarSegment,
  type CalendarView,
  firstVisibleMinute,
  isWeekendDay,
  layoutAllDay,
  layoutTimed,
  layoutTimedView,
  minuteOfDay,
  periodItems,
  wallMinutesBetween,
} from "./calendar-model";

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
/** Shorter cards show the time on the title's line. */
const COMPACT_BELOW_MIN = 50;
/** Cards side by side before the rest go behind "+N". */
const MAX_LANES = 4;
const DAY_MAX_LANES = 10;

export function CalendarTimeView(props: {
  items: readonly CalendarItem[];
  view: CalendarView;
  weekStartsOn: number;
  workStart: number;
  loading: boolean;
}) {
  const { t } = useText();
  const ctx = useContext(CalendarGridContext);
  const days = () => ctx.days();
  const layout = createMemo(() =>
    layoutTimedView(props.items, days(), props.view === "day" ? DAY_MAX_LANES : MAX_LANES),
  );
  const timed = () => layout().segments;
  const band = createMemo(() => layoutAllDay(props.items, days()));
  const bandRows = () => band().reduce((rows, placement) => Math.max(rows, placement.row + 1), 0);
  const weekTasks = createMemo(() =>
    props.view === "week" ? periodItems(props.items, "week", days(), props.weekStartsOn) : [],
  );

  /** The drag preview: the dragged item at its new timing, laid out like any other card. */
  const preview = createMemo(() => {
    const drag = ctx.drag();
    if (!drag?.timing) return null;
    const { period, ...timing } = drag.timing;
    const { period: _itemPeriod, ...item } = drag.item;
    return { ...item, ...timing, ...(period ? { period } : {}) };
  });
  const previewTimed = createMemo(() => {
    const item = preview();
    return item && !item.allDay ? layoutTimed([item], days()) : null;
  });
  const previewBand = createMemo(() => {
    const item = preview();
    return item?.allDay && !item.period ? layoutAllDay([item], days()) : [];
  });
  const previewPeriod = createMemo(() => preview()?.period);
  /** The inline new all-day item's column (1-based), if it is in the band. */
  const bandDraftColumn = createMemo(() => {
    const draft = ctx.draft();
    if (!draft?.timing.allDay) return null;
    const index = days().indexOf(draft.timing.start.slice(0, 10));
    return index < 0 ? null : index + 1;
  });

  const hourLabel = (hour: number) => ctx.hourText(hour);
  /** The inline new timed item, laid out as a segment of its day. */
  const timedDraft = createMemo(() => {
    const draft = ctx.draft();
    if (!draft || draft.timing.allDay) return null;
    const start = draft.timing.start;
    return {
      day: start.slice(0, 10),
      startMin: minuteOfDay(start),
      endMin: minuteOfDay(start) + wallMinutesBetween(start, draft.timing.end),
    };
  });
  const nowMinute = () => minuteOfDay(ctx.nowWall());

  let scroller: HTMLDivElement | undefined;
  let scrolledRange = "";
  let settled = false;
  // Open at the working day's start (or the earliest item); once more when the range's items arrive, never on
  // a later reload.
  createEffect(
    () => ({
      range: `${props.view}:${days()[0]}`,
      ready: !props.loading,
      minute: firstVisibleMinute(timed().values(), props.workStart),
    }),
    ({ range, ready, minute }) => {
      if (!scroller) return;
      if (range === scrolledRange && (settled || !ready)) return;
      settled = range === scrolledRange || ready;
      scrolledRange = range;
      const element = scroller;
      // After the frame's layout: before it the scroller has no height and would clamp to 0.
      requestAnimationFrame(() => {
        element.scrollTop = (minute / 60) * CALENDAR_HOUR_PX;
      });
    },
  );

  return (
    <div class="cal-time" style={{ "--cal-cols": String(days().length) }}>
      <div class="cal-row cal-head-row">
        <div class="cal-gutter" />
        <For each={days()}>
          {(day) => (
            <div class="cal-day-head" data-today={day === ctx.today() ? "" : undefined}>
              <Button
                variant="ghost"
                size="xs"
                class="cal-day-button"
                aria-label={t("app.calendar.openDay", { day: ctx.longDay(day) })}
                data-cuelume-tap="navigate"
                onClick={() => ctx.openPane(`day:${day}`)}
                onDblClick={() => ctx.openDay(day)}
              >
                <span class="cal-day-name">
                  {day === ctx.today() ? t("app.calendar.today") : ctx.dayText(day, { weekday: "short" })}
                </span>
                <span class="cal-day-number">{ctx.dayText(day, { day: "numeric" })}</span>
              </Button>
            </div>
          )}
        </For>
      </div>

      <Show when={props.view === "week"}>
        <div class="cal-row cal-strip-row">
          <div class="cal-gutter cal-gutter-label">{t("app.calendar.thisWeek")}</div>
          <div
            class="cal-strip"
            data-cal-zone="week"
            data-day={days()[0]}
            data-target={previewPeriod() === "week" ? "" : undefined}
          >
            <For each={weekTasks()} keyed={(item) => item.key}>
              {(item) => <CalendarCard item={item()} variant="chip" />}
            </For>
          </div>
        </div>
      </Show>

      <div class="cal-row cal-band-row">
        <div class="cal-gutter cal-gutter-label">{t("app.calendar.allDay")}</div>
        <div class="cal-band" style={{ "--cal-band-rows": String(Math.max(1, bandRows())) }}>
          <For each={days()}>
            {(day, index) => (
              // biome-ignore lint/a11y/noStaticElementInteractions: a mouse shortcut for a new item; the keyboard has N.
              // biome-ignore lint/a11y/useKeyWithClickEvents: the keyboard makes a new item with N (CalendarGrid).
              <div
                class="cal-band-cell"
                data-cal-zone="band"
                data-day={day}
                data-weekend={isWeekendDay(day) ? "" : undefined}
                style={{ "grid-column": String(index() + 1) }}
                onClick={() => {
                  if (ctx.canCreate())
                    ctx.setDraft({
                      kind: ctx.draft()?.kind ?? "event",
                      timing: { start: day, end: day, allDay: true },
                    });
                }}
              />
            )}
          </For>
          <For each={band()} keyed={(placement) => placement.item.key}>
            {(placement) => (
              <CalendarCard
                item={placement().item}
                variant="chip"
                continuesBefore={placement().continuesBefore}
                continuesAfter={placement().continuesAfter}
                style={{
                  "grid-column": `${placement().from + 1} / ${placement().to + 2}`,
                  "grid-row": String(placement().row + 1),
                }}
              />
            )}
          </For>
          <Show when={bandDraftColumn()}>
            {(column) => (
              <CalendarDraftCard
                variant="chip"
                style={{ "grid-column": `${column()} / ${column() + 1}`, "grid-row": "1" }}
              />
            )}
          </Show>
          <For each={previewBand()}>
            {(placement) => (
              <CalendarCard
                item={placement.item}
                variant="chip"
                ghost
                style={{ "grid-column": `${placement.from + 1} / ${placement.to + 2}`, "grid-row": "1" }}
              />
            )}
          </For>
        </div>
      </div>

      <div
        class="cal-scroll"
        ref={(element) => {
          scroller = element;
          ctx.setScroller(element);
        }}
      >
        <div class="cal-hours">
          <div class="cal-gutter cal-hour-labels" aria-hidden="true">
            <For each={HOURS}>
              {(hour) => (
                <span class="cal-hour-label" style={{ top: `${hour * CALENDAR_HOUR_PX}px` }}>
                  {hour === 0 ? "" : hourLabel(hour)}
                </span>
              )}
            </For>
            <Show when={days().includes(ctx.today())}>
              <span class="cal-now-label" style={{ top: `${(nowMinute() / 60) * CALENDAR_HOUR_PX}px` }}>
                {ctx.timeText(ctx.nowWall())}
              </span>
            </Show>
          </div>
          <For each={days()}>
            {(day) => (
              <TimeColumn
                day={day}
                segments={timed().get(day) ?? []}
                overflow={layout().overflow.get(day) ?? []}
                draft={timedDraft()?.day === day ? timedDraft() : null}
                preview={previewTimed()?.get(day) ?? []}
                nowMinute={day === ctx.today() ? nowMinute() : null}
              />
            )}
          </For>
        </div>
      </div>
    </div>
  );
}

function segmentStyle(segment: CalendarSegment) {
  const top = (segment.startMin / 60) * CALENDAR_HOUR_PX;
  const minutes = Math.max(segment.endMin - segment.startMin, CALENDAR_MIN_VISIBLE_MIN);
  const width = 100 / segment.lanes;
  return {
    top: `${top}px`,
    height: `${(Math.min(minutes, 24 * 60 - segment.startMin) / 60) * CALENDAR_HOUR_PX}px`,
    left: `${segment.lane * width}%`,
    width: `${width}%`,
  };
}

interface SegmentLayout {
  offsetMin: number;
  continuesBefore: boolean;
  continuesAfter: boolean;
  compact: boolean;
  style: ReturnType<typeof segmentStyle>;
}

function segmentLayout(segment: CalendarSegment): SegmentLayout {
  return {
    offsetMin: segmentOffset(segment),
    continuesBefore: segment.continuesBefore,
    continuesAfter: segment.continuesAfter,
    compact: segment.endMin - segment.startMin < COMPACT_BELOW_MIN,
    style: segmentStyle(segment),
  };
}

function sameLayout(left: SegmentLayout, right: SegmentLayout): boolean {
  return (
    left.offsetMin === right.offsetMin &&
    left.continuesBefore === right.continuesBefore &&
    left.continuesAfter === right.continuesAfter &&
    left.compact === right.compact &&
    left.style.top === right.style.top &&
    left.style.height === right.style.height &&
    left.style.left === right.style.left &&
    left.style.width === right.style.width
  );
}

function segmentOffset(segment: CalendarSegment): number {
  return segment.continuesBefore ? wallMinutesBetween(segment.item.start, `${segment.day}T00:00`) : 0;
}

function TimeColumn(props: {
  day: CalendarDay;
  segments: readonly CalendarSegment[];
  overflow: readonly CalendarOverflow[];
  draft: { startMin: number; endMin: number } | null;
  preview: readonly CalendarSegment[];
  nowMinute: number | null;
}) {
  const { t } = useText();
  const ctx = useContext(CalendarGridContext);
  return (
    <div
      class="cal-col"
      data-cal-zone="time"
      data-day={props.day}
      onPointerDown={(event: PointerEvent) => {
        // Only a press on the empty grid itself, not on a card in it.
        const column = event.currentTarget;
        if (event.target !== column || !(column instanceof HTMLElement) || !ctx.canCreate()) return;
        const rect = column.getBoundingClientRect();
        ctx.beginCreate(event, props.day, ((event.clientY - rect.top) / CALENDAR_HOUR_PX) * 60);
      }}
      data-weekend={isWeekendDay(props.day) ? "" : undefined}
    >
      <For each={props.segments} keyed={(segment) => segment.item.key}>
        {(segment) => {
          // A relayout makes new segment objects; these memos pass a change on only when it shows.
          const item = createMemo(() => segment().item);
          const layout = createMemo(() => segmentLayout(segment()), { equals: sameLayout });
          return (
            <CalendarCard
              item={item()}
              variant="block"
              offsetMin={layout().offsetMin}
              continuesBefore={layout().continuesBefore}
              continuesAfter={layout().continuesAfter}
              compact={layout().compact}
              style={layout().style}
            />
          );
        }}
      </For>
      <Show when={props.draft}>
        {(draft) => (
          <CalendarDraftCard
            variant="block"
            style={{
              top: `${(draft().startMin / 60) * CALENDAR_HOUR_PX}px`,
              height: `${(Math.max(draft().endMin - draft().startMin, 45) / 60) * CALENDAR_HOUR_PX}px`,
              left: "0%",
              width: "100%",
            }}
          />
        )}
      </Show>
      <For each={props.overflow}>
        {(marker) => (
          <Button
            variant="ghost"
            size="xs"
            class="cal-overflow"
            style={{
              top: `${(marker.startMin / 60) * CALENDAR_HOUR_PX}px`,
              height: `${((marker.endMin - marker.startMin) / 60) * CALENDAR_HOUR_PX}px`,
              left: `${(marker.lane * 100) / marker.lanes}%`,
              width: `${100 / marker.lanes}%`,
            }}
            aria-label={t("app.calendar.showAll", { count: marker.count, day: ctx.longDay(props.day) })}
            data-cuelume-tap="navigate"
            onClick={() => ctx.openDay(props.day)}
          >
            {t("app.calendar.moreShort", { count: marker.count })}
          </Button>
        )}
      </For>
      <For each={props.preview}>
        {(segment) => (
          <CalendarCard
            item={segment.item}
            variant="block"
            ghost
            compact={segment.endMin - segment.startMin < COMPACT_BELOW_MIN}
            timing={{ start: segment.item.start, end: segment.item.end, allDay: false }}
            style={{ ...segmentStyle(segment), left: "0%", width: "100%" }}
          />
        )}
      </For>
      <Show when={props.nowMinute !== null}>
        <div
          class="cal-now"
          aria-hidden="true"
          style={{ top: `${((props.nowMinute ?? 0) / 60) * CALENDAR_HOUR_PX}px` }}
        />
      </Show>
    </div>
  );
}
