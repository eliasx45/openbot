/**
 * Fork (docs/fork/FEATURES.md, "Planner calendar sync"): Apple Reminders through EventKit.
 * - Open reminders of the shown lists become planner tasks (title, due date and time, priority, notes, the
 *   first timed alert as `reminderAt`, `#words` as tags). They are real tasks, not read-only.
 * - A three-way merge per reminder (both sides against what they agreed on at the last cycle): a change on one
 *   side goes to the other; when both changed, completing wins for "done" and Reminders wins for the rest.
 * - Completing syncs both ways always. Title, notes, date and priority go back to Reminders only with
 *   "Add my tasks to Apple Reminders" (two-way), which also adds OpenBot's new tasks (made or changed after
 *   two-way was turned on) to the default list, or to the list of their folder.
 * - Folders (optional): one folder per list, a planner view `scope: "folder"` that shows the tag `list:<name>`.
 *   New reminders get their list's tag; a task moved to another folder by hand keeps it.
 * - A list (or the source) turned off moves its imported tasks to the trash; turned on again, they come back.
 *   A task the user deleted is not imported again. Nothing in Reminders is ever deleted, except the copies of
 *   OpenBot's own tasks when the task is deleted here.
 */

import {
  PLANNER_LIMITS,
  type PlannerPriority,
  type PlannerTask,
  type PlannerTaskPatch,
  type PlannerView,
} from "@openbot/contracts/planner";
import { APPLE_REMINDERS_SOURCE, type PlannerSyncPermission } from "@openbot/contracts/planner-sync";
import {
  type EventKitCalendar,
  type EventKitPort,
  type EventKitReminder,
  eventKitMarker,
  markedLocalId,
} from "./eventkit-port";
import {
  ownOpenTasks,
  readItem,
  readTask,
  type SyncAdapter,
  type SyncCalendarInfo,
  type SyncContext,
} from "./sync-context";
import type { SyncLink } from "./sync-store";
import { clip, fingerprint, hashTags, syncLocalId, syncTitle } from "./sync-util";

interface TaskShape {
  title: string;
  notes: string | null;
  date: string | null;
  time: string | null;
  priority: PlannerPriority;
  done: boolean;
}
const FIELDS = ["title", "notes", "date", "time", "priority", "done"] as const;

function plannerPriority(priority: number): PlannerPriority {
  if (priority >= 1 && priority <= 4) return 3;
  if (priority === 5) return 2;
  if (priority >= 6 && priority <= 9) return 1;
  return 0;
}

function eventKitPriority(priority: PlannerPriority): 0 | 1 | 5 | 9 {
  return priority === 3 ? 1 : priority === 2 ? 5 : priority === 1 ? 9 : 0;
}

function reminderShape(reminder: EventKitReminder): TaskShape {
  return {
    title: syncTitle(reminder.title),
    notes: clip(reminder.notes, PLANNER_LIMITS.text) ?? null,
    date: reminder.due?.date ?? null,
    time: reminder.due?.date ? (reminder.due.time ?? null) : null,
    priority: plannerPriority(reminder.priority),
    done: reminder.completed,
  };
}

function taskShape(task: PlannerTask): TaskShape {
  return {
    title: task.title,
    notes: task.notes ?? null,
    date: task.due?.date ?? null,
    time: task.due?.date ? (task.due.time ?? null) : null,
    priority: task.priority,
    done: task.status === "done",
  };
}

function isShape(value: unknown): value is TaskShape {
  return typeof value === "object" && value !== null && "title" in value && "done" in value;
}

function folderTag(listTitle: string): string {
  const tag = `list:${listTitle.replace(/\s+/gu, " ").trim() || "List"}`;
  return tag.length > PLANNER_LIMITS.tag ? tag.slice(0, PLANNER_LIMITS.tag) : tag;
}

function alarmAt(reminder: EventKitReminder): string | undefined {
  return reminder.alarmAt && reminder.alarmAt.length <= 64 ? reminder.alarmAt : undefined;
}

export class AppleRemindersAdapter implements SyncAdapter {
  readonly source = APPLE_REMINDERS_SOURCE;
  readonly kind = "apple-reminders" as const;
  readonly #port: EventKitPort;

  constructor(port: EventKitPort) {
    this.#port = port;
  }

  label(): string {
    return "Apple Reminders";
  }

  async permission(): Promise<PlannerSyncPermission> {
    return (await this.#port.status()).reminder;
  }

  async calendars(): Promise<SyncCalendarInfo[]> {
    return this.#port.calendars("reminder");
  }

  async cycle(context: SyncContext): Promise<void> {
    const lists = await this.#port.calendars("reminder");
    const shown = new Set(lists.filter((list) => context.config.calendars[list.id] !== false).map((list) => list.id));
    const links = context.store.links(this.source, { entity: "task" });
    const byExternal = new Map(links.map((link) => [link.externalId, link]));
    const folders = context.config.folders ? this.#folders(context, lists) : new Map<string, string>();
    const known = new Map<string, EventKitReminder>();
    if (!context.refs) {
      for (const reminder of shown.size ? await this.#port.reminders({ calendarIds: [...shown] }) : [])
        known.set(reminder.id, reminder);
    }
    const wanted = links
      .filter((link) => link.state !== "tombstone" && !known.has(link.externalId))
      .filter((link) => !context.refs || context.refs.has(link.localId))
      .map((link) => link.externalId);
    if (wanted.length > 0)
      for (const reminder of await this.#port.remindersById(wanted)) known.set(reminder.id, reminder);

    const handled = new Set<string>();
    for (const reminder of known.values()) {
      handled.add(reminder.id);
      const link = byExternal.get(reminder.id);
      const listShown = shown.has(reminder.calendarId);
      if (!link) {
        // OpenBot's own copy whose link was lost is never imported as a second task.
        if (markedLocalId(reminder.url)) continue;
        if (!reminder.completed && listShown && !context.refs) this.#import(context, reminder, folders);
        continue;
      }
      if (link.state === "tombstone") continue;
      if (!listShown && link.origin === "external") {
        this.#parkOne(context, link);
        continue;
      }
      // Back from a list turned off: restored now, merged at the next cycle.
      if (link.state === "parked") this.#unpark(context, link);
      else await this.#merge(context, link, reminder);
    }
    for (const link of links) {
      if (handled.has(link.externalId) || link.state === "tombstone") continue;
      if (context.refs && !context.refs.has(link.localId)) continue;
      // The reminder is gone from Reminders: the imported task goes to the trash, and the link is closed.
      const task = readTask(context.store.db, link.localId);
      if (link.origin === "external" && task && !task.trashedAt) {
        context.writer.add({ kind: "trash", entity: "task", ids: [task.id] });
        context.stats.removed += 1;
      }
      context.store.put({ ...link, state: "tombstone" });
    }
    if (context.config.direction === "two-way") await this.#pushNew(context, lists, byExternal, folders);
  }

  #import(context: SyncContext, reminder: EventKitReminder, folders: Map<string, string>): void {
    const shape = reminderShape(reminder);
    const id = syncLocalId(this.source, reminder.id);
    const tags = hashTags(reminder.title, reminder.notes);
    const folder = folders.get(reminder.calendarId);
    if (folder && !tags.includes(folder)) tags.push(folder);
    const save = () =>
      context.store.put({
        source: this.source,
        externalId: reminder.id,
        origin: "external",
        entity: "task",
        localId: id,
        calendarId: reminder.calendarId,
        remoteHash: fingerprint(shape),
        localHash: fingerprint(shape),
        base: { ...shape },
        state: "active",
      });
    if (readItem(context.store.db, "task", id)) {
      // Imported before (its link was lost): take it over again.
      context.writer.add({ kind: "update", entity: "task", id, patch: this.#patch(shape) }, save);
      context.stats.updated += 1;
      return;
    }
    const reminderAt = alarmAt(reminder);
    context.writer.add(
      {
        kind: "create",
        entity: "task",
        item: {
          id,
          title: shape.title,
          ...(shape.notes ? { notes: shape.notes } : {}),
          ...(shape.date ? { due: { date: shape.date, ...(shape.time ? { time: shape.time } : {}) } } : {}),
          priority: shape.priority,
          ...(reminderAt ? { reminderAt } : {}),
          tags: tags.slice(0, PLANNER_LIMITS.tags),
          owner: { kind: "user" },
          assignees: [],
          source: "sync",
          external: { source: this.source, id: reminder.id.slice(0, 512), readOnly: false },
        },
      },
      save,
    );
    context.stats.created += 1;
  }

  #patch(shape: Partial<TaskShape>, current?: TaskShape): PlannerTaskPatch {
    const patch: PlannerTaskPatch = {};
    if (shape.title !== undefined) patch.title = shape.title;
    if (shape.notes !== undefined) patch.notes = shape.notes;
    if (shape.date !== undefined || shape.time !== undefined) {
      const date = shape.date !== undefined ? shape.date : (current?.date ?? null);
      const time = shape.time !== undefined ? shape.time : (current?.time ?? null);
      patch.due = date ? { date, ...(time ? { time } : {}) } : null;
    }
    if (shape.priority !== undefined) patch.priority = shape.priority;
    if (shape.done !== undefined) patch.status = shape.done ? "done" : "todo";
    return patch;
  }

  async #merge(context: SyncContext, link: SyncLink, reminder: EventKitReminder): Promise<void> {
    const db = context.store.db;
    const task = readTask(db, link.localId);
    if (!task || task.trashedAt) {
      if (link.origin === "openbot") {
        // OpenBot's own task was deleted or trashed here: its copy in Reminders goes too.
        await this.#port.removeReminder(reminder.id).catch(() => undefined);
        context.store.remove(this.source, link.externalId);
        context.stats.removed += 1;
      } else context.store.put({ ...link, state: "tombstone" });
      return;
    }
    const remote = reminderShape(reminder);
    const local = taskShape(task);
    const base = isShape(link.base) ? link.base : remote;
    const twoWay = context.config.direction === "two-way" || link.origin === "openbot";
    const merged = { ...local };
    const nextBase = { ...base };
    const toLocal: Partial<TaskShape> = {};
    const toRemote: Partial<TaskShape> = {};
    for (const field of FIELDS) {
      const l = local[field];
      const r = remote[field];
      const b = base[field];
      let value: TaskShape[typeof field];
      if (l === r) value = l;
      else if (l === b) value = r;
      else if (r === b) value = l;
      else value = field === "done" ? Boolean(l) || Boolean(r) : r;
      Object.assign(merged, { [field]: value });
      if (value !== l) Object.assign(toLocal, { [field]: value });
      const mayPush = twoWay || field === "done";
      if (value !== r && mayPush) Object.assign(toRemote, { [field]: value });
      Object.assign(nextBase, { [field]: value !== r && !mayPush ? r : value });
    }
    if (Object.keys(toRemote).length > 0) {
      const next = { ...remote, ...toRemote };
      await this.#port.saveReminder({
        id: reminder.id,
        calendarId: reminder.calendarId,
        title: next.title,
        ...(next.notes ? { notes: next.notes } : {}),
        completed: next.done,
        due: next.date ? { date: next.date, ...(next.time ? { time: next.time } : {}) } : null,
        priority: next.priority === remote.priority ? reminder.priority : eventKitPriority(next.priority),
      });
      context.stats.exported += 1;
    }
    const save = () =>
      context.store.put({
        ...link,
        calendarId: reminder.calendarId,
        remoteHash: fingerprint({ ...remote, ...toRemote }),
        localHash: fingerprint(merged),
        base: { ...nextBase },
        state: "active",
      });
    if (Object.keys(toLocal).length > 0) {
      context.writer.add({ kind: "update", entity: "task", id: task.id, patch: this.#patch(toLocal, local) }, save);
      context.stats.updated += 1;
    } else save();
  }

  #parkOne(context: SyncContext, link: SyncLink): void {
    if (link.state !== "active") return;
    const task = readTask(context.store.db, link.localId);
    const park = () => context.store.put({ ...link, state: "parked" });
    if (task && !task.trashedAt) {
      context.writer.add({ kind: "trash", entity: "task", ids: [task.id] }, park);
      context.stats.removed += 1;
    } else park();
  }

  #unpark(context: SyncContext, link: SyncLink): void {
    const task = readTask(context.store.db, link.localId);
    if (task?.trashedAt) {
      context.writer.add({ kind: "restore", entity: "task", ids: [task.id] });
      context.stats.created += 1;
    }
    link.state = "active";
    context.store.put(link);
  }

  /** One folder view per list (made once; renamed with the list). The tag stays as it was made. */
  #folders(context: SyncContext, lists: readonly EventKitCalendar[]): Map<string, string> {
    const tags = new Map<string, string>();
    for (const list of lists) {
      const externalId = `list:${list.id}`;
      const link = context.store.link(this.source, externalId);
      const view = link ? readItem(context.store.db, "view", link.localId) : null;
      if (link && view && "name" in view) {
        const tag = typeof link.base?.tag === "string" ? link.base.tag : folderTag(list.title);
        tags.set(list.id, tag);
        if (view.name !== list.title && link.base?.name === view.name)
          context.writer.add(
            { kind: "update", entity: "view", id: view.id, patch: { name: syncTitle(list.title) } },
            () => context.store.put({ ...link, base: { tag, name: syncTitle(list.title) } }),
          );
        continue;
      }
      const tag = folderTag(list.title);
      tags.set(list.id, tag);
      const id = syncLocalId(this.source, externalId);
      const item: Partial<PlannerView> & { name: string } = {
        id,
        name: syncTitle(list.title),
        scope: "folder",
        layout: "list",
        query: { entities: ["task"], tags: [tag] },
        owner: { kind: "user" },
        source: "sync",
        external: { source: this.source, id: externalId },
      };
      context.writer.add({ kind: "create", entity: "view", item }, () =>
        context.store.put({
          source: this.source,
          externalId,
          origin: "external",
          entity: "view",
          localId: id,
          calendarId: list.id,
          remoteHash: null,
          localHash: null,
          base: { tag, name: item.name },
          state: "active",
        }),
      );
      // File what was imported before, unless it is in a folder already.
      for (const entry of context.store.links(this.source, { origin: "external", entity: "task" })) {
        if (entry.calendarId !== list.id || entry.state !== "active") continue;
        const task = readTask(context.store.db, entry.localId);
        if (!task || task.tags.some((existing) => existing.startsWith("list:"))) continue;
        context.writer.add({
          kind: "update",
          entity: "task",
          id: task.id,
          patch: { tags: [...task.tags, tag].slice(0, PLANNER_LIMITS.tags) },
        });
      }
    }
    return tags;
  }

  async #pushNew(
    context: SyncContext,
    lists: readonly EventKitCalendar[],
    byExternal: Map<string, SyncLink>,
    folders: Map<string, string>,
  ): Promise<void> {
    const writable = lists.filter((list) => list.writable);
    const fallback =
      writable.find((list) => list.id === context.config.targetCalendarId) ??
      writable.find((list) => list.isDefault) ??
      writable[0];
    if (!fallback) return;
    const linked = new Set([...byExternal.values()].map((link) => link.localId));
    const byTag = new Map([...folders].map(([listId, tag]) => [tag, listId]));
    const since = context.config.twoWaySince;
    const tasks = context.refs
      ? [...context.refs].flatMap((id) => {
          const task = readTask(context.store.db, id);
          return task && !task.trashedAt && !task.external && task.source !== "sync" && !task.parentId ? [task] : [];
        })
      : ownOpenTasks(context.store.db, since ? { since } : {});
    for (const task of tasks) {
      if (linked.has(task.id) || task.status === "done" || task.status === "cancelled" || task.repeat) continue;
      if (since && task.updatedAt < since) continue;
      const folderList = task.tags.map((tag) => byTag.get(tag)).find((id) => id !== undefined);
      const listId = folderList && writable.some((list) => list.id === folderList) ? folderList : fallback.id;
      const shape = taskShape(task);
      const saved = await this.#port.saveReminder({
        url: eventKitMarker("task", task.id),
        calendarId: listId,
        title: shape.title,
        ...(shape.notes ? { notes: shape.notes } : {}),
        completed: false,
        due: shape.date ? { date: shape.date, ...(shape.time ? { time: shape.time } : {}) } : null,
        priority: eventKitPriority(shape.priority),
      });
      const remote = reminderShape(saved);
      context.store.put({
        source: this.source,
        externalId: saved.id,
        origin: "openbot",
        entity: "task",
        localId: task.id,
        calendarId: listId,
        remoteHash: fingerprint(remote),
        localHash: fingerprint(shape),
        base: { ...remote },
        state: "active",
      });
      context.stats.exported += 1;
    }
  }

  async park(context: SyncContext): Promise<void> {
    for (const link of context.store.links(this.source, { origin: "external", entity: "task" }))
      this.#parkOne(context, link);
  }
}
