// Fork (docs/fork/FEATURES.md, WP-UNDO): the app-wide undo's responses.
import { isPlannerTrashList, isUndoOutcome, isUndoState, isUndoStepList } from "@openbot/contracts/app-undo";
import { guardedDecoder } from "@openbot/contracts/ipc-decoding";

export const decodeUndoState = guardedDecoder(isUndoState, "undo state response");
export const decodeUndoOutcome = guardedDecoder(isUndoOutcome, "undo response");
export const decodeUndoSteps = guardedDecoder(isUndoStepList, "undo history response");
export const decodePlannerTrash = guardedDecoder(isPlannerTrashList, "planner trash response");
export const decodeEditCommand = guardedDecoder(
  (value: unknown): value is "undo" | "redo" => value === "undo" || value === "redo",
  "edit command",
);
