/**
 * Fork (docs/fork/FEATURES.md, "Planner calendar sync", WP-SYNC): runs the sync sources. Each source has its own
 * settings (on/off, direction, shown calendars, colours, target calendar, folders, due tasks) and its own
 * queue, so one slow account never holds up another.
 *
 * When it runs:
 * - every 5 minutes (`pollMs`);
 * - a few seconds after Calendar or Reminders changed in any app (EventKit's change notice);
 * - when an OpenBot window gets focus (at most once a minute) and when the Mac wakes;
 * - 1.5 s after a person or an agent changed planner items: a quick push of those items only;
 * - on "Sync now" and the `plan_sync_now` tool.
 *
 * Writes go through `PlannerStore.apply` as `{ kind: "sync", source }` in one group per cycle
 * (`sync:<source>:<run>`), so the journal shows them and undo never takes them back. It never asks macOS for
 * access by itself: only `requestAccess` (the user's click in Settings › Sync) can show the prompt.
 */

import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { PlannerChangedEvent } from "@openbot/contracts/planner";
import {
  APPLE_CALENDAR_SOURCE,
  APPLE_REMINDERS_SOURCE,
  GOOGLE_SOURCE_PREFIX,
  isPlannerSyncColor,
  isPlannerSyncSource,
  type PlannerSyncAccessInput,
  type PlannerSyncCalendar,
  type PlannerSyncConfigInput,
  type PlannerSyncPermission,
  type PlannerSyncRunResult,
  type PlannerSyncSourceStatus,
  type PlannerSyncStatus,
  plannerSyncKind,
} from "@openbot/contracts/planner-sync";
import type { PlannerStore } from "../planner-store";
import { AppleCalendarAdapter } from "./apple-calendar";
import { AppleRemindersAdapter } from "./apple-reminders";
import type { EventKitPort } from "./eventkit-port";
import type { GoogleAccount, GoogleCalendarApi } from "./google-api";
import { GoogleCalendarAdapter } from "./google-calendar";
import type { SyncAdapter, SyncCalendarInfo, SyncContext, SyncStats } from "./sync-context";
import { type SyncSourceConfig, SyncStore } from "./sync-store";
import { SyncWriter } from "./sync-util";

export interface PlannerSyncOptions {
  db: () => DatabaseSync;
  planner: () => PlannerStore | null;
  eventKit: () => EventKitPort | null;
  google: () => GoogleCalendarApi | null;
  now?: () => Date;
  logger?: { info(message: string, data?: unknown): void; warn(message: string, data?: unknown): void };
  pollMs?: number;
  /** Delay after an EventKit change notice, and after a planner change (ms). */
  settleMs?: number;
  /** The status changed (a cycle started or ended); the UI may refresh. */
  onStatus?: () => void;
}

const POLL_MS = 5 * 60_000;
const FOCUS_MIN_MS = 60_000;
const ACCOUNTS_TTL_MS = 60_000;
const CALENDARS_TTL_MS = 30_000;

function emptyStats(): SyncStats {
  return { created: 0, updated: 0, removed: 0, exported: 0 };
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const PERMISSION_ERRORS: Partial<Record<PlannerSyncPermission, string>> = {
  notDetermined: "Allow access in Settings › Sync first.",
  denied: "Access is off. Allow it in System Settings › Privacy & Security.",
  restricted: "Access is restricted on this Mac.",
  writeOnly: "OpenBot can only add events. Allow full access in System Settings › Privacy & Security.",
  unavailable: "Not available on this computer.",
};

export class PlannerSync {
  readonly #options: PlannerSyncOptions;
  readonly #store: SyncStore;
  readonly #running = new Map<string, Promise<PlannerSyncRunResult>>();
  readonly #again = new Set<string>();
  readonly #syncing = new Set<string>();
  #timers: ReturnType<typeof setTimeout>[] = [];
  #poll: ReturnType<typeof setInterval> | null = null;
  #changeTimer: ReturnType<typeof setTimeout> | null = null;
  #refsTimer: ReturnType<typeof setTimeout> | null = null;
  #pendingRefs = new Set<string>();
  #lastFocus = 0;
  #unsubscribe: (() => void) | null = null;
  #accounts: { at: number; list: GoogleAccount[]; error?: string } | null = null;
  readonly #calendarCache = new Map<string, { at: number; list: SyncCalendarInfo[] }>();
  #disposed = false;

  constructor(options: PlannerSyncOptions) {
    this.#options = options;
    this.#store = new SyncStore(options.db, options.now);
  }

  get store(): SyncStore {
    return this.#store;
  }

  #now(): Date {
    return this.#options.now?.() ?? new Date();
  }

  /** Starts the polling and the change watch; the first cycle of each source on runs shortly after. */
  start(): void {
    if (this.#disposed || this.#poll) return;
    this.#poll = setInterval(() => void this.#runEnabled(), this.#options.pollMs ?? POLL_MS);
    this.#poll.unref?.();
    this.#unsubscribe = this.#options.eventKit()?.onChanged(() => this.#scheduleAppleChange()) ?? null;
    const first = setTimeout(() => void this.#runEnabled(), 3_000);
    first.unref?.();
    this.#timers.push(first);
  }

  dispose(): void {
    this.#disposed = true;
    if (this.#poll) clearInterval(this.#poll);
    this.#poll = null;
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers = [];
    if (this.#changeTimer) clearTimeout(this.#changeTimer);
    if (this.#refsTimer) clearTimeout(this.#refsTimer);
    this.#unsubscribe?.();
    this.#unsubscribe = null;
  }

  /** Window focus or wake. */
  notify(reason: "focus" | "wake"): void {
    if (this.#disposed) return;
    const now = Date.now();
    if (reason === "focus" && now - this.#lastFocus < FOCUS_MIN_MS) return;
    this.#lastFocus = now;
    const timer = setTimeout(() => void this.#runEnabled(), reason === "wake" ? 5_000 : 0);
    timer.unref?.();
    this.#timers.push(timer);
  }

  #scheduleAppleChange(): void {
    if (this.#disposed) return;
    if (this.#changeTimer) clearTimeout(this.#changeTimer);
    this.#changeTimer = setTimeout(() => {
      this.#changeTimer = null;
      this.#safely(() => {
        for (const source of [APPLE_CALENDAR_SOURCE, APPLE_REMINDERS_SOURCE])
          if (this.#store.config(source).enabled) void this.#queue(source);
      });
    }, this.#options.settleMs ?? 2_000);
    this.#changeTimer.unref?.();
  }

  /** A planner change by a person or an agent: push the touched items soon (sync's own changes are skipped). */
  plannerChanged(event: PlannerChangedEvent): void {
    if (this.#disposed || event.changeId === null || event.groupId?.startsWith("sync:")) return;
    const refs = event.refs.filter((ref) => ref.entity === "event" || ref.entity === "task");
    if (refs.length === 0) return;
    for (const ref of refs) this.#pendingRefs.add(ref.id);
    if (this.#refsTimer) clearTimeout(this.#refsTimer);
    this.#refsTimer = setTimeout(() => {
      this.#refsTimer = null;
      const ids = this.#pendingRefs;
      this.#pendingRefs = new Set();
      this.#safely(() => {
        for (const source of this.#store.sources()) {
          const config = this.#store.config(source);
          if (!config.enabled) continue;
          if (config.direction !== "two-way" && source !== APPLE_REMINDERS_SOURCE) continue;
          void this.#queue(source, ids);
        }
      });
    }, this.#options.settleMs ?? 1_500);
    this.#refsTimer.unref?.();
  }

  /** Fork (#169): a timer's store read after the database closed (shutdown) is skipped, not thrown. */
  #safely(read: () => void): void {
    if (this.#disposed) return;
    try {
      read();
    } catch (error) {
      if (!this.#disposed)
        this.#options.logger?.warn("Planner sync could not read its sources.", {
          reason: error instanceof Error ? error.message : String(error),
        });
    }
  }

  async #runEnabled(): Promise<void> {
    if (this.#disposed) return;
    // Fork (#169): a timer can fire while the app shuts down and the database is already closed; a throw
    // here would be an unhandled rejection (Bun exits on it), so a cycle that can't read its sources is skipped.
    let sources: string[];
    try {
      sources = this.#store.sources().filter((source) => this.#store.config(source).enabled);
    } catch (error) {
      if (!this.#disposed)
        this.#options.logger?.warn("Planner sync could not read its sources.", {
          reason: error instanceof Error ? error.message : String(error),
        });
      return;
    }
    await Promise.all(sources.map((source) => this.#queue(source)));
  }

  /** One cycle at a time per source; a full cycle asked for while one runs runs once more after it. */
  #queue(source: string, refs?: ReadonlySet<string>): Promise<PlannerSyncRunResult> {
    const running = this.#running.get(source);
    if (running) {
      if (!refs) this.#again.add(source);
      else return running.then(() => this.#queue(source, refs));
      return running;
    }
    const run = this.#run(source, refs).finally(() => {
      this.#running.delete(source);
      if (this.#again.delete(source) && !this.#disposed) void this.#queue(source);
    });
    this.#running.set(source, run);
    return run;
  }

  #defaultDestination(): string | null {
    const twoWay = this.#store
      .sources()
      .filter((source) => {
        const config = this.#store.config(source);
        return config.enabled && config.direction === "two-way" && source !== APPLE_REMINDERS_SOURCE;
      })
      .sort((left, right) =>
        left === APPLE_CALENDAR_SOURCE ? -1 : right === APPLE_CALENDAR_SOURCE ? 1 : left.localeCompare(right),
      );
    return twoWay[0] ?? null;
  }

  async #googleAccounts(force = false): Promise<GoogleAccount[]> {
    const api = this.#options.google();
    if (!api?.available().available) return [];
    if (!force && this.#accounts && Date.now() - this.#accounts.at < ACCOUNTS_TTL_MS) return this.#accounts.list;
    try {
      const list = await api.accounts();
      this.#accounts = { at: Date.now(), list };
      return list;
    } catch (error) {
      this.#accounts = { at: Date.now(), list: this.#accounts?.list ?? [], error: message(error) };
      return this.#accounts.list;
    }
  }

  async #adapter(source: string): Promise<SyncAdapter | null> {
    if (source === APPLE_CALENDAR_SOURCE || source === APPLE_REMINDERS_SOURCE) {
      const port = this.#options.eventKit();
      if (!port) return null;
      return source === APPLE_CALENDAR_SOURCE ? new AppleCalendarAdapter(port) : new AppleRemindersAdapter(port);
    }
    const api = this.#options.google();
    if (!api || !source.startsWith(GOOGLE_SOURCE_PREFIX)) return null;
    const id = source.slice(GOOGLE_SOURCE_PREFIX.length);
    const account = (await this.#googleAccounts()).find((entry) => entry.id === id);
    return account ? new GoogleCalendarAdapter(api, account) : null;
  }

  #context(source: string, config: SyncSourceConfig, refs?: ReadonlySet<string>): SyncContext {
    const planner = this.#options.planner();
    if (!planner) throw new Error("The planner is not ready.");
    const runId = `${this.#now().toISOString()}-${randomBytes(3).toString("hex")}`;
    return {
      source,
      planner,
      store: this.#store,
      config,
      now: this.#now(),
      writer: new SyncWriter(planner, source, runId),
      stats: emptyStats(),
      defaultDestination: this.#defaultDestination() === source,
      ...(refs ? { refs } : {}),
    };
  }

  async #run(source: string, refs?: ReadonlySet<string>): Promise<PlannerSyncRunResult> {
    const config = this.#store.config(source);
    const result = (stats: SyncStats, error?: string): PlannerSyncRunResult => ({
      source,
      ok: error === undefined,
      ...stats,
      ...(error ? { error } : {}),
    });
    if (!config.enabled) return result(emptyStats());
    this.#syncing.add(source);
    if (!refs) this.#options.onStatus?.();
    let context: SyncContext | null = null;
    try {
      const adapter = await this.#adapter(source);
      if (!adapter)
        throw new Error(
          source.startsWith(GOOGLE_SOURCE_PREFIX)
            ? "This Google account is not connected."
            : "Not available on this computer.",
        );
      const permission = await adapter.permission();
      if (permission !== "fullAccess") throw new Error(PERMISSION_ERRORS[permission] ?? "No access.");
      context = this.#context(source, config, refs);
      await adapter.cycle(context);
      const written = context.writer.flush();
      const error =
        written.failed > 0 ? `${written.failed} item(s) could not be saved: ${written.errors[0] ?? ""}` : undefined;
      if (!refs)
        this.#store.setState(source, { lastSyncAt: this.#now().toISOString(), ...(error ? { lastError: error } : {}) });
      else if (error) this.#store.setState(source, { ...this.#store.state(source), lastError: error });
      return result(context.stats, error);
    } catch (error) {
      context?.writer.flush();
      const text = message(error);
      this.#store.setState(source, { ...this.#store.state(source), lastError: text });
      this.#options.logger?.warn("Planner sync failed.", { source, reason: text });
      return result(context?.stats ?? emptyStats(), text);
    } finally {
      this.#syncing.delete(source);
      if (!refs) this.#options.onStatus?.();
    }
  }

  /** Runs one source (or every source that is on) now, and waits for it. */
  async syncNow(source?: string): Promise<PlannerSyncRunResult[]> {
    if (source !== undefined) {
      if (!isPlannerSyncSource(source)) throw new Error("Unknown sync source.");
      if (!this.#store.config(source).enabled)
        return [{ source, ok: false, created: 0, updated: 0, removed: 0, exported: 0, error: "This source is off." }];
      await this.#running.get(source);
      return [await this.#queue(source)];
    }
    const sources = this.#store.sources().filter((entry) => this.#store.config(entry).enabled);
    await Promise.all(sources.map((entry) => this.#running.get(entry)));
    return Promise.all(sources.map((entry) => this.#queue(entry)));
  }

  /** The user's click: may show the macOS prompt once. */
  async requestAccess(input: PlannerSyncAccessInput): Promise<PlannerSyncPermission> {
    const port = this.#options.eventKit();
    if (!port) return "unavailable";
    const granted = await port.requestAccess(input.kind === "apple-calendar" ? "event" : "reminder");
    this.#calendarCache.delete(input.kind);
    return granted;
  }

  async connectGoogle(): Promise<{ url: string | null; error?: string }> {
    const api = this.#options.google();
    if (!api) return { url: null, error: "Google Calendar needs Composio (Keychain service COMPOSIO_API_KEY)." };
    this.#accounts = null;
    return api.connect();
  }

  /** `wait: false` (Settings): answers before the cycle the change starts has finished. */
  async configure(input: PlannerSyncConfigInput, options: { wait?: boolean } = {}): Promise<PlannerSyncStatus> {
    if (!isPlannerSyncSource(input.source)) throw new Error("Unknown sync source.");
    const source = input.source;
    const before = this.#store.config(source);
    const next: SyncSourceConfig = { ...before, calendars: { ...before.calendars }, colors: { ...before.colors } };
    if (input.direction !== undefined) {
      next.direction = input.direction;
      if (input.direction === "two-way" && before.direction !== "two-way") next.twoWaySince = this.#now().toISOString();
    }
    for (const [id, shown] of Object.entries(input.calendars ?? {})) next.calendars[id.slice(0, 512)] = shown;
    for (const [id, color] of Object.entries(input.colors ?? {})) {
      if (color === null) delete next.colors[id];
      else if (isPlannerSyncColor(color)) next.colors[id.slice(0, 512)] = color;
    }
    if (input.targetCalendarId !== undefined) {
      if (input.targetCalendarId === null) delete next.targetCalendarId;
      else next.targetCalendarId = input.targetCalendarId.slice(0, 512);
    }
    if (input.folders !== undefined) next.folders = input.folders;
    if (input.dueTasks !== undefined) next.dueTasks = input.dueTasks;
    if (input.enabled !== undefined) next.enabled = input.enabled;
    if (source.startsWith(GOOGLE_SOURCE_PREFIX) && !next.label) {
      const account = (await this.#googleAccounts()).find((entry) => `${GOOGLE_SOURCE_PREFIX}${entry.id}` === source);
      if (account) next.label = account.label;
    }
    await this.#running.get(source);
    this.#store.setConfig(source, next);
    if (before.enabled && !next.enabled) await this.#park(source, next);
    else if (before.folders && next.folders === false) this.#dropFolders(source, next);
    if (next.enabled) {
      const run = this.#queue(source);
      if (options.wait !== false) await run;
    }
    return this.status();
  }

  /** The source is off: its local copies go (events deleted, reminders' tasks to the trash). Nothing outside. */
  async #park(source: string, config: SyncSourceConfig): Promise<void> {
    const adapter = await this.#adapter(source);
    const context = this.#context(source, config);
    if (adapter) await adapter.park(context);
    else
      for (const link of this.#store.links(source, { origin: "external", entity: "event" })) {
        context.writer.add({ kind: "delete", entity: "event", ids: [link.localId] }, () =>
          this.#store.remove(source, link.externalId),
        );
      }
    context.writer.flush();
  }

  #dropFolders(source: string, config: SyncSourceConfig): void {
    const context = this.#context(source, config);
    for (const link of this.#store.links(source, { entity: "view" }))
      context.writer.add({ kind: "delete", entity: "view", ids: [link.localId] }, () =>
        this.#store.remove(source, link.externalId),
      );
    context.writer.flush();
  }

  /** Forgets a Google account here: its copies go, its settings go. The account stays connected in Composio. */
  async removeSource(source: string): Promise<PlannerSyncStatus> {
    if (!isPlannerSyncSource(source) || !source.startsWith(GOOGLE_SOURCE_PREFIX))
      throw new Error("Only a Google account can be removed.");
    await this.#running.get(source);
    await this.#park(source, this.#store.config(source));
    this.#store.forget(source);
    return this.status();
  }

  async #calendars(adapter: SyncAdapter, force: boolean): Promise<SyncCalendarInfo[]> {
    const cached = this.#calendarCache.get(adapter.source);
    if (!force && cached && Date.now() - cached.at < CALENDARS_TTL_MS) return cached.list;
    const list = await adapter.calendars();
    this.#calendarCache.set(adapter.source, { at: Date.now(), list });
    return list;
  }

  async #sourceStatus(source: string, adapter: SyncAdapter | null, label: string): Promise<PlannerSyncSourceStatus> {
    const config = this.#store.config(source);
    const state = this.#store.state(source);
    let permission: PlannerSyncPermission = "unavailable";
    let calendars: PlannerSyncCalendar[] = [];
    let error = state.lastError;
    if (adapter) {
      try {
        permission = await adapter.permission();
        if (permission === "fullAccess")
          calendars = (await this.#calendars(adapter, false)).map((calendar) => ({
            id: calendar.id,
            title: calendar.title,
            color: config.colors[calendar.id] ?? calendar.color,
            sourceColor: calendar.color,
            account: calendar.account,
            writable: calendar.writable,
            enabled: config.calendars[calendar.id] !== false,
            ...(calendar.isDefault ? { isDefault: true } : {}),
          }));
      } catch (cause) {
        error = message(cause);
      }
    } else if (source.startsWith(GOOGLE_SOURCE_PREFIX)) error = error ?? "This Google account is not connected.";
    const kind = plannerSyncKind(source);
    return {
      source,
      kind,
      label,
      enabled: config.enabled,
      direction: config.direction,
      permission,
      calendars,
      ...(config.targetCalendarId ? { targetCalendarId: config.targetCalendarId } : {}),
      ...(kind === "apple-reminders" ? { folders: config.folders === true } : {}),
      ...(kind === "google" ? { dueTasks: config.dueTasks !== false } : {}),
      syncing: this.#syncing.has(source),
      ...(state.lastSyncAt ? { lastSyncAt: state.lastSyncAt } : {}),
      ...(error ? { lastError: error } : {}),
      ...this.#store.counts(source),
    };
  }

  async status(): Promise<PlannerSyncStatus> {
    const sources: PlannerSyncSourceStatus[] = [];
    if (this.#options.eventKit()) {
      for (const source of [APPLE_CALENDAR_SOURCE, APPLE_REMINDERS_SOURCE]) {
        const adapter = await this.#adapter(source);
        sources.push(await this.#sourceStatus(source, adapter, adapter?.label() ?? source));
      }
    }
    const api = this.#options.google();
    const available = api?.available() ?? { available: false, reason: "Google Calendar needs Composio." };
    const accounts = await this.#googleAccounts();
    const seen = new Set<string>();
    for (const account of accounts) {
      const source = `${GOOGLE_SOURCE_PREFIX}${account.id}`;
      if (!isPlannerSyncSource(source)) continue;
      seen.add(source);
      sources.push(
        await this.#sourceStatus(source, api ? new GoogleCalendarAdapter(api, account) : null, account.label),
      );
    }
    for (const source of this.#store.sources()) {
      if (!source.startsWith(GOOGLE_SOURCE_PREFIX) || seen.has(source)) continue;
      sources.push(
        await this.#sourceStatus(
          source,
          null,
          this.#store.config(source).label ?? source.slice(GOOGLE_SOURCE_PREFIX.length),
        ),
      );
    }
    return {
      sources,
      google: this.#accounts?.error
        ? { available: available.available, reason: this.#accounts.error }
        : available.reason
          ? { available: available.available, reason: available.reason }
          : { available: available.available },
    };
  }
}
