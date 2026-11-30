import { guardedDecoder } from "@openbot/contracts/ipc-decoding";
import {
  isPlannerAgenda,
  isPlannerApplyResult,
  isPlannerChangeList,
  isPlannerEventList,
  isPlannerProposalList,
  isPlannerSearchHits,
  isPlannerSettings,
  isPlannerSnapshot,
  isPlannerTaskPage,
  type PlannerApplyResult,
} from "@openbot/contracts/planner";
import { isPlannerDraftRunList, isPlannerQuickTaskResult, isPlannerTaskList } from "@openbot/contracts/planner-slash";

export const decodePlannerSnapshot = guardedDecoder(isPlannerSnapshot, "planner snapshot response");
export const decodePlannerTaskPage = guardedDecoder(isPlannerTaskPage, "planner tasks response");
export const decodePlannerEvents = guardedDecoder(isPlannerEventList, "planner events response");
export const decodePlannerAgenda = guardedDecoder(isPlannerAgenda, "planner agenda response");
export const decodePlannerSearchHits = guardedDecoder(isPlannerSearchHits, "planner search response");
export const decodePlannerApplyResult = guardedDecoder(isPlannerApplyResult, "planner change response");
export const decodePlannerChanges = guardedDecoder(isPlannerChangeList, "planner history response");
export const decodePlannerProposals = guardedDecoder(isPlannerProposalList, "planner proposals response");
export const decodePlannerSettings = guardedDecoder(isPlannerSettings, "planner settings response");
export const decodePlannerDecision = guardedDecoder(
  (value: unknown): value is PlannerApplyResult | null => value === null || isPlannerApplyResult(value),
  "planner decision response",
);

// Fork (docs/fork/FEATURES.md #150).
export const decodePlannerQuickTask = guardedDecoder(isPlannerQuickTaskResult, "planner quick task response");
export const decodePlannerTaskList = guardedDecoder(isPlannerTaskList, "planner tasks response");
export const decodePlannerDraftRuns = guardedDecoder(isPlannerDraftRunList, "planner draft runs response");
