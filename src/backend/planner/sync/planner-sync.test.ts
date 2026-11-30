// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import type { PlannerActor, PlannerChangedEvent, PlannerEvent, PlannerTask } from "@openbot/contracts/planner";
import { GOOGLE_MEET_REQUEST_URL } from "@openbot/contracts/planner-sync";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrateOpenBotDatabase } from "../../openbot-database-schema";
import { applyPlannerSchema } from "../planner-schema";
import { PlannerStore } from "../planner-store";
import type { EventKitCalendar, EventKitEvent, EventKitReminder } from "./eventkit-port";
import { FakeEventKit } from "./fake-eventkit";
import { FakeGoogle } from "./fake-google";
import { PlannerSync } from "./planner-sync";
import { addDays } from "./sync-util";

const USER: PlannerActor = { kind: "user" };
const NOW = new Date(2026, 10, 29, 9, 0, 0);
const TODAY = "2026-11-29";

let db: DatabaseSync;
let planner: PlannerStore;
let changes: PlannerChangedEvent[];
let kit: FakeEventKit;
let google: FakeGoogle;
let sync: PlannerSync;
let clock: number;

const calendar = (id: string, title: string, extra: Partial<EventKitCalendar> = {}): EventKitCalendar => ({
  id,
  title,
  color: "#1badf8",
  account: "iCloud",
  writable: true,
  isDefault: false,
  ...extra,
});

const appleEvent = (
  id: string,
  calendarId: string,
  day: string,
  extra: Partial<EventKitEvent> = {},
): EventKitEvent => ({
  id,
  key: `${id}|${day}T10:00`,
  calendarId,
  title: `Event ${id}`,
  start: `${day}T10:00`,
  end: `${day}T11:00`,
  allDay: false,
  attendees: [],
  recurring: false,
  ...extra,
});

const reminder = (id: string, calendarId: string, extra: Partial<EventKitReminder> = {}): EventKitReminder => ({
  id,
  calendarId,
  title: `Reminder ${id}`,
  completed: false,
  priority: 0,
  ...extra,
});

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  migrateOpenBotDatabase(db, { appliedAt: "2026-11-29T00:00:00.000Z" });
  applyPlannerSchema(db, "2026-11-29T00:00:00.000Z");
  changes = [];
  clock = 0;
  const now = () => new Date(NOW.getTime() + clock++ * 1000);
  planner = new PlannerStore({
    db: () => db,
    changed: (event) => {
      changes.push(event);
      sync?.plannerChanged(event);
    },
    now,
  });
  kit = new FakeEventKit({
    calendars: [
      calendar("home", "Home", { isDefault: true }),
      calendar("work", "Work", { color: "#ff2968", account: "Exchange" }),
      calendar("holidays", "Holidays", { writable: false, account: "Other" }),
    ],
    lists: [calendar("todo", "To do", { isDefault: true }), calendar("shop", "Shopping")],
  });
  google = new FakeGoogle();
  sync = new PlannerSync({
    db: () => db,
    planner: () => planner,
    eventKit: () => kit,
    google: () => google,
    now,
    settleMs: 5,
  });
});

afterEach(() => {
  sync.dispose();
  kit.dispose();
  db.close();
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 40));

function localEvents(): PlannerEvent[] {
  return planner.listEvents({ from: addDays(TODAY, -60), to: addDays(TODAY, 120) });
}

function allTasks(includeTrashed = false): PlannerTask[] {
  return planner.listTasks({ includeDone: true, includeTrashed, limit: 200 }).tasks;
}

describe("Apple Calendar", () => {
  it("shows events from 30 days back to 90 days ahead, read-only, as sync changes nobody can undo", async () => {
    kit.data.events = [
      appleEvent("old", "home", addDays(TODAY, -31)),
      appleEvent("past", "home", addDays(TODAY, -30)),
      appleEvent("today", "work", TODAY, { location: "Room 4", url: "https://zoom.us/j/123" }),
      appleEvent("late", "home", addDays(TODAY, 90)),
      appleEvent("far", "home", addDays(TODAY, 91)),
      appleEvent("feast", "holidays", addDays(TODAY, 3), {
        allDay: true,
        start: `${addDays(TODAY, 3)}T00:00`,
        end: `${addDays(TODAY, 3)}T23:59`,
      }),
    ];
    await sync.configure({ source: "apple-calendar", enabled: true });
    const events = localEvents();
    expect(events.map((event) => event.title).sort()).toEqual([
      "Event feast",
      "Event late",
      "Event past",
      "Event today",
    ]);
    for (const event of events) {
      expect(event.external).toMatchObject({ source: "apple-calendar", readOnly: true });
      expect(event.source).toBe("sync");
      expect(event.createdBy).toEqual({ kind: "sync", source: "apple-calendar" });
    }
    const today = events.find((event) => event.title === "Event today");
    expect(today).toMatchObject({ location: "Room 4", calendarId: "apple-calendar/work" });
    expect(today?.links).toContainEqual({ kind: "url", url: "https://zoom.us/j/123", title: "Join" });
    expect(events.find((event) => event.title === "Event feast")?.allDay).toBe(true);

    // Read-only for people and agents.
    expect(() =>
      planner.apply({ kind: "update", entity: "event", id: today?.id ?? "", patch: { title: "Mine" } }, USER),
    ).toThrow(/read-only/u);
    // The journal keeps the sync, but undo never takes it back.
    const synced = planner.history().filter((change) => change.actor.kind === "sync");
    expect(synced.length).toBeGreaterThan(0);
    expect(synced.every((change) => !change.undoable && change.groupId.startsWith("sync:apple-calendar:"))).toBe(true);
    expect(() => planner.undo({}, USER)).toThrow(/nothing to undo/u);
    expect(() => planner.undo({ groupId: synced[0]?.groupId ?? "" }, USER)).toThrow(/synced change/u);
  });

  it("follows edits and deletions made in Calendar.app, and drops a calendar turned off", async () => {
    kit.data.events = [appleEvent("a", "home", TODAY), appleEvent("b", "work", TODAY)];
    await sync.configure({ source: "apple-calendar", enabled: true });
    expect(localEvents()).toHaveLength(2);
    kit.outside((data) => {
      data.events = data.events.map((event) =>
        event.id === "a" ? { ...event, title: "Moved", start: `${TODAY}T14:00`, end: `${TODAY}T15:00` } : event,
      );
      data.events = data.events.filter((event) => event.id !== "b");
    });
    await sync.syncNow("apple-calendar");
    expect(localEvents().map((event) => [event.title, event.start])).toEqual([["Moved", `${TODAY}T14:00`]]);
    kit.outside((data) => data.events.push(appleEvent("c", "work", TODAY)));
    await sync.syncNow("apple-calendar");
    expect(localEvents()).toHaveLength(2);
    await sync.configure({ source: "apple-calendar", calendars: { work: false } });
    expect(localEvents().map((event) => event.calendarId)).toEqual(["apple-calendar/home"]);
    // A cycle with nothing new writes nothing.
    const before = planner.history({ limit: 200 }).length;
    await sync.syncNow("apple-calendar");
    expect(planner.history({ limit: 200 }).length).toBe(before);
  });

  it("two-way: an OpenBot event shows in Calendar within one cycle and follows its edits; OpenBot owns the copy", async () => {
    await sync.configure({ source: "apple-calendar", enabled: true, direction: "two-way", targetCalendarId: "work" });
    const created = planner.apply(
      {
        kind: "create",
        entity: "event",
        item: { title: "Ship review", start: `${TODAY}T15:00`, end: `${TODAY}T16:00` },
      },
      USER,
    );
    const id = created.status === "applied" ? (created.refs[0]?.id ?? "") : "";
    await settle();
    const copy = () => kit.data.events.filter((event) => event.title.startsWith("Ship review"));
    expect(copy()).toHaveLength(1);
    expect(copy()[0]).toMatchObject({ calendarId: "work", start: `${TODAY}T15:00`, end: `${TODAY}T16:00` });
    // Not imported back as a second, read-only event.
    await sync.syncNow("apple-calendar");
    expect(localEvents()).toHaveLength(1);
    expect(localEvents()[0]?.external).toBeUndefined();

    planner.apply(
      { kind: "update", entity: "event", id, patch: { start: `${TODAY}T17:00`, end: `${TODAY}T18:30` } },
      USER,
    );
    await settle();
    expect(copy()[0]).toMatchObject({ start: `${TODAY}T17:00`, end: `${TODAY}T18:30` });

    // An edit to the copy in Calendar.app is overwritten at the next cycle.
    kit.outside((data) => {
      data.events = data.events.map((event) =>
        event.id === copy()[0]?.id ? { ...event, title: "Changed there" } : event,
      );
    });
    await sync.syncNow("apple-calendar");
    expect(copy()).toHaveLength(1);
    expect(kit.data.events.some((event) => event.title === "Changed there")).toBe(false);

    // Deleting the copy there makes it again; trashing the event here removes it.
    kit.outside((data) => {
      data.events = [];
    });
    await sync.syncNow("apple-calendar");
    expect(copy()).toHaveLength(1);
    planner.apply({ kind: "trash", entity: "event", ids: [id] }, USER);
    await settle();
    expect(copy()).toHaveLength(0);
    // The user's own changes stay undoable; undo brings the event and its copy back.
    planner.undo({}, USER);
    await settle();
    expect(copy()).toHaveLength(1);
  });

  it("never writes to a calendar in one-way mode, and keeps an event marked local here", async () => {
    await sync.configure({ source: "apple-calendar", enabled: true });
    planner.apply(
      { kind: "create", entity: "event", item: { title: "Private", start: `${TODAY}T08:00`, end: `${TODAY}T09:00` } },
      USER,
    );
    await settle();
    await sync.syncNow();
    expect(kit.calls.filter((call) => call.startsWith("saveEvent") || call.startsWith("removeEvent"))).toEqual([]);
    await sync.configure({ source: "apple-calendar", direction: "two-way" });
    planner.apply(
      {
        kind: "create",
        entity: "event",
        item: { title: "Here only", start: `${TODAY}T10:00`, end: `${TODAY}T11:00`, calendarId: "local" },
      },
      USER,
    );
    await sync.syncNow("apple-calendar");
    expect(kit.data.events.map((event) => event.title)).toEqual(["Private"]);
  });
});

describe("Apple Reminders", () => {
  it("brings open reminders in as tasks, and completing syncs both ways", async () => {
    kit.data.reminders = [
      reminder("r1", "todo", {
        title: "Call the bank #money",
        priority: 1,
        due: { date: TODAY, time: "16:00" },
        notes: "IBAN",
      }),
      reminder("r2", "shop", { title: "Milk" }),
      reminder("r3", "shop", { title: "Old", completed: true }),
    ];
    await sync.configure({ source: "apple-reminders", enabled: true });
    const tasks = allTasks();
    expect(tasks.map((task) => task.title).sort()).toEqual(["Call the bank #money", "Milk"]);
    const bank = tasks.find((task) => task.title.startsWith("Call"));
    expect(bank).toMatchObject({ priority: 3, due: { date: TODAY, time: "16:00" }, notes: "IBAN", tags: ["money"] });
    expect(bank?.external).toMatchObject({ source: "apple-reminders", id: "r1", readOnly: false });

    // Completing in OpenBot completes the reminder (also one-way).
    planner.apply({ kind: "complete", id: bank?.id ?? "", done: true }, USER);
    await settle();
    expect(kit.data.reminders.find((entry) => entry.id === "r1")?.completed).toBe(true);
    // One-way: a title change stays here.
    const milk = tasks.find((task) => task.title === "Milk");
    planner.apply({ kind: "update", entity: "task", id: milk?.id ?? "", patch: { title: "Oat milk" } }, USER);
    await settle();
    expect(kit.data.reminders.find((entry) => entry.id === "r2")?.title).toBe("Milk");

    // Completing in Reminders completes the task.
    kit.outside((data) => {
      data.reminders = data.reminders.map((entry) => (entry.id === "r2" ? { ...entry, completed: true } : entry));
    });
    await sync.syncNow("apple-reminders");
    expect(planner.task(milk?.id ?? "")?.status).toBe("done");
    expect(planner.task(milk?.id ?? "")?.title).toBe("Oat milk");
    // Reopened there, reopened here.
    kit.outside((data) => {
      data.reminders = data.reminders.map((entry) => (entry.id === "r2" ? { ...entry, completed: false } : entry));
    });
    await sync.syncNow("apple-reminders");
    expect(planner.task(milk?.id ?? "")?.status).toBe("todo");
  });

  it("two-way writes edits back, adds new OpenBot tasks, and files reminders into one folder per list", async () => {
    kit.data.reminders = [reminder("r1", "shop", { title: "Bread" })];
    await sync.configure({ source: "apple-reminders", enabled: true, direction: "two-way", folders: true });
    const bread = allTasks().find((task) => task.title === "Bread");
    expect(bread?.tags).toEqual(["list:Shopping"]);
    const views = db
      .prepare("SELECT name FROM planner_views ORDER BY name")
      .all()
      .map((row) => row.name);
    expect(views).toEqual(["Shopping", "To do"]);

    planner.apply(
      { kind: "update", entity: "task", id: bread?.id ?? "", patch: { title: "Rye bread", due: { date: TODAY } } },
      USER,
    );
    await settle();
    expect(kit.data.reminders.find((entry) => entry.id === "r1")).toMatchObject({
      title: "Rye bread",
      due: { date: TODAY },
    });

    planner.apply({ kind: "create", entity: "task", item: { title: "Water plants", priority: 2 } }, USER);
    planner.apply({ kind: "create", entity: "task", item: { title: "Eggs", tags: ["list:Shopping"] } }, USER);
    await settle();
    await sync.syncNow("apple-reminders");
    expect(kit.data.reminders.find((entry) => entry.title === "Water plants")).toMatchObject({
      calendarId: "todo",
      priority: 5,
    });
    expect(kit.data.reminders.find((entry) => entry.title === "Eggs")?.calendarId).toBe("shop");
    // Not imported again as a second task.
    expect(allTasks().filter((task) => task.title === "Water plants")).toHaveLength(1);
  });

  it("does not import again a task the user deleted", async () => {
    kit.data.reminders = [reminder("r1", "todo", { title: "Ignore me" })];
    await sync.configure({ source: "apple-reminders", enabled: true });
    const task = allTasks()[0];
    planner.apply({ kind: "delete", entity: "task", ids: [task?.id ?? ""] }, USER);
    await sync.syncNow("apple-reminders");
    await sync.syncNow("apple-reminders");
    expect(allTasks(true)).toHaveLength(0);
    expect(kit.data.reminders).toHaveLength(1);
  });
});

describe("turning a source off", () => {
  it("removes only the local copies, and brings them back when on again", async () => {
    kit.data.events = [appleEvent("a", "home", TODAY), appleEvent("b", "work", addDays(TODAY, 2))];
    kit.data.reminders = [reminder("r1", "todo"), reminder("r2", "shop")];
    await sync.configure({ source: "apple-calendar", enabled: true, direction: "two-way" });
    await sync.configure({ source: "apple-reminders", enabled: true });
    planner.apply(
      { kind: "create", entity: "event", item: { title: "Mine", start: `${TODAY}T12:00`, end: `${TODAY}T13:00` } },
      USER,
    );
    await settle();
    expect(localEvents()).toHaveLength(3);
    expect(allTasks()).toHaveLength(2);
    const outside = structuredClone(kit.data);

    await sync.configure({ source: "apple-calendar", enabled: false });
    await sync.configure({ source: "apple-reminders", enabled: false });
    expect(localEvents().map((event) => event.title)).toEqual(["Mine"]);
    expect(allTasks()).toHaveLength(0);
    expect(allTasks(true)).toHaveLength(2);
    expect(kit.data).toEqual(outside);

    await sync.configure({ source: "apple-calendar", enabled: true });
    await sync.configure({ source: "apple-reminders", enabled: true });
    expect(localEvents()).toHaveLength(3);
    expect(allTasks()).toHaveLength(2);
    expect(kit.data).toEqual(outside);
  });
});

describe("permissions", () => {
  it("never asks macOS by itself: a source without access only reports it", async () => {
    kit.data.access = { event: "notDetermined", reminder: "denied" };
    await sync.configure({ source: "apple-calendar", enabled: true });
    await sync.configure({ source: "apple-reminders", enabled: true });
    const status = await sync.status();
    expect(status.sources.find((source) => source.source === "apple-calendar")).toMatchObject({
      permission: "notDetermined",
      lastError: "Allow access in Settings › Sync first.",
    });
    expect(status.sources.find((source) => source.source === "apple-reminders")?.permission).toBe("denied");
    expect(kit.calls.some((call) => call.startsWith("requestAccess"))).toBe(false);
    expect(await sync.requestAccess({ kind: "apple-calendar" })).toBe("fullAccess");
    expect(kit.calls).toContain("requestAccess:event");
  });
});

describe("Google Calendar", () => {
  beforeEach(() => {
    google.addAccount("acct-work", "elias@work.example", [
      { id: "primary-work", summary: "Work", backgroundColor: "#0b8043", accessRole: "owner", primary: true },
      { id: "team", summary: "Team", backgroundColor: "#8e24aa", accessRole: "reader" },
    ]);
    google.addAccount("acct-home", "elias@home.example", [
      { id: "primary-home", summary: "Home", backgroundColor: "#d50000", accessRole: "owner", primary: true },
    ]);
  });

  it("lists several accounts, each one-way by default, from 14 days back to 90 ahead", async () => {
    google.put("acct-work", "team", {
      summary: "Standup",
      start: { dateTime: `${TODAY}T09:30:00+01:00` },
      end: { dateTime: `${TODAY}T09:45:00+01:00` },
      hangoutLink: "https://meet.google.com/abc-defg-hij",
    });
    google.put("acct-work", "team", {
      summary: "Too old",
      start: { date: addDays(TODAY, -20) },
      end: { date: addDays(TODAY, -19) },
    });
    google.put("acct-home", "primary-home", {
      summary: "Trip",
      start: { date: addDays(TODAY, 5) },
      end: { date: addDays(TODAY, 8) },
    });
    const status = await sync.status();
    expect(status.sources.filter((source) => source.kind === "google").map((source) => source.label)).toEqual([
      "elias@work.example",
      "elias@home.example",
    ]);
    await sync.configure({ source: "google:acct-work", enabled: true });
    await sync.configure({ source: "google:acct-home", enabled: true });
    const events = localEvents();
    expect(events.map((event) => event.title).sort()).toEqual(["Standup", "Trip"]);
    const trip = events.find((event) => event.title === "Trip");
    expect(trip).toMatchObject({
      allDay: true,
      start: `${addDays(TODAY, 5)}T00:00`,
      end: `${addDays(TODAY, 7)}T23:59`,
    });
    const standup = events.find((event) => event.title === "Standup");
    expect(standup?.links).toContainEqual({
      kind: "url",
      url: "https://meet.google.com/abc-defg-hij",
      title: "Google Meet",
    });
    expect(standup?.external?.readOnly).toBe(true);
    expect(google.log.filter((line) => !line.startsWith("GET"))).toEqual([]);
  });

  it("two-way: OpenBot events go out with a Meet room on request, due tasks become blocks, completing removes them", async () => {
    await sync.configure({ source: "google:acct-work", enabled: true, direction: "two-way" });
    const made = planner.apply(
      {
        kind: "create",
        entity: "event",
        item: {
          title: "Design review",
          start: `${TODAY}T13:00`,
          end: `${TODAY}T14:00`,
          links: [{ kind: "url", url: GOOGLE_MEET_REQUEST_URL }],
        },
      },
      USER,
    );
    const eventId = made.status === "applied" ? (made.refs[0]?.id ?? "") : "";
    const timed = planner.apply(
      { kind: "create", entity: "task", item: { title: "Send invoice", due: { date: TODAY, time: "11:00" } } },
      USER,
    );
    planner.apply(
      { kind: "create", entity: "task", item: { title: "Pay rent", due: { date: addDays(TODAY, 1) } } },
      USER,
    );
    await settle();
    await sync.syncNow("google:acct-work");
    const remote = google.events("acct-work", "primary-work");
    const review = remote.find((event) => event.summary === "Design review");
    expect(review?.hangoutLink).toMatch(/^https:\/\/meet\.google\.com\//u);
    const event = planner.event(eventId);
    expect(event?.links).toEqual([{ kind: "url", url: review?.hangoutLink, title: "Google Meet" }]);
    const invoice = remote.find((entry) => entry.summary === "Send invoice");
    expect(invoice?.start).toEqual({ dateTime: `${TODAY}T11:00:00`, timeZone: expect.any(String) });
    expect(invoice?.end).toMatchObject({ dateTime: `${TODAY}T11:30:00` });
    expect(remote.find((entry) => entry.summary === "Pay rent")?.start).toEqual({ date: addDays(TODAY, 1) });
    // Our copies are not imported back.
    expect(localEvents()).toHaveLength(1);

    const taskId = timed.status === "applied" ? (timed.refs[0]?.id ?? "") : "";
    planner.apply({ kind: "complete", id: taskId, done: true }, USER);
    await settle();
    expect(google.events("acct-work", "primary-work").some((entry) => entry.summary === "Send invoice")).toBe(false);
    // The other account is not touched.
    expect(google.events("acct-home", "primary-home")).toEqual([]);
  });

  it("removing an account drops its copies here and leaves Google as it was", async () => {
    google.put("acct-home", "primary-home", {
      summary: "Dentist",
      start: { date: TODAY },
      end: { date: addDays(TODAY, 1) },
    });
    await sync.configure({ source: "google:acct-home", enabled: true });
    expect(localEvents()).toHaveLength(1);
    const before = structuredClone(google.events("acct-home", "primary-home"));
    const status = await sync.removeSource("google:acct-home");
    expect(localEvents()).toHaveLength(0);
    expect(google.events("acct-home", "primary-home")).toEqual(before);
    expect(status.sources.find((source) => source.source === "google:acct-home")?.enabled).toBe(false);
  });
});

describe("big data", () => {
  it("syncs 5,000 events and 5,000 reminders, and a cycle with no change writes nothing", async () => {
    kit.data.events = Array.from({ length: 5_000 }, (_, index) =>
      appleEvent(`e${index}`, index % 2 ? "home" : "work", addDays(TODAY, (index % 110) - 20)),
    );
    kit.data.reminders = Array.from({ length: 5_000 }, (_, index) =>
      reminder(`r${index}`, index % 2 ? "todo" : "shop", { title: `Task ${index}` }),
    );
    let started = performance.now();
    await sync.configure({ source: "apple-calendar", enabled: true });
    await sync.configure({ source: "apple-reminders", enabled: true });
    const first = performance.now() - started;
    expect(Number(db.prepare("SELECT count(*) AS count FROM planner_events").get()?.count)).toBe(5_000);
    expect(Number(db.prepare("SELECT count(*) AS count FROM planner_tasks").get()?.count)).toBe(5_000);
    const journal = planner.history({ limit: 200 }).length;
    started = performance.now();
    const results = await sync.syncNow();
    const again = performance.now() - started;
    expect(results.every((result) => result.ok && result.created + result.updated + result.removed === 0)).toBe(true);
    expect(planner.history({ limit: 200 }).length).toBe(journal);
    expect(again).toBeLessThan(first);
    expect(again).toBeLessThan(3_000);
  }, 120_000);
});

describe("a timer after the database closed (fork #169)", () => {
  it("skips the cycle instead of throwing when the store can't be read", async () => {
    const warnings: string[] = [];
    let open = true;
    const closing = new PlannerSync({
      db: () => {
        if (!open) throw new Error("OpenBot database is not initialized.");
        return db;
      },
      planner: () => planner,
      eventKit: () => kit,
      google: () => google,
      settleMs: 5,
      pollMs: 10,
      logger: { info: () => {}, warn: (message) => warnings.push(message) },
    });
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", onRejection);
    try {
      closing.start();
      open = false;
      await settle();
      expect(rejections).toEqual([]);
      expect(warnings).toContain("Planner sync could not read its sources.");
    } finally {
      closing.dispose();
      process.off("unhandledRejection", onRejection);
    }
  });
});
