/**
 * Fork (docs/fork/FEATURES.md, "Planner calendar sync"): the sync's own rows (planner schema version 2):
 * each source's settings and state, and the links between planner items and their outside copies. Planner
 * items themselves are written only through `PlannerStore.apply`.
 */

import type { DatabaseSync } from "node:sqlite";
import type { PlannerSyncDirection } from "@openbot/contracts/planner-sync";
import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";

export interface SyncSourceConfig {
  enabled: boolean;
  direction: PlannerSyncDirection;
  /** Calendar or list id → shown. Missing: shown (new calendars are included). */
  calendars: Record<string, boolean>;
  /** Calendar id → `#rrggbb` picked by the user. */
  colors: Record<string, string>;
  targetCalendarId?: string;
  folders?: boolean;
  dueTasks?: boolean;
  /** When two-way was turned on: only OpenBot items made or changed after it go out. */
  twoWaySince?: string;
  /** Google: the account's name, kept for the list when the account cannot be reached. */
  label?: string;
}

export interface SyncSourceState {
  lastSyncAt?: string;
  lastError?: string;
}

export type SyncLinkOrigin = "external" | "openbot";
type SyncLinkState = "active" | "parked" | "tombstone";
export type SyncLinkEntity = "task" | "event" | "view";
/** What both sides agreed on at the last cycle (a reminder's fields, a folder's tag and name). */
type SyncLinkBase = { [key: string]: string | number | boolean | null };

export interface SyncLink {
  source: string;
  externalId: string;
  origin: SyncLinkOrigin;
  entity: SyncLinkEntity;
  localId: string;
  calendarId: string | null;
  remoteHash: string | null;
  localHash: string | null;
  base: SyncLinkBase | null;
  state: SyncLinkState;
  updatedAt: string;
}

function defaultSyncConfig(): SyncSourceConfig {
  return { enabled: false, direction: "one-way", calendars: {}, colors: {} };
}

function parseJson(value: unknown): DynamicRecord | null {
  if (!isString(value)) return null;
  try {
    const parsed = JSON.parse(value);
    return isDynamicRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function flags(value: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (isDynamicRecord(value))
    for (const [key, entry] of Object.entries(value)) if (typeof entry === "boolean") out[key] = entry;
  return out;
}

function colors(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (isDynamicRecord(value)) for (const [key, entry] of Object.entries(value)) if (isString(entry)) out[key] = entry;
  return out;
}

/** A source's stored settings, field by field (a damaged row gives the defaults). */
function configOf(stored: DynamicRecord | null): SyncSourceConfig {
  if (!stored) return defaultSyncConfig();
  return {
    enabled: stored.enabled === true,
    direction: stored.direction === "two-way" ? "two-way" : "one-way",
    calendars: flags(stored.calendars),
    colors: colors(stored.colors),
    ...(isString(stored.targetCalendarId) ? { targetCalendarId: stored.targetCalendarId } : {}),
    ...(typeof stored.folders === "boolean" ? { folders: stored.folders } : {}),
    ...(typeof stored.dueTasks === "boolean" ? { dueTasks: stored.dueTasks } : {}),
    ...(isString(stored.twoWaySince) ? { twoWaySince: stored.twoWaySince } : {}),
    ...(isString(stored.label) ? { label: stored.label } : {}),
  };
}

function parseBase(value: unknown): SyncLinkBase | null {
  const parsed = parseJson(value);
  if (!parsed) return null;
  const base: SyncLinkBase = {};
  for (const [key, entry] of Object.entries(parsed))
    if (entry === null || typeof entry === "string" || typeof entry === "number" || typeof entry === "boolean")
      base[key] = entry;
  return base;
}

function linkRow(row: DynamicRecord): SyncLink {
  return {
    source: String(row.source),
    externalId: String(row.external_id),
    origin: row.origin === "openbot" ? "openbot" : "external",
    entity: row.entity === "task" ? "task" : row.entity === "view" ? "view" : "event",
    localId: String(row.local_id),
    calendarId: isString(row.calendar_id) ? row.calendar_id : null,
    remoteHash: isString(row.remote_hash) ? row.remote_hash : null,
    localHash: isString(row.local_hash) ? row.local_hash : null,
    base: parseBase(row.base_json),
    state: row.state === "parked" ? "parked" : row.state === "tombstone" ? "tombstone" : "active",
    updatedAt: String(row.updated_at),
  };
}

export class SyncStore {
  readonly #db: () => DatabaseSync;
  readonly #now: () => Date;

  constructor(db: () => DatabaseSync, now: () => Date = () => new Date()) {
    this.#db = db;
    this.#now = now;
  }

  get db(): DatabaseSync {
    return this.#db();
  }

  sources(): string[] {
    return this.db
      .prepare("SELECT source FROM planner_sync_sources ORDER BY source")
      .all()
      .map((row) => String(row.source));
  }

  config(source: string): SyncSourceConfig {
    const row = this.db.prepare("SELECT config_json FROM planner_sync_sources WHERE source = ?").get(source);
    return configOf(parseJson(row?.config_json));
  }

  setConfig(source: string, config: SyncSourceConfig): void {
    this.db
      .prepare(
        `INSERT INTO planner_sync_sources (source, config_json) VALUES (?, ?)
         ON CONFLICT(source) DO UPDATE SET config_json = excluded.config_json`,
      )
      .run(source, JSON.stringify(config));
  }

  state(source: string): SyncSourceState {
    const row = this.db.prepare("SELECT state_json FROM planner_sync_sources WHERE source = ?").get(source);
    const stored = parseJson(row?.state_json);
    return {
      ...(isString(stored?.lastSyncAt) ? { lastSyncAt: stored.lastSyncAt } : {}),
      ...(isString(stored?.lastError) ? { lastError: stored.lastError } : {}),
    };
  }

  setState(source: string, state: SyncSourceState): void {
    const existing = this.db.prepare("SELECT 1 AS found FROM planner_sync_sources WHERE source = ?").get(source);
    if (!existing) this.setConfig(source, defaultSyncConfig());
    this.db
      .prepare("UPDATE planner_sync_sources SET state_json = ? WHERE source = ?")
      .run(JSON.stringify(state), source);
  }

  forget(source: string): void {
    this.db.prepare("DELETE FROM planner_sync_links WHERE source = ?").run(source);
    this.db.prepare("DELETE FROM planner_sync_sources WHERE source = ?").run(source);
  }

  links(source: string, filter: { origin?: SyncLinkOrigin; entity?: SyncLinkEntity } = {}): SyncLink[] {
    const where = ["source = ?"];
    const values: string[] = [source];
    if (filter.origin) {
      where.push("origin = ?");
      values.push(filter.origin);
    }
    if (filter.entity) {
      where.push("entity = ?");
      values.push(filter.entity);
    }
    return this.db
      .prepare(`SELECT * FROM planner_sync_links WHERE ${where.join(" AND ")}`)
      .all(...values)
      .map(linkRow);
  }

  link(source: string, externalId: string): SyncLink | null {
    const row = this.db
      .prepare("SELECT * FROM planner_sync_links WHERE source = ? AND external_id = ?")
      .get(source, externalId);
    return row ? linkRow(row) : null;
  }

  linkByLocal(source: string, localId: string): SyncLink | null {
    const row = this.db
      .prepare("SELECT * FROM planner_sync_links WHERE local_id = ? AND source = ? LIMIT 1")
      .get(localId, source);
    return row ? linkRow(row) : null;
  }

  /** Every link of a local item, any source. */
  linksOf(localId: string): SyncLink[] {
    return this.db.prepare("SELECT * FROM planner_sync_links WHERE local_id = ?").all(localId).map(linkRow);
  }

  put(link: Omit<SyncLink, "updatedAt">): void {
    this.db
      .prepare(
        `INSERT INTO planner_sync_links
           (source, external_id, origin, entity, local_id, calendar_id, remote_hash, local_hash, base_json, state, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(source, external_id) DO UPDATE SET origin = excluded.origin, entity = excluded.entity,
           local_id = excluded.local_id, calendar_id = excluded.calendar_id, remote_hash = excluded.remote_hash,
           local_hash = excluded.local_hash, base_json = excluded.base_json, state = excluded.state,
           updated_at = excluded.updated_at`,
      )
      .run(
        link.source,
        link.externalId,
        link.origin,
        link.entity,
        link.localId,
        link.calendarId,
        link.remoteHash,
        link.localHash,
        link.base ? JSON.stringify(link.base) : null,
        link.state,
        this.#now().toISOString(),
      );
  }

  remove(source: string, externalId: string): void {
    this.db.prepare("DELETE FROM planner_sync_links WHERE source = ? AND external_id = ?").run(source, externalId);
  }

  counts(source: string): { imported: number; exported: number } {
    const rows = this.db
      .prepare(
        "SELECT origin, count(*) AS count FROM planner_sync_links WHERE source = ? AND state = 'active' AND entity != 'view' GROUP BY origin",
      )
      .all(source);
    const count = (origin: string) => Number(rows.find((row) => row.origin === origin)?.count ?? 0);
    return { imported: count("external"), exported: count("openbot") };
  }
}
