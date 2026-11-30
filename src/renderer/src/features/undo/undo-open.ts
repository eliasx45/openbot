// Fork (docs/fork/FEATURES.md, WP-UNDO): "Open" on an undo toast or History row. The pages watch these requests:
// Tasks selects the task, Calendar goes to the item's day, Collections selects the table.
import type { PlannerItemRef } from "@openbot/contracts/planner";
import { createRoot, createSignal } from "solid-js";

export interface PlannerOpenRequest {
  ref: PlannerItemRef;
  /** The day to show, for an event or a dated task. */
  date?: string | undefined;
  seq: number;
}

export interface CollectionOpenRequest {
  table: string;
  seq: number;
}

const [plannerOpen, setPlannerOpen] = createRoot(() => createSignal<PlannerOpenRequest | null>(null));
const [collectionOpen, setCollectionOpen] = createRoot(() => createSignal<CollectionOpenRequest | null>(null));
let seq = 0;

export function plannerOpenRequest(): PlannerOpenRequest | null {
  return plannerOpen();
}

export function collectionOpenRequest(): CollectionOpenRequest | null {
  return collectionOpen();
}

export function requestPlannerOpen(ref: PlannerItemRef, date?: string): void {
  setPlannerOpen({ ref, date, seq: ++seq });
}

export function requestCollectionOpen(table: string): void {
  setCollectionOpen({ table, seq: ++seq });
}
