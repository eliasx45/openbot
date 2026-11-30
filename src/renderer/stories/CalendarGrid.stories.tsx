// Fork (docs/fork/FEATURES.md, WP-CALENDAR): the planner calendar grid with fake data. The stories keep their own
// state, so dragging, resizing, checking and dropping from the Inbox work here as on the page.

import { addCalendarDays } from "@openbot/team-client/routine-calendar-dates";
import {
  CalendarGrid,
  type CalendarNavigation,
  type CalendarSourceCalendar,
} from "@openbot/ui/features/calendar/CalendarGrid";
import { type CalendarItemDetails, CalendarItemPane } from "@openbot/ui/features/calendar/CalendarItemPane";
import {
  addWallMinutes,
  type CalendarFilter,
  type CalendarItem,
  type CalendarView,
  DEFAULT_CALENDAR_FILTER,
} from "@openbot/ui/features/calendar/calendar-model";
import { optimisticItem } from "@openbot/ui/features/calendar/calendar-planner";
import { createSignal, snapshot } from "solid-js";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

/** Thursday 26 Nov 2026, 10:40 local time. */
const NOW = new Date(2026, 10, 26, 10, 40);
const TODAY = "2026-11-26";

function at(dayOffset: number, time: string): string {
  return `${addCalendarDays(TODAY, dayOffset)}T${time}`;
}

function event(
  id: string,
  title: string,
  start: string,
  minutes: number,
  extra: Partial<CalendarItem> = {},
): CalendarItem {
  return {
    key: `event:${id}`,
    kind: "event",
    id,
    title,
    start,
    end: addWallMinutes(start, minutes),
    allDay: false,
    ...extra,
  };
}

function task(
  id: string,
  title: string,
  start: string,
  minutes: number | undefined,
  extra: Partial<CalendarItem> = {},
): CalendarItem {
  return {
    key: `task:${id}`,
    kind: "task",
    id,
    title,
    start,
    end: addWallMinutes(start, minutes ?? 60),
    allDay: false,
    checkable: true,
    done: false,
    ...(minutes === undefined ? {} : { durationMin: minutes }),
    ...extra,
  };
}

function allDay(
  kind: "event" | "task",
  id: string,
  title: string,
  first: number,
  last = first,
  extra: Partial<CalendarItem> = {},
): CalendarItem {
  const start = addCalendarDays(TODAY, first);
  return {
    key: `${kind}:${id}`,
    kind,
    id,
    title,
    start,
    end: addCalendarDays(TODAY, last),
    allDay: true,
    ...(kind === "task" ? { checkable: true, done: false } : {}),
    ...extra,
  };
}

function run(id: string, title: string, start: string, status: CalendarItem["status"] = "active"): CalendarItem {
  return {
    key: `run:${id}`,
    kind: "run",
    id,
    title,
    start,
    end: addWallMinutes(start, 30),
    allDay: false,
    readOnly: true,
    faint: true,
    status,
    meta: "Chief of Staff",
  };
}

const ITEMS: CalendarItem[] = [
  event("design-review", "Design review · Anna", at(0, "10:00"), 90, { meta: "Studio Nord" }),
  task("pushups", "Pushups ×100", at(0, "07:30"), 30, { tags: ["health"] }),
  task("review-pr", "Review Mark's pull request", at(0, "13:00"), 90, { priority: 3, tags: ["work"] }),
  task("release-notes", "Write release notes", at(1, "09:30"), 45, { tags: ["work"] }),
  event("dinner", "Dinner with Pete", at(0, "19:00"), 120, { meta: "Kantine" }),
  event("team-sync", "Team sync", at(4, "11:15"), 45),
  event("overlap-a", "1:1 Sara", at(1, "14:00"), 60),
  event("overlap-b", "Vendor call", at(1, "14:30"), 60),
  task("overlap-c", "Prepare the deck", at(1, "14:15"), 90, { priority: 2 }),
  task("groceries", "Buy groceries for the week", at(2, "18:00"), undefined, { done: true }),
  event("late-flight", "Flight to Lisbon", at(3, "22:30"), 180, { meta: "LIS" }),
  allDay("event", "lisbon", "Weekend in Lisbon", 3, 4),
  allDay("task", "taxes", "File the tax return", 1, 1, { priority: 3 }),
  allDay("event", "holiday", "Company holiday", 5),
  allDay("task", "week-plan", "Plan the sprint", 0, 0, { period: "week" }),
  allDay("task", "month-budget", "Close November's budget", 0, 0, { period: "month" }),
  event("sync-1", "Sprint review", at(2, "11:00"), 60, { calendar: "google:me/work", synced: true, readOnly: true }),
  event("sync-2", "Swim practice", at(4, "17:00"), 90, { calendar: "google:me/family", synced: true, readOnly: true }),
  event("sync-3", "Plumber visit", at(1, "08:00"), 60, {
    calendar: "apple-calendar/home",
    synced: true,
    readOnly: true,
  }),
  ...[0, 1, 2, 3, 4, 5, 6].map((day) =>
    event(`standup`, "Standup", at(day, "09:00"), 15, {
      key: `event:standup@${addCalendarDays(TODAY, day)}`,
      occurrence: addCalendarDays(TODAY, day),
    }),
  ),
  run("brief-1", "Morning brief", at(0, "07:00"), "completed"),
  run("brief-2", "Morning brief", at(1, "07:00")),
  run("brief-3", "Morning brief", at(4, "07:00"), "paused"),
  run("digest", "Paper digest", at(2, "08:30"), "failed"),
];

const INBOX: CalendarItem[] = [
  "Read last year's brief",
  "Book the meeting room",
  "Call the plumber",
  "Draft the November newsletter",
].map((title, index) => ({
  key: `task:inbox-${index}`,
  kind: "task",
  id: `inbox-${index}`,
  title,
  start: TODAY,
  end: TODAY,
  allDay: true,
  checkable: true,
  done: false,
  inbox: true,
  ...(index === 3 ? { durationMin: 90 } : {}),
}));

/** 2,000 events and 400 tasks in one month: the "busy month" stress test (REPORT.md §6 row 9). */
function busyMonth(): CalendarItem[] {
  const items: CalendarItem[] = [];
  let seed = 7;
  const random = () => {
    seed = (seed * 16_807) % 2_147_483_647;
    return seed / 2_147_483_647;
  };
  const titles = [
    "Standup",
    "Client call",
    "Focus block",
    "Review",
    "Lunch",
    "Interview",
    "Planning",
    "Gym",
    "1:1",
    "Workshop",
  ];
  for (let index = 0; index < 2_000; index++) {
    const day = Math.floor(random() * 30) - 25;
    const minute = 7 * 60 + Math.floor(random() * 52) * 15;
    const length = [15, 30, 45, 60, 90, 120][Math.floor(random() * 6)] ?? 60;
    const time = `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
    items.push(event(`busy-${index}`, `${titles[index % titles.length]} ${index + 1}`, at(day, time), length));
  }
  for (let index = 0; index < 400; index++) {
    const day = Math.floor(random() * 30) - 25;
    const minute = 8 * 60 + Math.floor(random() * 40) * 15;
    const time = `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
    items.push(
      task(`busy-task-${index}`, `Task ${index + 1}`, at(day, time), 30 + (index % 4) * 30, { done: index % 5 === 0 }),
    );
  }
  return items;
}

const CALENDARS: CalendarSourceCalendar[] = [
  { key: "openbot", title: "OpenBot", group: "OpenBot" },
  { key: "google:me/work", title: "Work", group: "Google · me@example.com", color: "#3b82f6" },
  { key: "google:me/family", title: "Family", group: "Google · me@example.com", color: "#22c55e" },
  { key: "apple-calendar/home", title: "Home", group: "iCloud", color: "#f59e0b" },
];

function storyDetails(item: CalendarItem): CalendarItemDetails {
  if (item.synced)
    return {
      links: [{ url: "https://meet.google.com/abc-defg-hij", title: "Google Meet" }],
      sourceLabel: item.calendar === "apple-calendar/home" ? "Apple Calendar · Home" : "Google · Work",
      color: CALENDARS.find((calendar) => calendar.key === item.calendar)?.color,
      editable: false,
      meet: "ready",
      meetUrl: "https://meet.google.com/abc-defg-hij",
    };
  return {
    notes: item.kind === "event" ? "Bring the Q3 numbers." : undefined,
    location: item.meta,
    links: [],
    repeatText: item.occurrence ? "Every week" : undefined,
    editable: item.kind === "event" || item.kind === "task",
    meet: "none",
  };
}

interface StoryArgs {
  view: CalendarView;
  daysCount: number;
  items: CalendarItem[];
  inbox?: CalendarItem[];
  state?: "ready" | "loading" | "error";
  tintWeekends: boolean;
  width?: string;
  pane?: string;
  onMove: (item: CalendarItem) => void;
  onToggle: (item: CalendarItem, done: boolean) => void;
}

function CalendarStory(args: StoryArgs) {
  const [nav, setNav] = createSignal<CalendarNavigation>(() => ({
    view: args.view,
    daysCount: args.daysCount,
    anchor: TODAY,
  }));
  // Storybook hands args in as a store; plain copies keep the grid's inputs plain, as on the page.
  const [items, setItems] = createSignal<CalendarItem[]>(() => snapshot(args.items));
  const [inbox, setInbox] = createSignal<CalendarItem[] | undefined>(() =>
    args.inbox ? snapshot(args.inbox) : undefined,
  );
  const [filter, setFilter] = createSignal<CalendarFilter>(DEFAULT_CALENDAR_FILTER);
  const [hours, setHours] = createSignal({ start: 9 * 60, end: 18 * 60 });
  const [tint, setTint] = createSignal(() => args.tintWeekends);
  const [inboxOpen, setInboxOpen] = createSignal(true);
  const [pane, setPane] = createSignal<string | null>(() => args.pane ?? null);
  return (
    <div style={{ height: "100vh", width: args.width ?? "100%", display: "flex" }}>
      <CalendarGrid
        {...nav()}
        items={items()}
        now={NOW}
        workingHours={hours()}
        tintWeekends={tint()}
        filter={filter()}
        tags={["health", "work"]}
        state={args.state ?? "ready"}
        inbox={inbox()}
        inboxOpen={inboxOpen()}
        onNavigate={setNav}
        onFilterChange={setFilter}
        onWorkingHoursChange={setHours}
        onTintWeekendsChange={setTint}
        onInboxOpenChange={setInboxOpen}
        onCreateInboxTask={(title) =>
          setInbox((current) => [
            ...(current ?? []),
            {
              key: `task:new-${title}`,
              kind: "task",
              id: `new-${title}`,
              title,
              start: TODAY,
              end: TODAY,
              allDay: true,
              checkable: true,
              done: false,
              inbox: true,
            },
          ])
        }
        onMove={(item, timing) => {
          args.onMove(item);
          const moved = optimisticItem(item, timing);
          setInbox((current) => current?.filter((entry) => entry.key !== item.key));
          setItems((current) => [...current.filter((entry) => entry.key !== item.key), moved]);
        }}
        onToggle={(item, done) => {
          args.onToggle(item, done);
          setItems((current) => current.map((entry) => (entry.key === item.key ? { ...entry, done } : entry)));
        }}
        onDelete={(item) => setItems((current) => current.filter((entry) => entry.key !== item.key))}
        calendars={CALENDARS}
        pane={pane()}
        onPaneChange={setPane}
        onCreate={(draft) => {
          const id = `new-${draft.title}`;
          const created: CalendarItem =
            draft.kind === "event"
              ? {
                  key: `event:${id}`,
                  kind: "event",
                  id,
                  title: draft.title,
                  start: draft.start,
                  end: draft.end,
                  allDay: draft.allDay,
                  calendar: "openbot",
                }
              : {
                  key: `task:${id}`,
                  kind: "task",
                  id,
                  title: draft.title,
                  start: draft.start,
                  end: draft.end,
                  allDay: draft.allDay,
                  checkable: true,
                  done: false,
                };
          setItems((current) => [...current, created]);
          setPane(`item:${created.key}`);
        }}
        renderItemPane={(item) => (
          <CalendarItemPane
            item={item}
            details={storyDetails(item)}
            onRename={(title) =>
              setItems((current) => current.map((entry) => (entry.key === item.key ? { ...entry, title } : entry)))
            }
            onNotes={() => undefined}
            onLocation={() => undefined}
            onToggle={
              item.checkable
                ? (done) =>
                    setItems((current) => current.map((entry) => (entry.key === item.key ? { ...entry, done } : entry)))
                : undefined
            }
            onDelete={() => setItems((current) => current.filter((entry) => entry.key !== item.key))}
            onAddMeet={item.kind === "event" && !item.synced ? () => undefined : undefined}
            onClose={() => setPane(null)}
          />
        )}
      />
    </div>
  );
}

const meta = {
  title: "Planner/Calendar",
  component: CalendarStory,
  render: (args) => <CalendarStory {...args} />,
  args: {
    view: "week",
    daysCount: 3,
    items: ITEMS,
    inbox: INBOX,
    tintWeekends: true,
    onMove: fn(),
    onToggle: fn(),
  },
  argTypes: {
    view: { control: "inline-radio", options: ["day", "days", "week", "month"] },
    daysCount: { control: "inline-radio", options: [2, 3, 4, 5] },
    state: { control: "inline-radio", options: ["ready", "loading", "error"] },
  },
  parameters: { layout: "fullscreen", a11y: { test: "error" } },
} satisfies Meta<typeof CalendarStory>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Week: Story = {};

export const Day: Story = { args: { view: "day" } };

export const ThreeDays: Story = { args: { view: "days", daysCount: 3 } };

export const FiveDays: Story = { args: { view: "days", daysCount: 5 } };

export const Month: Story = { args: { view: "month" } };

export const NoInbox: Story = { args: { inbox: undefined } };

export const EmptyInbox: Story = { args: { inbox: [] } };

export const NoWeekendTint: Story = { args: { tintWeekends: false } };

export const Empty: Story = { args: { items: [], inbox: [] } };

export const LoadError: Story = { args: { state: "error" } };

export const BusyMonthWeek: Story = { args: { items: busyMonth(), inbox: undefined } };

export const BusyMonth: Story = { args: { items: busyMonth(), inbox: undefined, view: "month" } };

export const Narrow: Story = { args: { width: "420px", view: "days", daysCount: 2 } };

export const ItemPane: Story = { args: { pane: "item:event:design-review" } };

export const SyncedItemPane: Story = { args: { pane: "item:event:sync-1" } };

export const DayPane: Story = { args: { pane: `day:${TODAY}` } };
