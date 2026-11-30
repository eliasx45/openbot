// Fork (docs/fork/FEATURES.md, "Planner calendar sync"): the planner sync's way into macOS Calendar and Reminders.
// Starts the EventKit bridge helper (native/macos/eventkit-bridge, built by `bun run prepare:eventkit-bridge`)
// on the first call and keeps it running, so its change notices ("changed") reach the sync. Requests and
// answers are JSON lines. A helper that dies is started again at the next call.
//
// A test copy sets OPENBOT_FORK_EVENTKIT_FAKE=<file.json>: the sync then uses a fake store in that file and the
// helper is never started, so no test touches the Mac's real calendars or shows a macOS prompt.

import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { isPlannerSyncPermission, type PlannerSyncPermission } from "@openbot/contracts/planner-sync";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { app } from "electron";
import type {
  EventKitAccess,
  EventKitCalendar,
  EventKitEntity,
  EventKitEvent,
  EventKitEventWrite,
  EventKitPort,
  EventKitReminder,
  EventKitReminderWrite,
} from "../backend/planner/sync/eventkit-port";
import { FakeEventKit } from "../backend/planner/sync/fake-eventkit";

const CALL_TIMEOUT_MS = 30_000;
/** The macOS prompt waits for the person. */
const ACCESS_TIMEOUT_MS = 10 * 60_000;

function eventKitHelperPath(): string {
  const root = app.isPackaged
    ? join(process.resourcesPath, "eventkit-bridge")
    : resolve(".openbot-build/eventkit-bridge");
  return join(root, "OpenBot Calendar Bridge.app", "Contents", "MacOS", "OpenBotEventKitBridge");
}

type BridgeArgs = {
  [key: string]: string | string[] | EventKitEventWrite | EventKitReminderWrite;
};

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

function list<T>(value: unknown, guard: (entry: unknown) => entry is T): T[] {
  return Array.isArray(value) ? value.filter(guard) : [];
}

const isCalendar = (value: unknown): value is EventKitCalendar =>
  isDynamicRecord(value) && isString(value.id) && isString(value.title) && isString(value.color);
const isEvent = (value: unknown): value is EventKitEvent =>
  isDynamicRecord(value) && isString(value.id) && isString(value.key) && isString(value.start) && isString(value.end);
const isReminder = (value: unknown): value is EventKitReminder =>
  isDynamicRecord(value) && isString(value.id) && isString(value.calendarId) && typeof value.completed === "boolean";

function permission(value: unknown): PlannerSyncPermission {
  return isPlannerSyncPermission(value) ? value : "unavailable";
}

class EventKitBridge implements EventKitPort {
  readonly #path: string;
  #child: ChildProcessWithoutNullStreams | null = null;
  #next = 1;
  readonly #pending = new Map<number, Pending>();
  readonly #listeners = new Set<() => void>();
  #disposed = false;

  constructor(path: string) {
    this.#path = path;
  }

  #start(): ChildProcessWithoutNullStreams {
    if (this.#child) return this.#child;
    const child = spawn(this.#path, [], { stdio: ["pipe", "pipe", "pipe"] });
    this.#child = child;
    createInterface({ input: child.stdout }).on("line", (line) => this.#line(line));
    child.stderr.on("data", (chunk: Buffer) => {
      if (!app.isPackaged) process.stderr.write(chunk);
    });
    const gone = (reason: string) => {
      if (this.#child !== child) return;
      this.#child = null;
      for (const [id, pending] of this.#pending) {
        clearTimeout(pending.timer);
        pending.reject(new Error(`The calendar helper stopped (${reason}).`));
        this.#pending.delete(id);
      }
    };
    child.on("error", (error) => gone(error.message));
    child.on("exit", (code, signal) => gone(signal ? `signal ${signal}` : `exit ${code}`));
    return child;
  }

  #line(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (!isDynamicRecord(message)) return;
    if (message.event === "changed") {
      for (const listener of this.#listeners) listener();
      return;
    }
    const id = typeof message.id === "number" ? message.id : null;
    const pending = id === null ? undefined : this.#pending.get(id);
    if (!pending || id === null) return;
    this.#pending.delete(id);
    clearTimeout(pending.timer);
    if (message.ok === true) pending.resolve(message.result);
    else pending.reject(new Error(isString(message.error) ? message.error : "The calendar helper failed."));
  }

  #call(cmd: string, args: BridgeArgs = {}, timeout = CALL_TIMEOUT_MS): Promise<unknown> {
    if (this.#disposed) return Promise.reject(new Error("The calendar helper is closed."));
    const child = this.#start();
    const id = this.#next++;
    return new Promise((resolvePromise, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`The calendar helper did not answer ${cmd}.`));
      }, timeout);
      this.#pending.set(id, { resolve: resolvePromise, reject, timer });
      child.stdin.write(`${JSON.stringify({ id, cmd, ...args })}\n`);
    });
  }

  async status(): Promise<EventKitAccess> {
    const result = await this.#call("status");
    return isDynamicRecord(result)
      ? { event: permission(result.event), reminder: permission(result.reminder) }
      : { event: "unavailable", reminder: "unavailable" };
  }

  async requestAccess(entity: EventKitEntity): Promise<PlannerSyncPermission> {
    return permission(await this.#call("requestAccess", { entity }, ACCESS_TIMEOUT_MS));
  }

  async calendars(entity: EventKitEntity): Promise<EventKitCalendar[]> {
    return list(await this.#call("calendars", { entity }), isCalendar);
  }

  async events(query: { from: string; to: string; calendarIds: readonly string[] }): Promise<EventKitEvent[]> {
    return list(await this.#call("events", { ...query, calendarIds: [...query.calendarIds] }, 60_000), isEvent);
  }

  async saveEvent(event: EventKitEventWrite): Promise<EventKitEvent> {
    const saved = await this.#call("saveEvent", { event });
    if (!isEvent(saved)) throw new Error("The calendar helper sent no event.");
    return saved;
  }

  async removeEvent(id: string): Promise<void> {
    await this.#call("removeEvent", { id });
  }

  async reminders(query: { calendarIds: readonly string[] }): Promise<EventKitReminder[]> {
    return list(await this.#call("reminders", { calendarIds: [...query.calendarIds] }, 60_000), isReminder);
  }

  async remindersById(ids: readonly string[]): Promise<EventKitReminder[]> {
    return list(await this.#call("remindersById", { ids: [...ids] }, 60_000), isReminder);
  }

  async saveReminder(reminder: EventKitReminderWrite): Promise<EventKitReminder> {
    const saved = await this.#call("saveReminder", { reminder });
    if (!isReminder(saved)) throw new Error("The calendar helper sent no reminder.");
    return saved;
  }

  async removeReminder(id: string): Promise<void> {
    await this.#call("removeReminder", { id });
  }

  onChanged(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  dispose(): void {
    this.#disposed = true;
    this.#listeners.clear();
    this.#child?.stdin.end();
    this.#child?.kill();
    this.#child = null;
  }
}

/** The EventKit port for this run: the fake of a test copy, the helper on a Mac, or none. */
export function createEventKitPort(): EventKitPort | null {
  const fake = process.env.OPENBOT_FORK_EVENTKIT_FAKE?.trim();
  if (fake) return FakeEventKit.fromFile(fake);
  if (process.platform !== "darwin") return null;
  const path = eventKitHelperPath();
  return existsSync(path) ? new EventKitBridge(path) : null;
}
