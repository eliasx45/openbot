import { createContext } from "solid-js";
import type { CalendarDay, CalendarItem, CalendarTiming } from "./calendar-model";

export interface CalendarDrag {
  item: CalendarItem;
  mode: "move" | "start" | "end";
  /** Minutes between the card's start and the grab point. */
  grabMin: number;
  /** Where the card lands now; null over nothing. */
  timing: CalendarTiming | null;
  x: number;
  y: number;
}

/** A new item being typed in place: where it goes and what it becomes. */
export interface CalendarDraft {
  kind: "event" | "task";
  timing: CalendarTiming;
}

export interface CalendarGridContextValue {
  /** The inline new item, if one is open. */
  draft: () => CalendarDraft | null;
  setDraft: (draft: CalendarDraft | null) => void;
  /** Saves the draft with its title (empty: drops it). */
  saveDraft: (title: string) => void;
  canCreate: () => boolean;
  /** Press on an empty time slot: a click makes a one-hour draft, a drag picks the span. */
  beginCreate: (event: PointerEvent, day: CalendarDay, minute: number) => void;
  /** Opens the side pane on an item or a day. */
  openPane: (key: string) => void;
  /** The `#rrggbb` of an item's calendar, if it has one. */
  calendarColor: (calendar: string | undefined) => string | undefined;
  days: () => CalendarDay[];
  today: () => CalendarDay;
  nowWall: () => string;
  drag: () => CalendarDrag | null;
  /** The dragged item's key; changes only when a drag starts or ends, not on every move. */
  draggingKey: () => string | null;
  selected: () => string | null;
  select: (key: string | null) => void;
  beginDrag: (
    event: PointerEvent,
    item: CalendarItem,
    mode: CalendarDrag["mode"],
    grabMin: number,
    onClick?: () => void,
  ) => void;
  commit: (item: CalendarItem, timing: CalendarTiming) => void;
  toggle: (item: CalendarItem, done: boolean) => void;
  /** The completion sound (WP-MOTION's `playTaskCompletionSound`), on the click that completes. */
  completeSound: () => void;
  remove: (item: CalendarItem) => void;
  open: (item: CalendarItem) => void;
  openDay: (day: CalendarDay) => void;
  canMove: () => boolean;
  canToggle: () => boolean;
  canRemove: () => boolean;
  dayText: (day: CalendarDay, options: Intl.DateTimeFormatOptions) => string;
  timeText: (at: string) => string;
  /** The hour grid's label: "9 AM" or "09". */
  hourText: (hour: number) => string;
  longDay: (day: CalendarDay) => string;
  whenText: (timing: CalendarTiming) => string;
  setScroller: (element: HTMLElement) => void;
}

export const CalendarGridContext = createContext<CalendarGridContextValue>();
