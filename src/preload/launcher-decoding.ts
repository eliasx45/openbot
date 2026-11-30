// Fork (docs/fork/FEATURES.md, "⌥Space launcher"): decoders of the launcher's IPC.
import { guardedDecoder } from "@openbot/contracts/ipc-decoding";
import { isPlannerNote, type PlannerNote } from "@openbot/contracts/planner";
import {
  isLauncherAskAnswer,
  isLauncherAskStarted,
  isLauncherBotPick,
  isLauncherHotkeyStatus,
  isLauncherOpenItem,
  isLauncherShown,
  type LauncherBotPick,
  type LauncherHotkeyConflict,
} from "@openbot/contracts/planner-launcher";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";

export const decodeLauncherStatus = guardedDecoder(isLauncherHotkeyStatus, "launcher settings response");
export const decodeLauncherConflicts = guardedDecoder(
  (value: unknown): value is LauncherHotkeyConflict[] =>
    Array.isArray(value) &&
    value.every((entry) => isDynamicRecord(entry) && isString(entry.name) && isString(entry.source)),
  "launcher hotkey check response",
);
export const decodeLauncherItem = guardedDecoder(isLauncherOpenItem, "launcher item");
export const decodeLauncherBotPick = guardedDecoder(
  (value: unknown): value is LauncherBotPick | null => value === null || isLauncherBotPick(value),
  "launcher bot response",
);
export const decodeLauncherAskStarted = guardedDecoder(isLauncherAskStarted, "launcher ask response");
export const decodeLauncherNotes = guardedDecoder(
  (value: unknown): value is PlannerNote[] => Array.isArray(value) && value.every(isPlannerNote),
  "launcher notes response",
);
export const decodeLauncherShown = guardedDecoder(isLauncherShown, "launcher show event");
export const decodeLauncherAnswer = guardedDecoder(isLauncherAskAnswer, "launcher answer event");
