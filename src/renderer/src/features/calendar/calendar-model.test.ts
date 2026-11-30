import {
  type PlannerEvent,
  type PlannerTask,
  plannerEventOccurrences,
  plannerOccurrenceOp,
  plannerOccurrences,
} from "@openbot/contracts/planner";
import {
  CALENDAR_HOUR_PX,
  type CalendarItem,
  calendarStep,
  calendarViewDays,
  filterCalendarItems,
  firstVisibleMinute,
  itemsByDay,
  layoutAllDay,
  layoutTimed,
  layoutTimedView,
  movedKeepingTime,
  movedTiming,
  movedToDay,
  movedToPeriod,
  nudgedEnd,
  nudgedTiming,
  periodItems,
  resizedTiming,
  wallMinutesBetween,
} from "@openbot/ui/features/calendar/calendar-model";
import {
  createPlannerItemCache,
  optimisticItem,
  plannerEventItem,
  plannerTaskItem,
  plannerTimingOp,
} from "@openbot/ui/features/calendar/calendar-planner";
import { describe, expect, it } from "vitest";
import { createCalendarHistory } from "./calendar-history";

const timed = (key: string, start: string, end: string, extra: Partial<CalendarItem> = {}): CalendarItem => ({
  key,
  kind: "event",
  id: key,
  title: key,
  start,
  end,
  allDay: false,
  ...extra,
});

const base = {
  owner: { kind: "user" as const },
  links: [],
  source: "ui" as const,
  createdBy: { kind: "user" as const },
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
};

function plannerTask(patch: Partial<PlannerTask>): PlannerTask {
  return {
    ...base,
    id: "t1",
    title: "Write the report",
    status: "todo",
    priority: 0,
    tags: [],
    order: 0,
    assignees: [],
    drafts: [],
    ...patch,
  };
}

function plannerEvent(patch: Partial<PlannerEvent>): PlannerEvent {
  return {
    ...base,
    id: "e1",
    title: "Review",
    start: "2026-11-26T10:00",
    end: "2026-11-26T11:30",
    allDay: false,
    attendees: [],
    ...patch,
  };
}

describe("calendar ranges", () => {
  it("starts Days and Week at the anchor, as Woday does, and pads Month to whole weeks", () => {
    expect(calendarViewDays("2026-11-26", "day")).toEqual(["2026-11-26"]);
    expect(calendarViewDays("2026-11-26", "days", { daysCount: 3 })).toEqual([
      "2026-11-26",
      "2026-11-27",
      "2026-11-28",
    ]);
    expect(calendarViewDays("2026-11-26", "week", { weekFromAnchor: true })[0]).toBe("2026-11-26");
    expect(calendarViewDays("2026-11-26", "week")[0]).toBe("2026-11-23");
    const month = calendarViewDays("2026-11-26", "month");
    expect(month[0]).toBe("2026-10-26");
    expect(month.length % 7).toBe(0);
    expect(month.at(-1)).toBe("2026-12-06");
  });

  it("pages by the shown days, a week, or a month", () => {
    expect(calendarStep("2026-11-26", "days", 1, { daysCount: 4 })).toBe("2026-11-30");
    expect(calendarStep("2026-11-26", "week", -1)).toBe("2026-11-19");
    expect(calendarStep("2026-11-26", "month", 1)).toBe("2026-12-01");
    expect(calendarStep("2026-11-26", "day", -1)).toBe("2026-11-25");
  });
});

describe("layout", () => {
  it("draws a 90-minute task 1.5 hours tall", () => {
    const item = plannerTaskItem(plannerTask({ due: { date: "2026-11-26", time: "13:00" }, durationMin: 90 }));
    if (!item) throw new Error("no item");
    const [segment] = layoutTimed([item], ["2026-11-26"]).get("2026-11-26") ?? [];
    expect(segment?.endMin).toBe(13 * 60 + 90);
    expect((((segment?.endMin ?? 0) - (segment?.startMin ?? 0)) / 60) * CALENDAR_HOUR_PX).toBe(1.5 * CALENDAR_HOUR_PX);
    expect(item.checkable).toBe(true);
  });

  it("a timed task without a duration is an hour long", () => {
    const item = plannerTaskItem(plannerTask({ due: { date: "2026-11-26", time: "09:00" } }));
    expect(item?.end).toBe("2026-11-26T10:00");
  });

  it("packs overlapping items into lanes and leaves the rest full width", () => {
    const segments =
      layoutTimed(
        [
          timed("a", "2026-11-26T09:00", "2026-11-26T10:00"),
          timed("b", "2026-11-26T09:30", "2026-11-26T10:30"),
          timed("c", "2026-11-26T10:00", "2026-11-26T11:00"),
          timed("d", "2026-11-26T12:00", "2026-11-26T13:00"),
        ],
        ["2026-11-26"],
      ).get("2026-11-26") ?? [];
    const byKey = new Map(segments.map((segment) => [segment.item.key, segment]));
    expect(byKey.get("a")?.lanes).toBe(2);
    expect(byKey.get("b")?.lane).toBe(1);
    expect(byKey.get("c")?.lane).toBe(0);
    expect(byKey.get("d")).toMatchObject({ lane: 0, lanes: 1 });
  });

  it("puts a crowded cluster's extra lanes behind one +N marker", () => {
    const crowd = Array.from({ length: 7 }, (_, index) => timed(`c${index}`, "2026-11-26T09:00", "2026-11-26T10:00"));
    const { segments, overflow } = layoutTimedView(
      [...crowd, timed("alone", "2026-11-26T12:00", "2026-11-26T13:00")],
      ["2026-11-26"],
      4,
    );
    const shown = segments.get("2026-11-26") ?? [];
    expect(shown.filter((segment) => segment.item.key.startsWith("c"))).toHaveLength(3);
    expect(shown.every((segment) => segment.lane < 3)).toBe(true);
    expect(shown.find((segment) => segment.item.key === "alone")?.lanes).toBe(1);
    expect(overflow.get("2026-11-26")).toEqual([
      { day: "2026-11-26", startMin: 540, endMin: 600, lane: 3, lanes: 4, count: 4 },
    ]);
  });

  it("splits an item that crosses midnight into two segments", () => {
    const days = ["2026-11-26", "2026-11-27"];
    const layout = layoutTimed([timed("flight", "2026-11-26T22:30", "2026-11-27T01:30")], days);
    expect(layout.get("2026-11-26")?.[0]).toMatchObject({
      startMin: 22 * 60 + 30,
      endMin: 24 * 60,
      continuesAfter: true,
    });
    expect(layout.get("2026-11-27")?.[0]).toMatchObject({ startMin: 0, endMin: 90, continuesBefore: true });
  });

  it("does not draw an item that ends at midnight on the next day", () => {
    const layout = layoutTimed([timed("late", "2026-11-26T23:00", "2026-11-27T00:00")], ["2026-11-26", "2026-11-27"]);
    expect(layout.get("2026-11-27")).toEqual([]);
  });

  it("packs the all-day band into rows and spans days", () => {
    const placements = layoutAllDay(
      [
        { ...timed("trip", "2026-11-27", "2026-11-29"), allDay: true },
        { ...timed("holiday", "2026-11-28", "2026-11-28"), allDay: true },
        { ...timed("before", "2026-11-20", "2026-11-26"), allDay: true },
      ],
      calendarViewDays("2026-11-26", "days", { daysCount: 5 }),
    );
    const byKey = new Map(placements.map((placement) => [placement.item.key, placement]));
    expect(byKey.get("trip")).toMatchObject({ from: 1, to: 3, row: 0 });
    expect(byKey.get("holiday")?.row).toBe(1);
    expect(byKey.get("before")).toMatchObject({ from: 0, to: 0, continuesBefore: true });
  });

  it("puts week and month tasks in their strips and lists a day's items for the month view", () => {
    const week = { ...timed("week", "2026-11-24", "2026-11-24"), allDay: true, period: "week" as const };
    const month = { ...timed("month", "2026-11-03", "2026-11-03"), allDay: true, period: "month" as const };
    const days = calendarViewDays("2026-11-26", "week", { weekFromAnchor: true });
    expect(periodItems([week, month], "week", days).map((item) => item.key)).toEqual(["week"]);
    expect(
      periodItems([week, month], "month", calendarViewDays("2026-11-26", "month")).map((item) => item.key),
    ).toEqual(["month"]);
    const byDay = itemsByDay([timed("x", "2026-11-26T09:00", "2026-11-26T10:00"), week], days);
    expect(byDay.get("2026-11-26")?.map((item) => item.key)).toEqual(["x"]);
  });

  it("opens at the working day or the earliest item", () => {
    const layout = layoutTimed([timed("early", "2026-11-26T06:00", "2026-11-26T07:00")], ["2026-11-26"]);
    expect(firstVisibleMinute(layout.values(), 9 * 60)).toBe(5 * 60 + 30);
    expect(firstVisibleMinute(new Map().values(), 9 * 60)).toBe(8 * 60 + 30);
  });

  it("filters by kind, tag and done", () => {
    const items = [
      timed("event", "2026-11-26T09:00", "2026-11-26T10:00"),
      { ...timed("task", "2026-11-26T09:00", "2026-11-26T10:00"), kind: "task" as const, done: true, tags: ["Work"] },
      { ...timed("run", "2026-11-26T09:00", "2026-11-26T10:00"), kind: "run" as const },
    ];
    expect(
      filterCalendarItems(items, { hidden: ["run"], hiddenCalendars: [], tags: [], showDone: true }).map(
        (item) => item.key,
      ),
    ).toEqual(["event", "task"]);
    expect(
      filterCalendarItems(items, { hidden: [], hiddenCalendars: [], tags: ["work"], showDone: true }).map(
        (item) => item.key,
      ),
    ).toEqual(["event", "task", "run"]);
    expect(
      filterCalendarItems(items, { hidden: [], hiddenCalendars: [], tags: [], showDone: false }).map(
        (item) => item.key,
      ),
    ).toEqual(["event", "run"]);
  });
});

describe("drag math", () => {
  const meeting = timed("m", "2026-11-26T10:00", "2026-11-26T11:30");

  it("a move keeps the length, also across midnight", () => {
    expect(movedTiming(meeting, "2026-11-28", 14 * 60)).toEqual({
      start: "2026-11-28T14:00",
      end: "2026-11-28T15:30",
      allDay: false,
    });
    const late = movedTiming(meeting, "2026-11-28", 23 * 60);
    expect(late.end).toBe("2026-11-29T00:30");
    expect(wallMinutesBetween(late.start, late.end)).toBe(90);
  });

  it("a dropped Inbox task keeps its own duration", () => {
    const inbox: CalendarItem = {
      ...timed("i", "2026-11-26", "2026-11-26"),
      kind: "task",
      allDay: true,
      inbox: true,
      durationMin: 90,
    };
    expect(movedTiming(inbox, "2026-11-27", 9 * 60).end).toBe("2026-11-27T10:30");
  });

  it("all-day items keep their day span; month drops keep the time of day", () => {
    const trip = { ...timed("trip", "2026-11-27", "2026-11-29"), allDay: true };
    expect(movedToDay(trip, "2026-12-01")).toEqual({ start: "2026-12-01", end: "2026-12-03", allDay: true });
    expect(movedKeepingTime(meeting, "2026-12-01")).toEqual({
      start: "2026-12-01T10:00",
      end: "2026-12-01T11:30",
      allDay: false,
    });
    expect(movedToPeriod("2026-11-26", "week")).toEqual({
      start: "2026-11-23",
      end: "2026-11-23",
      allDay: true,
      period: "week",
    });
  });

  it("resizing never makes a card shorter than a snap step", () => {
    expect(resizedTiming(meeting, "end", "2026-11-26", 12 * 60).end).toBe("2026-11-26T12:00");
    expect(resizedTiming(meeting, "end", "2026-11-26", 9 * 60).end).toBe("2026-11-26T10:15");
    expect(resizedTiming(meeting, "start", "2026-11-26", 11 * 60 + 30).start).toBe("2026-11-26T11:15");
    expect(resizedTiming(meeting, "end", "2026-11-26", 24 * 60).end).toBe("2026-11-27T00:00");
  });

  it("keyboard nudges move by a step or a day and resize with shift", () => {
    expect(nudgedTiming(meeting, 15, 0).start).toBe("2026-11-26T10:15");
    expect(nudgedTiming(meeting, 0, 1).end).toBe("2026-11-27T11:30");
    expect(nudgedEnd(meeting, -15).end).toBe("2026-11-26T11:15");
  });
});

describe("planner ops", () => {
  it("a moved event keeps its length in one update", () => {
    const item = plannerEventItem(plannerEvent({}));
    expect(plannerTimingOp(item, movedTiming(item, "2026-11-27", 15 * 60))).toEqual({
      kind: "update",
      entity: "event",
      id: "e1",
      patch: { start: "2026-11-27T15:00", end: "2026-11-27T16:30", allDay: false },
    });
  });

  it("a moved task changes only its due time; a resize also its duration", () => {
    const item = plannerTaskItem(plannerTask({ due: { date: "2026-11-26", time: "13:00" }, durationMin: 90 }));
    if (!item) throw new Error("no item");
    expect(plannerTimingOp(item, movedTiming(item, "2026-11-26", 16 * 60))).toEqual({
      kind: "update",
      entity: "task",
      id: "t1",
      patch: { due: { date: "2026-11-26", time: "16:00" } },
    });
    expect(plannerTimingOp(item, resizedTiming(item, "end", "2026-11-26", 15 * 60))).toMatchObject({
      patch: { due: { date: "2026-11-26", time: "13:00" }, durationMin: 120 },
    });
  });

  it("dropping an Inbox task schedules it and makes it a to-do; the strip gives a period", () => {
    const task = plannerTask({ status: "inbox" });
    const item: CalendarItem = {
      ...timed("task:t1", "2026-11-26", "2026-11-26"),
      kind: "task",
      id: "t1",
      allDay: true,
      inbox: true,
    };
    expect(plannerTimingOp(item, movedTiming(item, "2026-11-27", 9 * 60))).toEqual({
      kind: "move",
      ids: [task.id],
      to: { due: { date: "2026-11-27", time: "09:00" }, status: "todo" },
    });
    const dated = plannerTaskItem(plannerTask({ due: { date: "2026-11-26" } }));
    if (!dated) throw new Error("no item");
    expect(plannerTimingOp(dated, movedToPeriod("2026-11-26", "month"))).toMatchObject({
      patch: { due: { date: "2026-11-01", period: "month" } },
    });
  });

  it("read-only items make no op", () => {
    expect(
      plannerTimingOp(
        { ...plannerEventItem(plannerEvent({})), readOnly: true },
        movedToDay(meetingItem(), "2026-11-27"),
      ),
    ).toBeNull();
  });

  it("reads synced all-day events with an exclusive end", () => {
    const item = plannerEventItem(plannerEvent({ allDay: true, start: "2026-11-26T00:00", end: "2026-11-28T00:00" }));
    expect(item).toMatchObject({ start: "2026-11-26", end: "2026-11-27", allDay: true });
  });

  it("keeps an unchanged record's item object across reloads", () => {
    const cache = createPlannerItemCache();
    const event = plannerEvent({});
    const first = cache.items([event], []);
    const second = cache.items([{ ...event }], []);
    expect(second[0]).toBe(first[0]);
    const third = cache.items([{ ...event, updatedAt: "2026-11-02T00:00:00.000Z", start: "2026-11-26T12:00" }], []);
    expect(third[0]).not.toBe(first[0]);
  });

  it("shows the moved item at once", () => {
    const item = plannerTaskItem(plannerTask({ status: "inbox", due: { date: "2026-11-26" } }));
    if (!item) throw new Error("no item");
    const moved = optimisticItem(item, movedTiming(item, "2026-11-26", 600));
    expect(moved).toMatchObject({ start: "2026-11-26T10:00", end: "2026-11-26T11:00", allDay: false, durationMin: 60 });
    expect(moved.inbox).toBeUndefined();
  });
});

describe("repeating events", () => {
  it("expands day, week (with weekdays), month and year rules in a range", () => {
    expect(plannerOccurrences("2026-11-02", { every: "day", interval: 2 }, "2026-11-01", "2026-11-08")).toEqual([
      "2026-11-02",
      "2026-11-04",
      "2026-11-06",
      "2026-11-08",
    ]);
    expect(
      plannerOccurrences("2026-11-02", { every: "week", interval: 1, weekdays: [1, 3] }, "2026-11-09", "2026-11-15"),
    ).toEqual(["2026-11-09", "2026-11-11"]);
    expect(plannerOccurrences("2026-11-02", { every: "week", interval: 2 }, "2026-11-01", "2026-11-30")).toEqual([
      "2026-11-02",
      "2026-11-16",
      "2026-11-30",
    ]);
    expect(plannerOccurrences("2026-01-31", { every: "month", interval: 1 }, "2026-01-01", "2026-05-31")).toEqual([
      "2026-01-31",
      "2026-03-31",
      "2026-05-31",
    ]);
    expect(plannerOccurrences("2024-11-26", { every: "year", interval: 1 }, "2026-11-01", "2026-11-30")).toEqual([
      "2026-11-26",
    ]);
  });

  it("honours until, count and the left-out dates", () => {
    const rule = { every: "day" as const, interval: 1, count: 3, exceptDates: ["2026-11-03"] };
    expect(plannerOccurrences("2026-11-02", rule, "2026-11-01", "2026-11-30")).toEqual(["2026-11-02", "2026-11-04"]);
    expect(
      plannerOccurrences("2026-11-02", { every: "day", interval: 1, until: "2026-11-03" }, "2026-11-01", "2026-11-30"),
    ).toEqual(["2026-11-02", "2026-11-03"]);
  });

  it("makes one card per occurrence with its own key and keeps the length", () => {
    const event = plannerEvent({
      start: "2026-11-02T09:00",
      end: "2026-11-02T09:30",
      repeat: { every: "week", interval: 1 },
    });
    expect(plannerEventOccurrences(event, "2026-11-08", "2026-11-17")).toEqual([
      { date: "2026-11-09", start: "2026-11-09T09:00", end: "2026-11-09T09:30" },
      { date: "2026-11-16", start: "2026-11-16T09:00", end: "2026-11-16T09:30" },
    ]);
    const items = createPlannerItemCache().items([event], [], { from: "2026-11-08", to: "2026-11-17" });
    expect(items.map((item) => [item.key, item.occurrence, item.start])).toEqual([
      ["event:e1@2026-11-09", "2026-11-09", "2026-11-09T09:00"],
      ["event:e1@2026-11-16", "2026-11-16", "2026-11-16T09:00"],
    ]);
  });

  it("this one: leaves the date out and copies the event to its new time, in one batch; all: moves the series", () => {
    const series = plannerEvent({
      start: "2026-11-02T09:00",
      end: "2026-11-02T09:30",
      repeat: { every: "week", interval: 1 },
    });
    const one = plannerOccurrenceOp(
      series,
      "2026-11-09",
      { start: "2026-11-10T15:00", end: "2026-11-10T15:30", allDay: false },
      "one",
    );
    expect(one).toMatchObject({
      kind: "batch",
      ops: [
        { kind: "update", id: "e1", patch: { repeat: { exceptDates: ["2026-11-09"] } } },
        { kind: "create", entity: "event", item: { start: "2026-11-10T15:00", end: "2026-11-10T15:30" } },
      ],
    });
    expect(
      plannerOccurrenceOp(
        series,
        "2026-11-09",
        { start: "2026-11-09T10:00", end: "2026-11-09T11:00", allDay: false },
        "all",
      ),
    ).toEqual({
      kind: "update",
      entity: "event",
      id: "e1",
      patch: { start: "2026-11-02T10:00", end: "2026-11-02T11:00", allDay: false },
    });
    expect(plannerOccurrenceOp(series, "2026-11-09", "delete", "one")).toMatchObject({
      patch: { repeat: { exceptDates: ["2026-11-09"] } },
    });
    expect(plannerOccurrenceOp(series, "2026-11-09", "delete", "all")).toEqual({
      kind: "trash",
      entity: "event",
      ids: ["e1"],
    });
  });

  it("files synced events under their calendar and hides a calendar switched off", () => {
    const synced = plannerEventItem(
      plannerEvent({ calendarId: "google:me/work", external: { source: "google:me", id: "x", readOnly: true } }),
    );
    expect(synced).toMatchObject({ calendar: "google:me/work", synced: true, readOnly: true });
    expect(plannerEventItem(plannerEvent({})).calendar).toBe("openbot");
    expect(
      filterCalendarItems([synced], { hidden: [], hiddenCalendars: ["google:me/work"], tags: [], showDone: true }),
    ).toEqual([]);
  });
});

describe("calendar undo history", () => {
  it("undoes groups newest first and redoes the undo", async () => {
    const calls: string[] = [];
    const history = createCalendarHistory(async (input) => {
      calls.push(input.groupId ?? "");
      return {
        status: "applied",
        refs: [],
        change: {
          id: "c",
          seq: 1,
          at: "",
          actor: { kind: "user" },
          groupId: `undo:${input.groupId}`,
          op: { kind: "batch", ops: [] },
          inverse: { kind: "batch", ops: [] },
          summary: "",
          refs: [],
          undoable: true,
        },
      };
    });
    history.record("calendar:a");
    history.record("calendar:b");
    await history.undo();
    expect(calls).toEqual(["calendar:b"]);
    expect(history.canRedo()).toBe(true);
    await history.redo();
    expect(calls).toEqual(["calendar:b", "undo:calendar:b"]);
    history.record("calendar:c");
    expect(history.canRedo()).toBe(false);
  });
});

function meetingItem(): CalendarItem {
  return timed("m", "2026-11-26T10:00", "2026-11-26T11:30");
}
