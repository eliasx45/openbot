// Fork (docs/fork/FEATURES.md, WP-CALENDAR): ⌘Z and ⇧⌘Z for the calendar's own writes. Each drag, resize,
// check or drop is one planner change group; undo applies the journal's inverse of that group (`planner.undo`),
// and redo undoes the undo. WP-UNDO's app-wide manager can take over: it sees `defaultPrevented`.
import type { PlannerApplyResult, PlannerUndoInput } from "@openbot/contracts/planner";

const LIMIT = 100;

export interface CalendarHistory {
  record: (groupId: string) => void;
  undo: () => Promise<PlannerApplyResult | null>;
  redo: () => Promise<PlannerApplyResult | null>;
  canUndo: () => boolean;
  canRedo: () => boolean;
}

export function createCalendarHistory(
  undoGroup: (input: PlannerUndoInput) => Promise<PlannerApplyResult>,
): CalendarHistory {
  const done: string[] = [];
  const undone: string[] = [];
  const run = async (from: string[], to: string[]) => {
    const groupId = from.pop();
    if (groupId === undefined) return null;
    const result = await undoGroup({ groupId });
    if (result.status === "applied") {
      to.push(result.change.groupId);
      if (to.length > LIMIT) to.shift();
    }
    return result;
  };
  return {
    record(groupId) {
      done.push(groupId);
      if (done.length > LIMIT) done.shift();
      undone.length = 0;
    },
    undo: () => run(done, undone),
    redo: () => run(undone, done),
    canUndo: () => done.length > 0,
    canRedo: () => undone.length > 0,
  };
}

export function calendarGroupId(): string {
  return `calendar:${crypto.randomUUID()}`;
}

/** ⌘Z belongs to a text field while one has focus. */
export function editsText(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.closest("input:not([type='checkbox']), textarea, [contenteditable='true']") !== null)
  );
}
