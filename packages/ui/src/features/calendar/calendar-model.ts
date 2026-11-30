/**
 * Fork (docs/fork/FEATURES.md, WP-CALENDAR): the calendar grid's pure model. Days, paging, item timing,
 * overlap lanes, the all-day band, drag and resize math. No DOM and no planner types: sources turn their own
 * records into `CalendarItem`s (planner events and tasks, routine runs, collection date columns).
 *
 * Times are local wall-clock strings, the planner's convention: a day is `YYYY-MM-DD`, an instant `YYYY-MM-DDTHH:MM`.
 * Wall-clock math runs on UTC dates, so clock changes never shift a card.
 */
import {
  addCalendarDays,
  addCalendarMonths,
  type CalendarDay,
  calendarDayDate,
  calendarDays,
  calendarMonthStart,
  calendarWeekStart,
} from "@openbot/team-client/routine-calendar-dates";

export type { CalendarDay };

export const CALENDAR_VIEWS = ["day", "days", "week", "month"] as const;
export type CalendarView = (typeof CALENDAR_VIEWS)[number];
export const CALENDAR_DAYS_COUNTS = [2, 3, 4, 5] as const;
export type CalendarDaysCount = (typeof CALENDAR_DAYS_COUNTS)[number];

/** One hour of the time grid, in CSS pixels: a 90-minute task is 72 px tall. */
export const CALENDAR_HOUR_PX = 48;
/** Minutes a drag or resize snaps to. */
export const CALENDAR_SNAP_MIN = 15;
/** A timed task without a duration is one hour long (Woday's rule). */
export const CALENDAR_DEFAULT_TASK_MIN = 60;
/** The shortest a card is drawn, so a zero-length routine run still has a row. */
export const CALENDAR_MIN_VISIBLE_MIN = 20;
const DAY_MIN = 24 * 60;

export interface CalendarRangeOptions {
  daysCount?: number;
  weekStartsOn?: number;
  /** Woday's Week view starts at the selected day; the Schedule page's starts on the first weekday. */
  weekFromAnchor?: boolean;
}

/** The days a view shows around its anchor day. The month view pads to whole weeks. */
export function calendarViewDays(
  anchor: CalendarDay,
  view: CalendarView,
  options: CalendarRangeOptions = {},
): CalendarDay[] {
  const weekStartsOn = options.weekStartsOn ?? 1;
  switch (view) {
    case "day":
      return [anchor];
    case "days":
      return calendarDays(anchor, clampDaysCount(options.daysCount ?? 3));
    case "week":
      return calendarDays(options.weekFromAnchor ? anchor : calendarWeekStart(anchor, weekStartsOn), 7);
    case "month": {
      const next = addCalendarMonths(anchor, 1);
      const days: CalendarDay[] = [];
      for (let week = calendarWeekStart(calendarMonthStart(anchor), weekStartsOn); week < next; ) {
        days.push(...calendarDays(week, 7));
        week = addCalendarDays(week, 7);
      }
      return days;
    }
  }
}

/** ‹ and ›: a month view pages by month, the others by the number of days they show. */
export function calendarStep(
  anchor: CalendarDay,
  view: CalendarView,
  direction: -1 | 1,
  options: CalendarRangeOptions = {},
): CalendarDay {
  switch (view) {
    case "month":
      return addCalendarMonths(anchor, direction);
    case "week":
      return addCalendarDays(anchor, direction * 7);
    case "days":
      return addCalendarDays(anchor, direction * clampDaysCount(options.daysCount ?? 3));
    case "day":
      return addCalendarDays(anchor, direction);
  }
}

export function clampDaysCount(count: number): CalendarDaysCount {
  return count <= 2 ? 2 : count >= 5 ? 5 : count === 3 ? 3 : 4;
}

export function isWeekendDay(day: CalendarDay): boolean {
  const weekday = calendarDayDate(day).getUTCDay();
  return weekday === 0 || weekday === 6;
}

/* ---------------------------------------------------------------- wall clock */

export function wallClockMs(at: string): number {
  return Date.parse(`${at.length === 10 ? `${at}T00:00` : at}:00.000Z`);
}

export function wallClockOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 16);
}

export function addWallMinutes(at: string, minutes: number): string {
  return wallClockOf(wallClockMs(at) + minutes * 60_000);
}

export function wallMinutesBetween(start: string, end: string): number {
  return Math.round((wallClockMs(end) - wallClockMs(start)) / 60_000);
}

export function minuteOfDay(at: string): number {
  return Number(at.slice(11, 13)) * 60 + Number(at.slice(14, 16));
}

export function clockText(minutes: number): string {
  const whole = Math.max(0, Math.min(DAY_MIN, Math.round(minutes)));
  return `${String(Math.floor(whole / 60)).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
}

export function parseClock(time: string): number {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));
}

export function snapMinutes(minutes: number, step = CALENDAR_SNAP_MIN): number {
  return Math.round(minutes / step) * step;
}

/** Wall-clock `now` in the local zone, as the planner stores times. */
export function localWallClock(now: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
}

/* ---------------------------------------------------------------- items */

export type CalendarItemKind = "event" | "task" | "run" | "record";
export type CalendarFilterKey = "event" | "task" | "run" | "record";
export const CALENDAR_FILTER_KEYS: readonly CalendarFilterKey[] = ["event", "task", "run", "record"];

export interface CalendarItem {
  /** Unique across every source: `<kind>:<id>`. */
  key: string;
  kind: CalendarItemKind;
  id: string;
  title: string;
  /** Timed: wall-clock start. All-day: the first day. */
  start: string;
  /** Timed: wall-clock end (exclusive). All-day: the last day (inclusive). */
  end: string;
  allDay: boolean;
  /** A task scheduled for a whole week or month: shown in the This week / This month strip. */
  period?: "week" | "month";
  /** Tasks have a checkbox. */
  checkable?: boolean;
  done?: boolean;
  /** Routine runs, collection rows and synced items cannot be moved. */
  readOnly?: boolean;
  /** Routine runs are drawn faint. */
  faint?: boolean;
  /** A run's state, for its mark. */
  status?: "active" | "paused" | "failed" | "completed";
  /** Second line: a location, a collection name, a routine's agent. */
  meta?: string;
  tags?: readonly string[];
  priority?: number;
  /** Planner tasks: the stored duration (absent means one hour). */
  durationMin?: number;
  /** For a task that was in the Inbox: dropping it schedules it. */
  inbox?: boolean;
  /** The calendar it belongs to (the funnel's per-calendar switch): `openbot`, or `<source>/<calendar id>`. */
  calendar?: string;
  /** Synced from Apple or Google: read-only here, with a lock. */
  synced?: boolean;
  /** An occurrence of a repeating event: its date ("this one" in a scope question). */
  occurrence?: string;
}

export interface CalendarTiming {
  start: string;
  end: string;
  allDay: boolean;
  period?: "week" | "month";
}

export function itemTiming(item: CalendarItem): CalendarTiming {
  return { start: item.start, end: item.end, allDay: item.allDay, ...(item.period ? { period: item.period } : {}) };
}

export interface CalendarFilter {
  hidden: readonly CalendarFilterKey[];
  /** Calendars switched off in the funnel (keys of `CalendarItem.calendar`). */
  hiddenCalendars: readonly string[];
  /** Only tasks with one of these tags; empty shows all. */
  tags: readonly string[];
  showDone: boolean;
}

export const DEFAULT_CALENDAR_FILTER: CalendarFilter = { hidden: [], hiddenCalendars: [], tags: [], showDone: true };

export function calendarFilterActive(filter: CalendarFilter): number {
  return (
    filter.hidden.length +
    (filter.hiddenCalendars.length > 0 ? 1 : 0) +
    (filter.tags.length > 0 ? 1 : 0) +
    (filter.showDone ? 0 : 1)
  );
}

export function filterCalendarItems(items: readonly CalendarItem[], filter: CalendarFilter): CalendarItem[] {
  if (calendarFilterActive(filter) === 0) return items.slice();
  const hidden = new Set(filter.hidden);
  const calendars = new Set(filter.hiddenCalendars);
  const tags = new Set(filter.tags.map((tag) => tag.toLowerCase()));
  return items.filter((item) => {
    if (hidden.has(item.kind)) return false;
    if (item.calendar !== undefined && calendars.has(item.calendar)) return false;
    if (item.kind !== "task") return true;
    if (!filter.showDone && item.done) return false;
    return tags.size === 0 || (item.tags ?? []).some((tag) => tags.has(tag.toLowerCase()));
  });
}

/* ---------------------------------------------------------------- layout */

export interface CalendarSegment {
  item: CalendarItem;
  day: CalendarDay;
  /** Minutes from the day's midnight. */
  startMin: number;
  endMin: number;
  lane: number;
  lanes: number;
  continuesBefore: boolean;
  continuesAfter: boolean;
}

/** Items a crowded cluster could not show: one "+N" marker in its last lane. */
export interface CalendarOverflow {
  day: CalendarDay;
  startMin: number;
  endMin: number;
  lane: number;
  lanes: number;
  count: number;
}

export interface CalendarTimedLayout {
  segments: Map<CalendarDay, CalendarSegment[]>;
  overflow: Map<CalendarDay, CalendarOverflow[]>;
}

/**
 * `layoutTimed` with at most `maxLanes` side by side: a cluster with more keeps its first lanes and puts the rest
 * behind a "+N" marker in the last lane (a busy week stays readable, and cheap to draw).
 */
export function layoutTimedView(
  items: readonly CalendarItem[],
  days: readonly CalendarDay[],
  maxLanes: number,
): CalendarTimedLayout {
  const segments = layoutTimed(items, days);
  const overflow = new Map<CalendarDay, CalendarOverflow[]>();
  for (const [day, list] of segments) {
    const markers: CalendarOverflow[] = [];
    if (list.some((segment) => segment.lanes > maxLanes)) {
      const kept: CalendarSegment[] = [];
      let marker: CalendarOverflow | null = null;
      for (const segment of list) {
        if (segment.lanes <= maxLanes) {
          kept.push(segment);
          continue;
        }
        if (segment.lane < maxLanes - 1) {
          kept.push({ ...segment, lanes: maxLanes });
          continue;
        }
        // Segments come sorted by start; a hidden one that starts after the marker's end opens a new marker.
        if (!marker || segment.startMin >= marker.endMin) {
          marker = {
            day,
            startMin: segment.startMin,
            endMin: visibleEnd(segment),
            lane: maxLanes - 1,
            lanes: maxLanes,
            count: 0,
          };
          markers.push(marker);
        }
        marker.count += 1;
        marker.endMin = Math.max(marker.endMin, visibleEnd(segment));
      }
      segments.set(day, kept);
    }
    overflow.set(day, markers);
  }
  return { segments, overflow };
}

/** Splits timed items into per-day segments and packs overlapping ones into side-by-side lanes. */
export function layoutTimed(
  items: readonly CalendarItem[],
  days: readonly CalendarDay[],
): Map<CalendarDay, CalendarSegment[]> {
  const shown = new Set(days);
  const byDay = new Map<CalendarDay, CalendarSegment[]>();
  for (const day of days) byDay.set(day, []);
  const first = days[0];
  const last = days.at(-1);
  if (!first || !last) return byDay;
  for (const item of items) {
    if (item.allDay || item.period) continue;
    const startDay = item.start.slice(0, 10);
    const endAt = wallClockMs(item.end) > wallClockMs(item.start) ? item.end : item.start;
    // An end at exactly midnight belongs to the day before.
    const lastDay =
      minuteOfDay(endAt) === 0 && endAt > item.start ? addCalendarDays(endAt.slice(0, 10), -1) : endAt.slice(0, 10);
    if (lastDay < first || startDay > last) continue;
    for (let day = startDay < first ? first : startDay; day <= lastDay && day <= last; day = addCalendarDays(day, 1)) {
      if (!shown.has(day)) continue;
      const startMin = day === startDay ? minuteOfDay(item.start) : 0;
      const endMin = day === endAt.slice(0, 10) ? minuteOfDay(endAt) : DAY_MIN;
      byDay.get(day)?.push({
        item,
        day,
        startMin,
        endMin: Math.max(endMin, startMin),
        lane: 0,
        lanes: 1,
        continuesBefore: day !== startDay,
        continuesAfter: day !== lastDay,
      });
    }
  }
  for (const segments of byDay.values()) packLanes(segments);
  return byDay;
}

function visibleEnd(segment: CalendarSegment): number {
  return Math.min(DAY_MIN, Math.max(segment.endMin, segment.startMin + CALENDAR_MIN_VISIBLE_MIN));
}

/** Classic interval packing: each cluster of overlapping segments shares its lane count. O(n log n). */
function packLanes(segments: CalendarSegment[]): void {
  segments.sort(
    (left, right) =>
      left.startMin - right.startMin ||
      visibleEnd(right) - visibleEnd(left) ||
      left.item.key.localeCompare(right.item.key),
  );
  let cluster: CalendarSegment[] = [];
  let laneEnds: number[] = [];
  let clusterEnd = -1;
  const close = () => {
    for (const segment of cluster) segment.lanes = laneEnds.length;
    cluster = [];
    laneEnds = [];
  };
  for (const segment of segments) {
    if (segment.startMin >= clusterEnd) close();
    let lane = laneEnds.findIndex((end) => end <= segment.startMin);
    if (lane < 0) {
      lane = laneEnds.length;
      laneEnds.push(0);
    }
    laneEnds[lane] = visibleEnd(segment);
    segment.lane = lane;
    cluster.push(segment);
    clusterEnd = Math.max(clusterEnd, visibleEnd(segment));
  }
  close();
}

export interface CalendarBandPlacement {
  item: CalendarItem;
  /** 0-based column of the first and last shown day. */
  from: number;
  to: number;
  row: number;
  continuesBefore: boolean;
  continuesAfter: boolean;
}

/** The all-day band: items span their days; rows are packed greedily, longest first. */
export function layoutAllDay(items: readonly CalendarItem[], days: readonly CalendarDay[]): CalendarBandPlacement[] {
  const first = days[0];
  const last = days.at(-1);
  if (!first || !last) return [];
  const index = new Map(days.map((day, position) => [day, position]));
  const spans: CalendarBandPlacement[] = [];
  for (const item of items) {
    if (!item.allDay || item.period) continue;
    const startDay = item.start.slice(0, 10);
    const endDay = item.end.slice(0, 10) < startDay ? startDay : item.end.slice(0, 10);
    if (endDay < first || startDay > last) continue;
    const from = index.get(startDay < first ? first : startDay) ?? 0;
    const to = index.get(endDay > last ? last : endDay) ?? days.length - 1;
    spans.push({ item, from, to, row: 0, continuesBefore: startDay < first, continuesAfter: endDay > last });
  }
  spans.sort(
    (left, right) =>
      left.from - right.from ||
      right.to - right.from - (left.to - left.from) ||
      left.item.key.localeCompare(right.item.key),
  );
  const rowEnds: number[] = [];
  for (const span of spans) {
    let row = rowEnds.findIndex((end) => end < span.from);
    if (row < 0) {
      row = rowEnds.length;
      rowEnds.push(-1);
    }
    rowEnds[row] = span.to;
    span.row = row;
  }
  return spans;
}

/** The month view: every item on each day it touches, all-day first, then by time. */
export function itemsByDay(
  items: readonly CalendarItem[],
  days: readonly CalendarDay[],
): Map<CalendarDay, CalendarItem[]> {
  const byDay = new Map<CalendarDay, CalendarItem[]>();
  for (const day of days) byDay.set(day, []);
  const first = days[0];
  const last = days.at(-1);
  if (!first || !last) return byDay;
  for (const item of items) {
    if (item.period) continue;
    const startDay = item.start.slice(0, 10);
    let endDay = item.allDay ? item.end.slice(0, 10) : item.end.slice(0, 10);
    if (!item.allDay && minuteOfDay(item.end) === 0 && item.end > item.start) endDay = addCalendarDays(endDay, -1);
    if (endDay < startDay) endDay = startDay;
    if (endDay < first || startDay > last) continue;
    for (let day = startDay < first ? first : startDay; day <= endDay && day <= last; day = addCalendarDays(day, 1))
      byDay.get(day)?.push(item);
  }
  for (const list of byDay.values())
    list.sort(
      (left, right) =>
        Number(right.allDay) - Number(left.allDay) ||
        left.start.localeCompare(right.start) ||
        left.title.localeCompare(right.title),
    );
  return byDay;
}

/** Tasks for a whole week (Week view) or month (Month view) that overlap the shown days. */
export function periodItems(
  items: readonly CalendarItem[],
  period: "week" | "month",
  days: readonly CalendarDay[],
  weekStartsOn = 1,
): CalendarItem[] {
  const first = days[0];
  const last = days.at(-1);
  if (!first || !last) return [];
  return items.filter((item) => {
    if (item.period !== period) return false;
    const day = item.start.slice(0, 10);
    const start = period === "week" ? calendarWeekStart(day, weekStartsOn) : calendarMonthStart(day);
    const end = period === "week" ? addCalendarDays(start, 6) : addCalendarDays(addCalendarMonths(start, 1), -1);
    return start <= last && end >= first;
  });
}

/** Where the grid opens scrolled to: the working day's start, or earlier when an item starts before it. */
export function firstVisibleMinute(segments: Iterable<readonly CalendarSegment[]>, workStartMin: number): number {
  let earliest = workStartMin;
  for (const list of segments)
    for (const segment of list) if (!segment.continuesBefore) earliest = Math.min(earliest, segment.startMin);
  return Math.max(0, earliest - 30);
}

/* ---------------------------------------------------------------- drag math */

/** A timed item moved so it starts at `day` + `startMin`: same length, possibly across midnight. */
export function movedTiming(item: CalendarItem, day: CalendarDay, startMin: number): CalendarTiming {
  const length = item.allDay || item.period ? (item.durationMin ?? CALENDAR_DEFAULT_TASK_MIN) : timedLength(item);
  const start = `${day}T${clockText(Math.max(0, Math.min(DAY_MIN - CALENDAR_SNAP_MIN, startMin)))}`;
  return { start, end: addWallMinutes(start, length), allDay: false };
}

/** An item dropped on the all-day band or a month cell at `day`: all-day items keep their day span. */
export function movedToDay(item: CalendarItem, day: CalendarDay): CalendarTiming {
  if (item.allDay && !item.period) {
    const span = Math.max(
      0,
      Math.round((wallClockMs(item.end.slice(0, 10)) - wallClockMs(item.start.slice(0, 10))) / 86_400_000),
    );
    return { start: day, end: addCalendarDays(day, span), allDay: true };
  }
  return { start: day, end: day, allDay: true };
}

/** A month-view drop: a timed item keeps its time of day and length. */
export function movedKeepingTime(item: CalendarItem, day: CalendarDay): CalendarTiming {
  if (item.allDay || item.period) return movedToDay(item, day);
  return movedTiming(item, day, minuteOfDay(item.start));
}

export function movedToPeriod(day: CalendarDay, period: "week" | "month", weekStartsOn = 1): CalendarTiming {
  const start = period === "week" ? calendarWeekStart(day, weekStartsOn) : calendarMonthStart(day);
  return { start, end: start, allDay: true, period };
}

/** Dragging the top or bottom edge. The card never gets shorter than one snap step. */
export function resizedTiming(
  item: CalendarItem,
  edge: "start" | "end",
  day: CalendarDay,
  minute: number,
): CalendarTiming {
  const at = `${day}T${clockText(Math.max(0, Math.min(DAY_MIN, minute)))}`;
  if (edge === "end") {
    const earliest = addWallMinutes(item.start, CALENDAR_SNAP_MIN);
    return {
      start: item.start,
      end: wallClockMs(at) < wallClockMs(earliest) ? earliest : normalEnd(at),
      allDay: false,
    };
  }
  const latest = addWallMinutes(item.end, -CALENDAR_SNAP_MIN);
  return { start: wallClockMs(at) > wallClockMs(latest) ? latest : at, end: item.end, allDay: false };
}

function normalEnd(at: string): string {
  return at.slice(11) === "24:00" ? `${addCalendarDays(at.slice(0, 10), 1)}T00:00` : at;
}

export function timedLength(item: Pick<CalendarItem, "start" | "end">): number {
  return Math.max(CALENDAR_SNAP_MIN, wallMinutesBetween(item.start, item.end));
}

export function sameTiming(left: CalendarTiming, right: CalendarTiming): boolean {
  return (
    left.start === right.start && left.end === right.end && left.allDay === right.allDay && left.period === right.period
  );
}

/** Keyboard moves: ↑↓ by a snap step, ←→ by a day; an all-day item moves by days only. */
export function nudgedTiming(item: CalendarItem, minutes: number, days: number): CalendarTiming {
  if (item.allDay || item.period) {
    const day = addCalendarDays(item.start.slice(0, 10), days);
    return item.period ? movedToPeriod(day, item.period) : movedToDay(item, day);
  }
  const start = addWallMinutes(item.start, minutes + days * DAY_MIN);
  return { start, end: addWallMinutes(start, timedLength(item)), allDay: false };
}

export function nudgedEnd(item: CalendarItem, minutes: number): CalendarTiming {
  const end = addWallMinutes(item.end, minutes);
  return wallMinutesBetween(item.start, end) < CALENDAR_SNAP_MIN
    ? itemTiming(item)
    : { start: item.start, end, allDay: false };
}
