/**
 * Fork (docs/fork/FEATURES.md, "Planner calendar sync"): an EventKit store in memory, for unit tests and for
 * invisible test copies (env `OPENBOT_FORK_EVENTKIT_FAKE=<file.json>`), so no test ever reads or writes the
 * Mac's real calendars or reminders. With a file it keeps its data there and reloads when another process
 * (an end-to-end script playing "Calendar.app") changes the file.
 */

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, unwatchFile, watchFile, writeFileSync } from "node:fs";
import type { PlannerSyncPermission } from "@openbot/contracts/planner-sync";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import type {
  EventKitAccess,
  EventKitCalendar,
  EventKitEntity,
  EventKitEvent,
  EventKitEventWrite,
  EventKitPort,
  EventKitReminder,
  EventKitReminderWrite,
} from "./eventkit-port";
import { EVENTKIT_MARKER } from "./eventkit-port";

export interface FakeEventKitData {
  access: EventKitAccess;
  /** What `requestAccess` turns a `notDetermined` into. */
  grant: PlannerSyncPermission;
  calendars: EventKitCalendar[];
  lists: EventKitCalendar[];
  events: EventKitEvent[];
  reminders: EventKitReminder[];
}

function emptyFakeEventKitData(): FakeEventKitData {
  return {
    access: { event: "fullAccess", reminder: "fullAccess" },
    grant: "fullAccess",
    calendars: [],
    lists: [],
    events: [],
    reminders: [],
  };
}

/** The file is the test's own: a record of the fake's fields is taken as it is. */
function isFakeData(value: unknown): value is Partial<FakeEventKitData> {
  return isDynamicRecord(value) && (value.events === undefined || Array.isArray(value.events));
}

function fakeId(): string {
  return `${randomBytes(8).toString("hex").toUpperCase()}:${randomBytes(4).toString("hex").toUpperCase()}`;
}

export class FakeEventKit implements EventKitPort {
  data: FakeEventKitData;
  readonly #listeners = new Set<() => void>();
  readonly #file: string | undefined;
  #written = "";
  /** Every call, for tests: `["events", …]`. */
  readonly calls: string[] = [];

  constructor(data: Partial<FakeEventKitData> = {}, file?: string) {
    this.data = { ...emptyFakeEventKitData(), ...data };
    this.#file = file;
    if (file) {
      if (existsSync(file)) this.#load();
      else this.#persist();
      watchFile(file, { interval: 250 }, () => {
        if (this.#load()) this.#emit();
      });
    }
  }

  static fromFile(file: string): FakeEventKit {
    return new FakeEventKit({}, file);
  }

  #load(): boolean {
    if (!this.#file) return false;
    try {
      const text = readFileSync(this.#file, "utf8");
      if (text === this.#written) return false;
      const parsed = JSON.parse(text);
      if (!isFakeData(parsed)) return false;
      this.data = { ...emptyFakeEventKitData(), ...parsed };
      this.#written = text;
      return true;
    } catch {
      return false;
    }
  }

  #persist(): void {
    if (!this.#file) return;
    const text = `${JSON.stringify(this.data, null, 2)}\n`;
    this.#written = text;
    writeFileSync(`${this.#file}.tmp`, text);
    renameSync(`${this.#file}.tmp`, this.#file);
  }

  #emit(): void {
    for (const listener of this.#listeners) listener();
  }

  /** A change "in Calendar.app": saves and tells the listeners, as EventKit does. */
  outside(change: (data: FakeEventKitData) => void): void {
    change(this.data);
    this.#persist();
    this.#emit();
  }

  #need(entity: EventKitEntity): void {
    const access = this.data.access[entity];
    if (access !== "fullAccess") throw new Error(`EventKit: no ${entity} access (${access}).`);
  }

  async status(): Promise<EventKitAccess> {
    this.calls.push("status");
    return { ...this.data.access };
  }

  async requestAccess(entity: EventKitEntity): Promise<PlannerSyncPermission> {
    this.calls.push(`requestAccess:${entity}`);
    if (this.data.access[entity] === "notDetermined") {
      this.data.access = { ...this.data.access, [entity]: this.data.grant };
      this.#persist();
    }
    return this.data.access[entity];
  }

  async calendars(entity: EventKitEntity): Promise<EventKitCalendar[]> {
    this.calls.push(`calendars:${entity}`);
    this.#need(entity);
    return structuredClone(entity === "event" ? this.data.calendars : this.data.lists);
  }

  async events(query: { from: string; to: string; calendarIds: readonly string[] }): Promise<EventKitEvent[]> {
    this.calls.push("events");
    this.#need("event");
    const calendars = new Set(query.calendarIds);
    const from = `${query.from}T00:00`;
    const to = `${query.to}T23:59`;
    return structuredClone(
      this.data.events.filter((event) => calendars.has(event.calendarId) && event.start <= to && event.end >= from),
    );
  }

  #writableCalendar(id: string, list: readonly EventKitCalendar[]): void {
    const calendar = list.find((entry) => entry.id === id);
    if (!calendar) throw new Error(`EventKit: no calendar ${id}.`);
    if (!calendar.writable) throw new Error(`EventKit: calendar ${calendar.title} is read-only.`);
  }

  async saveEvent(write: EventKitEventWrite): Promise<EventKitEvent> {
    this.calls.push(write.id ? `saveEvent:${write.id}` : "saveEvent");
    this.#need("event");
    this.#writableCalendar(write.calendarId, this.data.calendars);
    const existing = write.id ? this.data.events.find((event) => event.id === write.id) : undefined;
    if (write.id && !existing) throw new Error(`EventKit: no event ${write.id}.`);
    // As the bridge: only OpenBot's own (marked) events can be written.
    if (!write.url.startsWith(EVENTKIT_MARKER)) throw new Error("EventKit: an OpenBot event needs its marker.");
    if (existing && !existing.url?.startsWith(EVENTKIT_MARKER)) throw new Error("This event was not made by OpenBot.");
    const id = existing?.id ?? fakeId();
    const event: EventKitEvent = {
      id,
      key: `${id}|${write.start}`,
      calendarId: write.calendarId,
      title: write.title,
      ...(write.notes ? { notes: write.notes } : {}),
      ...(write.location ? { location: write.location } : {}),
      ...(write.url ? { url: write.url } : {}),
      start: write.start,
      end: write.end,
      allDay: write.allDay,
      ...(write.timezone ? { timezone: write.timezone } : {}),
      attendees: existing?.attendees ?? [],
      recurring: write.repeat !== undefined,
    };
    this.data.events = existing
      ? this.data.events.map((entry) => (entry.id === id ? event : entry))
      : [...this.data.events, event];
    this.#persist();
    this.#emit();
    return structuredClone(event);
  }

  async removeEvent(id: string): Promise<void> {
    this.calls.push(`removeEvent:${id}`);
    this.#need("event");
    const event = this.data.events.find((entry) => entry.id === id);
    if (event && !event.url?.startsWith(EVENTKIT_MARKER)) throw new Error("This event was not made by OpenBot.");
    this.data.events = this.data.events.filter((event) => event.id !== id);
    this.#persist();
    this.#emit();
  }

  async reminders(query: { calendarIds: readonly string[] }): Promise<EventKitReminder[]> {
    this.calls.push("reminders");
    this.#need("reminder");
    const lists = new Set(query.calendarIds);
    return structuredClone(this.data.reminders.filter((entry) => lists.has(entry.calendarId) && !entry.completed));
  }

  async remindersById(ids: readonly string[]): Promise<EventKitReminder[]> {
    this.calls.push("remindersById");
    this.#need("reminder");
    const wanted = new Set(ids);
    return structuredClone(this.data.reminders.filter((entry) => wanted.has(entry.id)));
  }

  async saveReminder(write: EventKitReminderWrite): Promise<EventKitReminder> {
    this.calls.push(write.id ? `saveReminder:${write.id}` : "saveReminder");
    this.#need("reminder");
    this.#writableCalendar(write.calendarId, this.data.lists);
    const existing = write.id ? this.data.reminders.find((entry) => entry.id === write.id) : undefined;
    if (write.id && !existing) throw new Error(`EventKit: no reminder ${write.id}.`);
    if (!existing && !write.url?.startsWith(EVENTKIT_MARKER)) throw new Error("An OpenBot reminder needs its marker.");
    const url = existing ? existing.url : write.url;
    const reminder: EventKitReminder = {
      ...(existing?.alarmAt ? { alarmAt: existing.alarmAt } : {}),
      id: existing?.id ?? fakeId(),
      // As the bridge: a reminder keeps its list.
      calendarId: existing?.calendarId ?? write.calendarId,
      ...(url ? { url } : {}),
      title: write.title,
      ...(write.notes ? { notes: write.notes } : {}),
      completed: write.completed,
      ...(write.completed ? { completedAt: existing?.completedAt ?? new Date().toISOString() } : {}),
      ...(write.due ? { due: write.due } : {}),
      priority: write.priority,
    };
    this.data.reminders = existing
      ? this.data.reminders.map((entry) => (entry.id === reminder.id ? reminder : entry))
      : [...this.data.reminders, reminder];
    this.#persist();
    this.#emit();
    return structuredClone(reminder);
  }

  async removeReminder(id: string): Promise<void> {
    this.calls.push(`removeReminder:${id}`);
    this.#need("reminder");
    const reminder = this.data.reminders.find((entry) => entry.id === id);
    if (reminder && !reminder.url?.startsWith(EVENTKIT_MARKER))
      throw new Error("This reminder was not made by OpenBot.");
    this.data.reminders = this.data.reminders.filter((entry) => entry.id !== id);
    this.#persist();
    this.#emit();
  }

  onChanged(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  dispose(): void {
    this.#listeners.clear();
    if (this.#file) unwatchFile(this.#file);
  }
}
