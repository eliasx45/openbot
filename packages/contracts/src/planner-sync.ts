/**
 * Fork (docs/fork/FEATURES.md, "Planner calendar sync", WP-SYNC): Apple Calendar, Apple Reminders and Google
 * Calendar next to the planner's own items. Synced items come in through `PlannerStore.apply` with the actor
 * `{ kind: "sync", source }`, so the journal keeps them but undo never touches them.
 *
 * Sources: `apple-calendar`, `apple-reminders`, and `google:<account id>` (one per connected Google account).
 */

import { isBoolean, isDynamicRecord, isNumber, isOneOf, isString } from "./runtime-values";

export const PLANNER_SYNC_KINDS = ["apple-calendar", "apple-reminders", "google"] as const;
export type PlannerSyncKind = (typeof PLANNER_SYNC_KINDS)[number];

export const PLANNER_SYNC_DIRECTIONS = ["one-way", "two-way"] as const;
/** `one-way`: the outside calendar comes into OpenBot. `two-way`: OpenBot's own items also go out. */
export type PlannerSyncDirection = (typeof PLANNER_SYNC_DIRECTIONS)[number];

export const PLANNER_SYNC_PERMISSIONS = [
  "notDetermined",
  "denied",
  "restricted",
  "fullAccess",
  "writeOnly",
  "unavailable",
] as const;
/** macOS privacy access for Calendars or Reminders, as EventKit reports it. `unavailable`: not a Mac, or no helper. */
export type PlannerSyncPermission = (typeof PLANNER_SYNC_PERMISSIONS)[number];

export const APPLE_CALENDAR_SOURCE = "apple-calendar";
export const APPLE_REMINDERS_SOURCE = "apple-reminders";
export const GOOGLE_SOURCE_PREFIX = "google:";

/** A link with this URL on an OpenBot event asks the Google sync for a Meet room; it is replaced by the real one. */
export const GOOGLE_MEET_REQUEST_URL = "https://meet.google.com/new";

/** The calendar the real-EventKit check creates and deletes. Nothing else is ever created or deleted. */
export const EVENTKIT_TEST_CALENDAR_TITLE = "OpenBot Test (delete me)";

export interface PlannerSyncCalendar {
  id: string;
  title: string;
  /** `#rrggbb`: the user's pick when set, else the calendar's own colour. */
  color: string;
  /** The account or group (iCloud, Exchange, a Google account…). */
  account: string;
  writable: boolean;
  enabled: boolean;
  /** The calendar's own colour, for "reset". */
  sourceColor: string;
  /** The account's default for new items. */
  isDefault?: boolean | undefined;
}

export interface PlannerSyncSourceStatus {
  source: string;
  kind: PlannerSyncKind;
  label: string;
  enabled: boolean;
  direction: PlannerSyncDirection;
  permission: PlannerSyncPermission;
  calendars: PlannerSyncCalendar[];
  /** Two-way: where OpenBot's new events (or tasks) go. Empty: the account's default. */
  targetCalendarId?: string | undefined;
  /** Reminders: one folder per list. */
  folders?: boolean | undefined;
  /** Google two-way: due tasks show as calendar blocks. */
  dueTasks?: boolean | undefined;
  syncing: boolean;
  lastSyncAt?: string | undefined;
  lastError?: string | undefined;
  /** Local copies of outside items, and OpenBot items written out. */
  imported: number;
  exported: number;
}

export interface PlannerSyncStatus {
  sources: PlannerSyncSourceStatus[];
  google: { available: boolean; reason?: string };
}

export interface PlannerSyncConfigInput {
  source: string;
  enabled?: boolean | undefined;
  direction?: PlannerSyncDirection | undefined;
  /** Calendar or list id → shown. A calendar not named here keeps its setting (new ones are on). */
  calendars?: Record<string, boolean> | undefined;
  /** Calendar id → `#rrggbb`, or null for the calendar's own colour. */
  colors?: Record<string, string | null> | undefined;
  targetCalendarId?: string | null | undefined;
  folders?: boolean | undefined;
  dueTasks?: boolean | undefined;
}

export interface PlannerSyncNowInput {
  source?: string | undefined;
}

export interface PlannerSyncRunResult {
  source: string;
  ok: boolean;
  created: number;
  updated: number;
  removed: number;
  exported: number;
  error?: string | undefined;
}

export interface PlannerSyncAccessInput {
  kind: "apple-calendar" | "apple-reminders";
}

export interface PlannerSyncGoogleConnect {
  /** The sign-in page; the main process opens it in the browser. */
  url: string | null;
  error?: string | undefined;
}

export function isPlannerSyncSource(value: unknown): value is string {
  return (
    isString(value) &&
    (value === APPLE_CALENDAR_SOURCE ||
      value === APPLE_REMINDERS_SOURCE ||
      (value.startsWith(GOOGLE_SOURCE_PREFIX) && /^google:[A-Za-z0-9_.:-]{1,120}$/u.test(value)))
  );
}

export function plannerSyncKind(source: string): PlannerSyncKind {
  if (source === APPLE_CALENDAR_SOURCE) return "apple-calendar";
  if (source === APPLE_REMINDERS_SOURCE) return "apple-reminders";
  return "google";
}

const HEX = /^#[0-9a-f]{6}$/u;

export function isPlannerSyncColor(value: unknown): value is string {
  return isString(value) && HEX.test(value);
}

function isCalendar(value: unknown): value is PlannerSyncCalendar {
  return (
    isDynamicRecord(value) &&
    isString(value.id) &&
    isString(value.title) &&
    isPlannerSyncColor(value.color) &&
    isPlannerSyncColor(value.sourceColor) &&
    isString(value.account) &&
    isBoolean(value.writable) &&
    isBoolean(value.enabled) &&
    (value.isDefault === undefined || isBoolean(value.isDefault))
  );
}

function isSourceStatus(value: unknown): value is PlannerSyncSourceStatus {
  return (
    isDynamicRecord(value) &&
    isPlannerSyncSource(value.source) &&
    isOneOf(PLANNER_SYNC_KINDS, value.kind) &&
    isString(value.label) &&
    isBoolean(value.enabled) &&
    isOneOf(PLANNER_SYNC_DIRECTIONS, value.direction) &&
    isOneOf(PLANNER_SYNC_PERMISSIONS, value.permission) &&
    Array.isArray(value.calendars) &&
    value.calendars.every(isCalendar) &&
    (value.targetCalendarId === undefined || isString(value.targetCalendarId)) &&
    (value.folders === undefined || isBoolean(value.folders)) &&
    (value.dueTasks === undefined || isBoolean(value.dueTasks)) &&
    isBoolean(value.syncing) &&
    (value.lastSyncAt === undefined || isString(value.lastSyncAt)) &&
    (value.lastError === undefined || isString(value.lastError)) &&
    isNumber(value.imported) &&
    isNumber(value.exported)
  );
}

export function isPlannerSyncStatus(value: unknown): value is PlannerSyncStatus {
  return (
    isDynamicRecord(value) &&
    Array.isArray(value.sources) &&
    value.sources.every(isSourceStatus) &&
    isDynamicRecord(value.google) &&
    isBoolean(value.google.available) &&
    (value.google.reason === undefined || isString(value.google.reason))
  );
}

function isRunResult(value: unknown): value is PlannerSyncRunResult {
  return (
    isDynamicRecord(value) &&
    isString(value.source) &&
    isBoolean(value.ok) &&
    isNumber(value.created) &&
    isNumber(value.updated) &&
    isNumber(value.removed) &&
    isNumber(value.exported) &&
    (value.error === undefined || isString(value.error))
  );
}

export function isPlannerSyncRunResults(value: unknown): value is PlannerSyncRunResult[] {
  return Array.isArray(value) && value.every(isRunResult);
}

export function isPlannerSyncPermission(value: unknown): value is PlannerSyncPermission {
  return isOneOf(PLANNER_SYNC_PERMISSIONS, value);
}

export function isPlannerSyncGoogleConnect(value: unknown): value is PlannerSyncGoogleConnect {
  return (
    isDynamicRecord(value) &&
    (value.url === null || isString(value.url)) &&
    (value.error === undefined || isString(value.error))
  );
}
