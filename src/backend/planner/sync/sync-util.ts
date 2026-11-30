/** Fork (docs/fork/FEATURES.md, "Planner calendar sync"): small helpers the sync adapters share. */

import { createHash } from "node:crypto";
import { PLANNER_LIMITS, type PlannerActor, type PlannerLink, type PlannerOp } from "@openbot/contracts/planner";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import type { PlannerStore } from "../planner-store";

function sortedJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((entry) => sortedJson(entry ?? null)).join(",")}]`;
  if (!isDynamicRecord(value)) return JSON.stringify(value ?? null);
  return `{${Object.keys(value)
    .sort()
    .filter((key) => value[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${sortedJson(value[key])}`)
    .join(",")}}`;
}

export function fingerprint(value: unknown): string {
  return createHash("sha1").update(sortedJson(value)).digest("hex").slice(0, 20);
}

/** A planner id for an outside item: the same every time, so a re-import finds the same item. */
export function syncLocalId(source: string, externalId: string): string {
  return `sync-${createHash("sha1").update(`${source}\u0000${externalId}`).digest("hex").slice(0, 28)}`;
}

const DATE_FORMAT = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" });

export function localDate(now: Date): string {
  return DATE_FORMAT.format(now);
}

export function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

const wallFormats = new Map<string, Intl.DateTimeFormat>();

/** `YYYY-MM-DDTHH:MM` of an instant, in a time zone (default: this Mac's). */
export function wallClock(instant: Date, timeZone?: string): string {
  const key = timeZone ?? "";
  let format = wallFormats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat("en-CA", {
      ...(timeZone ? { timeZone } : {}),
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    wallFormats.set(key, format);
  }
  const parts = Object.fromEntries(format.formatToParts(instant).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

export function systemTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function clip(text: string | undefined, limit: number): string | undefined {
  if (text === undefined) return undefined;
  const trimmed = text.replace(/\r\n/gu, "\n");
  if (trimmed.trim() === "") return undefined;
  return trimmed.length > limit ? `${trimmed.slice(0, limit - 1)}…` : trimmed;
}

export function syncTitle(text: string | undefined): string {
  const title = (text ?? "").replace(/\s+/gu, " ").trim();
  if (title === "") return "(No title)";
  return title.length > PLANNER_LIMITS.title ? `${title.slice(0, PLANNER_LIMITS.title - 1)}…` : title;
}

const TAG = /(?:^|\s)#([\p{L}\p{N}_-]{1,60})/gu;

/** `#work` words in a reminder's title or notes become planner tags (as Woday does). */
export function hashTags(...texts: (string | undefined)[]): string[] {
  const tags = new Set<string>();
  for (const text of texts) for (const match of (text ?? "").matchAll(TAG)) if (match[1]) tags.add(match[1]);
  return [...tags].slice(0, PLANNER_LIMITS.tags);
}

const MEETING =
  /https:\/\/(?:[\w-]+\.)*(?:meet\.google\.com|zoom\.us|teams\.microsoft\.com|teams\.live\.com|facetime\.apple\.com|webex\.com|whereby\.com|app\.slack\.com\/huddle|discord\.gg|discord\.com)\/[^\s<>"')]+/iu;

/** The first video-call link in an event's URL, location or notes. */
export function meetingLink(...texts: (string | undefined)[]): string | undefined {
  for (const text of texts) {
    const found = text?.match(MEETING)?.[0];
    if (found && found.length <= 2_000) return found;
  }
  return undefined;
}

export function urlLink(url: string | undefined, title?: string): PlannerLink[] {
  if (!url || url.length > 2_000) return [];
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return [];
    return [{ kind: "url", url: parsed.toString(), ...(title ? { title } : {}) }];
  } catch {
    return [];
  }
}

export interface SyncWriteCounts {
  applied: number;
  failed: number;
  errors: string[];
}

/**
 * Collects a cycle's planner writes and applies them as the `sync` actor in batches of one group (so a cycle
 * is one block in the journal, never undone). A batch that fails is applied op by op, so one bad item does
 * not stop the rest; `after` runs only for an op that was written.
 */
export class SyncWriter {
  readonly #planner: PlannerStore;
  readonly #actor: PlannerActor;
  readonly #groupId: string;
  readonly #pending: { op: PlannerOp; after?: (() => void) | undefined }[] = [];
  readonly counts: SyncWriteCounts = { applied: 0, failed: 0, errors: [] };

  constructor(planner: PlannerStore, source: string, runId: string) {
    this.#planner = planner;
    this.#actor = { kind: "sync", source };
    this.#groupId = `sync:${source}:${runId}`;
  }

  get groupId(): string {
    return this.#groupId;
  }

  add(op: PlannerOp, after?: () => void): void {
    this.#pending.push({ op, after });
  }

  get size(): number {
    return this.#pending.length;
  }

  flush(batchSize = 100): SyncWriteCounts {
    while (this.#pending.length > 0) {
      const chunk = this.#pending.splice(0, batchSize);
      const op: PlannerOp =
        chunk.length === 1 && chunk[0] ? chunk[0].op : { kind: "batch", ops: chunk.map((e) => e.op) };
      try {
        this.#planner.apply(op, this.#actor, { groupId: this.#groupId });
        for (const entry of chunk) entry.after?.();
        this.counts.applied += chunk.length;
      } catch (error) {
        if (chunk.length === 1) {
          this.counts.failed += 1;
          if (this.counts.errors.length < 5)
            this.counts.errors.push(error instanceof Error ? error.message : String(error));
          continue;
        }
        for (const entry of chunk) {
          try {
            this.#planner.apply(entry.op, this.#actor, { groupId: this.#groupId });
            entry.after?.();
            this.counts.applied += 1;
          } catch (inner) {
            this.counts.failed += 1;
            if (this.counts.errors.length < 5)
              this.counts.errors.push(inner instanceof Error ? inner.message : String(inner));
          }
        }
      }
    }
    return this.counts;
  }
}
