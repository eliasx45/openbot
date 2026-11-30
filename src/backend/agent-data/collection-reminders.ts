import { addDays, dayNumber } from "@openbot/contracts/collection-values";
import type { CollectionCalendarItem } from "@openbot/contracts/collections";
import { Effect } from "effect";
import type { CollectionsStore } from "./collections-store";

const SWEEP_MS = 60_000;
const CHANGE_DELAY_MS = 2_000;
const START_DELAY_MS = 5_000;
const LATE_LIMIT_MINUTES = 12 * 60;
const DAY_START = "09:00";

export interface DueReminder {
  item: CollectionCalendarItem;
  at: string;
}

export interface CollectionRemindersOptions {
  collections: () => CollectionsStore | null;
  notify: (reminder: DueReminder) => void;
  now?: () => Date;
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function wallClock(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function minutes(wall: string): number {
  const [date = "", time = "00:00"] = wall.split("T");
  const [hours, mins] = time.split(":").map(Number);
  return dayNumber(date) * 1440 + (hours ?? 0) * 60 + (mins ?? 0);
}

function monthBefore(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  const index = (year ?? 1970) * 12 + ((month ?? 1) - 1) - 1;
  const targetYear = Math.floor(index / 12);
  const targetMonth = (index % 12) + 1;
  const last = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
  return `${String(targetYear).padStart(4, "0")}-${pad(targetMonth)}-${pad(Math.min(day ?? 1, last))}`;
}

export function reminderTime(item: Pick<CollectionCalendarItem, "date" | "time" | "remind">): string | null {
  const time = item.time ?? DAY_START;
  switch (item.remind) {
    case "none":
      return null;
    case "day":
      return `${item.date}T${time}`;
    case "1d":
      return `${addDays(item.date, -1)}T${time}`;
    case "3d":
      return `${addDays(item.date, -3)}T${time}`;
    case "1w":
      return `${addDays(item.date, -7)}T${time}`;
    case "1m":
      return `${monthBefore(item.date)}T${time}`;
  }
}

export class CollectionReminders {
  readonly #options: CollectionRemindersOptions;
  #timer: ReturnType<typeof setInterval> | undefined;
  #soon: ReturnType<typeof setTimeout> | undefined;
  #running = false;
  #stopChanges: (() => void) | undefined;

  constructor(options: CollectionRemindersOptions) {
    this.#options = options;
  }

  start(): void {
    this.#timer = setInterval(() => void this.sweep(), SWEEP_MS);
    this.#schedule(START_DELAY_MS);
    this.#stopChanges = this.#options.collections()?.onChanged((change) => {
      if (change.source === "agent" || change.source === "user") this.#schedule(CHANGE_DELAY_MS);
    });
  }

  dispose(): void {
    if (this.#timer !== undefined) clearInterval(this.#timer);
    if (this.#soon !== undefined) clearTimeout(this.#soon);
    this.#stopChanges?.();
    this.#timer = undefined;
    this.#soon = undefined;
  }

  #schedule(delay: number): void {
    if (this.#soon !== undefined) clearTimeout(this.#soon);
    this.#soon = setTimeout(() => {
      this.#soon = undefined;
      void this.sweep();
    }, delay);
  }

  async sweep(): Promise<DueReminder[]> {
    const collections = this.#options.collections();
    if (!collections || this.#running) return [];
    this.#running = true;
    try {
      const now = wallClock(this.#options.now?.() ?? new Date());
      const today = now.slice(0, 10);
      const items = await Effect.runPromise(
        Effect.orElseSucceed(collections.calendar({ from: addDays(today, -1), to: addDays(today, 32) }), () => []),
      );
      const nowMinutes = minutes(now);
      const sent: DueReminder[] = [];
      for (const item of items) {
        const at = reminderTime(item);
        if (!at) continue;
        const atMinutes = minutes(at);
        if (atMinutes > nowMinutes || nowMinutes - atMinutes > LATE_LIMIT_MINUTES) continue;
        const claimed = await Effect.runPromise(
          Effect.orElseSucceed(collections.claimReminder(`${item.id}:${item.remind}`, item.table), () => false),
        );
        if (!claimed) continue;
        const reminder = { item, at };
        sent.push(reminder);
        this.#options.notify(reminder);
      }
      return sent;
    } finally {
      this.#running = false;
    }
  }
}
