/**
 * Fork (docs/fork/FEATURES.md, "Planner calendar sync"): Apple Calendar through EventKit, so every account the
 * Mac has (iCloud, Exchange, Google added in System Settings…).
 * - Pull: the events of the shown calendars from 30 days back to 90 days ahead become read-only planner events
 *   (`external.readOnly`). What left the calendar (or the window, or a calendar turned off) leaves the planner.
 * - Push (two-way, "Add my events to Apple Calendar"): OpenBot's own events go to the chosen calendar and follow
 *   every change. OpenBot is in charge of them: an edit to the copy in Calendar.app is overwritten at the next
 *   cycle, and a deleted copy is made again. Trashing or deleting the event in OpenBot removes the copy.
 */

import type { PlannerEvent, PlannerEventInput, PlannerEventPatch, PlannerLink } from "@openbot/contracts/planner";
import { APPLE_CALENDAR_SOURCE, type PlannerSyncPermission } from "@openbot/contracts/planner-sync";
import {
  type EventKitCalendar,
  type EventKitEvent,
  type EventKitEventWrite,
  type EventKitPort,
  eventKitMarker,
  markedLocalId,
} from "./eventkit-port";
import {
  calendarRef,
  destinationOf,
  ownEvents,
  readEvent,
  type SyncAdapter,
  type SyncCalendarInfo,
  type SyncContext,
} from "./sync-context";
import type { SyncLink } from "./sync-store";
import { addDays, clip, fingerprint, localDate, meetingLink, syncLocalId, syncTitle, urlLink } from "./sync-util";

const APPLE_WINDOW = { pastDays: 30, futureDays: 90 } as const;

export function syncWindow(now: Date, pastDays: number, futureDays: number): { from: string; to: string } {
  const today = localDate(now);
  return { from: addDays(today, -pastDays), to: addDays(today, futureDays) };
}

function eventLinks(url?: string, ...texts: (string | undefined)[]): PlannerLink[] {
  const join = meetingLink(url, ...texts);
  const links = urlLink(join, "Join");
  if (url && url !== join) links.push(...urlLink(url));
  return links;
}

/** The planner fields of an Apple event (what its fingerprint covers). */
function appleEventFields(event: EventKitEvent): Omit<PlannerEventInput, "id"> {
  const notes = clip(event.notes, 100_000);
  const location = clip(event.location, 1_000);
  return {
    title: syncTitle(event.title),
    ...(notes ? { notes } : {}),
    start: event.start,
    end: event.end < event.start ? event.start : event.end,
    allDay: event.allDay,
    ...(event.timezone ? { timezone: event.timezone.slice(0, 64) } : {}),
    ...(location ? { location } : {}),
    calendarId: calendarRef(APPLE_CALENDAR_SOURCE, event.calendarId),
    attendees: event.attendees.filter((entry) => entry.length > 0 && entry.length <= 320).slice(0, 200),
    links: eventLinks(event.url, event.location, event.notes),
    owner: { kind: "user" },
    source: "sync",
    external: { source: APPLE_CALENDAR_SOURCE, id: event.key.slice(0, 512), readOnly: true },
  };
}

function patchOf(fields: Omit<PlannerEventInput, "id">): PlannerEventPatch {
  return {
    title: fields.title,
    notes: fields.notes ?? null,
    start: fields.start,
    end: fields.end,
    allDay: fields.allDay ?? false,
    timezone: fields.timezone ?? null,
    location: fields.location ?? null,
    calendarId: fields.calendarId ?? null,
    attendees: fields.attendees ?? [],
    links: fields.links ?? [],
    external: fields.external ?? null,
  };
}

/** What OpenBot writes for one of its events. */
function appleWriteOf(event: PlannerEvent, calendarId: string): EventKitEventWrite {
  return {
    calendarId,
    title: event.title,
    ...(event.notes ? { notes: event.notes } : {}),
    ...(event.location ? { location: event.location } : {}),
    url: eventKitMarker("event", event.id),
    start: event.start,
    end: event.end,
    allDay: event.allDay,
    ...(event.timezone ? { timezone: event.timezone } : {}),
    ...(event.repeat ? { repeat: event.repeat } : {}),
  };
}

/** The part of an event that OpenBot writes, as Calendar.app has it now (to see an edit made there). */
function copyShape(
  event: Pick<EventKitEventWrite, "calendarId" | "title" | "notes" | "location" | "start" | "end" | "allDay">,
) {
  return {
    calendarId: event.calendarId,
    title: event.title,
    notes: event.notes ?? null,
    location: event.location ?? null,
    start: event.start,
    end: event.end,
    allDay: event.allDay,
  };
}

export class AppleCalendarAdapter implements SyncAdapter {
  readonly source = APPLE_CALENDAR_SOURCE;
  readonly kind = "apple-calendar" as const;
  readonly #port: EventKitPort;

  constructor(port: EventKitPort) {
    this.#port = port;
  }

  label(): string {
    return "Apple Calendar";
  }

  async permission(): Promise<PlannerSyncPermission> {
    return (await this.#port.status()).event;
  }

  async calendars(): Promise<SyncCalendarInfo[]> {
    return this.#port.calendars("event");
  }

  #target(calendars: readonly EventKitCalendar[], context: SyncContext): EventKitCalendar | undefined {
    const writable = calendars.filter((calendar) => calendar.writable);
    return (
      writable.find((calendar) => calendar.id === context.config.targetCalendarId) ??
      writable.find((calendar) => calendar.isDefault) ??
      writable[0]
    );
  }

  async cycle(context: SyncContext): Promise<void> {
    const calendars = await this.#port.calendars("event");
    const twoWay = context.config.direction === "two-way";
    const target = twoWay ? this.#target(calendars, context) : undefined;
    const window = syncWindow(context.now, APPLE_WINDOW.pastDays, APPLE_WINDOW.futureDays);
    if (context.refs) {
      if (target) await this.#push(context, calendars, target, window, null);
      return;
    }
    const shown = new Set(
      calendars.filter((calendar) => context.config.calendars[calendar.id] !== false).map((calendar) => calendar.id),
    );
    const fetchIds = new Set(shown);
    for (const calendar of calendars) if (calendar.writable && twoWay) fetchIds.add(calendar.id);
    const remote = fetchIds.size === 0 ? [] : await this.#port.events({ ...window, calendarIds: [...fetchIds] });
    const own = new Map(
      context.store.links(this.source, { origin: "openbot", entity: "event" }).map((link) => [link.externalId, link]),
    );
    const copies = new Map<string, EventKitEvent>();
    const imported = new Map(
      context.store.links(this.source, { origin: "external", entity: "event" }).map((link) => [link.externalId, link]),
    );
    const seen = new Set<string>();
    for (const event of remote) {
      if (own.has(event.id)) {
        copies.set(event.id, event);
        continue;
      }
      // An OpenBot copy whose link was lost (a crash between the write and the link): take it back, never import it.
      const marked = markedLocalId(event.url);
      if (marked) {
        if (readEvent(context.store.db, marked) && !context.store.linkByLocal(this.source, marked)) {
          const adopted = {
            source: this.source,
            externalId: event.id,
            origin: "openbot" as const,
            entity: "event" as const,
            localId: marked,
            calendarId: event.calendarId,
            remoteHash: "",
            localHash: "",
            base: null,
            state: "active" as const,
          };
          context.store.put(adopted);
          own.set(event.id, { ...adopted, updatedAt: "" });
          copies.set(event.id, event);
        }
        continue;
      }
      if (!shown.has(event.calendarId) || seen.has(event.key)) continue;
      seen.add(event.key);
      this.#pull(context, event, imported.get(event.key));
    }
    for (const link of imported.values()) {
      if (seen.has(link.externalId)) continue;
      const exists = readEvent(context.store.db, link.localId);
      const forget = () => context.store.remove(this.source, link.externalId);
      if (exists) {
        context.writer.add({ kind: "delete", entity: "event", ids: [link.localId] }, forget);
        context.stats.removed += 1;
      } else forget();
    }
    if (target) await this.#push(context, calendars, target, window, copies);
  }

  #pull(context: SyncContext, event: EventKitEvent, link: SyncLink | undefined): void {
    const fields = appleEventFields(event);
    const hash = fingerprint(fields);
    if (link && link.state === "active" && link.remoteHash === hash) return;
    const localId = link?.localId ?? syncLocalId(this.source, event.key);
    const save = () =>
      context.store.put({
        source: this.source,
        externalId: event.key,
        origin: "external",
        entity: "event",
        localId,
        calendarId: event.calendarId,
        remoteHash: hash,
        localHash: null,
        base: null,
        state: "active",
      });
    if (readEvent(context.store.db, localId)) {
      context.writer.add({ kind: "update", entity: "event", id: localId, patch: patchOf(fields) }, save);
      context.stats.updated += 1;
    } else {
      context.writer.add({ kind: "create", entity: "event", item: { ...fields, id: localId } }, save);
      context.stats.created += 1;
    }
  }

  /** `copies`: the OpenBot copies as Calendar.app has them now (null: not read, a quick push after an edit). */
  async #push(
    context: SyncContext,
    calendars: readonly EventKitCalendar[],
    target: EventKitCalendar,
    window: { from: string; to: string },
    copies: Map<string, EventKitEvent> | null,
  ): Promise<void> {
    const db = context.store.db;
    const links = context.store.links(this.source, { origin: "openbot", entity: "event" });
    const byLocal = new Map(links.map((link) => [link.localId, link]));
    const writable = new Map(
      calendars.filter((calendar) => calendar.writable).map((calendar) => [calendar.id, calendar]),
    );
    const events = context.refs
      ? [...context.refs].flatMap((id) => {
          const event = readEvent(db, id);
          return event && !event.trashedAt && !event.external && event.source !== "sync" ? [event] : [];
        })
      : ownEvents(db, window.from, window.to);
    const kept = new Set<string>();
    for (const event of events) {
      const destination = destinationOf(event);
      if (destination === "local") continue;
      if (destination === null ? !context.defaultDestination : destination.source !== this.source) continue;
      const calendar = destination === null ? target : writable.get(destination.calendarId);
      if (!calendar) continue;
      kept.add(event.id);
      const write = appleWriteOf(event, calendar.id);
      const localHash = fingerprint(write);
      const link = byLocal.get(event.id);
      const copy = link && copies ? copies.get(link.externalId) : undefined;
      if (link && link.localHash === localHash) {
        if (copies === null) continue;
        if (copy && fingerprint(copyShape(copy)) === link.remoteHash) continue;
      }
      let saved: EventKitEvent;
      const known = link && (copies === null || copy !== undefined);
      try {
        saved = await this.#port.saveEvent(known && link ? { ...write, id: link.externalId } : write);
      } catch (error) {
        if (!known) throw error;
        saved = await this.#port.saveEvent(write);
      }
      if (link && link.externalId !== saved.id) context.store.remove(this.source, link.externalId);
      context.store.put({
        source: this.source,
        externalId: saved.id,
        origin: "openbot",
        entity: "event",
        localId: event.id,
        calendarId: calendar.id,
        remoteHash: fingerprint(copyShape(saved)),
        localHash,
        base: null,
        state: "active",
      });
      context.stats.exported += 1;
    }
    for (const link of links) {
      if (kept.has(link.localId)) continue;
      if (context.refs && !context.refs.has(link.localId)) continue;
      const event = readEvent(db, link.localId);
      // Out of the window (an old event) keeps its copy; trashed, deleted or kept local removes it.
      const destination = event ? destinationOf(event) : null;
      const gone =
        !event ||
        event.trashedAt !== undefined ||
        destination === "local" ||
        (destination !== null && destination.source !== this.source) ||
        (destination === null && !context.defaultDestination);
      if (!gone) continue;
      await this.#port.removeEvent(link.externalId).catch(() => undefined);
      context.store.remove(this.source, link.externalId);
      context.stats.removed += 1;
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
