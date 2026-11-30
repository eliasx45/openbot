/** Fork (docs/fork/FEATURES.md, "Planner calendar sync"): what one sync cycle of one source works with. */

import type { DatabaseSync } from "node:sqlite";
import {
  isPlannerEvent,
  isPlannerTask,
  type PlannerEntity,
  type PlannerEvent,
  type PlannerItem,
  type PlannerTask,
} from "@openbot/contracts/planner";
import type { PlannerSyncKind, PlannerSyncPermission } from "@openbot/contracts/planner-sync";
import { parsePlannerRow, readPlannerItem } from "../planner-ops";
import type { PlannerStore } from "../planner-store";
import type { SyncSourceConfig, SyncStore } from "./sync-store";
import type { SyncWriter } from "./sync-util";

export interface SyncStats {
  created: number;
  updated: number;
  removed: number;
  exported: number;
}

export interface SyncContext {
  source: string;
  planner: PlannerStore;
  store: SyncStore;
  config: SyncSourceConfig;
  now: Date;
  writer: SyncWriter;
  stats: SyncStats;
  /** This source gets OpenBot's events that name no calendar. */
  defaultDestination: boolean;
  /** Only these local items changed (a quick push after an edit); no pull. */
  refs?: ReadonlySet<string>;
}

export interface SyncCalendarInfo {
  id: string;
  title: string;
  color: string;
  account: string;
  writable: boolean;
  isDefault: boolean;
}

export interface SyncAdapter {
  readonly source: string;
  readonly kind: PlannerSyncKind;
  label(): string;
  permission(): Promise<PlannerSyncPermission>;
  calendars(): Promise<SyncCalendarInfo[]>;
  /** Pull and (two-way) push. With `context.refs`, push those items only. */
  cycle(context: SyncContext): Promise<void>;
  /** The source is off: its local copies go away. Nothing outside is touched. */
  park(context: SyncContext): Promise<void>;
}

/** An OpenBot event's `calendarId` names its destination as `<source>/<calendar id>`; `local` keeps it here. */
export function calendarRef(source: string, calendarId: string): string {
  return `${source}/${calendarId}`;
}

export function destinationOf(event: {
  calendarId?: string | undefined;
}): { source: string; calendarId: string } | "local" | null {
  if (!event.calendarId) return null;
  if (event.calendarId === "local") return "local";
  const slash = event.calendarId.lastIndexOf("/");
  if (slash <= 0) return null;
  return { source: event.calendarId.slice(0, slash), calendarId: event.calendarId.slice(slash + 1) };
}

export function readItem(db: DatabaseSync, entity: PlannerEntity, id: string): PlannerItem | null {
  return readPlannerItem(db, entity, id);
}

export function readEvent(db: DatabaseSync, id: string): PlannerEvent | null {
  const item = readPlannerItem(db, "event", id);
  return item && isPlannerEvent(item) ? item : null;
}

export function readTask(db: DatabaseSync, id: string): PlannerTask | null {
  const item = readPlannerItem(db, "task", id);
  return item && isPlannerTask(item) ? item : null;
}

/** OpenBot's own events (not from any sync) that overlap the days `from`..`to`. */
export function ownEvents(db: DatabaseSync, from: string, to: string): PlannerEvent[] {
  return db
    .prepare(
      `SELECT item_json FROM planner_events WHERE trashed_at IS NULL AND start_at <= ? AND end_at >= ?
       AND json_extract(item_json, '$.external') IS NULL AND json_extract(item_json, '$.source') != 'sync'
       ORDER BY start_at`,
    )
    .all(`${to}T23:59`, `${from}T00:00`)
    .flatMap((row) => {
      const item = parsePlannerRow("event", row.item_json);
      return isPlannerEvent(item) ? [item] : [];
    });
}

/** OpenBot's own open top-level tasks (not from any sync), optionally made or changed since `since`. */
export function ownOpenTasks(
  db: DatabaseSync,
  options: { since?: string; dueFrom?: string; dueTo?: string },
): PlannerTask[] {
  const where = [
    "trashed_at IS NULL",
    "status NOT IN ('done', 'cancelled')",
    "parent_id IS NULL",
    "json_extract(item_json, '$.external') IS NULL",
    "json_extract(item_json, '$.source') != 'sync'",
    "json_extract(item_json, '$.repeat') IS NULL",
  ];
  const values: string[] = [];
  if (options.since) {
    where.push("updated_at >= ?");
    values.push(options.since);
  }
  if (options.dueFrom) {
    where.push("due_date >= ?");
    values.push(options.dueFrom);
  }
  if (options.dueTo) {
    where.push("due_date <= ?");
    values.push(options.dueTo);
  }
  return db
    .prepare(`SELECT item_json FROM planner_tasks WHERE ${where.join(" AND ")} ORDER BY due_date, sort_order`)
    .all(...values)
    .flatMap((row) => {
      const item = parsePlannerRow("task", row.item_json);
      return isPlannerTask(item) ? [item] : [];
    });
}
