/**
 * Fork (docs/fork/FEATURES.md, WP-CALENDAR): one source of calendar items. The calendar page merges planner
 * events and timed tasks, routine runs (faint) and collection date columns (read-only); a later package adds a
 * source by implementing this and listing it on the page.
 */
import type { CalendarDay, CalendarFilterKey, CalendarItem } from "./calendar-model";

export interface CalendarSourceRange {
  /** First and last shown day, both inclusive. */
  from: CalendarDay;
  to: CalendarDay;
}

export interface CalendarSource {
  /** Unique, stable; also names the source's loading error. */
  readonly id: string;
  /** The funnel switches for this source's items (planner: events and tasks). */
  readonly filterKeys: readonly CalendarFilterKey[];
  load(range: CalendarSourceRange): Promise<readonly CalendarItem[]>;
  /** Calls `stale` when the source's data changed; returns the unsubscribe. */
  subscribe(stale: () => void): () => void;
}
