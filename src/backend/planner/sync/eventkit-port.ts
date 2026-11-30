/**
 * Fork (docs/fork/FEATURES.md, "Planner calendar sync"): what the planner sync needs from macOS EventKit. The
 * main process gives the real bridge (`src/main/eventkit-bridge.ts`, a Swift helper); tests and test copies give
 * `FakeEventKit`. The port can read calendars and reminders, write events and reminders, and remove an event or
 * reminder by id. It has no way to create or delete a calendar: only the helper's `--live-check` can, and only
 * its own test calendar.
 *
 * Times are local wall-clock `YYYY-MM-DDTHH:MM` in the Mac's time zone (the helper converts). An all-day event
 * runs from `<first day>T00:00` to `<last day>T23:59`.
 */

import type { PlannerRepeatRule } from "@openbot/contracts/planner";
import type { PlannerSyncPermission } from "@openbot/contracts/planner-sync";

export type EventKitEntity = "event" | "reminder";

/**
 * Every event or reminder OpenBot writes carries this URL prefix (`openbot://planner/event/<planner id>`). The
 * bridge changes or removes only events with it, so the user's own events are never touched; a reminder of
 * the user's may get its completion (and, two-way, its fields) but is never removed.
 */
export const EVENTKIT_MARKER = "openbot://planner/";

export function eventKitMarker(kind: "event" | "task", localId: string): string {
  return `${EVENTKIT_MARKER}${kind}/${localId}`;
}

export function markedLocalId(url: string | undefined): string | null {
  if (!url?.startsWith(EVENTKIT_MARKER)) return null;
  return url.slice(url.lastIndexOf("/") + 1) || null;
}

export interface EventKitCalendar {
  id: string;
  title: string;
  /** `#rrggbb`. */
  color: string;
  /** The account (source) title: iCloud, Exchange, a Google account added in macOS… */
  account: string;
  writable: boolean;
  isDefault: boolean;
}

export interface EventKitEvent {
  /** EventKit's event identifier; the same for every occurrence of a repeating event. */
  id: string;
  /** Unique per occurrence: `<id>|<occurrence start>`. */
  key: string;
  calendarId: string;
  title: string;
  notes?: string;
  location?: string;
  url?: string;
  start: string;
  end: string;
  allDay: boolean;
  timezone?: string;
  attendees: string[];
  recurring: boolean;
}

export interface EventKitEventWrite {
  /** Present: change this event (only one with the marker). Absent: a new one. */
  id?: string;
  calendarId: string;
  title: string;
  notes?: string;
  location?: string;
  /** The marker, `eventKitMarker("event", id)`. */
  url: string;
  start: string;
  end: string;
  allDay: boolean;
  timezone?: string;
  repeat?: PlannerRepeatRule;
}

export interface EventKitReminder {
  id: string;
  calendarId: string;
  url?: string;
  title: string;
  notes?: string;
  completed: boolean;
  completedAt?: string;
  due?: { date: string; time?: string };
  /** EventKit's 0 (none) and 1 (high) … 9 (low). */
  priority: number;
  /** The first timed alert, ISO 8601. */
  alarmAt?: string;
}

export interface EventKitReminderWrite {
  id?: string;
  /** A new reminder's marker, `eventKitMarker("task", id)`. */
  url?: string;
  calendarId: string;
  title: string;
  notes?: string;
  completed: boolean;
  due?: { date: string; time?: string } | null;
  priority: number;
}

export interface EventKitAccess {
  event: PlannerSyncPermission;
  reminder: PlannerSyncPermission;
}

export interface EventKitPort {
  /** Never asks: reads what macOS says now. */
  status(): Promise<EventKitAccess>;
  /** Shows the macOS prompt when access was never asked. Only on the user's click. */
  requestAccess(entity: EventKitEntity): Promise<PlannerSyncPermission>;
  calendars(entity: EventKitEntity): Promise<EventKitCalendar[]>;
  /** Events (each occurrence) that overlap the days `from`..`to` (`YYYY-MM-DD`, inclusive). */
  events(query: { from: string; to: string; calendarIds: readonly string[] }): Promise<EventKitEvent[]>;
  saveEvent(event: EventKitEventWrite): Promise<EventKitEvent>;
  /** Removes one event that OpenBot wrote (with the marker). A missing one is not an error. */
  removeEvent(id: string): Promise<void>;
  /** Open (not completed) reminders of these lists. */
  reminders(query: { calendarIds: readonly string[] }): Promise<EventKitReminder[]>;
  /** Reminders by id, completed or not; missing ones are left out. */
  remindersById(ids: readonly string[]): Promise<EventKitReminder[]>;
  saveReminder(reminder: EventKitReminderWrite): Promise<EventKitReminder>;
  /** Removes one reminder that OpenBot wrote. */
  removeReminder(id: string): Promise<void>;
  /** Calendar or Reminders data changed (in any app). */
  onChanged(listener: () => void): () => void;
  dispose(): void;
}
