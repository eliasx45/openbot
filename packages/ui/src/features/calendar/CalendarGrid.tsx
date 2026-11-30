/**
 * Fork (docs/fork/FEATURES.md, WP-CALENDAR): the planner calendar grid, generalized from the Schedule page's
 * `RoutineCalendar`. Day, Days (2–5), Week and Month views; an all-day band and This week / This month strips;
 * task cards with a checkbox whose height is their duration; faint routine runs; read-only collection dates;
 * drag to move or resize (the length stays), drops from the Inbox, tinted weekends and working hours.
 *
 * Every view and layout switch is instant (REPORT.md §3a). A drag moves only its ghost: the grid measures its
 * drop zones once when the drag starts and never reads layout while the pointer moves.
 */
import {
  Alert,
  AlertActions,
  AlertContent,
  AlertDescription,
  Button,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  DropdownMenu,
  dialogOpen,
  Filter,
  IconButton,
  Inbox,
} from "@openbot/ui";
import { PageHeader, type PageHeaderFrame } from "@openbot/ui/features/window/PageHeader";
import { SidePane } from "@openbot/ui/planner-motion/SidePane";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, For, Match, onSettled, Show, Switch } from "solid-js";
import { useText } from "../../text";
import { MenuMark } from "../sidebar/SidebarFilterMenu";
import { CalendarDayPane } from "./CalendarDayPane";
import { CalendarInbox } from "./CalendarInbox";
import { CalendarMonthView } from "./CalendarMonthView";
import { CalendarTimeView } from "./CalendarTimeView";
import {
  type CalendarDraft,
  type CalendarDrag,
  CalendarGridContext,
  type CalendarGridContextValue,
} from "./calendar-grid-context";
import {
  addWallMinutes,
  CALENDAR_DAYS_COUNTS,
  CALENDAR_FILTER_KEYS,
  CALENDAR_HOUR_PX,
  CALENDAR_SNAP_MIN,
  type CalendarDay,
  type CalendarFilter,
  type CalendarFilterKey,
  type CalendarItem,
  type CalendarTiming,
  type CalendarView,
  calendarFilterActive,
  calendarStep,
  calendarViewDays,
  clampDaysCount,
  clockText,
  filterCalendarItems,
  localWallClock,
  movedKeepingTime,
  movedTiming,
  movedToDay,
  movedToPeriod,
  resizedTiming,
  sameTiming,
  snapMinutes,
} from "./calendar-model";

export interface CalendarNavigation {
  view: CalendarView;
  daysCount: number;
  anchor: CalendarDay;
}

export interface CalendarWorkingHours {
  /** Minutes from midnight. */
  start: number;
  end: number;
}

export interface CalendarGridProps extends CalendarNavigation {
  /** Fork (WP-UNDO): extra header buttons, such as History. */
  headerActions?: JSX.Element | undefined;
  items: readonly CalendarItem[];
  now: Date;
  weekStartsOn?: number;
  workingHours: CalendarWorkingHours;
  tintWeekends: boolean;
  filter: CalendarFilter;
  /** The funnel's switches: only kinds some source can show. */
  filterKeys?: readonly CalendarFilterKey[];
  tags?: readonly string[];
  state?: "ready" | "loading" | "error";
  errorText?: string;
  inbox?: readonly CalendarItem[] | undefined;
  /** Fork (ux sweep): the Inbox's first read has not answered: no "Nothing in the Inbox" before the tasks. */
  inboxLoading?: boolean | undefined;
  inboxTotal?: number;
  inboxOpen?: boolean;
  frame?: PageHeaderFrame | undefined;
  /** Fork (WP-VIEWS): the saved-view tabs under the title. */
  tabs?: JSX.Element | undefined;
  onNavigate: (next: CalendarNavigation) => void;
  onFilterChange: (filter: CalendarFilter) => void;
  onWorkingHoursChange?: (hours: CalendarWorkingHours) => void;
  onTintWeekendsChange?: (tint: boolean) => void;
  onInboxOpenChange?: (open: boolean) => void;
  onCreateInboxTask?: (title: string) => void;
  onMove?: (item: CalendarItem, timing: CalendarTiming) => void;
  onToggle?: (item: CalendarItem, done: boolean) => void;
  onCompleteSound?: () => void;
  onDelete?: (item: CalendarItem) => void;
  onOpen?: (item: CalendarItem) => void;
  onRetry?: () => void;
  /** Synced calendars (and OpenBot's own) for the funnel's per-calendar switches and the cards' colours. */
  calendars?: readonly CalendarSourceCalendar[];
  /** The side pane: `item:<key>`, `day:<date>`, or null (then the Inbox shows when it is on). */
  pane?: string | null;
  onPaneChange?: (pane: string | null) => void;
  /** The item pane's content (the page knows the record behind a card). */
  renderItemPane?: (item: CalendarItem) => JSX.Element;
  /** Click or drag on an empty slot, then type a title and press Return. */
  onCreate?: (draft: CalendarNewItem) => void;
}

export interface CalendarSourceCalendar {
  /** `CalendarItem.calendar`. */
  key: string;
  title: string;
  /** The account or source ("iCloud", "Google · name@example.com", "OpenBot"). */
  group: string;
  /** `#rrggbb`; none: the calendar's default (OpenBot's own events). */
  color?: string | undefined;
}

export interface CalendarNewItem {
  kind: "event" | "task";
  title: string;
  start: string;
  end: string;
  allDay: boolean;
}

const DRAG_THRESHOLD_PX = 4;
const AUTOSCROLL_EDGE_PX = 40;
const AUTOSCROLL_MAX_PX = 18;
const DAY_STARTS = [6, 7, 8, 9, 10, 11, 12].map((hour) => hour * 60);
const DAY_ENDS = [15, 16, 17, 18, 19, 20, 21, 22, 23].map((hour) => hour * 60);

const FILTER_LABEL = {
  event: "app.calendar.filterEvents",
  task: "app.calendar.filterTasks",
  run: "app.calendar.filterRuns",
  record: "app.calendar.filterRecords",
} as const;

const PREVIOUS_LABEL = {
  day: "app.calendar.previousDay",
  days: "app.calendar.previousDays",
  week: "app.calendar.previousWeek",
  month: "app.calendar.previousMonth",
} as const;

const NEXT_LABEL = {
  day: "app.calendar.nextDay",
  days: "app.calendar.nextDays",
  week: "app.calendar.nextWeek",
  month: "app.calendar.nextMonth",
} as const;

interface DropZone {
  kind: "time" | "band" | "month" | "week" | "month-strip" | "inbox";
  day: CalendarDay;
  rect: DOMRect;
}

/**
 * A zone's rect clipped to the scrolling box around it: an all-day cell is as tall as all the band's rows, and a
 * month cell can sit under the fold, but only the part on screen takes a drop.
 */
function visibleRect(element: HTMLElement): DOMRect {
  const rect = element.getBoundingClientRect();
  const clip = element.parentElement?.closest<HTMLElement>(".cal-band, .cal-month-grid")?.getBoundingClientRect();
  if (!clip) return rect;
  const top = Math.max(rect.top, clip.top);
  const bottom = Math.min(rect.bottom, clip.bottom);
  return new DOMRect(rect.left, top, rect.width, Math.max(0, bottom - top));
}

export function CalendarGrid(props: CalendarGridProps) {
  const text = useText();
  const { t, format } = text;
  const weekStartsOn = () => props.weekStartsOn ?? 1;
  const rangeOptions = () => ({ daysCount: props.daysCount, weekStartsOn: weekStartsOn(), weekFromAnchor: true });
  const days = createMemo(() => calendarViewDays(props.anchor, props.view, rangeOptions()));
  const nowWall = createMemo(() => localWallClock(props.now));
  const today = () => nowWall().slice(0, 10);
  const visible = createMemo(() => filterCalendarItems(props.items, props.filter));
  const [selected, setSelected] = createSignal<string | null>(null);
  const [drag, setDrag] = createSignal<CalendarDrag | null>(null);
  const [announcement, setAnnouncement] = createSignal("");
  const draggingKey = createMemo(() => drag()?.item.key ?? null);
  const [draft, setDraft] = createSignal<CalendarDraft | null>(null);
  const colors = createMemo(
    () =>
      new Map(
        (props.calendars ?? []).flatMap((calendar) =>
          calendar.color ? [[calendar.key, calendar.color] as const] : [],
        ),
      ),
  );
  // Fork (ux sweep): the grid stays hidden until its first read answers, so the empty week never shows a frame
  // before the items and the all-day row never pushes the hours down. Later reloads (a week switch) keep it shown.
  const [readyOnce, setReadyOnce] = createSignal(false);
  const shownOnce = () => readyOnce() || props.state !== "loading";
  createEffect(shownOnce, (shown) => {
    if (shown) setReadyOnce(true);
  });
  /** The side pane's content key: an item, a day, the Inbox, or nothing. */
  const paneKey = createMemo(() => props.pane ?? (props.inbox !== undefined && props.inboxOpen ? "inbox" : null));
  const paneItem = createMemo(() => {
    const key = paneKey();
    if (!key?.startsWith("item:")) return null;
    const itemKey = key.slice(5);
    return props.items.find((item) => item.key === itemKey) ?? null;
  });

  // Hundreds of cards share a few dozen times and days: format each once per locale.
  const formatted = new Map<string, string>();
  const cached = (key: string, make: () => string) => {
    const full = `${format.locale}\u0000${key}`;
    let value = formatted.get(full);
    if (value === undefined) {
      if (formatted.size > 5_000) formatted.clear();
      value = make();
      formatted.set(full, value);
    }
    return value;
  };
  const dayText = (day: CalendarDay, options: Intl.DateTimeFormatOptions) =>
    cached(`d${day}${JSON.stringify(options)}`, () =>
      format.date(new Date(`${day}T12:00:00.000Z`), { ...options, timeZone: "UTC" }),
    );
  const timeText = (at: string) =>
    cached(`t${at.slice(11) || "00:00"}`, () =>
      format.date(new Date(`${at.length === 10 ? `${at}T00:00` : at}:00.000Z`), {
        hour: "numeric",
        minute: "2-digit",
        timeZone: "UTC",
      }),
    );
  const longDay = (day: CalendarDay) => dayText(day, { weekday: "long", month: "long", day: "numeric" });
  const whenText = (timing: CalendarTiming) => {
    if (timing.period === "week") return t("app.calendar.weekOf", { day: longDay(timing.start.slice(0, 10)) });
    if (timing.period === "month") return dayText(timing.start.slice(0, 10), { month: "long", year: "numeric" });
    if (timing.allDay) return longDay(timing.start.slice(0, 10));
    return t("app.calendar.whenTimed", {
      day: longDay(timing.start.slice(0, 10)),
      start: timeText(timing.start),
      end: timeText(timing.end),
    });
  };

  const title = () => {
    const first = days()[0] ?? props.anchor;
    const last = days().at(-1) ?? props.anchor;
    if (props.view === "day") {
      if (first === today()) return t("app.calendar.today");
      return dayText(first, { weekday: "long" });
    }
    if (props.view === "month") return dayText(props.anchor, { month: "long" });
    return t("app.calendar.range", {
      start: dayText(first, { month: "short", day: "numeric" }),
      end:
        first.slice(0, 7) === last.slice(0, 7)
          ? dayText(last, { day: "numeric" })
          : dayText(last, { month: "short", day: "numeric" }),
    });
  };
  const subtitle = () => {
    if (props.view === "day") return dayText(props.anchor, { year: "numeric", month: "long", day: "numeric" });
    return dayText(days().at(-1) ?? props.anchor, { year: "numeric" });
  };

  const navigate = (patch: Partial<CalendarNavigation>) =>
    props.onNavigate({ view: props.view, daysCount: props.daysCount, anchor: props.anchor, ...patch });
  const step = (direction: -1 | 1) =>
    navigate({ anchor: calendarStep(props.anchor, props.view, direction, rangeOptions()) });
  const showsToday = () =>
    days().includes(today()) && (props.view !== "month" || props.anchor.slice(0, 7) === today().slice(0, 7));
  const viewLabel = () =>
    props.view === "days"
      ? t("app.calendar.viewDays", { count: clampDaysCount(props.daysCount) })
      : t(
          props.view === "day"
            ? "app.calendar.viewDay"
            : props.view === "week"
              ? "app.calendar.viewWeek"
              : "app.calendar.viewMonth",
        );

  /* ------------------------------------------------------------ moves */

  const commit = (item: CalendarItem, timing: CalendarTiming) => {
    if (
      sameTiming(timing, {
        start: item.start,
        end: item.end,
        allDay: item.allDay,
        ...(item.period ? { period: item.period } : {}),
      }) &&
      !item.inbox
    )
      return;
    props.onMove?.(item, timing);
    setAnnouncement(t("app.calendar.moved", { title: item.title, when: whenText(timing) }));
  };

  /* ------------------------------------------------------------ drag */

  let root: HTMLElement | undefined;
  let scroller: HTMLElement | undefined;
  let scrollTop = 0;

  const measure = (): { zones: DropZone[]; scrollRect: DOMRect | null; scrollTop: number } => {
    const zones: DropZone[] = [];
    for (const element of root?.querySelectorAll<HTMLElement>("[data-cal-zone]") ?? []) {
      const kind = element.dataset.calZone;
      const day = element.dataset.day ?? "";
      if (
        kind === "time" ||
        kind === "band" ||
        kind === "month" ||
        kind === "week" ||
        kind === "month-strip" ||
        kind === "inbox"
      )
        zones.push({ kind, day, rect: visibleRect(element) });
    }
    return { zones, scrollRect: scroller?.getBoundingClientRect() ?? null, scrollTop };
  };

  /** Where `item` lands for a pointer at (x, y); null over nothing. */
  const resolveTarget = (
    current: CalendarDrag,
    geometry: ReturnType<typeof measure>,
    x: number,
    y: number,
  ): CalendarTiming | null => {
    const inside = (rect: DOMRect) => x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
    const scrollRect = geometry.scrollRect;
    for (const zone of geometry.zones) {
      if (zone.kind === "time" && (!scrollRect || y < scrollRect.top || y >= scrollRect.bottom)) continue;
      if (zone.kind === "time") {
        if (x < zone.rect.left || x >= zone.rect.right) continue;
        const top = zone.rect.top - (scrollTop - geometry.scrollTop);
        const minute = ((y - top) / CALENDAR_HOUR_PX) * 60;
        if (current.mode === "move") return movedTiming(current.item, zone.day, snapMinutes(minute - current.grabMin));
        return resizedTiming(current.item, current.mode, zone.day, snapMinutes(minute));
      }
      if (!inside(zone.rect) || current.mode !== "move") continue;
      if (current.item.readOnly) return null;
      switch (zone.kind) {
        case "inbox":
          return null;
        case "band":
          return movedToDay(current.item, zone.day);
        case "month":
          return movedKeepingTime(current.item, zone.day);
        case "week":
          return current.item.kind === "task" ? movedToPeriod(zone.day, "week", weekStartsOn()) : null;
        case "month-strip":
          return current.item.kind === "task" ? movedToPeriod(zone.day, "month", weekStartsOn()) : null;
      }
    }
    return null;
  };

  /**
   * Starts a possible drag. `grabMin` is how far into the card the pointer grabbed it, so the card does not
   * jump under the pointer. Returns at once; a press that never moves is a click.
   */
  const beginDrag = (
    event: PointerEvent,
    item: CalendarItem,
    mode: CalendarDrag["mode"],
    grabMin: number,
    onClick?: () => void,
  ) => {
    if (event.button !== 0 || item.readOnly || !props.onMove) {
      if (event.button === 0) onClick?.();
      return;
    }
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    let started = false;
    let geometry: ReturnType<typeof measure> | null = null;
    let current: CalendarDrag = { item, mode, grabMin, timing: null, x: startX, y: startY };
    let frame = 0;
    let lastX = startX;
    let lastY = startY;

    const update = () => {
      if (!geometry) return;
      const timing = resolveTarget(current, geometry, lastX, lastY);
      current = { ...current, timing, x: lastX, y: lastY };
      setDrag(current);
    };
    // Autoscroll near the grid's top or bottom edge, inside the grid, once the pointer has been well inside it:
    // a drag that only passes the edge (from the Inbox or the band) does not scroll.
    let armed = false;
    const autoscroll = () => {
      frame = 0;
      if (!started || !scroller || !geometry?.scrollRect || (current.mode === "move" && current.timing?.allDay)) return;
      const rect = geometry.scrollRect;
      if (lastX < rect.left || lastX > rect.right || lastY < rect.top || lastY > rect.bottom) return;
      const above = rect.top + AUTOSCROLL_EDGE_PX - lastY;
      const below = lastY - (rect.bottom - AUTOSCROLL_EDGE_PX);
      if (above <= 0 && below <= 0) armed = true;
      const speed =
        above > 0 ? -Math.min(AUTOSCROLL_MAX_PX, above / 2) : below > 0 ? Math.min(AUTOSCROLL_MAX_PX, below / 2) : 0;
      if (!armed || speed === 0) return;
      scroller.scrollTop += speed;
      scrollTop = scroller.scrollTop;
      update();
      frame = requestAnimationFrame(autoscroll);
    };
    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== pointerId) return;
      lastX = moveEvent.clientX;
      lastY = moveEvent.clientY;
      if (!started) {
        if (Math.hypot(lastX - startX, lastY - startY) < DRAG_THRESHOLD_PX) return;
        started = true;
        geometry = measure();
        root?.setAttribute("data-dragging", mode);
      }
      moveEvent.preventDefault();
      update();
      if (!frame) frame = requestAnimationFrame(autoscroll);
    };
    const finish = (commitDrop: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", onEscape, true);
      window.removeEventListener("blur", cancel);
      if (frame) cancelAnimationFrame(frame);
      root?.removeAttribute("data-dragging");
      setDrag(null);
      if (!started) {
        onClick?.();
        return;
      }
      if (commitDrop && current.timing) commit(item, current.timing);
    };
    const up = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== pointerId) return;
      lastX = upEvent.clientX;
      lastY = upEvent.clientY;
      if (started) update();
      finish(true);
    };
    const cancel = () => finish(false);
    const onEscape = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key !== "Escape") return;
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      finish(false);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", onEscape, true);
    window.addEventListener("blur", cancel);
  };

  /** A press on an empty time slot: a click drafts one hour; a drag picks the span (snapped to 15 minutes). */
  const beginCreate = (event: PointerEvent, day: CalendarDay, minute: number) => {
    if (event.button !== 0 || !props.onCreate) return;
    event.preventDefault();
    const startMin = Math.max(
      0,
      Math.min(24 * 60 - CALENDAR_SNAP_MIN, Math.floor(minute / CALENDAR_SNAP_MIN) * CALENDAR_SNAP_MIN),
    );
    const startY = event.clientY;
    const kind = draft()?.kind ?? "event";
    let endMin = Math.min(24 * 60, startMin + 60);
    let dragged = false;
    const at = (end: number) => {
      const start = `${day}T${clockText(startMin)}`;
      return { kind, timing: { start, end: addWallMinutes(start, end - startMin), allDay: false } };
    };
    const move = (moveEvent: PointerEvent) => {
      const delta = ((moveEvent.clientY - startY) / CALENDAR_HOUR_PX) * 60;
      if (!dragged && Math.abs(moveEvent.clientY - startY) < DRAG_THRESHOLD_PX) return;
      dragged = true;
      endMin = Math.min(24 * 60, Math.max(startMin + CALENDAR_SNAP_MIN, snapMinutes(minute + delta)));
      setDraft(at(endMin));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setDraft(at(dragged ? endMin : Math.min(24 * 60, startMin + 60)));
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const context: CalendarGridContextValue = {
    days,
    today,
    nowWall,
    drag,
    draggingKey,
    selected,
    select: (key) => setSelected(key),
    beginDrag,
    commit,
    toggle: (item, done) => {
      props.onToggle?.(item, done);
      setAnnouncement(t(done ? "app.calendar.completed" : "app.calendar.reopened", { title: item.title }));
    },
    completeSound: () => props.onCompleteSound?.(),
    remove: (item) => props.onDelete?.(item),
    open: (item) => props.onOpen?.(item),
    openDay: (day) => navigate({ view: "day", anchor: day }),
    openPane: (key) => props.onPaneChange?.(key),
    calendarColor: (calendar) => (calendar === undefined ? undefined : colors().get(calendar)),
    draft,
    setDraft,
    canCreate: () => props.onCreate !== undefined,
    saveDraft: (title) => {
      const current = draft();
      setDraft(null);
      const name = title.trim();
      if (!current || !name) return;
      props.onCreate?.({ kind: current.kind, title: name, ...current.timing });
    },
    beginCreate: (event, day, minute) => beginCreate(event, day, minute),
    canMove: () => props.onMove !== undefined,
    canToggle: () => props.onToggle !== undefined,
    canRemove: () => props.onDelete !== undefined,
    dayText,
    timeText,
    hourText: (hour) => format.date(new Date(Date.UTC(2000, 0, 1, hour)), { hour: "numeric", timeZone: "UTC" }),
    longDay,
    whenText,
    setScroller: (element) => {
      scroller = element;
      scrollTop = element.scrollTop;
      element.addEventListener(
        "scroll",
        () => {
          scrollTop = element.scrollTop;
        },
        { passive: true },
      );
    },
  };

  // D, W, M, T and ←/→ work while the focus is in the calendar or nowhere (after a drag, a click on empty space).
  onSettled(() => {
    const element = root;
    if (!element) return;
    const keys = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || dialogOpen()) return;
      const target = event.target;
      const inside = target instanceof Node && element.contains(target);
      if (!inside && target !== document.body && target !== document.documentElement) return;
      if (target instanceof HTMLElement && target.closest("input, textarea, [contenteditable], .ui-action-menu"))
        return;
      const view = event.key === "d" ? "day" : event.key === "w" ? "week" : event.key === "m" ? "month" : null;
      if (view) navigate({ view });
      else if (event.key === "t") navigate({ anchor: today() });
      else if (event.key === "ArrowLeft") step(-1);
      else if (event.key === "ArrowRight") step(1);
      else if (event.key === "n" && props.onCreate) {
        // N: a new item at the next hour of the shown day (the keyboard's way to the click on an empty slot).
        const day = days().includes(today()) ? today() : (days()[0] ?? props.anchor);
        const hour = day === today() ? Math.min(23, Number(nowWall().slice(11, 13)) + 1) : 9;
        const start = `${day}T${String(hour).padStart(2, "0")}:00`;
        setDraft({ kind: draft()?.kind ?? "event", timing: { start, end: addWallMinutes(start, 60), allDay: false } });
      } else if (event.key === "Escape" && inside) {
        setSelected(null);
        props.onPaneChange?.(null);
      } else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  });

  const filterCount = () => calendarFilterActive(props.filter);
  const setFilter = (patch: Partial<CalendarFilter>) => props.onFilterChange({ ...props.filter, ...patch });
  const toggleHidden = (key: CalendarFilterKey, shown: boolean) =>
    setFilter({
      hidden: shown ? props.filter.hidden.filter((hidden) => hidden !== key) : [...props.filter.hidden, key],
    });
  const toggleCalendar = (key: string, on: boolean) =>
    setFilter({
      hiddenCalendars: on
        ? props.filter.hiddenCalendars.filter((hidden) => hidden !== key)
        : [...props.filter.hiddenCalendars, key],
    });
  const toggleTag = (tag: string, on: boolean) =>
    setFilter({ tags: on ? [...props.filter.tags, tag] : props.filter.tags.filter((picked) => picked !== tag) });

  return (
    <CalendarGridContext value={context}>
      <section
        ref={root}
        class="cal"
        aria-labelledby="cal-heading"
        data-view={props.view}
        data-side={paneKey() !== null ? "" : undefined}
        style={{
          "--cal-hour": `${CALENDAR_HOUR_PX}px`,
          "--cal-work-start": `${(props.workingHours.start / 60) * CALENDAR_HOUR_PX}px`,
          "--cal-work-end": `${(props.workingHours.end / 60) * CALENDAR_HOUR_PX}px`,
        }}
        data-tint-weekends={props.tintWeekends ? "" : undefined}
      >
        <PageHeader title={t("app.calendar.title")} headingId="cal-heading" frame={props.frame}>
          {props.headerActions}
        </PageHeader>
        {props.tabs}
        <div class="cal-toolbar">
          <div class="cal-title">
            <p class="cal-range" aria-live="polite">
              {title()}
            </p>
            <p class="cal-subtitle">{subtitle()}</p>
          </div>
          <div class="cal-controls">
            <DropdownMenu.Root placement="bottom-end" gutter={4}>
              <DropdownMenu.Trigger
                class="cal-pill cal-view-trigger"
                aria-label={t("app.calendar.viewLabel", { view: viewLabel() })}
              >
                <span>{viewLabel()}</span>
                <ChevronDown aria-hidden="true" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content class="cal-menu" aria-label={t("app.calendar.view")}>
                  <DropdownMenu.RadioGroup
                    value={props.view === "days" ? `days-${clampDaysCount(props.daysCount)}` : props.view}
                    onChange={(value: string) => {
                      if (value === "day" || value === "week" || value === "month") navigate({ view: value });
                    }}
                  >
                    <DropdownMenu.RadioItem value="day" closeOnSelect>
                      <MenuMark on={props.view === "day"} />
                      <span>{t("app.calendar.viewDay")}</span>
                    </DropdownMenu.RadioItem>
                  </DropdownMenu.RadioGroup>
                  <DropdownMenu.Sub overlap gutter={4}>
                    <DropdownMenu.SubTrigger>
                      <MenuMark on={props.view === "days"} />
                      <span>{t("app.calendar.viewDaysMenu")}</span>
                      <ChevronRight class="cal-menu-chevron" aria-hidden="true" />
                    </DropdownMenu.SubTrigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.SubContent
                        class="ui-action-menu cal-menu"
                        aria-label={t("app.calendar.viewDaysMenu")}
                      >
                        <DropdownMenu.RadioGroup
                          value={props.view === "days" ? String(clampDaysCount(props.daysCount)) : ""}
                          onChange={(value: string) =>
                            navigate({ view: "days", daysCount: clampDaysCount(Number(value)) })
                          }
                        >
                          <For each={CALENDAR_DAYS_COUNTS}>
                            {(count) => (
                              <DropdownMenu.RadioItem value={String(count)} closeOnSelect>
                                <MenuMark on={props.view === "days" && clampDaysCount(props.daysCount) === count} />
                                <span>{t("app.calendar.viewDays", { count })}</span>
                              </DropdownMenu.RadioItem>
                            )}
                          </For>
                        </DropdownMenu.RadioGroup>
                      </DropdownMenu.SubContent>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Sub>
                  <DropdownMenu.RadioGroup
                    value={props.view}
                    onChange={(value: string) => {
                      if (value === "week" || value === "month") navigate({ view: value });
                    }}
                  >
                    <DropdownMenu.RadioItem value="week" closeOnSelect>
                      <MenuMark on={props.view === "week"} />
                      <span>{t("app.calendar.viewWeek")}</span>
                    </DropdownMenu.RadioItem>
                    <DropdownMenu.RadioItem value="month" closeOnSelect>
                      <MenuMark on={props.view === "month"} />
                      <span>{t("app.calendar.viewMonth")}</span>
                    </DropdownMenu.RadioItem>
                  </DropdownMenu.RadioGroup>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>

            <DropdownMenu.Root placement="bottom-end" gutter={4}>
              <DropdownMenu.Trigger
                class={["cal-pill cal-icon-pill", { "cal-pill-active": filterCount() > 0 }]}
                aria-label={
                  filterCount() > 0
                    ? t("app.calendar.filterActive", { count: filterCount() })
                    : t("app.calendar.filter")
                }
              >
                <Filter aria-hidden="true" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content class="cal-menu" aria-label={t("app.calendar.filter")}>
                  <For
                    each={CALENDAR_FILTER_KEYS.filter((key) =>
                      (props.filterKeys ?? CALENDAR_FILTER_KEYS).includes(key),
                    )}
                  >
                    {(key) => (
                      <DropdownMenu.CheckboxItem
                        checked={!props.filter.hidden.includes(key)}
                        closeOnSelect={false}
                        onChange={(on: boolean) => toggleHidden(key, on)}
                      >
                        <MenuMark on={!props.filter.hidden.includes(key)} />
                        <span>{t(FILTER_LABEL[key])}</span>
                      </DropdownMenu.CheckboxItem>
                    )}
                  </For>
                  <DropdownMenu.CheckboxItem
                    checked={props.filter.showDone}
                    closeOnSelect={false}
                    onChange={(on: boolean) => setFilter({ showDone: on })}
                  >
                    <MenuMark on={props.filter.showDone} />
                    <span>{t("app.calendar.filterDone")}</span>
                  </DropdownMenu.CheckboxItem>
                  <Show when={(props.calendars?.length ?? 0) > 1}>
                    <DropdownMenu.Sub overlap gutter={4}>
                      <DropdownMenu.SubTrigger>
                        <MenuMark on={props.filter.hiddenCalendars.length === 0} />
                        <span>{t("app.calendar.filterCalendars")}</span>
                        <ChevronRight class="cal-menu-chevron" aria-hidden="true" />
                      </DropdownMenu.SubTrigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.SubContent
                          class="ui-action-menu cal-menu"
                          aria-label={t("app.calendar.filterCalendars")}
                        >
                          <For each={props.calendars}>
                            {(calendar, index) => (
                              <>
                                <Show when={index() > 0 && props.calendars?.[index() - 1]?.group !== calendar.group}>
                                  <DropdownMenu.Separator />
                                </Show>
                                <DropdownMenu.CheckboxItem
                                  checked={!props.filter.hiddenCalendars.includes(calendar.key)}
                                  closeOnSelect={false}
                                  onChange={(on: boolean) => toggleCalendar(calendar.key, on)}
                                >
                                  <span
                                    class="cal-calendar-dot"
                                    data-off={props.filter.hiddenCalendars.includes(calendar.key) ? "" : undefined}
                                    style={{ "--cal-color": calendar.color }}
                                    aria-hidden="true"
                                  />
                                  <span class="cal-calendar-name">{calendar.title}</span>
                                  <span class="ui-menu-trailing">{calendar.group}</span>
                                </DropdownMenu.CheckboxItem>
                              </>
                            )}
                          </For>
                        </DropdownMenu.SubContent>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Sub>
                  </Show>
                  <Show when={(props.tags?.length ?? 0) > 0}>
                    <DropdownMenu.Sub overlap gutter={4}>
                      <DropdownMenu.SubTrigger>
                        <MenuMark on={props.filter.tags.length > 0} />
                        <span>{t("app.calendar.filterTags")}</span>
                        <ChevronRight class="cal-menu-chevron" aria-hidden="true" />
                      </DropdownMenu.SubTrigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.SubContent
                          class="ui-action-menu cal-menu"
                          aria-label={t("app.calendar.filterTags")}
                        >
                          <DropdownMenu.CheckboxItem
                            checked={props.filter.tags.length === 0}
                            closeOnSelect={false}
                            onChange={() => setFilter({ tags: [] })}
                          >
                            <MenuMark on={props.filter.tags.length === 0} />
                            <span>{t("app.calendar.filterAllTags")}</span>
                          </DropdownMenu.CheckboxItem>
                          <DropdownMenu.Separator />
                          <For each={props.tags}>
                            {(tag) => (
                              <DropdownMenu.CheckboxItem
                                checked={props.filter.tags.includes(tag)}
                                closeOnSelect={false}
                                onChange={(on: boolean) => toggleTag(tag, on)}
                              >
                                <MenuMark on={props.filter.tags.includes(tag)} />
                                <span>#{tag}</span>
                              </DropdownMenu.CheckboxItem>
                            )}
                          </For>
                        </DropdownMenu.SubContent>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Sub>
                  </Show>
                  <Show when={props.onTintWeekendsChange || props.onWorkingHoursChange}>
                    <DropdownMenu.Separator />
                  </Show>
                  <Show when={props.onTintWeekendsChange}>
                    {(change) => (
                      <DropdownMenu.CheckboxItem
                        checked={props.tintWeekends}
                        closeOnSelect={false}
                        onChange={(on: boolean) => change()(on)}
                      >
                        <MenuMark on={props.tintWeekends} />
                        <span>{t("app.calendar.tintWeekends")}</span>
                      </DropdownMenu.CheckboxItem>
                    )}
                  </Show>
                  <Show when={props.onWorkingHoursChange}>
                    {(change) => (
                      <>
                        <HoursMenu
                          label={t("app.calendar.dayStarts")}
                          value={props.workingHours.start}
                          options={DAY_STARTS.filter((minute) => minute < props.workingHours.end)}
                          timeText={(minute) => timeText(`2000-01-01T${clockText(minute)}`)}
                          onChange={(start) => change()({ ...props.workingHours, start })}
                        />
                        <HoursMenu
                          label={t("app.calendar.dayEnds")}
                          value={props.workingHours.end}
                          options={DAY_ENDS.filter((minute) => minute > props.workingHours.start)}
                          timeText={(minute) => timeText(`2000-01-01T${clockText(minute)}`)}
                          onChange={(end) => change()({ ...props.workingHours, end })}
                        />
                      </>
                    )}
                  </Show>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>

            <Button
              variant="ghost"
              size="sm"
              class="cal-pill"
              disabled={showsToday()}
              data-cuelume-tap="navigate"
              onClick={() => navigate({ anchor: today() })}
            >
              {t("app.calendar.today")}
            </Button>
            <IconButton
              variant="ghost"
              class="cal-pill cal-icon-pill"
              label={t(PREVIOUS_LABEL[props.view])}
              data-cuelume-tap="navigate"
              onClick={() => step(-1)}
            >
              <ChevronLeft aria-hidden="true" />
            </IconButton>
            <IconButton
              variant="ghost"
              class="cal-pill cal-icon-pill"
              label={t(NEXT_LABEL[props.view])}
              data-cuelume-tap="navigate"
              onClick={() => step(1)}
            >
              <ChevronRight aria-hidden="true" />
            </IconButton>
            <Show when={props.inbox !== undefined}>
              <IconButton
                variant="ghost"
                class={["cal-pill cal-icon-pill", { "cal-pill-active": props.inboxOpen === true }]}
                label={props.inboxOpen ? t("app.calendar.inboxHide") : t("app.calendar.inboxShow")}
                aria-pressed={props.inboxOpen ? "true" : "false"}
                onClick={() => props.onInboxOpenChange?.(!props.inboxOpen)}
              >
                <Inbox aria-hidden="true" />
              </IconButton>
            </Show>
          </div>
        </div>

        <div class="cal-body">
          <div class="cal-main" data-first-load={shownOnce() ? undefined : ""}>
            <Show
              when={props.state !== "error"}
              fallback={
                <Alert tone="danger" class="cal-error">
                  <AlertContent>
                    <AlertDescription>{props.errorText ?? t("app.calendar.loadFailed")}</AlertDescription>
                  </AlertContent>
                  <Show when={props.onRetry}>
                    <AlertActions>
                      <Button variant="outline" size="sm" onClick={() => props.onRetry?.()}>
                        {t("common.retry")}
                      </Button>
                    </AlertActions>
                  </Show>
                </Alert>
              }
            >
              <Show when={props.state === "loading"}>
                <p class="sr-only" role="status">
                  {t("app.calendar.loading")}
                </p>
              </Show>
              <Show
                when={props.view === "month"}
                fallback={
                  <CalendarTimeView
                    items={visible()}
                    view={props.view}
                    weekStartsOn={weekStartsOn()}
                    workStart={props.workingHours.start}
                    loading={props.state === "loading"}
                  />
                }
              >
                <CalendarMonthView items={visible()} anchor={props.anchor} weekStartsOn={weekStartsOn()} />
              </Show>
            </Show>
          </div>
          <SidePane
            class="cal-side"
            open={paneKey() !== null}
            itemKey={paneKey() ?? ""}
            label={paneItem() ? t("app.calendar.itemPane") : t("app.calendar.inbox")}
          >
            {(key) => (
              <Switch>
                <Match when={key === "inbox"}>
                  <CalendarInbox
                    items={props.inbox ?? []}
                    loading={props.inboxLoading}
                    total={props.inboxTotal}
                    onCreate={props.onCreateInboxTask}
                  />
                </Match>
                <Match when={key.startsWith("day:")}>
                  <CalendarDayPane day={key.slice(4)} items={visible()} onClose={() => props.onPaneChange?.(null)} />
                </Match>
                <Match when={key.startsWith("item:") && paneItem()}>{(item) => props.renderItemPane?.(item())}</Match>
              </Switch>
            )}
          </SidePane>
        </div>
        <Show when={drag()?.item.inbox && drag()?.timing === null ? drag() : undefined}>
          {(floating) => (
            <div
              class="cal-floating"
              aria-hidden="true"
              style={{ transform: `translate(${floating().x + 12}px, ${floating().y + 8}px)` }}
            >
              {floating().item.title}
            </div>
          )}
        </Show>
        <p class="sr-only" aria-live="polite">
          {announcement()}
        </p>
      </section>
    </CalendarGridContext>
  );
}

function HoursMenu(props: {
  label: string;
  value: number;
  options: readonly number[];
  timeText: (minute: number) => string;
  onChange: (minute: number) => void;
}) {
  return (
    <DropdownMenu.Sub overlap gutter={4}>
      <DropdownMenu.SubTrigger>
        <MenuMark on={false} />
        <span>{props.label}</span>
        <span class="ui-menu-trailing">{props.timeText(props.value)}</span>
        <ChevronRight class="cal-menu-chevron" aria-hidden="true" />
      </DropdownMenu.SubTrigger>
      <DropdownMenu.Portal>
        <DropdownMenu.SubContent class="ui-action-menu cal-menu" aria-label={props.label}>
          <DropdownMenu.RadioGroup
            value={String(props.value)}
            onChange={(value: string) => props.onChange(Number(value))}
          >
            <For each={props.options}>
              {(minute) => (
                <DropdownMenu.RadioItem value={String(minute)} closeOnSelect={false}>
                  <MenuMark on={props.value === minute} />
                  <span>{props.timeText(minute)}</span>
                </DropdownMenu.RadioItem>
              )}
            </For>
          </DropdownMenu.RadioGroup>
        </DropdownMenu.SubContent>
      </DropdownMenu.Portal>
    </DropdownMenu.Sub>
  );
}

export type { CalendarDrag };
