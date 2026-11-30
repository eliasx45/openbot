/**
 * Fork (docs/fork/FEATURES.md, "Planner calendar sync"): one Google account (source `google:<account id>`).
 * - One-way (default): the shown calendars' events from 14 days back to 90 days ahead come in read-only.
 * - Two-way: OpenBot's own events go to the account's Events calendar (the primary one unless another is
 *   picked) and follow title, time, location and notes; trashing one deletes its Google copy. OpenBot is in
 *   charge of them (an edit in Google is overwritten). "Show due tasks on your calendar" (on by default) adds
 *   each open dated task as an all-day event, or a block of its duration (30 minutes by default) at its time;
 *   completing or trashing the task removes it.
 * - Google Meet: an OpenBot event with the link `GOOGLE_MEET_REQUEST_URL` gets a Meet room when it is written
 *   to Google, and the real link replaces the request on the event.
 * The engine polls every few minutes, and on focus and wake.
 */

import { randomBytes } from "node:crypto";
import type {
  PlannerEvent,
  PlannerEventInput,
  PlannerEventPatch,
  PlannerLink,
  PlannerTask,
} from "@openbot/contracts/planner";
import {
  GOOGLE_MEET_REQUEST_URL,
  GOOGLE_SOURCE_PREFIX,
  type PlannerSyncPermission,
} from "@openbot/contracts/planner-sync";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { syncWindow } from "./apple-calendar";
import { type GoogleAccount, GoogleApiError, type GoogleBody, type GoogleCalendarApi, googleCall } from "./google-api";
import {
  calendarRef,
  destinationOf,
  ownEvents,
  ownOpenTasks,
  readEvent,
  readTask,
  type SyncAdapter,
  type SyncCalendarInfo,
  type SyncContext,
} from "./sync-context";
import type { SyncLink } from "./sync-store";
import {
  addDays,
  clip,
  fingerprint,
  meetingLink,
  syncLocalId,
  syncTitle,
  systemTimeZone,
  urlLink,
  wallClock,
} from "./sync-util";

const GOOGLE_WINDOW = { pastDays: 14, futureDays: 90 } as const;
const PAGE_LIMIT = 40;

type GoogleEvent = GoogleBody & { id: string };

function isGoogleEvent(value: unknown): value is GoogleEvent {
  return isDynamicRecord(value) && isString(value.id);
}

/** A Google start or end as planner wall-clock time. */
function googleTime(value: unknown, end: boolean): { wall: string; allDay: boolean } | null {
  if (!isDynamicRecord(value)) return null;
  if (isString(value.date) && /^\d{4}-\d{2}-\d{2}$/u.test(value.date))
    return { wall: end ? `${addDays(value.date, -1)}T23:59` : `${value.date}T00:00`, allDay: true };
  if (isString(value.dateTime)) {
    const text = value.dateTime;
    if (/(?:Z|[+-]\d{2}:?\d{2})$/u.test(text)) {
      const instant = new Date(text);
      return Number.isNaN(instant.getTime()) ? null : { wall: wallClock(instant), allDay: false };
    }
    return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/u.test(text) ? { wall: text.slice(0, 16), allDay: false } : null;
  }
  return null;
}

function privateProps(event: GoogleEvent): GoogleBody {
  const extended = event.extendedProperties;
  return isDynamicRecord(extended) && isDynamicRecord(extended.private) ? extended.private : {};
}

function meetOf(event: GoogleEvent): string | undefined {
  if (isString(event.hangoutLink)) return event.hangoutLink;
  const data = event.conferenceData;
  if (!isDynamicRecord(data) || !Array.isArray(data.entryPoints)) return undefined;
  const video = data.entryPoints.find((entry) => isDynamicRecord(entry) && entry.entryPointType === "video");
  return isDynamicRecord(video) && isString(video.uri) ? video.uri : undefined;
}

/** The part of a Google event that OpenBot writes, to see an edit made in Google. */
function copyShape(event: GoogleEvent) {
  return {
    summary: isString(event.summary) ? event.summary : "",
    description: isString(event.description) ? event.description : null,
    location: isString(event.location) ? event.location : null,
    start: googleTime(event.start, false)?.wall ?? null,
    end: googleTime(event.end, true)?.wall ?? null,
  };
}

function hasMeetRequest(links: readonly PlannerLink[]): boolean {
  return links.some((link) => link.kind === "url" && link.url.replace(/\/$/u, "") === GOOGLE_MEET_REQUEST_URL);
}

function googleWhen(wall: string, allDay: boolean, end: boolean, timeZone: string): Record<string, string> {
  if (allDay) return { date: end ? addDays(wall.slice(0, 10), 1) : wall.slice(0, 10) };
  return { dateTime: `${wall}:00`, timeZone };
}

function addMinutes(wall: string, minutes: number): string {
  const value = new Date(`${wall}:00Z`);
  value.setUTCMinutes(value.getUTCMinutes() + minutes);
  return value.toISOString().slice(0, 16);
}

export class GoogleCalendarAdapter implements SyncAdapter {
  readonly kind = "google" as const;
  readonly source: string;
  readonly #api: GoogleCalendarApi;
  readonly #account: GoogleAccount;
  readonly #timeZone = systemTimeZone();

  constructor(api: GoogleCalendarApi, account: GoogleAccount) {
    this.#api = api;
    this.#account = account;
    this.source = `${GOOGLE_SOURCE_PREFIX}${account.id}`;
  }

  label(): string {
    return this.#account.label;
  }

  async permission(): Promise<PlannerSyncPermission> {
    return this.#api.available().available ? "fullAccess" : "unavailable";
  }

  async calendars(): Promise<SyncCalendarInfo[]> {
    const data = await googleCall(this.#api, this.#account.id, {
      method: "GET",
      path: "/calendar/v3/users/me/calendarList",
    });
    const items = isDynamicRecord(data) && Array.isArray(data.items) ? data.items : [];
    return items.flatMap((item) => {
      if (!isDynamicRecord(item) || !isString(item.id)) return [];
      const color =
        isString(item.backgroundColor) && /^#[0-9a-f]{6}$/iu.test(item.backgroundColor)
          ? item.backgroundColor.toLowerCase()
          : "#4285f4";
      const title = isString(item.summaryOverride)
        ? item.summaryOverride
        : isString(item.summary)
          ? item.summary
          : item.id;
      return [
        {
          id: item.id,
          title,
          color,
          account: this.#account.label,
          writable: item.accessRole === "owner" || item.accessRole === "writer",
          isDefault: item.primary === true,
        },
      ];
    });
  }

  #path(calendarId: string, eventId?: string): string {
    return `/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events${eventId ? `/${encodeURIComponent(eventId)}` : ""}`;
  }

  async #list(calendarId: string, window: { from: string; to: string }): Promise<GoogleEvent[]> {
    const events: GoogleEvent[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < PAGE_LIMIT; page += 1) {
      const data = await googleCall(this.#api, this.#account.id, {
        method: "GET",
        path: this.#path(calendarId),
        query: {
          singleEvents: "true",
          showDeleted: "false",
          maxResults: "2500",
          timeMin: new Date(`${window.from}T00:00:00`).toISOString(),
          timeMax: new Date(`${addDays(window.to, 1)}T00:00:00`).toISOString(),
          ...(pageToken ? { pageToken } : {}),
        },
      });
      if (!isDynamicRecord(data)) break;
      if (Array.isArray(data.items)) for (const item of data.items) if (isGoogleEvent(item)) events.push(item);
      pageToken = isString(data.nextPageToken) ? data.nextPageToken : undefined;
      if (!pageToken) break;
    }
    return events;
  }

  #fields(event: GoogleEvent, calendarId: string, key: string): Omit<PlannerEventInput, "id"> | null {
    const start = googleTime(event.start, false);
    const end = googleTime(event.end, true);
    if (!start || !end) return null;
    const notes = clip(isString(event.description) ? event.description : undefined, 100_000);
    const location = clip(isString(event.location) ? event.location : undefined, 1_000);
    const meet = meetOf(event) ?? meetingLink(isString(event.location) ? event.location : undefined, notes);
    const attendees = Array.isArray(event.attendees)
      ? event.attendees.flatMap((entry) =>
          isDynamicRecord(entry) && isString(entry.email) && entry.email.length <= 320 ? [entry.email] : [],
        )
      : [];
    return {
      title: syncTitle(isString(event.summary) ? event.summary : undefined),
      ...(notes ? { notes } : {}),
      start: start.wall,
      end: end.wall < start.wall ? start.wall : end.wall,
      allDay: start.allDay,
      ...(location ? { location } : {}),
      calendarId: calendarRef(this.source, calendarId),
      attendees: attendees.slice(0, 200),
      links: [
        ...urlLink(meet, meet?.includes("meet.google.com") ? "Google Meet" : "Join"),
        ...urlLink(isString(event.htmlLink) ? event.htmlLink : undefined, "Open in Google Calendar"),
      ],
      owner: { kind: "user" },
      source: "sync",
      external: { source: this.source, id: key.slice(0, 512), readOnly: true },
    };
  }

  async cycle(context: SyncContext): Promise<void> {
    const calendars = await this.calendars();
    const twoWay = context.config.direction === "two-way";
    const writable = calendars.filter((calendar) => calendar.writable);
    const target = twoWay
      ? (writable.find((calendar) => calendar.id === context.config.targetCalendarId) ??
        writable.find((calendar) => calendar.isDefault) ??
        writable[0])
      : undefined;
    const window = syncWindow(context.now, GOOGLE_WINDOW.pastDays, GOOGLE_WINDOW.futureDays);
    if (context.refs) {
      if (target) await this.#push(context, writable, target, window, null);
      return;
    }
    const shown = new Set(
      calendars.filter((calendar) => context.config.calendars[calendar.id] !== false).map((c) => c.id),
    );
    const fetch = new Set(shown);
    if (twoWay) for (const calendar of writable) fetch.add(calendar.id);
    const copies = new Map<string, GoogleEvent>();
    const imported = new Map(
      context.store.links(this.source, { origin: "external", entity: "event" }).map((link) => [link.externalId, link]),
    );
    const seen = new Set<string>();
    for (const calendarId of fetch) {
      for (const event of await this.#list(calendarId, window)) {
        const key = `${calendarId}/${event.id}`;
        const mine = privateProps(event);
        if (isString(mine.openbotId) || isString(mine.openbotTaskId)) {
          copies.set(key, event);
          continue;
        }
        if (event.status === "cancelled" || !shown.has(calendarId) || seen.has(key)) continue;
        const fields = this.#fields(event, calendarId, key);
        if (!fields) continue;
        seen.add(key);
        this.#pull(context, key, calendarId, fields, imported.get(key));
      }
    }
    for (const link of imported.values()) {
      if (seen.has(link.externalId)) continue;
      const forget = () => context.store.remove(this.source, link.externalId);
      if (readEvent(context.store.db, link.localId)) {
        context.writer.add({ kind: "delete", entity: "event", ids: [link.localId] }, forget);
        context.stats.removed += 1;
      } else forget();
    }
    if (target) await this.#push(context, writable, target, window, copies);
  }

  #pull(
    context: SyncContext,
    key: string,
    calendarId: string,
    fields: Omit<PlannerEventInput, "id">,
    link: SyncLink | undefined,
  ): void {
    const hash = fingerprint(fields);
    if (link && link.state === "active" && link.remoteHash === hash) return;
    const localId = link?.localId ?? syncLocalId(this.source, key);
    const save = () =>
      context.store.put({
        source: this.source,
        externalId: key,
        origin: "external",
        entity: "event",
        localId,
        calendarId,
        remoteHash: hash,
        localHash: null,
        base: null,
        state: "active",
      });
    if (readEvent(context.store.db, localId)) {
      const patch: PlannerEventPatch = {
        title: fields.title,
        notes: fields.notes ?? null,
        start: fields.start,
        end: fields.end,
        allDay: fields.allDay ?? false,
        location: fields.location ?? null,
        calendarId: fields.calendarId ?? null,
        attendees: fields.attendees ?? [],
        links: fields.links ?? [],
        external: fields.external ?? null,
      };
      context.writer.add({ kind: "update", entity: "event", id: localId, patch }, save);
      context.stats.updated += 1;
    } else {
      context.writer.add({ kind: "create", entity: "event", item: { ...fields, id: localId } }, save);
      context.stats.created += 1;
    }
  }

  async #write(
    calendarId: string,
    existing: string | null,
    body: GoogleBody,
  ): Promise<{ event: GoogleEvent; calendarId: string }> {
    const query = { conferenceDataVersion: "1" };
    if (existing) {
      try {
        const data = await googleCall(this.#api, this.#account.id, {
          method: "PATCH",
          path: this.#path(calendarId, existing),
          query,
          body,
        });
        if (isGoogleEvent(data)) return { event: data, calendarId };
      } catch (error) {
        if (!(error instanceof GoogleApiError) || (error.status !== 404 && error.status !== 410)) throw error;
      }
    }
    const data = await googleCall(this.#api, this.#account.id, {
      method: "POST",
      path: this.#path(calendarId),
      query,
      body,
    });
    if (!isGoogleEvent(data)) throw new Error("Google Calendar sent no event.");
    return { event: data, calendarId };
  }

  async #remove(link: SyncLink): Promise<void> {
    const [calendarId, eventId] = splitKey(link.externalId);
    await googleCall(this.#api, this.#account.id, { method: "DELETE", path: this.#path(calendarId, eventId) }).catch(
      (error: unknown) => {
        if (!(error instanceof GoogleApiError) || (error.status !== 404 && error.status !== 410)) throw error;
      },
    );
  }

  #eventBody(event: PlannerEvent, meet: boolean): GoogleBody {
    const timeZone = event.timezone ?? this.#timeZone;
    return {
      summary: event.title,
      description: event.notes ?? "",
      location: event.location ?? "",
      start: googleWhen(event.start, event.allDay, false, timeZone),
      end: googleWhen(event.allDay ? event.end.slice(0, 10) : event.end, event.allDay, true, timeZone),
      extendedProperties: { private: { openbotId: event.id } },
      ...(meet
        ? {
            conferenceData: {
              createRequest: {
                requestId: randomBytes(8).toString("hex"),
                conferenceSolutionKey: { type: "hangoutsMeet" },
              },
            },
          }
        : {}),
    };
  }

  #taskBody(task: PlannerTask): GoogleBody | null {
    const date = task.due?.date;
    if (!date) return null;
    const time = task.due?.time;
    const start = time ? `${date}T${time}` : `${date}T00:00`;
    return {
      summary: task.title,
      description: task.notes ?? "",
      start: googleWhen(start, !time, false, this.#timeZone),
      end: time
        ? googleWhen(addMinutes(start, task.durationMin ?? 30), false, true, this.#timeZone)
        : googleWhen(date, true, true, this.#timeZone),
      transparency: "transparent",
      extendedProperties: { private: { openbotTaskId: task.id } },
    };
  }

  async #push(
    context: SyncContext,
    writable: readonly SyncCalendarInfo[],
    target: SyncCalendarInfo,
    window: { from: string; to: string },
    copies: Map<string, GoogleEvent> | null,
  ): Promise<void> {
    const db = context.store.db;
    const links = context.store.links(this.source, { origin: "openbot" });
    const byLocal = new Map(links.map((link) => [link.localId, link]));
    const calendars = new Map(writable.map((calendar) => [calendar.id, calendar]));
    const kept = new Set<string>();
    const events = context.refs
      ? [...context.refs].flatMap((id) => {
          const event = readEvent(db, id);
          return event && !event.trashedAt && !event.external && event.source !== "sync" ? [event] : [];
        })
      : ownEvents(db, window.from, window.to);
    for (const event of events) {
      const destination = destinationOf(event);
      if (destination === "local") continue;
      if (destination === null ? !context.defaultDestination : destination.source !== this.source) continue;
      const calendar = destination === null ? target : calendars.get(destination.calendarId);
      if (!calendar) continue;
      kept.add(event.id);
      const meet = hasMeetRequest(event.links);
      const body = this.#eventBody(event, meet);
      const { extendedProperties: _private, conferenceData: _meet, ...shape } = body;
      const localHash = fingerprint({ ...shape, calendarId: calendar.id, meet });
      const link = byLocal.get(event.id);
      const [linkedCalendar, linkedId] = link ? splitKey(link.externalId) : ["", ""];
      const copy = link && copies ? copies.get(link.externalId) : undefined;
      if (link && link.localHash === localHash && linkedCalendar === calendar.id) {
        if (copies === null) continue;
        if (copy && fingerprint(copyShape(copy)) === link.remoteHash) continue;
      }
      if (link && linkedCalendar !== calendar.id) {
        await this.#remove(link);
        context.store.remove(this.source, link.externalId);
      }
      const reuse = link && linkedCalendar === calendar.id && (copies === null || copy !== undefined) ? linkedId : null;
      const saved = await this.#write(calendar.id, reuse, body);
      const key = `${saved.calendarId}/${saved.event.id}`;
      if (link && link.externalId !== key) context.store.remove(this.source, link.externalId);
      const room = meet ? meetOf(saved.event) : undefined;
      context.store.put({
        source: this.source,
        externalId: key,
        origin: "openbot",
        entity: "event",
        localId: event.id,
        calendarId: calendar.id,
        remoteHash: fingerprint(copyShape(saved.event)),
        localHash: room ? fingerprint({ ...shape, calendarId: calendar.id, meet: false }) : localHash,
        base: null,
        state: "active",
      });
      if (room) {
        const links: PlannerLink[] = [
          ...event.links.filter(
            (entry) => !(entry.kind === "url" && entry.url.replace(/\/$/u, "") === GOOGLE_MEET_REQUEST_URL),
          ),
          ...urlLink(room, "Google Meet"),
        ];
        context.writer.add({ kind: "update", entity: "event", id: event.id, patch: { links } });
      }
      context.stats.exported += 1;
    }
    if (context.config.dueTasks !== false) await this.#pushTasks(context, target, window, byLocal, kept, copies);
    for (const link of links) {
      if (kept.has(link.localId)) continue;
      if (context.refs && !context.refs.has(link.localId)) continue;
      const gone = link.entity === "task" ? this.#taskGone(context, link) : this.#eventGone(context, link);
      if (!gone) continue;
      await this.#remove(link);
      context.store.remove(this.source, link.externalId);
      context.stats.removed += 1;
    }
  }

  #eventGone(context: SyncContext, link: SyncLink): boolean {
    const event = readEvent(context.store.db, link.localId);
    if (!event || event.trashedAt) return true;
    const destination = destinationOf(event);
    if (destination === "local") return true;
    if (destination === null) return !context.defaultDestination;
    return destination.source !== this.source;
  }

  #taskGone(context: SyncContext, link: SyncLink): boolean {
    const task = readTask(context.store.db, link.localId);
    return (
      !task ||
      task.trashedAt !== undefined ||
      task.status === "done" ||
      task.status === "cancelled" ||
      !task.due?.date ||
      context.config.dueTasks === false
    );
  }

  async #pushTasks(
    context: SyncContext,
    target: SyncCalendarInfo,
    window: { from: string; to: string },
    byLocal: Map<string, SyncLink>,
    kept: Set<string>,
    copies: Map<string, GoogleEvent> | null,
  ): Promise<void> {
    const db = context.store.db;
    const tasks = context.refs
      ? [...context.refs].flatMap((id) => {
          const task = readTask(db, id);
          return task && !task.trashedAt && !task.external && task.source !== "sync" && !task.parentId && !task.repeat
            ? [task]
            : [];
        })
      : ownOpenTasks(db, { dueFrom: window.from, dueTo: window.to });
    for (const task of tasks) {
      if (task.status === "done" || task.status === "cancelled") continue;
      const body = this.#taskBody(task);
      if (!body) continue;
      kept.add(task.id);
      const { extendedProperties: _private, ...shape } = body;
      const localHash = fingerprint({ ...shape, calendarId: target.id });
      const link = byLocal.get(task.id);
      const [linkedCalendar, linkedId] = link ? splitKey(link.externalId) : ["", ""];
      const copy = link && copies ? copies.get(link.externalId) : undefined;
      if (link && link.localHash === localHash && linkedCalendar === target.id) {
        if (copies === null) continue;
        if (copy && fingerprint(copyShape(copy)) === link.remoteHash) continue;
      }
      if (link && linkedCalendar !== target.id) {
        await this.#remove(link);
        context.store.remove(this.source, link.externalId);
      }
      const reuse = link && linkedCalendar === target.id && (copies === null || copy !== undefined) ? linkedId : null;
      const saved = await this.#write(target.id, reuse, body);
      const key = `${saved.calendarId}/${saved.event.id}`;
      if (link && link.externalId !== key) context.store.remove(this.source, link.externalId);
      context.store.put({
        source: this.source,
        externalId: key,
        origin: "openbot",
        entity: "task",
        localId: task.id,
        calendarId: target.id,
        remoteHash: fingerprint(copyShape(saved.event)),
        localHash,
        base: null,
        state: "active",
      });
      context.stats.exported += 1;
    }
  }

  async park(context: SyncContext): Promise<void> {
    for (const link of context.store.links(this.source, { origin: "external", entity: "event" })) {
      const forget = () => context.store.remove(this.source, link.externalId);
      if (readEvent(context.store.db, link.localId)) {
        context.writer.add({ kind: "delete", entity: "event", ids: [link.localId] }, forget);
        context.stats.removed += 1;
      } else forget();
    }
  }
}

function splitKey(key: string): [string, string] {
  const slash = key.lastIndexOf("/");
  return slash < 0 ? ["", key] : [key.slice(0, slash), key.slice(slash + 1)];
}
