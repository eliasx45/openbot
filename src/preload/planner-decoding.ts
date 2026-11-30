import { guardedDecoder } from "@openbot/contracts/ipc-decoding";
import {
  isPlannerAgenda,
  isPlannerApplyResult,
  isPlannerCalendarRange,
  isPlannerChangeList,
  isPlannerEventList,
  isPlannerNoteOrNull,
  isPlannerNotePage,
  isPlannerProposalList,
  isPlannerSearchHits,
  isPlannerSettings,
  isPlannerSnapshot,
  isPlannerTaskPage,
  type PlannerApplyResult,
} from "@openbot/contracts/planner";
import { isPlannerHabitHistory, isPlannerHabitList, isPlannerMonthStats } from "@openbot/contracts/planner-habits";
import { isMagicRates } from "@openbot/contracts/planner-magic-calc";
import {
  isMagicAskResult,
  isMagicBotOrNull,
  isMagicLinesSettings,
  isMagicPresetInfoList,
  isMagicStoredAnswerList,
} from "@openbot/contracts/planner-magic-lines";
import { isPlannerDraftRunList, isPlannerQuickTaskResult, isPlannerTaskList } from "@openbot/contracts/planner-slash";
import {
  isPlannerSyncGoogleConnect,
  isPlannerSyncPermission,
  isPlannerSyncRunResults,
  isPlannerSyncStatus,
} from "@openbot/contracts/planner-sync";
import {
  isPlannerBriefing,
  isPlannerCarryOverResult,
  isPlannerItemsReply,
  isPlannerWeek,
} from "@openbot/contracts/planner-today";
import { isPlannerViewList, isPlannerViewRun } from "@openbot/contracts/planner-views";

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
// Fork (docs/fork/FEATURES.md #151): the Today page.
export const decodePlannerCarryOver = guardedDecoder(isPlannerCarryOverResult, "planner carry-over response");
export const decodePlannerWeek = guardedDecoder(isPlannerWeek, "planner week response");
export const decodePlannerBriefing = guardedDecoder(isPlannerBriefing, "planner briefing response");
export const decodePlannerItems = guardedDecoder(isPlannerItemsReply, "planner items response");

// Fork (docs/fork/FEATURES.md, "Planner calendar sync"): Settings › Sync.
export const decodePlannerSyncStatus = guardedDecoder(isPlannerSyncStatus, "calendar sync status response");
export const decodePlannerSyncRuns = guardedDecoder(isPlannerSyncRunResults, "calendar sync run response");
export const decodePlannerSyncPermission = guardedDecoder(isPlannerSyncPermission, "calendar access response");
export const decodePlannerSyncGoogleConnect = guardedDecoder(isPlannerSyncGoogleConnect, "Google connect response");
export const decodePlannerCalendar = guardedDecoder(isPlannerCalendarRange, "planner calendar response");
// Fork (docs/fork/FEATURES.md #155): notes.
export const decodePlannerNotePage = guardedDecoder(isPlannerNotePage, "planner notes response");
export const decodePlannerNote = guardedDecoder(isPlannerNoteOrNull, "planner note response");

// Fork (docs/fork/FEATURES.md, WP-VIEWS): saved views.
export const decodePlannerViews = guardedDecoder(isPlannerViewList, "planner views response");
export const decodePlannerViewRun = guardedDecoder(isPlannerViewRun, "planner view run response");

// Fork (WP-MAGIC, "Magic Lines ✦").
export const decodeMagicAsk = guardedDecoder(isMagicAskResult, "Magic Lines answers response");
export const decodeMagicCached = guardedDecoder(isMagicStoredAnswerList, "Magic Lines cache response");
export const decodeMagicBot = guardedDecoder(isMagicBotOrNull, "Magic Lines bot response");
export const decodeMagicPresets = guardedDecoder(isMagicPresetInfoList, "Magic Lines presets response");
export const decodeMagicSettings = guardedDecoder(isMagicLinesSettings, "Magic Lines settings response");
export const decodeMagicRates = guardedDecoder(isMagicRates, "Magic Lines rates response");
// Fork (WP-HABITS): the Habits and Analytics pages.
export const decodePlannerHabits = guardedDecoder(isPlannerHabitList, "planner habits response");
export const decodePlannerHabitHistory = guardedDecoder(isPlannerHabitHistory, "planner habit history response");
export const decodePlannerStats = guardedDecoder(isPlannerMonthStats, "planner stats response");
