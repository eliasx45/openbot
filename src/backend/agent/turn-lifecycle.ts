import { randomUUID } from "node:crypto";
import { type AgentProviderId, agentProviderName, KEY_ONLY_PROVIDERS } from "@openbot/contracts/agent-providers";
import { isNarrationItemId } from "@openbot/contracts/conversation-narration";
import { sortConversationMessages } from "@openbot/contracts/conversation-order";
import { isStudioProject } from "@openbot/contracts/game-studio";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  type AgentEvent,
  type AgentStepActivity,
  type AgentSummary,
  agentProviderDescriptor,
  agentStepActivity,
  type BrowserControlState,
  type BrowserTab,
  CONVERSATION_PLAN_ITEM_TYPE,
  CONVERSATION_SUBAGENTS_ITEM_TYPE,
  type ConversationMessage,
  type ConversationPlan,
  type ConversationSnapshot,
  type ConversationSubagent,
  type ConversationTraceStep,
  type ConversationTurnTrace,
  clampConversationSubagents,
  conversationPlanStep,
  conversationPlanText,
  conversationSubagentsText,
  isAgentAnswer,
  isAgentContextCategories,
  isAgentModel,
  isTurnRetryWait,
  latestTurnAnswer,
  NO_ANSWER_NOTICE_ITEM_TYPE,
  PLAN_CONTINUATION_ITEM_TYPE,
  PLAN_STOPPED_ID_SUFFIX,
  type QueueDelivery,
  SIGN_IN_FAILURE_ITEM_TYPE_PREFIX,
  TURN_FAILURE_NOTICE_ITEM_TYPE,
  type TurnRetryWait,
  withDashboardPageLinkTitles,
} from "@openbot/contracts/ipc";
import { type DynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { createOpenBotLogger, redactText } from "@openbot/logging";
import { type CauseCode, classifyFailure, isCauseCode, isForbiddenReply } from "@openbot/telemetry";
import { classifyUserError, userErrorMessage } from "@openbot/user-errors";
import { Cause, Deferred, Effect, Exit, Option, Result, Schedule, Schema, Scope } from "effect";
import type { AgentClient, AgentProvider } from "../agent-client";
import type { AgentStore } from "../agent-store";
import type { BrowserOperationError } from "../browser-effects";
import type { BrowserDynamicToolHooks } from "../browser-tool-actions";
import { newAssistantMessage, normalizeCompletionStatus } from "../conversation-snapshots";
import { causeHelpers, reportOriginalFailure } from "../effect-boundary";
import { isCompactCommand } from "../fork-cache-compact";
import { forkHub } from "../fork-hub";
import { forkListedMessages, forkRetriesTurn, forkRetryCause, forkRetryReason } from "../fork-never-lose";
import { type ForkProviderRestart, readForkProviderRestart } from "../fork-provider-hang";
import { FORK_BACKGROUND_STOPPED_METHOD } from "../fork-restart-resume";
import {
  AUTO_RESULT_KEY_PREFIX,
  channelLane,
  type DeliveryContext,
  type FailedTurnEvidence,
  type MailboxStore,
  MESSAGING_LANE,
  type ReminderReference,
  type ReportBriefs,
  type UsageLimitContinuation,
} from "../mailbox-store";
import type { McpCallOrigin } from "../mcp-approval-relay";
import type { ModelTextMask } from "../mcp-redaction";
import { perfCount } from "../perf-probe-hooks";
import {
  type AppServerNotification,
  type DynamicToolCallParams,
  type DynamicToolResult,
  decodeAccountLoginCompletedResult,
  decodeRecordResponse,
  getArray,
  getRecord,
  getString,
  isRecord,
  type ThreadItem,
} from "../protocol";
import { shortMessageId, withShortItemId } from "../short-message-id";

import { shortenDiagnostic } from "../stderr-diagnostics";
import { realRoots } from "../workspace-paths";
import type { AgentMemories } from "./agent-memories";
import { answerFilePaths } from "./answer-file-paths";
import type {
  AttentionBrowserHost,
  AttentionRegistry,
  CodexSubagentLookup,
  CodexSubagentParent,
} from "./attention-registry";
import type { BrowserUploadTarget } from "./browser-uploads";
import { modelAtCapacity, retryCause } from "./codex-error-cause";
import { type ContextCompaction, compactsOnRequest } from "./context-compaction";
import type { ConversationRuntime } from "./conversation-runtime";
import { type AcknowledgedRequest, HANDOFF_START, isPastedTextFile } from "./delivery-content";
import type { DeltaBuffer } from "./delta-buffer";
import { type OpenBotStop, openBotStopNote, type StopNote } from "./developer-instructions";
import type { FailureContext, FailureSignal } from "./failure-signal";
import {
  completedFormLine,
  describesSharedFile,
  FINISH_CHECK_ABORT_POLL,
  FINISH_CHECK_CONTEXT_MESSAGES,
  FINISH_CHECK_DEADLINE_MS,
  type FinishCheckChatLine,
  type FinishCheckInput,
  type FinishCheckResult,
  finishCheckAwaitsWork,
  finishCheckGap,
  finishCheckNeedsUser,
  historySearchSummary,
  namesRoutineOnlyTool,
  ROUTINE_RUN_AUTHOR,
  requestAttachmentLine,
  routineResultSummary,
  shownFileNames,
  skippedFormLine,
  stepFolder,
  stepMustWait,
  waitsForApproval,
} from "./finish-check";
import { storedStreamingRow, TurnRerunItems } from "./fork-rerun-item-ids";
import { readCapturedSteps } from "./handoff-tool-steps";
import type { ImageGenRuntime } from "./image-gen-runtime";
import { markIncompleteMediaGeneration } from "./image-generation";
import { type InstructionsChanges, instructionsChangeMessage, writesInstructionFile } from "./instructions-changes";
import type { MailboxSync } from "./mailbox-sync";
import { memoryChangesMessage } from "./memory-changes-message";
import {
  closesStepsAfterAnswer,
  isAnnouncement,
  moveAnnouncementsToSteps,
  turnAnswerOrAnnouncement,
} from "./next-step-note";
import { isNoUpdateCallText, mayBecomeNoUpdateCallText } from "./no-update-call-text";
import { OpenTools } from "./open-tool-progress";
import {
  asksOnlyForAnswer,
  continuationPlan,
  earlierPlanOf,
  type FinishCheckMode,
  type FinishCheckPending,
  leavesWorkUndone,
  onlyAcknowledgesRequest,
  type PlanContinuation,
  type TurnPlanMark,
  usedToolsInRecentRequests,
  waitsForUser,
} from "./plan-continuation";
import { isStepListTool, PLAN_UPDATED_METHOD, planFromNotification, withPlanCurrent } from "./plan-updates";
import { PromptSuggestions, recentUserText } from "./prompt-suggestions";

import {
  codexAppNeedsAutoReview,
  codexToolFormShown,
  codexToolViewShown,
  TOOL_VIEW_NOTE_ID_PREFIX,
  toolFormNote,
  toolViewNote,
} from "./prompts";
import {
  codexWorkspaceCreditsText,
  GEMINI_INVALID_CREDENTIALS,
  isBalanceDiagnostic,
  isCodexAccountSettingsFailure,
  isGeminiLicenseRefusal,
  isImageCountDiagnostic,
  isPlanLimitDiagnostic,
  isUsageLimitDiagnostic,
  isWorkspaceCreditsDiagnostic,
  providerResetDelayMs,
  reportedRetryAfter,
  usageLimitCause,
} from "./provider-diagnostics";
import { PROVIDER_BACKGROUND_WORK_WAIT_MS, type ProviderRuntime } from "./provider-runtime";
import { newestFiles, readFilePaths } from "./refused-files";
import { type FinishedReply, ReplyMask } from "./reply-mask";
import {
  answeredRequestId,
  carriesMedia,
  dropNoUpdateAnswers,
  type FollowsUpOwnAnswer,
  isEmptyRunAnswer,
  isFillerAnswer,
  isNoResponseRequestedAnswer,
  isNoUpdateAnswer,
  isNoUpdateToolCall,
  mayBecomeNoResponseRequestedAnswer,
  mayBecomeNoUpdateAnswer,
  mayBecomeRoutineNoUpdateLookalike,
  QUIET_TURN_EMPTY_ANSWER_METHOD,
  quietRunStepsMessage,
  quietTeammateDelivery,
  quietTeammateTurnDelivery,
  type RoutineFailureReport,
  saysNothingNew,
  settleQuietChannelTurn,
  settleQuietRoutineTurn,
  teammateRequest,
  teammateUpdate,
  writesNoAnswer,
} from "./routine-quiet-runs";
import {
  addReportToAnswer,
  chosenReportNotes,
  notesLongerThanAnswer,
  ROUTINE_REPORT_CHECK_DEADLINE_MS,
  type RoutineReportCheckInput,
  type RoutineReportCheckResult,
} from "./routine-report-check";
import type { RoutineReport } from "./routine-report-retries";
import { outcomeOfAction, outcomeOfTool, type RoutineRunOutcome, strongerOutcome } from "./routine-run-outcome";
import { type SkillLoad, skillLoads, skillLoadTokens } from "./skill-loads";
import {
  codexSubagentStatus,
  endCodexChild,
  foldCodexChildItem,
  foldCodexSubagentActivity,
  foldCodexSubagentItem,
  SUBAGENTS_UPDATED_METHOD,
  stopRunningSubagents,
  subagentsFromNotification,
} from "./subagent-updates";
import { fileChangePaths, shellReadPaths, shellWorkFolders, ThreadFileHistory } from "./thread-file-history";
import {
  cancelledImageRequestFailure,
  continuesInNewSession,
  isCodexCompactionError,
  isCodexContextOverflow,
  isCodexLiveSearchFallback,
  isCodexRefusedCompaction,
  isCodexRefusedImage,
  isLostSessionRefusal,
  isNonActionableCodexWarning,
  isSearchTool,
  isTextBeforeWake,
  isToolItem,
  isToolLoading,
  openBotTool,
  refusedRequestFailure,
  refusedSessionFailure,
  refusesUnreadableFile,
  TEXT_BEFORE_WAKE_ITEM_TYPE,
  type ToolUsageSignal,
  toolActivity,
  toolCallName,
  toolEvidence,
  toolFailed,
  toolFailureText,
  toolInputText,
  toolProgressText,
  toolResultText,
  toolTraceDetail,
  toolUsage,
  toThreadItem,
} from "./thread-items";
import type { SessionStart } from "./thread-lifecycle";
import { type ToolOutcome, TurnTraces, traceMessage } from "./turn-traces";
import { collectCodexChildUsage, collectProviderUsage } from "./usage-collection";
import { RATE_LIMIT_RETRY_METHOD, type RunAccount, USAGE_LIMIT_METHOD, type UsageLimitGate } from "./usage-limit-gate";
import { isWelcomeAnswer } from "./welcome-answer";
import { codexSandboxMode } from "./workspace-sandbox";

const logger = createOpenBotLogger("turn-lifecycle");
const turnMetrics = createOpenBotLogger("provider-turn");
const RETRY_NOTICE_ATTEMPTS = 3;
const GAVE_UP_RETRY_LIMIT = 64;
const UNLINKED_CODEX_CHILD_USAGE_LIMIT = 64;
const CAPACITY_CAUSE: CauseCode = "provider_unavailable";
const RETRY_COUNTS = /\b(\d+)\/(\d+)\s*$/u;
function retryNotice(cause: CauseCode) {
  switch (cause) {
    case "network":
      return "error.backend.providerRetryingNetwork";
    case "timeout":
      return "error.backend.providerRetryingTimeout";
    case "rate_limit":
      return "error.backend.providerRetryingRateLimited";
    case "provider_unavailable":
      return "error.backend.providerRetryingServerError";
    case "authentication":
      return "error.backend.providerRetryingSignIn";
    default:
      return "error.backend.providerRetrying";
  }
}

function retryStatus(cause: CauseCode, provider: string, retry: TurnRetryWait | null): string {
  const counts = retry && { provider, attempt: retry.attempt, maxAttempts: retry.maxAttempts };
  switch (cause) {
    case "network":
      return counts
        ? sourceText("status.provider.retryUnreachable", counts)
        : sourceText("status.provider.retryUnreachableAgain", { provider });
    case "timeout":
    case "rate_limit":
    case "provider_unavailable":
      return counts
        ? sourceText("status.provider.retryServerError", counts)
        : sourceText("status.provider.retryServerErrorAgain", { provider });
    default:
      return sourceText("status.provider.retryNow", { provider });
  }
}

const ENDED_TURN_LIMIT = 256;
const LOOP_RESTART_WINDOW_MS = 60 * 60_000;
const SELF_STARTED_ORIGIN_LIMIT = 4096;
const REQUEST_SEARCH_TURN_LIMIT = 64;

function keepNewest(turns: Set<string>, turnId: string): void {
  turns.add(turnId);
  if (turns.size <= ENDED_TURN_LIMIT) return;
  const [oldest] = turns;
  if (oldest !== undefined) turns.delete(oldest);
}
const SESSION_FAILURE_LIMIT = 2;
const HANDOFF_COMPACTION_LIMIT = 3;
const HANDOFF_PROGRESS_TOOL_CALLS = 3;

export type BlockedBackups = "at-limit" | "workspace-only" | "provider-paused";

export const BLOCKED_BACKUPS_TEXT = {
  "at-limit": "error.agent.backupModelsAtLimit",
  "workspace-only": "error.agent.backupModelsWorkspaceOnly",
  "provider-paused": "error.agent.backupModelsProviderPaused",
} as const satisfies Record<BlockedBackups, string>;
const QUIET_END_MS = 30_000;
const QUIET_END_MAX_MS = 2 * 60_000;
const QUIET_REPEAT_POLL_MS = 1_000;
const TURN_USAGE_MARGIN_MS = 60 * 60 * 1_000;
const TEXT_RESET_MARGIN_MS = 60_000;
// Fork (docs/fork/FEATURES.md #81): backup models switch only at a usage limit.
export const FAILOVER_CAUSES: ReadonlySet<CauseCode> = new Set(["usage_limit"]);

export function forkSwitchesToBackup(causeCode: CauseCode): boolean {
  return FAILOVER_CAUSES.has(causeCode);
}

export function forkUsageLimitCause(causeCode: CauseCode, message: string): CauseCode {
  if (/\bcredits? balance (?:is )?too low\b/iu.test(message)) return "billing";
  if (causeCode === "usage_limit" || causeCode === "billing") return causeCode;
  if (/\b(?:credits?|balance|billing|funds|payment)\b/iu.test(message)) return "billing";
  if (/per[ _-]?(?:minute|second)|\bper (?:min|sec)\b|\b(?:RPM|TPM|RPS)\b/iu.test(message)) return "rate_limit";
  return "usage_limit";
}

export function failsOver(causeCode: CauseCode, params: unknown, message: string): boolean {
  if (FAILOVER_CAUSES.has(causeCode)) return true;
  return causeCode === "permission" && ((isRecord(params) && params.httpStatus === 403) || isForbiddenReply(message));
}

const CODEX_SAFETY_BLOCKS: ReadonlySet<string> = new Set(["cyberPolicy", "misalignmentPolicyViolation"]);
const CODEX_CYBER_REROUTE = "highRiskCyberActivity";
const OPENAI_CYBER_ACCESS_URL = "https://chatgpt.com/cyber";
const CODEX_USAGE_POLICY_REFUSAL = /\bflagged as potentially violating our usage policy\b/iu;
const CONTENT_BLOCKED_REPLY = /\bcontent[_-]blocked\b/iu;
const PROMPT_HOOK_PROVIDERS: ReadonlySet<AgentProviderId> = new Set(["codex", "claude"]);
const PROMPT_BLOCK_TEXT = /^UserPromptSubmit operation blocked by hook(?::|$)/u;
const PROMPT_BLOCK_ORIGINAL = "\n\nOriginal prompt: ";
const SAFETY_BLOCK_REVERT_TIMEOUT_MS = 10_000;
const SAFETY_BLOCK_REASON_LIMIT = 160;

interface SafetyBlock {
  provider: AgentProviderId;
  stopsConversation: boolean;
  inCompaction: boolean;
}

const STOPPED_CONVERSATION_TEXT = {
  mainChat: "error.provider.codexChatStopped",
  sideThread: "error.provider.codexConversationStopped",
  linkedChat: "error.provider.codexLinkedChatStopped",
} as const;
type ConversationPlace = keyof typeof STOPPED_CONVERSATION_TEXT;

function isCodexSafetyBlock(provider: AgentProviderId, error: DynamicRecord | null | undefined): boolean {
  if (provider !== "codex") return false;
  const errorInfo = error?.codexErrorInfo;
  return (
    (typeof errorInfo === "string" && CODEX_SAFETY_BLOCKS.has(errorInfo)) ||
    CODEX_USAGE_POLICY_REFUSAL.test(getString(error, "message") ?? "")
  );
}

function safetyBlock(provider: AgentProviderId, error: DynamicRecord | null | undefined): SafetyBlock {
  return {
    provider,
    stopsConversation: provider === "codex" && error?.codexErrorInfo === "misalignmentPolicyViolation",
    inCompaction: isCodexCompactionError(provider, getString(error, "message") ?? ""),
  };
}

function promptBlockReason(text: string): string {
  const original = text.indexOf(PROMPT_BLOCK_ORIGINAL);
  return (original < 0 ? text : text.slice(0, original)).trim();
}

function shortSafetyReason(reason: string): string {
  const text = reason.trim().split("\n")[0]?.trim() ?? "";
  if (text.length <= SAFETY_BLOCK_REASON_LIMIT) return text;
  const head = text.slice(0, SAFETY_BLOCK_REASON_LIMIT);
  const sentenceEnd = head.lastIndexOf(". ");
  return sentenceEnd > 0 ? head.slice(0, sentenceEnd + 1) : `${head.slice(0, -1).trimEnd()}…`;
}

function failedTurnImages(deliveries: readonly DeliveryContext[]): string[] {
  return deliveries.flatMap(({ delivery, managedAttachments }) =>
    delivery.sender.kind === "user"
      ? managedAttachments.filter((attachment) => attachment.kind === "image").map((attachment) => attachment.path)
      : [],
  );
}

function carriesHandoff(item: DynamicRecord): boolean {
  return getArray(item, "content").some(
    (part) => isRecord(part) && isString(part.text) && part.text.startsWith(HANDOFF_START),
  );
}

function safetyBlockText(block: SafetyBlock, reason: string, dropped: boolean, place: ConversationPlace): string {
  const provider = agentProviderName(block.provider);
  if (block.provider === "claude") {
    if (place === "sideThread") return sourceText("error.provider.claudeSafetyBlockedThreadAdvice", { provider });
    if (place === "linkedChat") return sourceText("error.provider.claudeSafetyBlockedLinkedChatAdvice", { provider });
    return dropped
      ? sourceText("error.provider.claudeSafetyBlockedDroppedAdvice", { provider })
      : sourceText("error.provider.claudeSafetyBlockedKeptAdvice", { provider });
  }
  const shortReason = shortSafetyReason(reason);
  if (block.stopsConversation) return sourceText(STOPPED_CONVERSATION_TEXT[place], { provider, reason: shortReason });
  return dropped
    ? sourceText("error.provider.codexSafetyBlocked", { provider, reason: shortReason })
    : sourceText("error.provider.codexSafetyBlockedKept", { provider, reason: shortReason });
}

function isRefusedGeminiToken(provider: string | undefined, message: string): boolean {
  return provider === "antigravity" && GEMINI_INVALID_CREDENTIALS.test(message);
}

const CONTINUE_CAUSES: ReadonlySet<CauseCode> = new Set([
  "authentication",
  "billing",
  "provider_unavailable",
  "rate_limit",
  "network",
  "timeout",
]);
const SENT_MESSAGE_NOTE_LIMIT = 10;
const SENT_MESSAGE_TEXT_LIMIT = 500;
const POOL_PASS_OVER_CAUSES: ReadonlySet<CauseCode> = new Set([
  "usage_limit",
  "billing",
  "provider_unavailable",
  "authentication",
  // Fork (docs/fork/FEATURES.md #196): a past-due or refused-billing account is passed over like a refused sign-in.
  "billing",
  "model_not_found",
]);

const COMPACTION_RETRY_CAUSES: ReadonlySet<CauseCode> = new Set(["network", "timeout"]);
/** Fork (docs/fork/FEATURES.md, "Agents ride out a network drop"): the turn failures that wait for the network. */
const NETWORK_DROP_CAUSES: ReadonlySet<CauseCode> = new Set(["network", "timeout"]);

/** Fork: the provider error of a failed turn when a network drop ended it, else null. */
export function forkNetworkDrop(
  outcome: string,
  reportedError: string | undefined,
  failoverMessage: string | undefined,
): string | null {
  if (outcome !== "failed") return null;
  const error = reportedError ?? failoverMessage;
  return error !== undefined && NETWORK_DROP_CAUSES.has(classifyFailure(error)) ? error : null;
}

const TEMPORARY_REQUEST_CAUSES: ReadonlySet<CauseCode> = new Set([
  "stalled",
  "timeout",
  "network",
  "provider_unavailable",
  "rate_limit",
  "empty_answer",
]);

interface HeldProviderError {
  message: string;
  shownMessage?: string;
  context: FailureContext & { causeCode: CauseCode };
  quiet?: boolean;
  link?: string;
  movesToBackup?: true;
  continuesAfterWork?: true;
  retryAfterMs?: number;
}

interface ImageLimitChat {
  key: string;
  model: string | null;
}

function shownFailoverMessage(failover: HeldProviderError): string {
  return (
    failover.shownMessage ??
    (failover.context.provider === "codex" ? codexWorkspaceCreditsText(failover.message) : null) ??
    failover.message
  );
}

function accountLink(params: unknown): string | undefined {
  const link = getString(params, "link");
  if (!link || !URL.canParse(link)) return undefined;
  const url = new URL(link);
  return url.protocol === "https:" && url.hostname === "accounts.google.com" ? link : undefined;
}

export interface AgentBrowserHost extends AttentionBrowserHost, BrowserUploadTarget {
  onChanged(listener: (tabs: BrowserTab[], activeTabId: string | null) => void): () => void;
  onControlChanged(listener: (state: BrowserControlState) => void): () => void;
  onDocumentChanged(listener: (tabId: string, documentIds: ReadonlySet<string>) => void): () => void;
  clearControls(): void;
  endControl(threadId: string, turnId: string): void;
  close(tabId: string): Effect.Effect<void, BrowserOperationError>;
  clearAgentSession(agentId: string): Effect.Effect<void, BrowserOperationError>;
  handleDynamicTool(
    params: DynamicToolCallParams,
    hooks?: BrowserDynamicToolHooks,
  ): Effect.Effect<DynamicToolResult, BrowserOperationError>;
  userControlTabFor(params: DynamicToolCallParams): string | null;
  awaitUserControlRelease(tabId: string): Effect.Effect<void>;
  shareTab(tabId: string, target: { agentId: string; threadId: string }): void;
  unshareThread(threadId: string): void;
  agentTab(tabId: string, agentId: string): { title: string; url: string } | null;
  releaseIdleTabs?(runningThreadIds: ReadonlySet<string>): Effect.Effect<void>;
  contextCompacted?(threadId: string): void;
}

export interface TurnHooks {
  emitFailure?(failure: FailureSignal): void;
  emit(event: AgentEvent): void;
  emitError(code: string, error: unknown, agentId?: string, context?: FailureContext, link?: string): void;
  emitRuntimeSnapshot(): void;
  scheduleDrain(agentId: string): void;
  releaseTaskQueue(agentId: string, taskId: string, turnDeliveryIds: readonly string[]): void;
  steerAgentMessage(recipientAgentId: string, deliveryId: string): Effect.Effect<void>;
  dropRefusedSession(
    agentId: string,
    externalThreadId: string,
    failedTurnImages?: readonly string[],
    refusedFiles?: readonly string[],
  ): Effect.Effect<void, TurnOperationFailed>;
  forgetRefusedFiles(agentId: string, externalThreadId: string): void;
  listAgents(): AgentSummary[];
  redactMcp(text: string): string;
  redactMcpKeepingUnscanned(text: string): string;
  modelTextMask(): ModelTextMask;
  finishGame(agent: AgentSummary, messageId: string | undefined): Effect.Effect<void>;
  checkFinish?(agentId: string, input: FinishCheckInput): Effect.Effect<FinishCheckResult | null>;
  checkRoutineReport?(
    agentId: string,
    input: RoutineReportCheckInput,
  ): Effect.Effect<RoutineReportCheckResult | null, unknown>;
  skipsFinishCheck?(agentId: string): boolean;
  requestTimezone?(deliveryId: string): { timezone: string; userTimezone: boolean };
  awaitsChannelResult(agentId: string, taskId: string | null, turnIds: ReadonlySet<string> | null): boolean;
  briefedTaskWorks(agentId: string, taskId: string | null, turnIds: ReadonlySet<string> | null): boolean;
  workflowRunWorks(agentId: string, taskId: string | null, turnIds: ReadonlySet<string> | null): boolean;
  waitOpenInChat(agentId: string, taskId: string | null): boolean;
  waitServesRequests(agentId: string, deliveryIds: readonly string[]): boolean;
  routineRunEndedQuiet?(agentId: string, turnId: string, nothingNew: boolean): void;
  routineRunFailed?(turnId: string): void;
  startedRoutineRun(deliveryId: string): boolean;
  emitToolUsage(usage: ToolUsageSignal): void;
  turnModel(agentId: string, turnId: string): string | null;
  followProviderModel(agentId: string, from: string, to: string): void;
  turnAccount(agentId: string, turnId: string): RunAccount | undefined;
  mayFailOver(agentId: string, turnId: string | null): boolean;
  threadAgent(agent: AgentSummary, threadId: string): AgentSummary;
  runsOnBackup(agentId: string, model: string | null): boolean;
  automaticBackupReady(agentId: string): boolean;
  backupReadyAt(agentId: string): number | null;
  blockedBackups(agentId: string): BlockedBackups | null;
  poolHasOtherAccount(agentId: string): boolean;
  poolMovesOffAccount(agentId: string): boolean;
  mayContinueOnBackup(agentId: string, turnId: string): boolean;
  channelResultPosted(deliveryId: string): boolean;
  channelAnswerMissing(deliveryId: string): boolean;
  channelDeliveredOrWaits(deliveryId: string): boolean;
  requeueChannelDelivery(deliveryId: string, continueWork?: boolean, backupWait?: boolean): Effect.Effect<boolean>;
  keepChannelDelivery(
    deliveryId: string,
    costUsd: number | null,
  ): Effect.Effect<"requeue" | "scheduled" | "stop" | false>;
  quietRoutineDelivery(deliveryId: string): boolean;
  noUpdateCallTextEndsRun(deliveryId: string): boolean;
  routineRunCancelled(deliveryId: string): boolean;
  taskForThread(threadId: string): string | null;
  inMessagingLane(agentId: string, threadId: string): boolean;
  promptSuggestions?(): boolean;
  isRoutineThread(threadId: string): boolean;
  startedThread(agentId: string, taskId: string): boolean;
  taskOpen(taskId: string): boolean;
  dropClosedTeammateQuestion(deliveryId: string): boolean;
  taskBackgroundLost(taskId: string): void;
  taskReportsLostWork(taskId: string): boolean;
  taskReporting(taskId: string): boolean;
  reportBriefs(agentId: string): ReportBriefs;
  keepTurnsRead(agentId: string, turnIds: readonly string[], waitingSince: string | null): void;
  keepThreadTurnsRead(agentId: string, threadId: string, turnIds: readonly string[], waitingSince: string | null): void;
  taskFailed(taskId: string, message: string): void;
  followUpMessages(agentId: string, messages: readonly ConversationMessage[]): void;
  followUpResults(agentId: string, messages: readonly ConversationMessage[]): void;
  reminderFailed(ref: ReminderReference): void;
  conversationTurnEnded(
    agentId: string,
    sideThreadId: string | null,
    counts: boolean,
    memoryCommitted: boolean,
  ): Effect.Effect<void>;
  turnStopped(agentId: string, taskId: string | null, turnId: string): boolean;
  userStoppedTask(taskId: string, turnId: string): boolean;
  newChatRequested(agentId: string): boolean;
  hasOpenWait(agentId: string, deliveryIds: readonly string[]): boolean;
  nextTurnWaits(client: AgentClient, externalThreadId: string, turnId: string): boolean;
  continuesClosedWait(deliveryId: string): boolean;
  closeRoutineSession(externalThreadId: string, archive?: boolean): Effect.Effect<void>;
  forgetRoutineSource(sessionId: string): void;
  routineReportDue(report: RoutineReport): void;
  answerStays(turnId: string): void;
  routineAnswered(
    agentId: string,
    deliveryId: string,
    answer: ConversationMessage,
    worker: ConversationSnapshot,
  ): Effect.Effect<string | null>;
  attachAnswerFiles(
    agentId: string,
    snapshot: ConversationSnapshot,
    answer: ConversationSnapshot["messages"][number],
    paths: string[],
  ): Effect.Effect<void>;
}

export interface DeliveryStart {
  pickedAt: number;
  providerStartMs: number | null;
  session: SessionStart | null;
}

export interface TurnTiming {
  queueWaitMs: number | null;
  startMs: number | null;
  providerStartMs: number | null;
  session: SessionStart | null;
  firstOutputMs: number | null;
  contextTokens: number | null;
  contextWindowTokens: number | null;
  compacted: boolean;
}

const TURN_TIMING_LIMIT = 64;

const MODEL_ANSWERED_METHODS: ReadonlySet<string> = new Set([
  "item/commandExecution/terminalInteraction",
  "thread/tokenUsage/updated",
]);

const STREAMING_DELTA_METHODS: ReadonlySet<string> = new Set([
  "item/reasoning/summaryTextDelta",
  "item/reasoning/textDelta",
  "item/reasoning/summaryPartAdded",
  "item/agentMessage/delta",
]);

export function isStreamingDelta(method: string): boolean {
  return STREAMING_DELTA_METHODS.has(method);
}

function keepBounded<V>(map: Map<string, V>, key: string, value: V): void {
  map.delete(key);
  map.set(key, value);
  for (const oldest of map.keys()) {
    if (map.size <= TURN_TIMING_LIMIT) break;
    map.delete(oldest);
  }
}

type FinishCheckOutcome = { kind: "gap"; gap: string } | { kind: "ends" | "noVerdict" | "waitsForUser" };

const CHECK_ENDS: FinishCheckOutcome = { kind: "ends" };

const NO_VERDICT: FinishCheckOutcome = { kind: "noVerdict" };

const WAITS_FOR_USER: FinishCheckOutcome = { kind: "waitsForUser" };

interface HeldNoAnswerNotice {
  provider: AgentProviderId;
  model: string | null;
  afterTeammateReply: boolean;
  unfinished?: { reply: string; notice: string };
}

export interface TurnLifecycleOptions {
  store: AgentStore;
  mailbox: MailboxStore;
  mailboxSync: MailboxSync;
  conversation: ConversationRuntime;
  providers: ProviderRuntime;
  memories: AgentMemories;
  instructions: InstructionsChanges;
  attention: AttentionRegistry;
  browser: AgentBrowserHost;
  compaction: ContextCompaction;
  images: ImageGenRuntime;
  deltas: DeltaBuffer;
  usageLimits: UsageLimitGate;
  planContinuation: PlanContinuation;
  hooks: TurnHooks;
}

interface HeldQuietAnswer {
  agentId: string;
  snapshotThreadId: string;
  message: ConversationMessage;
}

export interface McpToolTurn {
  provider: AgentProvider;
  threadId: string;
  turnId: string;
}

interface CodexChildOwner {
  agentId: string;
  threadId: string;
  client: AgentClient;
  sawTurn: boolean;
  resumed: boolean;
  parentTurnId: string | null;
  rowTurnId: string;
  endsWithoutReport: number;
}

interface RunningTurn {
  client: AgentClient;
  agentId: string;
  threadId: string;
  startedAt: number;
  sentAt: number | null;
  start: DeliveryStart | null;
  firstOutputAt: number | null;
  produced: boolean;
  wroteOutput: boolean;
  acted: boolean;
  ranStep?: boolean;
  promptBlock?: string;
  carriedHistory: boolean;
  workedBesidesReaction: boolean;
  workedBesidesStepList: boolean;
  compacted: boolean;
  handoffCompactions: number;
  toolsSinceCompaction: Set<string>;
  startedBackgroundWork: boolean;
  narration: string | null;
  lastNote: string | null;
  workedAfterNote: boolean;
  narrationStepKnown: boolean;
  narrationOpenTools: ReadonlySet<string>;
  narrationLaterTools: Set<string>;
  openTools: OpenTools;
  openMcpTools: Map<string, string>;
  failureReports: Set<string>;
  readFiles: readonly string[];
  lastEventAt: number;
  ownFailureAt: number | null;
  credentialReplaced?: true;
  unprompted: boolean;
  openRetry?: { startedAt: number; detail: string; wait: TurnRetryWait | null };
  reports: Map<string, string>;
  continues: readonly string[];
  taskIds: readonly string[];
  taskReports: Map<string, string[]>;
  toolNotes: Set<"form" | "view">;
}

interface SelfStartedOrigins {
  origins: readonly string[];
  startedAt: string;
  state: "open" | "completed" | "stopped";
}

export class TurnLifecycle {
  readonly #store: AgentStore;
  readonly #mailbox: MailboxStore;
  readonly #mailboxSync: MailboxSync;
  readonly #conversation: ConversationRuntime;
  readonly #providers: ProviderRuntime;
  readonly #memories: AgentMemories;
  readonly #instructions: InstructionsChanges;
  readonly #attention: AttentionRegistry;
  readonly #browser: AgentBrowserHost;
  readonly #compaction: ContextCompaction;
  readonly #images: ImageGenRuntime;
  readonly #deltas: DeltaBuffer;
  readonly #usageLimits: UsageLimitGate;
  readonly #planContinuation: PlanContinuation;
  readonly #hooks: TurnHooks;
  readonly fileHistory = new ThreadFileHistory(() => this.#store.database);
  readonly #failedTurns = new Map<string, string>();
  readonly #observedCompactions = new Map<string, string>();
  readonly #itemTurns = new Map<string, string>();
  /** Fork (vanish-2 V1): per running turn, the earlier run's note ids and this run's new ids for them. */
  readonly #rerunItems = new TurnRerunItems((agentId, turnId) =>
    this.#store.database.readTurnAssistantMessages(agentId, turnId),
  );
  readonly #traces = new TurnTraces();
  readonly #replyMask = new ReplyMask(() => this.#hooks.modelTextMask());
  readonly #promptSuggestions = new PromptSuggestions({
    enabled: () => this.#hooks.promptSuggestions?.() ?? false,
    emit: (event) => this.#hooks.emit(event),
    mask: (text) => this.#hooks.modelTextMask().mask(text),
  });
  #scope = Scope.makeUnsafe();
  readonly #turnAssociations = new Map<string, Deferred.Deferred<void, TurnOperationFailed>>();
  readonly #turnErrors = new Map<string, string>();
  readonly #shownTurnErrors = new Map<string, { readonly message: string; readonly shown: string }>();
  readonly #turnCauses = new Map<string, CauseCode>();
  readonly #freshSessionTurns = new Set<string>();
  readonly #refusedRequestTurns = new Set<string>();
  readonly #contextFullTurns = new Set<string>();
  readonly #compactionRefusedTurns = new Set<string>();
  readonly #turnRetries = new Map<string, number>();
  readonly #retriedAnswers = new Map<string, Set<string>>();
  readonly #failedAttempts = new Map<string, string>();
  readonly #lastTurnItems = new Map<string, string>();
  readonly #capacityNotices = new Set<string>();
  readonly #retryNotices = new Set<string>();
  readonly #gaveUpRetries = new Map<string, number>();
  readonly #runningTurns = new Map<string, RunningTurn>();
  readonly #unreadReports = new Map<string, Map<string, string>>();
  readonly #selfStartedOrigins = new Map<string, SelfStartedOrigins>();
  readonly #lastResults = new Map<
    string,
    { turnIds: readonly string[]; requests: readonly DeliveryContext[]; interim?: true }
  >();
  readonly #deliveryStarts = new Map<string, DeliveryStart>();
  readonly #turnTimings = new Map<string, TurnTiming>();
  readonly #limitedTurns = new Map<string, number | null>();
  readonly #backupWaitTurns = new Set<string>();
  readonly #heldTurnTexts = new Map<string, string>();
  readonly #creditsRefusedTurns = new Set<string>();
  readonly #failoverTurns = new Map<string, HeldProviderError>();
  readonly #compactionFailures = new Map<string, HeldProviderError & { stalled?: true; loop?: true; exited?: true }>();
  readonly #compactionDeadlines = new Map<string, NodeJS.Timeout>();
  readonly #failoverRetries = new Map<string, Set<string>>();
  readonly #emptyAnswerRetries = new Set<string>();
  readonly #refusedRetries = new Map<string, "together" | "alone">();
  readonly #stoppedTaskDeliveries = new Map<string, { agentId: string; threadId: string }>();
  readonly #safetyBlockedTurns = new Map<string, SafetyBlock>();
  readonly #sessionFailures = new Map<string, number>();
  readonly #imageLimitedChats = new Map<string, string | null>();
  readonly #loopRestartChats = new Map<string, Map<string, number>>();
  readonly #loopRestartTurns = new Set<string>();
  readonly #noUpdateTurns = new Set<string>();
  readonly #turnOutcomes = new Map<string, RoutineRunOutcome>();
  readonly #reportChecks = new Map<string, { taskId: string | null; stopped: boolean }>();
  readonly #turnPlanMarks = new Map<string, TurnPlanMark>();
  readonly #heldQuietAnswers = new Map<string, Map<string, HeldQuietAnswer>>();
  readonly #taskStartTurns = new Set<string>();
  readonly #noUpdateSteps = new Map<string, Set<string>>();
  readonly #quietTurns = new Set<string>();
  readonly #followUpTurns = new Set<string>();
  /** Fork (docs/fork/FEATURES.md #197, repeat-wake-quiet-per-task): (thread, origin, taskId) keys already shown once. */
  readonly #reportedTasks = new Set<string>();
  readonly #quietChannelTurns = new Set<string>();
  readonly #quietEmptyAnswers = new Set<string>();
  /** Fork (docs/fork/FEATURES.md #131): turns whose hung provider OpenBot ended, from `turn/completed`. */
  readonly #forkRestarts = new Map<string, ForkProviderRestart>();
  /** Fork (docs/fork/FEATURES.md #131): per agent, the restart wake and the teammate requests it answers. */
  readonly #forkRestartPending = new Map<string, { waitId: string; deliveryIds: string[] }>();
  readonly #unansweredChannelTurns = new Set<string>();
  readonly #heldNoAnswerNotices = new Map<string, HeldNoAnswerNotice>();
  readonly #unshownTraces = new Map<string, ConversationTurnTrace>();
  readonly #searchTurns = new Map<string, true>();
  readonly #quietEndTimers = new Map<string, NodeJS.Timeout>();
  readonly #quietStops = new Set<string>();
  readonly #providerExitTurns = new Map<string, string | null>();
  readonly #skippedWelcomes = new Set<string>();
  readonly #openBotStops = new Map<string, OpenBotStop>();
  readonly #stopNotes = new Map<string, StopNote & { agentId: string }>();
  readonly #quietRepeats = new Set<string>();
  readonly #quietKeptForBackground = new Set<string>();
  readonly #reportedFailures = new Map<string, string>();
  readonly #questionedFailures = new Map<string, string>();
  readonly #endedTurns = new Set<string>();
  readonly #channelResultNotes = new Map<string, Set<string>>();
  readonly #completingTurns = new Set<string>();
  readonly #lastEventAt = new Map<string, number>();
  readonly #codexChildren = new Map<string, CodexSubagentParent>();
  readonly #codexSubagentModels = new Map<string, { model: string | null; effort: string | null }>();
  readonly #codexOwners = new Map<string, CodexChildOwner>();
  readonly #codexChildUsage = new Map<string, CodexSubagentParent & { model: string | null; spawned: boolean }>();
  readonly #unlinkedCodexChildUsage = new Map<string, { params: unknown; source: AgentClient }>();
  readonly #codexChildTurns = new Map<string, { turnId: string; client: AgentClient }>();
  readonly #subagentTurns = new Map<string, Set<string>>();
  readonly #subagentThreads = new Map<string, string>();
  readonly #waitingThreads = new Map<string, { agentId: string; client: AgentClient; since: number }>();
  readonly #archivableRoutineSessions = new Set<string>();

  constructor(options: TurnLifecycleOptions) {
    this.#store = options.store;
    this.#mailbox = options.mailbox;
    this.#mailboxSync = options.mailboxSync;
    this.#conversation = options.conversation;
    this.#conversation.onThreadReleased((threadId) => this.#forgetCodexSession(threadId));
    this.#providers = options.providers;
    this.#memories = options.memories;
    this.#instructions = options.instructions;
    this.#attention = options.attention;
    this.#browser = options.browser;
    this.#compaction = options.compaction;
    this.#images = options.images;
    this.#deltas = options.deltas;
    this.#usageLimits = options.usageLimits;
    this.#planContinuation = options.planContinuation;
    this.#hooks = options.hooks;
    this.#mailbox.useTaskRunsInProvider((agentId, taskId) => this.#taskRunsInProvider(agentId, taskId));
  }

  failedTurns(): ReadonlyMap<string, string> {
    return this.#failedTurns;
  }

  subagentTurns(agentIds: ReadonlySet<string>): Array<{ agentId: string; turnId: string }> {
    const turns: Array<{ agentId: string; turnId: string }> = [];
    for (const [agentId, turnIds] of this.#subagentTurns) {
      const turnId = [...turnIds].at(-1);
      if (turnId && agentIds.has(agentId)) turns.push({ agentId, turnId });
    }
    return turns;
  }

  subagentsRunning(agentId: string, turnId: string): boolean {
    return this.#subagentTurns.get(agentId)?.has(turnId) === true;
  }

  backgroundWork(agentIds: ReadonlySet<string>): Array<{ agentId: string; taskId: string | null; since: number }> {
    const work: Array<{ agentId: string; taskId: string | null; since: number }> = [];
    for (const [threadId, { agentId, since }] of this.#waitingThreads) {
      if (!agentIds.has(agentId)) continue;
      const taskId = this.#taskForThread(agentId, threadId);
      if (taskId !== null || this.#ownChatThread(agentId, threadId)) work.push({ agentId, taskId, since });
    }
    return work.slice(-INPUT_LIMITS.agents);
  }

  readonly stopBackgroundWork = Effect.fn("TurnLifecycle.stopBackgroundWork")(function* (
    this: TurnLifecycle,
    agentId: string,
  ) {
    const chatWork = [...this.#waitingThreads].filter(
      ([threadId, work]) =>
        work.agentId === agentId &&
        this.#taskForThread(agentId, threadId) === null &&
        this.#ownChatThread(agentId, threadId),
    );
    for (const [threadId, { client }] of chatWork)
      if (client.stopBackgroundWork) yield* client.stopBackgroundWork(threadId);
  });

  readonly stopThreadBackgroundWork = Effect.fn("TurnLifecycle.stopThreadBackgroundWork")(function* (
    this: TurnLifecycle,
    agentId: string,
    publicThreadId: string,
  ) {
    const threadWork = [...this.#waitingThreads].filter(
      ([threadId, work]) =>
        work.agentId === agentId && this.#conversation.publicThreadId(agentId, threadId) === publicThreadId,
    );
    for (const [threadId, { client }] of threadWork)
      if (client.stopBackgroundWork) yield* client.stopBackgroundWork(threadId);
  });

  #ownChatThread(agentId: string, threadId: string): boolean {
    return (
      !this.#conversation.isRoutineSession(threadId) &&
      this.#conversation.publicThreadId(agentId, threadId) === this.#store.get(agentId)?.threadId
    );
  }

  holdsRestartForBackgroundWork(now: number): boolean {
    return [...this.#waitingThreads.values()].some((work) => now - work.since < PROVIDER_BACKGROUND_WORK_WAIT_MS);
  }

  runsSubagents(agentId: string, turnId?: string): boolean {
    const turns = this.#subagentTurns.get(agentId);
    return turnId === undefined ? turns !== undefined : turns?.has(turnId) === true;
  }

  selfStartedTurn(turnId: string): boolean {
    const running = this.#runningTurns.get(turnId);
    return (
      running !== undefined && selfStartedTurn(running, this.#mailbox.findDeliveriesByTurn(running.agentId, turnId))
    );
  }

  hasThreadBackgroundWork(agentId: string, threadId: string): boolean {
    const matches = (id: string) => this.#conversation.publicThreadId(agentId, id) === threadId;
    for (const [id, work] of this.#waitingThreads) if (work.agentId === agentId && matches(id)) return true;
    for (const child of this.#codexChildren.values())
      if (child.agentId === agentId && matches(child.threadId)) return true;
    for (const turnId of this.#subagentTurns.get(agentId) ?? []) {
      const id = this.#subagentThreads.get(turnId);
      if (id && matches(id)) return true;
    }
    return false;
  }

  forgetAgent(agentId: string): void {
    this.fileHistory.forgetAgent(agentId);
    this.#failedTurns.delete(agentId);
    for (const turnId of this.#subagentTurns.get(agentId) ?? []) this.#subagentThreads.delete(turnId);
    this.#subagentTurns.delete(agentId);
    for (const [threadId, work] of this.#waitingThreads)
      if (work.agentId === agentId) this.#waitingThreads.delete(threadId);
    this.#lastEventAt.delete(agentId);
    for (const key of this.#lastResults.keys()) if (key.startsWith(`${agentId}\u0000`)) this.#lastResults.delete(key);
    for (const key of this.#imageLimitedChats.keys())
      if (key.startsWith(`${agentId}\u0000`)) this.#imageLimitedChats.delete(key);
    this.#loopRestartChats.delete(agentId);
    for (const [childId, parent] of this.#codexChildren)
      if (parent.agentId === agentId) this.#codexChildren.delete(childId);
    for (const [childId, owner] of this.#codexOwners) if (owner.agentId === agentId) this.#codexOwners.delete(childId);
    for (const [childId, parent] of this.#codexChildUsage)
      if (parent.agentId === agentId) this.#codexChildUsage.delete(childId);
    for (const [threadId, stop] of this.#stopNotes) if (stop.agentId === agentId) this.#stopNotes.delete(threadId);
    for (const [deliveryId, stop] of this.#stoppedTaskDeliveries)
      if (stop.agentId === agentId) this.#stoppedTaskDeliveries.delete(deliveryId);
  }

  takeStoppedTaskThreads(agentId: string, waits: (deliveryId: string) => boolean): string[] {
    const threads = new Set<string>();
    for (const [deliveryId, stop] of this.#stoppedTaskDeliveries) {
      if (stop.agentId !== agentId) continue;
      this.#stoppedTaskDeliveries.delete(deliveryId);
      if (waits(deliveryId)) threads.add(stop.threadId);
    }
    return [...threads];
  }

  markAgentStop(turnId: string): void {
    this.#openBotStops.set(turnId, "agent");
  }

  isStoppedByAgent(turnId: string): boolean {
    return this.#openBotStops.get(turnId) === "agent";
  }

  forgetOpenBotStop(turnId: string): void {
    this.#openBotStops.delete(turnId);
  }

  skipWelcomeReply(turnId: string): void {
    if (!this.#endedTurns.has(turnId) && !this.#completingTurns.has(turnId)) this.#skippedWelcomes.add(turnId);
  }

  keepWelcomeReply(turnId: string): void {
    this.#skippedWelcomes.delete(turnId);
  }

  #dropSkippedWelcomeReply(messages: ConversationMessage[], turnId: string): string[] {
    if (!this.#skippedWelcomes.has(turnId)) return [];
    const removed: string[] = [];
    for (let index = messages.length - 1; index >= 0; index--) {
      const message = messages[index];
      if (!message) continue;
      const ownNotice = message.author === "system" && message.id.startsWith(`${turnId}:`);
      const ownReply =
        message.author === "assistant" &&
        (message.turnId === turnId ||
          this.#itemTurns.get(message.id) === turnId ||
          message.id.startsWith(`${turnId}:`));
      if (!ownNotice && !ownReply) continue;
      messages.splice(index, 1);
      removed.push(message.id);
    }
    return removed;
  }

  gaveUpRetries(turnId: string): number | undefined {
    return this.#gaveUpRetries.get(turnId);
  }

  #noteGaveUpRetries(turnId: string, attempts: number): void {
    this.#gaveUpRetries.delete(turnId);
    this.#gaveUpRetries.set(turnId, attempts);
    for (const oldest of this.#gaveUpRetries.keys()) {
      if (this.#gaveUpRetries.size <= GAVE_UP_RETRY_LIMIT) break;
      this.#gaveUpRetries.delete(oldest);
    }
  }

  stopNote(threadId: string): StopNote | undefined {
    return this.#stopNotes.get(threadId);
  }

  runsAgainAfterEmptyAnswer(deliveryId: string): boolean {
    return this.#emptyAnswerRetries.has(deliveryId);
  }

  clearStopNote(threadId: string, sent: StopNote | undefined): void {
    if (sent !== undefined && this.#stopNotes.get(threadId) === sent) this.#stopNotes.delete(threadId);
  }

  #keepStopNote(agentId: string, threadId: string, turnId: string, status: string): void {
    const stop = this.#openBotStops.get(turnId);
    if (this.#hooks.turnStopped(agentId, this.#taskForThread(agentId, threadId), turnId)) {
      this.#stopNotes.delete(threadId);
      return;
    }
    if (
      stop !== undefined &&
      (status !== "completed" || stop === "quiet") &&
      !this.#conversation.isRoutineSession(threadId)
    )
      this.#stopNotes.set(threadId, { agentId, text: openBotStopNote(stop) });
  }

  deliveriesStarting(deliveryIds: readonly string[], start: DeliveryStart): void {
    for (const id of deliveryIds) {
      keepBounded(this.#deliveryStarts, id, start);
      this.#stoppedTaskDeliveries.delete(id);
    }
  }

  takeTurnTiming(turnId: string): TurnTiming | null {
    const timing = this.#turnTimings.get(turnId) ?? null;
    this.#turnTimings.delete(turnId);
    return timing;
  }

  #keepTurnTiming(
    turnId: string,
    running: Pick<RunningTurn, "threadId" | "startedAt" | "sentAt" | "start" | "firstOutputAt" | "compacted">,
  ): void {
    const { start } = running;
    const context = this.#compaction.contextUsage(running.threadId);
    keepBounded(this.#turnTimings, turnId, {
      contextTokens: context?.contextTokens ?? null,
      contextWindowTokens: context?.contextWindowTokens ?? null,
      compacted: running.compacted,
      queueWaitMs: start === null || running.sentAt === null ? null : Math.max(0, start.pickedAt - running.sentAt),
      startMs: start === null ? null : Math.max(0, running.startedAt - start.pickedAt),
      providerStartMs: start?.providerStartMs ?? null,
      session: start?.session ?? null,
      firstOutputMs: running.firstOutputAt === null ? null : running.firstOutputAt - running.startedAt,
    });
  }

  turnStartedAt(turnId: string): number | null {
    return this.#runningTurns.get(turnId)?.startedAt ?? null;
  }

  newestToolSteps(turnId: string, limit: number): readonly ConversationTraceStep[] {
    const redact = (text: string) => redactText(this.#hooks.redactMcp(text));
    return this.#traces.newestToolSteps(turnId, limit).map((step) => ({
      ...step,
      ...(step.text === undefined ? {} : { text: redact(step.text) }),
      ...(step.command === undefined ? {} : { command: redact(step.command) }),
    }));
  }

  turnSession(turnId: string): string | undefined {
    return this.#runningTurns.get(turnId)?.threadId;
  }

  turnClient(turnId: string): AgentClient | undefined {
    return this.#runningTurns.get(turnId)?.client;
  }

  turnForMcpTool(agentId: string, tool: string, origin: McpCallOrigin): McpToolTurn | null {
    const turns = [...this.#runningTurns].filter(([, running]) => running.agentId === agentId);
    const exact = turns.filter(
      ([, running]) =>
        running.threadId === origin.threadId ||
        (origin.itemId !== null && running.openMcpTools.has(shortMessageId(origin.itemId))),
    );
    const calling = turns.filter(([, running]) => [...running.openMcpTools.values()].includes(tool));
    const candidates = [exact, calling, turns].find((group) => group.length > 0) ?? [];
    const [match] = candidates;
    if (!match || candidates.length > 1) return null;
    const [turnId, running] = match;
    return { provider: running.client.provider, threadId: running.threadId, turnId };
  }

  mcpToolCallLimitMs(agentId: string): number | null {
    const limits = [...this.#runningTurns.values()].flatMap(({ agentId: owner, client, threadId }) => {
      const limit = owner === agentId ? client.mcpToolCallLimitMs?.(threadId) : undefined;
      return limit === undefined ? [] : [limit];
    });
    return limits.length === 0 ? null : Math.min(...limits);
  }

  startedTask(turnId: string): void {
    if (this.#runningTurns.has(turnId)) this.#taskStartTurns.add(turnId);
  }

  earliestRunningTurnStartedAt(): number | null {
    let earliest: number | null = null;
    for (const turn of this.#runningTurns.values()) earliest = Math.min(earliest ?? turn.startedAt, turn.startedAt);
    return earliest;
  }

  lastEventAt(agentId: string): number | null {
    return this.#lastEventAt.get(agentId) ?? null;
  }

  trackItem(itemId: string, turnId: string): void {
    if (this.#endedTurns.has(turnId) && !this.#completingTurns.has(turnId)) return;
    this.#itemTurns.set(itemId, turnId);
  }

  continuesAfterProviderExit(agentId: string, turnId: string, deliveryIds: readonly string[]): boolean {
    const contexts = deliveryIds.flatMap((id) => this.#mailbox.getDelivery(id) ?? []);
    return (
      contexts.length === deliveryIds.length &&
      this.#planContinues(agentId, null, turnId, contexts, undefined) === "allowed"
    );
  }

  markFailedTurn(agentId: string, turnId: string): void {
    this.#failedTurns.set(agentId, turnId);
    this.#hooks.emitRuntimeSnapshot();
  }

  acknowledgeFailedTurn(agentId: string, turnId: string): void {
    if (this.#failedTurns.get(agentId) !== turnId) return;
    this.#failedTurns.delete(agentId);
    this.#hooks.emitRuntimeSnapshot();
  }

  readonly requeueFailedTurn = Effect.fn("TurnLifecycle.requeueFailedTurn")(function* (
    this: TurnLifecycle,
    agentId: string,
    threadId: string | null,
    turnId: string,
  ) {
    const deliveries = this.#mailbox.failedDeliveriesOfTurn(agentId, turnId);
    if (deliveries.length === 0) return false;
    for (const { delivery } of deliveries) yield* this.#mailbox.requeueFailed(delivery.id).pipe(toTurnOperationFailed);
    this.#gaveUpRetries.delete(turnId);
    this.acknowledgeFailedTurn(agentId, turnId);
    const snapshot = this.#conversation.ensureSnapshot(agentId, threadId);
    for (const { delivery } of deliveries) this.#mailboxSync.syncDeliveryMessage(snapshot, delivery.id);
    this.#conversation.emitConversation(snapshot);
    this.#mailboxSync.emitQueue(agentId);
    this.#hooks.scheduleDrain(agentId);
    return true;
  });

  readonly dispose = Effect.fn("TurnLifecycle.dispose")(function* (this: TurnLifecycle) {
    yield* Scope.close(this.#scope, Exit.void);
    this.#scope = Scope.makeUnsafe();
    this.fileHistory.clear();
    this.#failedTurns.clear();
    this.#turnAssociations.clear();
    this.#turnErrors.clear();
    this.#shownTurnErrors.clear();
    this.#turnCauses.clear();
    this.#freshSessionTurns.clear();
    this.#refusedRequestTurns.clear();
    this.#contextFullTurns.clear();
    this.#compactionRefusedTurns.clear();
    this.#turnRetries.clear();
    this.#retriedAnswers.clear();
    this.#failedAttempts.clear();
    this.#lastTurnItems.clear();
    this.#capacityNotices.clear();
    this.#retryNotices.clear();
    this.#limitedTurns.clear();
    this.#backupWaitTurns.clear();
    this.#heldTurnTexts.clear();
    this.#creditsRefusedTurns.clear();
    this.#unreadReports.clear();
    this.#selfStartedOrigins.clear();
    this.#lastResults.clear();
    this.#quietTurns.clear();
    this.#followUpTurns.clear();
    this.#reportedTasks.clear();
    this.#failoverTurns.clear();
    this.#failoverRetries.clear();
    this.#emptyAnswerRetries.clear();
    this.#runningTurns.clear();
    this.#noUpdateTurns.clear();
    this.#turnOutcomes.clear();
    this.#reportChecks.clear();
    this.#turnPlanMarks.clear();
    this.#heldQuietAnswers.clear();
    this.#taskStartTurns.clear();
    this.#quietChannelTurns.clear();
    this.#quietEmptyAnswers.clear();
    this.#unansweredChannelTurns.clear();
    this.#heldNoAnswerNotices.clear();
    this.#unshownTraces.clear();
    this.#searchTurns.clear();
    for (const timer of this.#quietEndTimers.values()) clearTimeout(timer);
    this.#quietEndTimers.clear();
    this.#quietStops.clear();
    this.#providerExitTurns.clear();
    this.#skippedWelcomes.clear();
    this.#openBotStops.clear();
    this.#stopNotes.clear();
    this.#quietRepeats.clear();
    this.#quietKeptForBackground.clear();
    this.#reportedFailures.clear();
    this.#questionedFailures.clear();
    this.#endedTurns.clear();
    this.#channelResultNotes.clear();
    this.#refusedRetries.clear();
    this.#safetyBlockedTurns.clear();
    this.#sessionFailures.clear();
    this.#imageLimitedChats.clear();
    this.#loopRestartChats.clear();
    this.#loopRestartTurns.clear();
    this.#lastEventAt.clear();
    this.#codexChildren.clear();
    this.#codexOwners.clear();
    this.#codexChildUsage.clear();
    this.#unlinkedCodexChildUsage.clear();
    this.#codexChildTurns.clear();
    this.#waitingThreads.clear();
    this.#itemTurns.clear();
    this.#rerunItems.clear();
    this.#traces.clear();
    this.#replyMask.clear();
    this.#noUpdateSteps.clear();
    this.#observedCompactions.clear();
    this.#compactionFailures.clear();
    for (const timer of this.#compactionDeadlines.values()) clearTimeout(timer);
    this.#compactionDeadlines.clear();
  }).bind(this);

  readonly interruptTurnsOf = Effect.fn("TurnLifecycle.interruptTurnsOf")(function* (
    this: TurnLifecycle,
    client: AgentClient,
    options: { keepRecoverable?: boolean; lowMemoryStop?: string | null } = {},
  ) {
    const endedChildren: string[] = [];
    for (const [childId, owner] of this.#codexOwners) if (owner.client === client) this.#codexOwners.delete(childId);
    for (const [threadId, live] of this.#codexChildTurns)
      if (live.client === client) {
        this.#codexChildTurns.delete(threadId);
        endedChildren.push(threadId);
      }
    const lostThreads = [...this.#waitingThreads].filter(([, work]) => work.client === client);
    for (const [threadId, work] of lostThreads) this.#loseBackgroundWork(threadId, work.agentId, client);
    if (lostThreads.length > 0) this.#hooks.emitRuntimeSnapshot();
    for (const [turnId, turn] of this.#runningTurns) {
      if (turn.client !== client) continue;
      this.#runningTurns.delete(turnId);
      this.#turnRetries.delete(turnId);
      this.#forgetRetries(turnId);
      this.#lastTurnItems.delete(turnId);
      this.#capacityNotices.delete(turnId);
      this.#retryNotices.delete(turnId);
      const compactionFailure = this.#compactionFailures.get(turnId);
      this.#compactionFailures.delete(turnId);
      const quietStop = this.#quietStops.has(turnId) && !this.#turnErrors.has(turnId);
      this.#clearQuietEnd(turnId);
      if (
        options.keepRecoverable &&
        !this.#conversation.isRoutineSession(turn.threadId) &&
        this.#mailbox
          .findDeliveriesByTurn(turn.agentId, turnId)
          .some(({ delivery }) => delivery.status === "starting" || delivery.status === "running")
      ) {
        this.#traces.drop(turnId);
        this.#showFinishedReplies(this.#replyMask.finishTurn(turnId));
        this.#noUpdateSteps.delete(turnId);
        this.#heldQuietAnswers.delete(turnId);
        this.#instructions.dropTurn(turn.agentId, turnId);
        this.#browser.endControl(this.#conversation.publicThreadId(turn.agentId, turn.threadId), turnId);
        const failover = this.#failoverTurns.get(turnId);
        this.#failoverTurns.delete(turnId);
        if (failover) this.#showFailoverError(turn.agentId, turn.threadId, failover);
        else if (compactionFailure) this.#showFailoverError(turn.agentId, turn.threadId, compactionFailure);
        this.#showKeptSafetyBlock(turn.agentId, turn.threadId, turnId);
        continue;
      }
      this.#attention.clearForTurn(turn.threadId, turnId, false);
      if (this.#observedCompactions.get(turn.threadId) === turnId) {
        this.#observedCompactions.delete(turn.threadId);
        this.#clearCompactionDeadline(turn.threadId);
      }
      this.#compaction.abandonCompaction(turn.threadId);
      this.#keepTurnTiming(turnId, turn);
      if (options.keepRecoverable && !quietStop) this.#providerExitTurns.set(turnId, options.lowMemoryStop ?? null);
      yield* this.#completeTurn(
        turn.agentId,
        turn.threadId,
        turnId,
        quietStop ? "completed" : "interrupted",
        turn,
      ).pipe(
        Effect.catchCause((cause) =>
          reportOriginalFailure(cause, (failure) =>
            this.#hooks.emitError("turn_completion_failed", failure, turn.agentId),
          ),
        ),
      );
    }
    for (const threadId of endedChildren) this.#endCodexChild(threadId, "interrupted");
  }).bind(this);

  hasEnded(turnId: string): boolean {
    return this.#endedTurns.has(turnId);
  }

  forgetEnded(turnId: string): void {
    this.#endedTurns.delete(turnId);
  }

  isCompleting(turnId: string): boolean {
    return this.#completingTurns.has(turnId);
  }

  #routineRunStopped(deliveries: readonly DeliveryContext[]): boolean {
    return deliveries.some(({ delivery }) => delivery.sender.kind === "routine" && !this.#openRoutineRun(delivery.id));
  }

  #openRoutineRun(deliveryId: string): boolean {
    return this.#hooks.startedRoutineRun(deliveryId) && !this.#hooks.routineRunCancelled(deliveryId);
  }

  #closeRoutineSession(externalThreadId: string, archive: boolean): Effect.Effect<void> {
    const routine = this.#conversation.isRoutineSession(externalThreadId);
    return this.#hooks.closeRoutineSession(externalThreadId, archive).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (routine) this.forgetBackgroundWork(externalThreadId);
        }),
      ),
    );
  }

  forgetBackgroundWork(externalThreadId: string): void {
    if (this.#waitingThreads.delete(externalThreadId)) this.#hooks.emitRuntimeSnapshot();
  }

  forgetDeletedThreadWork(externalThreadId: string): void {
    let untracked = false;
    for (const [turnId, threadId] of this.#subagentThreads) {
      if (threadId !== externalThreadId) continue;
      for (const [agentId, turns] of this.#subagentTurns)
        if (turns.has(turnId)) untracked = this.#trackSubagents(agentId, turnId, undefined) || untracked;
    }
    if (untracked) this.#hooks.emitRuntimeSnapshot();
    this.forgetBackgroundWork(externalThreadId);
  }

  endThreadWork(externalThreadId: string): void {
    const agentId = this.#conversation.agentForThread(externalThreadId);
    if (agentId) this.#stopThreadSubagents(agentId, externalThreadId);
    this.forgetBackgroundWork(externalThreadId);
  }

  #stopThreadSubagents(agentId: string, externalThreadId: string): void {
    const now = new Date().toISOString();
    for (const turnId of [...(this.#subagentTurns.get(agentId) ?? [])]) {
      if (this.#subagentThreads.get(turnId) !== externalThreadId) continue;
      const id = `${turnId}:subagents`;
      const snapshot = this.#conversation.ensureSnapshot(agentId, externalThreadId);
      const message =
        snapshot.messages.find((candidate) => candidate.id === id) ??
        this.#store.database.readConversationMessages(agentId, snapshot.threadId, [id])[0];
      const subagents = structuredClone(message?.subagents);
      if (subagents && stopRunningSubagents(subagents, now, { background: true }))
        this.#applySubagents(agentId, externalThreadId, turnId, subagents);
      else if (this.#trackSubagents(agentId, turnId, subagents)) this.#hooks.emitRuntimeSnapshot();
    }
  }

  #briefedThread(agentId: string, taskId: string | null, deliveries: readonly DeliveryContext[]): boolean {
    return (
      taskId !== null &&
      deliveries.length > 0 &&
      deliveries.every(({ delivery }) => delivery.sender.kind === "agent" && delivery.sender.agentId === agentId) &&
      this.#hooks.startedThread(agentId, taskId)
    );
  }

  #servesTeammateThread(agentId: string, taskId: string | null): boolean {
    return taskId !== null && this.#mailbox.teammateStarter(agentId, taskId) !== null;
  }

  #taskForThread(agentId: string, externalThreadId: string): string | null {
    const threadId = this.#conversation.publicThreadId(agentId, externalThreadId);
    return this.#conversation.isTaskThread(threadId) ? this.#hooks.taskForThread(threadId) : null;
  }

  #teammateWorksInBackground(agentId: string, taskId: string | null): boolean {
    return [...this.#waitingThreads].some(([threadId, work]) => {
      const last = this.#lastResults.get(
        `${work.agentId}\u0000${this.#conversation.publicThreadId(work.agentId, threadId)}`,
      );
      return (
        last?.interim === true &&
        last.requests.some(
          ({ delivery, senderTaskId }) =>
            delivery.sender.kind === "agent" &&
            delivery.sender.agentId === agentId &&
            (senderTaskId ?? null) === taskId,
        )
      );
    });
  }

  #loseBackgroundWork(threadId: string, agentId: string, client: AgentClient, waker: AgentClient | null = null): void {
    this.#waitingThreads.delete(threadId);
    const taskId = this.#taskForThread(agentId, threadId);
    if (taskId !== null || !waker?.wakeAfterLostWork) client.skipLostWorkWake?.(threadId);
    if (taskId !== null && this.#hooks.taskOpen(taskId)) {
      if (this.#hooks.taskReportsLostWork(taskId)) client.forgetBackgroundStop?.(threadId);
      this.#hooks.taskBackgroundLost(taskId);
    } else if (taskId === null && waker?.wakeAfterLostWork)
      Effect.runFork(
        waker.wakeAfterLostWork(threadId).pipe(
          Effect.catchCause((cause) =>
            Effect.sync(() =>
              logger.warn("The agent got no turn after its provider process stopped its background work.", {
                provider: waker.provider,
                error: Cause.squash(cause),
              }),
            ),
          ),
          Effect.forkIn(this.#scope, { startImmediately: true }),
        ),
      );
  }

  #taskRunsInProvider(agentId: string, taskId: string): boolean {
    if (!this.#hooks.taskOpen(taskId)) return false;
    if (this.#hooks.taskReporting(taskId)) return true;
    const threadIds = [
      ...[...this.#waitingThreads].flatMap(([threadId, work]) => (work.agentId === agentId ? [threadId] : [])),
      ...[...this.#runningTurns.values()].flatMap((turn) => (turn.agentId === agentId ? [turn.threadId] : [])),
    ];
    return threadIds.some((threadId) => this.#taskForThread(agentId, threadId) === taskId);
  }

  #laneForThread(agentId: string, externalThreadId: string): string | null {
    const taskId = this.#taskForThread(agentId, externalThreadId);
    if (taskId !== null) return taskId;
    const threadId = this.#conversation.publicThreadId(agentId, externalThreadId);
    const channelId = this.#conversation.channelForThread(threadId);
    if (channelId !== null) return channelLane(channelId);
    return this.#hooks.inMessagingLane(agentId, threadId) ? MESSAGING_LANE : null;
  }

  #planContinues(
    agentId: string,
    taskId: string | null,
    turnId: string,
    deliveries: readonly DeliveryContext[],
    answer: string | undefined,
  ): FinishCheckMode {
    if (deliveries.length === 0 || this.#planContinuation.limit <= 0) return "no";
    if (deliveries.every(({ delivery }) => this.#mailbox.isReminderDelivery(delivery.id))) return "no";
    if (deliveries.every(({ workflowRunReport }) => workflowRunReport !== undefined)) return "no";
    if (
      !deliveries.every(
        ({ delivery, channelId }) =>
          channelId === undefined &&
          (delivery.sender.kind === "user" ||
            (delivery.sender.kind === "agent" &&
              (delivery.sender.agentId === agentId || this.#mailbox.answersRequestOf(agentId, delivery.messageId)))),
      )
    )
      return "no";
    if (!this.#mayContinue(agentId, taskId, turnId, deliveries)) return "no";
    if (this.#subagentTurns.has(agentId)) return "no";
    // Fork: a teammate still works on this lane's request; its reply wakes the agent (empty-plan-nudges, 7 Dec 2026).
    if (this.#mailbox.awaitsTeammate(agentId, taskId, null)) return "no";
    return waitsForUser(answer) ? "only" : "allowed";
  }

  #onlyWelcomed(
    snapshot: ConversationSnapshot,
    turnId: string,
    deliveries: readonly DeliveryContext[],
    trace: ConversationTurnTrace | null,
  ): boolean {
    return (
      deliveries.length > 0 &&
      deliveries.every(({ delivery }) => this.#mailbox.isWelcomeDelivery(delivery.id)) &&
      !trace?.steps.some((step) => step.kind === "tool") &&
      !snapshot.messages.some((message) => message.turnId === turnId && isWelcomeAnswer(message))
    );
  }

  #userRequestOfReplies(
    agentId: string,
    deliveries: readonly DeliveryContext[],
    briefs?: ReportBriefs,
  ): DeliveryContext | null {
    const origins = deliveries.map(({ delivery, senderTaskId }) => {
      if (delivery.sender.kind !== "agent") return null;
      const own = delivery.sender.agentId === agentId;
      const request = own ? null : this.#mailbox.userRequestOfReply(agentId, delivery.messageId);
      if (request || !briefs || (own && senderTaskId === undefined)) return request;
      return this.#mailbox.userRequestThroughReport(agentId, delivery.messageId, briefs);
    });
    const first = origins[0] ?? null;
    return first !== null && origins.every((origin) => origin?.delivery.id === first.delivery.id) ? first : null;
  }

  #keepTeammateWorkRead(
    agentId: string,
    turnId: string,
    resultTurnIds: readonly string[],
    thread: { taskId: string; threadId: string } | null,
  ): void {
    const requestTurnId = resultTurnIds[0] ?? turnId;
    try {
      const worksForTeammate = this.#mailbox.turnWorksForTeammate(
        agentId,
        requestTurnId,
        turnId,
        this.#hooks.reportBriefs(agentId),
        (id) => this.#store.has(id),
      );
      if (!worksForTeammate) return;
      const turnIds = [...this.#mailbox.attemptTurnIds(agentId, requestTurnId), ...resultTurnIds, turnId];
      const waitingSince = this.#mailbox.oldestWaitingMessageAt(agentId, turnIds, thread?.taskId);
      if (thread) this.#hooks.keepThreadTurnsRead(agentId, thread.threadId, turnIds, waitingSince);
      else this.#hooks.keepTurnsRead(agentId, turnIds, waitingSince);
    } catch (error) {
      logger.warn("The read mark of a teammate's turn did not move.", { agentId, turnId, error });
    }
  }

  #answersUser(agentId: string, outcome: string, deliveries: readonly DeliveryContext[]): boolean {
    return (
      outcome === "completed" &&
      deliveries[0]?.delivery.sender.kind === "agent" &&
      !this.#mailbox.awaitsTeammate(agentId, null, null) &&
      this.#userRequestOfReplies(agentId, deliveries) !== null
    );
  }

  #mayContinue(
    agentId: string,
    taskId: string | null,
    turnId: string,
    deliveries: readonly DeliveryContext[],
  ): boolean {
    return (
      this.#mayContinueNow(agentId, taskId, turnId, deliveries) &&
      this.#mailbox.laneQueuedIds(agentId, taskId).length === 0
    );
  }

  #mayContinueRoutineRun(
    agentId: string,
    taskId: string | null,
    turnId: string,
    deliveries: readonly DeliveryContext[],
  ): boolean {
    return (
      this.#hooks.checkFinish !== undefined &&
      this.#hooks.skipsFinishCheck?.(agentId) !== true &&
      routineRunTurn(deliveries) &&
      deliveries.every(({ delivery }) => this.#openRoutineRun(delivery.id)) &&
      !this.#otherRequestWorkOpen(agentId, taskId) &&
      this.#mayContinue(agentId, taskId, turnId, deliveries)
    );
  }

  #mayContinueNow(
    agentId: string,
    taskId: string | null,
    turnId: string,
    deliveries: readonly DeliveryContext[],
  ): boolean {
    return (
      !this.#hooks.turnStopped(agentId, taskId, turnId) &&
      !this.#routineRunStopped(deliveries) &&
      !this.#hooks.hasOpenWait(
        agentId,
        deliveries.map(({ delivery }) => delivery.id),
      ) &&
      !this.#attention.hasAttentionFor(agentId)
    );
  }

  #acknowledgedRequest(
    agentId: string,
    turnId: string,
    snapshot: ConversationSnapshot,
    deliveries: readonly DeliveryContext[],
    toolSteps: readonly ConversationTraceStep[],
    answer: ConversationMessage | undefined,
  ): (AcknowledgedRequest & { deliveryId: string }) | null {
    const [context] = deliveries;
    if (!context || deliveries.length !== 1 || context.channelId !== undefined || context.planContinuation) return null;
    const { sender, id: deliveryId, messageId } = context.delivery;
    if (sender.kind !== "agent" || !teammateRequest(context.delivery, this.#followsUpOwnAnswer)) return null;
    if (asksOnlyForAnswer(context.delivery.text)) return null;
    const requesterId = sender.agentId;
    const requester = this.#store.get(requesterId);
    const onlyToRequester = (recipientIds: readonly string[] | undefined) =>
      recipientIds?.every((id) => id === requesterId) === true;
    const sent = this.#mailbox.sentFromTurn(agentId, turnId);
    if (
      !requester ||
      !this.#mailbox.expectsReply(messageId) ||
      this.#mailbox.heldByTask(agentId, messageId) ||
      this.#mailbox.isTeammateQuestion(deliveryId) ||
      this.#mailbox.steeredIntoOtherWork(deliveryId) ||
      this.#conversation.isExecutionThread(snapshot.threadId) ||
      (snapshot.threadId !== null && this.#hooks.inMessagingLane(agentId, snapshot.threadId)) ||
      !toolSteps.every((step) => onlyToRequester(step.recipientAgentIds)) ||
      !sent.every(
        ({ recipientAgentIds, text }) => onlyToRequester(recipientAgentIds) && onlyAcknowledgesRequest(text),
      ) ||
      (sent.length > 0 ? waitsForUser(answer?.text) : !answer || !acknowledgesOnly(answer)) ||
      !this.#mailbox.onlyAcknowledged(agentId, messageId)
    )
      return null;
    return { deliveryId, messageId, requesterId, requesterName: requester.name };
  }

  readonly relayUncontinuedAcknowledgement = Effect.fn("TurnLifecycle.relayUncontinuedAcknowledgement")(function* (
    this: TurnLifecycle,
    agentId: string,
    deliveryId: string,
  ) {
    const context = this.#mailbox.getDelivery(deliveryId);
    const turnId = context?.planContinuation?.turnIds.at(-1);
    if (!context || turnId === undefined || context.delivery.sender.kind !== "agent") return;
    const { messages } = this.#conversation.ensureSnapshot(agentId, null);
    const answer = latestTurnAnswer(messages, turnId);
    const acknowledged = this.#mailbox.hasReplyFrom(agentId, context.delivery.messageId);
    if (!acknowledged && !(answer && acknowledgesOnly(answer))) return;
    const note = noResultNote(
      messages,
      turnId,
      null,
      undefined,
      (text) => redactText(this.#hooks.redactMcp(text)),
      null,
    );
    yield* this.#relayAgentResult(agentId, turnId, context, [context], acknowledged ? undefined : answer?.text, note);
  });

  #onlyRepliesToWaitedRequest(agentId: string, deliveries: readonly DeliveryContext[]): boolean {
    return (
      deliveries.length > 0 &&
      deliveries.every(({ delivery }) => {
        if (delivery.sender.kind !== "agent" || delivery.sender.agentId === agentId) return false;
        const requests = this.#mailbox.userRequestsOfReply(agentId, delivery.messageId);
        return this.#hooks.waitServesRequests(
          agentId,
          requests.map((request) => request.delivery.id),
        );
      })
    );
  }

  readonly #showDoneBeforeFinishCheck = Effect.fn("TurnLifecycle.showDoneBeforeFinishCheck")(function* (
    this: TurnLifecycle,
    agentId: string,
    snapshot: ConversationSnapshot,
    deliveries: readonly DeliveryContext[],
  ) {
    for (const { delivery } of deliveries) {
      yield* this.#mailbox.markTerminal(delivery.id, "completed").pipe(toTurnOperationFailed);
      this.#mailboxSync.syncDeliveryMessage(snapshot, delivery.id);
    }
    this.#conversation.emitConversation(snapshot);
    this.#emitQueueOrRetry(agentId);
    this.#hooks.emitRuntimeSnapshot();
  }).bind(this);

  #emitQueueOrRetry(agentId: string): void {
    try {
      this.#mailboxSync.emitQueue(agentId);
    } catch (error) {
      this.#hooks.emitError("delivery_reconciliation_pending", error, agentId);
      this.#mailboxSync.retryDeliveryReconciliation(agentId);
    }
  }

  #workspaceRoots(agentId: string): Effect.Effect<readonly string[]> {
    const path = this.#store.get(agentId)?.workspacePath;
    if (path === undefined) return Effect.succeed([]);
    return realRoots([path]).pipe(Effect.map((roots) => [path, ...roots]));
  }

  #checkFinish(
    agentId: string,
    taskId: string | null,
    turnId: string,
    snapshot: ConversationSnapshot,
    deliveries: readonly DeliveryContext[],
    steps: readonly ConversationTraceStep[],
    outcomes: ReadonlyMap<string, ToolOutcome>,
    workspaceRoots: readonly string[],
    plan: ConversationPlan | null,
    answer: string,
    pending: FinishCheckPending,
    awaitsTeammate: boolean,
    origin: DeliveryContext | null,
    onlyStopsPlan: boolean,
    nextTurnWaits: () => boolean,
  ): Effect.Effect<FinishCheckOutcome> {
    const { continuations, earlierGaps, openStep } = pending;
    const check = this.#hooks.checkFinish;
    if (!check) return Effect.succeed(NO_VERDICT);
    const redact = (text: string) => redactText(this.#hooks.redactMcp(text));
    const redactAnswer = (text: string) => this.#hooks.redactMcpKeepingUnscanned(text);
    const texts = (contexts: readonly DeliveryContext[]) =>
      contexts.map(({ delivery }) => redact(delivery.text)).filter((text) => text.trim().length > 0);
    const originRequest = origin ? texts([origin]) : [];
    const linked = originRequest.length > 0;
    const request = linked ? originRequest : texts(deliveries);
    if (request.length === 0) return Effect.succeed(NO_VERDICT);
    const requestDeliveries = linked && origin ? [origin] : deliveries;
    const requestFromUser = requestDeliveries.every(({ delivery }) => delivery.sender.kind === "user");
    const requestAttachments = requestDeliveries.flatMap(({ delivery, managedAttachments }) =>
      delivery.sender.kind === "user"
        ? managedAttachments
            .filter((attachment) => !isPastedTextFile(attachment))
            .map((attachment) => redact(requestAttachmentLine(attachment)))
        : [],
    );
    const firstRequest = requestDeliveries[0]?.delivery;
    const zone = firstRequest && this.#hooks.requestTimezone?.(firstRequest.id);
    const userTurn =
      requestFromUser && deliveries.length > 0 && deliveries.every(({ delivery }) => delivery.sender.kind === "user");
    const lineAuthor = (message: ConversationMessage): FinishCheckChatLine["author"] =>
      message.delivery && this.#mailbox.getDelivery(message.delivery.id)?.delivery.sender.kind === "routine"
        ? ROUTINE_RUN_AUTHOR
        : message.author;
    const isOwnReport = ({ delivery }: DeliveryContext) =>
      delivery.sender.kind === "agent" && delivery.sender.agentId === agentId;
    const replies = linked ? texts(deliveries.filter((context) => !isOwnReport(context))) : [];
    const reports = linked ? texts(deliveries.filter(isOwnReport)) : [];
    const indexOf = (contexts: readonly DeliveryContext[]) => {
      const ids = new Set(contexts.map(({ delivery }) => delivery.id));
      return snapshot.messages.findIndex((message) => message.delivery !== undefined && ids.has(message.delivery.id));
    };
    const chatLines = (messages: readonly ConversationMessage[]) =>
      messages
        .filter(
          (message) =>
            message.text.trim().length > 0 &&
            (message.author === "user" || (message.author === "assistant" && message.itemType !== "commentary")),
        )
        .slice(-FINISH_CHECK_CONTEXT_MESSAGES)
        .map((message): FinishCheckChatLine => {
          const author = lineAuthor(message);
          return {
            author,
            text: redact(message.text),
            ...(author === "user" && message.senderAgentId === undefined ? { fromPerson: true } : {}),
          };
        });
    const replyIndex = indexOf(deliveries);
    const requestIndex = linked && origin ? indexOf([origin]) : replyIndex;
    const context = chatLines(requestIndex < 0 ? [] : snapshot.messages.slice(0, requestIndex));
    const later = linked
      ? chatLines(snapshot.messages.slice(requestIndex + 1, replyIndex < 0 ? undefined : replyIndex))
      : [];
    const earlierTurnIds = new Set(
      deliveries.flatMap(({ planContinuation }) => planContinuation?.turnIds ?? []).filter((id) => id !== turnId),
    );
    const provider = this.#store.get(agentId)?.provider;
    const earlierAnswers = [...earlierTurnIds]
      .flatMap((id) => {
        const message = turnAnswerOrAnnouncement(snapshot.messages, id, provider);
        return message && message.text.trim().length > 0 ? [message] : [];
      })
      .sort((first, second) => snapshot.messages.indexOf(first) - snapshot.messages.indexOf(second))
      .map((message) => redactAnswer(message.text));
    const redactStep = (step: ConversationTraceStep) => ({
      ...step,
      ...(step.text === undefined ? {} : { text: redact(step.text) }),
      ...(step.toolName === undefined ? {} : { toolName: redact(step.toolName) }),
      ...(step.command === undefined ? {} : { command: redact(step.command) }),
      ...(step.error === undefined ? {} : { error: redact(step.error) }),
    });
    const earlierSteps = [...earlierTurnIds]
      .flatMap((id) => traceMessage(snapshot.messages, id)?.trace ?? this.#unshownTraces.get(id) ?? [])
      .sort((first, second) => Date.parse(first.startedAt) - Date.parse(second.startedAt))
      .flatMap((earlier) => earlier.steps.filter((step) => step.kind === "tool"))
      .map(redactStep);
    const requestTurnIds = new Set([...earlierTurnIds, turnId]);
    const completedForms: string[] = [];
    const skippedForms: string[] = [];
    for (const message of snapshot.messages) {
      if (message.turnId === undefined || !requestTurnIds.has(message.turnId)) continue;
      const completed = completedFormLine(message);
      if (completed !== null) completedForms.push(redact(completed));
      const skipped = skippedFormLine(message);
      if (skipped !== null) skippedForms.push(redact(skipped));
    }
    const shownFiles = snapshot.messages.flatMap((message) =>
      message.turnId !== undefined && requestTurnIds.has(message.turnId) ? shownFileNames(message).map(redact) : [],
    );
    const input: FinishCheckInput = {
      request,
      ...(requestAttachments.length > 0 ? { requestAttachments } : {}),
      ...(requestFromUser ? { requestFromUser } : {}),
      ...(replies.length > 0 ? { replies } : {}),
      ...(reports.length > 0 ? { reports } : {}),
      ...(later.length > 0 ? { later } : {}),
      context,
      steps: steps.map((step) => {
        const outcome = outcomes.get(step.id);
        const folder = outcome?.folder ? stepFolder(outcome.folder, workspaceRoots) : null;
        return {
          ...redactStep(step),
          ...(outcome?.tool ? { tool: outcome.tool } : {}),
          ...(outcome?.input ? { input: redact(outcome.input) } : {}),
          ...(outcome?.result ? { result: redact(outcome.result) } : {}),
          ...(folder ? { folder: redact(folder) } : {}),
        };
      }),
      plan: plan && { ...plan, steps: plan.steps.map((step) => ({ ...step, text: redact(step.text) })) },
      answer: redactAnswer(answer),
      ...(earlierAnswers.length > 0 ? { earlierAnswers } : {}),
      ...(earlierSteps.length > 0 ? { earlierSteps } : {}),
      ...(earlierGaps.length > 0 ? { earlierGaps } : {}),
      ...(completedForms.length > 0 ? { completedForms } : {}),
      ...(skippedForms.length > 0 ? { skippedForms } : {}),
      ...(shownFiles.length > 0 ? { shownFiles } : {}),
      continuations,
      ...([...requestTurnIds].some((id) => this.#searchTurns.has(id)) ? { searched: true } : {}),
      ...(awaitsTeammate ? { awaitsTeammate } : {}),
      ...(this.#hooks.waitOpenInChat(agentId, taskId) ? { awaitsEvent: true } : {}),
      ...(this.#briefedThread(agentId, taskId, deliveries) ? { briefedThread: true } : {}),
      ...(onlyStopsPlan ? { decidesOpenPlan: true } : {}),
      ...(onlyStopsPlan && openStep !== undefined ? { openStep: redact(openStep) } : {}),
      ...(firstRequest && zone
        ? { clock: { now: new Date().toISOString(), requestedAt: firstRequest.createdAt, ...zone } }
        : {}),
    };
    const mayContinue = () =>
      !nextTurnWaits() &&
      this.#planContinuation.waitsForCheck(agentId, taskId) &&
      this.#mayContinue(agentId, taskId, turnId, deliveries);
    const aborted = Effect.sync(() => !mayContinue()).pipe(
      Effect.repeat({ until: (stop) => stop, schedule: Schedule.spaced(FINISH_CHECK_ABORT_POLL) }),
      Effect.as(null),
    );
    return Effect.raceFirst(
      Effect.suspend(() => check(agentId, input)).pipe(
        Effect.timeoutOption(FINISH_CHECK_DEADLINE_MS),
        Effect.map((result) => (result._tag === "None" ? null : result.value)),
      ),
      aborted,
    ).pipe(
      Effect.map((result): FinishCheckOutcome => {
        if (!mayContinue()) return CHECK_ENDS;
        if (result === null) return NO_VERDICT;
        if (onlyStopsPlan) {
          if (finishCheckNeedsUser(result)) {
            logger.info("The agent needs the user, so its open plan waits.", {
              agentId,
              turnId,
              verdict: result.verdict,
            });
            return WAITS_FOR_USER;
          }
          if (finishCheckAwaitsWork(result, input)) {
            logger.info("The agent needs work that still runs, so its open plan waits for the result.", {
              agentId,
              turnId,
            });
            return CHECK_ENDS;
          }
          if (pending.elseStops || !awaitsTeammate || result.verdict !== "continue" || !stepMustWait(result))
            return NO_VERDICT;
        }
        if (result.verdict === "continue" && result.otherSubject === true) {
          logger.info("A finish check asked for work on an earlier topic of the chat, so the request ends.", {
            agentId,
            turnId,
          });
          return CHECK_ENDS;
        }
        if (result.verdict === "continue" && result.onlyMoreSources === true) {
          logger.info("A finish check asked only for more sources after a wide search, so the request ends.", {
            agentId,
            turnId,
          });
          return CHECK_ENDS;
        }
        if (result.verdict === "continue" && describesSharedFile(result)) {
          logger.info("A finish check asked for work on a file that the user only shared, so the request ends.", {
            agentId,
            turnId,
          });
          return CHECK_ENDS;
        }
        if (result.verdict === "continue" && waitsForApproval(result)) {
          logger.info("The agent asked the user to approve its plan, so the request waits for the user.", {
            agentId,
            turnId,
          });
          return CHECK_ENDS;
        }
        const gap = finishCheckGap(result);
        if (gap === null) return CHECK_ENDS;
        if (!userTurn || !namesRoutineOnlyTool(gap)) return { kind: "gap", gap };
        logger.info("A finish check asked for a routine-only tool in a user's request, so the request ends.", {
          agentId,
          turnId,
        });
        return CHECK_ENDS;
      }),
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          logger.warn("The finish check of a turn failed.", { error: Cause.squash(cause) });
          return mayContinue() ? NO_VERDICT : CHECK_ENDS;
        }),
      ),
    );
  }

  readonly #addHiddenRoutineReport = Effect.fn("TurnLifecycle.addHiddenRoutineReport")(function* (
    this: TurnLifecycle,
    agentId: string,
    taskId: string | null,
    turnId: string,
    snapshot: ConversationSnapshot,
    deliveries: readonly DeliveryContext[],
    provider: AgentProviderId,
  ) {
    const check = this.#hooks.checkRoutineReport;
    const answer = latestTurnAnswer(snapshot.messages, turnId);
    if (!check || !answer || isNoUpdateAnswer(answer.text)) return;
    const notes = notesLongerThanAnswer(snapshot.messages, answer, provider);
    if (notes.length === 0) return;
    const redact = (text: string) => redactText(this.#hooks.redactMcp(text));
    const input: RoutineReportCheckInput = {
      task: deliveries.map(({ delivery }) => redact(delivery.text)).join("\n\n"),
      answer: this.#hooks.redactMcpKeepingUnscanned(answer.text),
      notes: notes.map((note) => this.#hooks.redactMcpKeepingUnscanned(note.text)),
    };
    const stopped = () =>
      this.#reportChecks.get(turnId)?.stopped !== false ||
      this.#hooks.turnStopped(agentId, taskId, turnId) ||
      deliveries.some(({ delivery }) => {
        const status = this.#mailbox.getDelivery(delivery.id)?.delivery.status;
        return (status !== "starting" && status !== "running") || this.#hooks.routineRunCancelled(delivery.id);
      });
    this.#reportChecks.set(turnId, { taskId, stopped: false });
    const result = yield* Effect.raceFirst(
      Effect.suspend(() => check(agentId, input)).pipe(
        Effect.timeoutOption(ROUTINE_REPORT_CHECK_DEADLINE_MS),
        Effect.map(Option.getOrNull),
      ),
      Effect.sync(stopped).pipe(
        Effect.repeat({ until: (stop) => stop, schedule: Schedule.spaced(FINISH_CHECK_ABORT_POLL) }),
        Effect.as(null),
      ),
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          logger.warn("The report check of a routine run failed.", { error: Cause.squash(cause) });
          return null;
        }),
      ),
    );
    const ended = stopped();
    this.#reportChecks.delete(turnId);
    this.#takeMessagesOfReplacedSnapshot(agentId, turnId, snapshot);
    if (result === null || ended) return;
    const chosen = chosenReportNotes(result, notes.length).flatMap((index) => notes[index]?.id ?? []);
    if (!addReportToAnswer(snapshot.messages, answer.id, new Set(chosen))) return;
    this.#conversation.emitConversation(snapshot, "routine.report-added", { turnId });
    logger.info("A routine run's hidden report became part of its answer.", { agentId, turnId, provider });
  }).bind(this);

  checksReport(taskId: string): boolean {
    return [...this.#reportChecks.values()].some((check) => check.taskId === taskId);
  }

  endReportChecks(taskId: string): void {
    for (const check of this.#reportChecks.values()) if (check.taskId === taskId) check.stopped = true;
  }

  #takeMessagesOfReplacedSnapshot(agentId: string, turnId: string, snapshot: ConversationSnapshot): void {
    const live = this.#conversation.ensureSnapshot(agentId, snapshot.threadId);
    if (live === snapshot || live.threadId !== snapshot.threadId) return;
    snapshot.messages = [
      ...live.messages.filter((message) => message.turnId !== turnId),
      ...snapshot.messages.filter((message) => message.turnId === turnId),
    ];
    sortConversationMessages(snapshot.messages);
    snapshot.activeTurnId = live.activeTurnId === turnId ? null : live.activeTurnId;
    this.#conversation.emitConversation(snapshot);
  }

  #rememberPlanWait(agentId: string, deliveries: readonly DeliveryContext[]): Effect.Effect<void> {
    return this.#mailbox
      .savePlanWait(deliveries.map(({ delivery }) => delivery.id))
      .pipe(
        Effect.catch((failure) =>
          Effect.sync(() =>
            logger.warn("OpenBot could not save that a plan waits for the user.", { agentId, error: failure.cause }),
          ),
        ),
      );
  }

  #continuationAfterCheck(agentId: string, taskId: string | null, checked: FinishCheckOutcome) {
    if (checked.kind === "gap") return this.#planContinuation.afterFinishCheck(agentId, taskId, checked.gap);
    return checked.kind === "noVerdict" ? this.#planContinuation.continueReplacedStep(agentId, taskId) : null;
  }

  #armCompactionDeadline(agentId: string, threadId: string, turnId: string, client: AgentClient): void {
    this.#clearCompactionDeadline(threadId);
    const runMs = this.#compaction.runTimeoutMs;
    const timer = setTimeout(() => {
      this.#compactionDeadlines.delete(threadId);
      if (this.#observedCompactions.get(threadId) !== turnId || !this.#runningTurns.has(turnId)) return;
      logger.warn("A provider compaction did not end; OpenBot stops its turn.", { provider: client.provider, runMs });
      this.#holdCompactionFailure(
        turnId,
        {
          causeCode: "timeout",
          provider: client.provider,
          model: this.#hooks.turnModel(agentId, turnId),
          turnId,
          severity: "error",
        },
        true,
        client,
      );
      this.#interruptForOpenBot(client, threadId, turnId, "compaction");
    }, runMs);
    timer.unref?.();
    this.#compactionDeadlines.set(threadId, timer);
  }

  #countHandoffCompaction(agentId: string, threadId: string, client: AgentClient): void {
    for (const [turnId, running] of this.#runningTurns) {
      if (running.threadId !== threadId || running.client !== client) continue;
      if (this.#compaction.isCompactionTurn(threadId, turnId)) continue;
      const progressed = running.toolsSinceCompaction.size >= HANDOFF_PROGRESS_TOOL_CALLS;
      running.handoffCompactions = progressed ? 1 : running.handoffCompactions + 1;
      running.toolsSinceCompaction = new Set();
      if (running.handoffCompactions < HANDOFF_COMPACTION_LIMIT) continue;
      this.#stopCompactionLoop(
        agentId,
        threadId,
        turnId,
        client,
        sourceText("error.agent.compactionRepeatStopped", { provider: agentProviderName(client.provider) }),
      );
    }
  }

  #loopStopMessage(agentId: string, threadId: string, turnId: string, client: AgentClient): string {
    const provider = agentProviderName(client.provider);
    const restartedAt = this.#loopRestartChats.get(agentId)?.get(this.#conversation.publicThreadId(agentId, threadId));
    if (
      client.provider !== "codex" ||
      this.#hooks.listAgents().find((agent) => agent.id === agentId)?.provider !== "codex" ||
      this.#conversation.isRoutineSession(threadId) ||
      (restartedAt !== undefined && Date.now() - restartedAt < LOOP_RESTART_WINDOW_MS) ||
      this.#compactionFailures.get(turnId)?.loop
    )
      return sourceText("error.agent.compactionLoopStopped", { provider });
    this.#loopRestartTurns.add(turnId);
    if (this.#loopRestartTurns.size > ENDED_TURN_LIMIT) {
      const [oldest] = this.#loopRestartTurns;
      if (oldest !== undefined) this.#loopRestartTurns.delete(oldest);
    }
    return sourceText("error.agent.compactionLoopFreshSession", { provider });
  }

  #markLoopRestart(agentId: string, publicThreadId: string): void {
    const chats = this.#loopRestartChats.get(agentId) ?? new Map<string, number>();
    chats.delete(publicThreadId);
    chats.set(publicThreadId, Date.now());
    if (chats.size > ENDED_TURN_LIMIT) {
      const [oldest] = chats.keys();
      if (oldest !== undefined) chats.delete(oldest);
    }
    this.#loopRestartChats.set(agentId, chats);
  }

  #stopCompactionLoop(agentId: string, threadId: string, turnId: string, client: AgentClient, message: string): void {
    this.#clearCompactionDeadline(threadId);
    if (this.#compactionFailures.get(turnId)?.loop) return;
    logger.warn("A provider compacted again and again; OpenBot stops its turn.", { provider: client.provider });
    this.#holdCompactionFailure(
      turnId,
      {
        causeCode: "context_too_long",
        provider: client.provider,
        model: this.#hooks.turnModel(agentId, turnId),
        turnId,
        severity: "error",
      },
      false,
      client,
      message,
    );
    this.#interruptForOpenBot(client, threadId, turnId, "compaction");
  }

  #noteToolView(client: AgentClient, threadId: string, turnId: string, item: unknown): void {
    const running = this.#runningTurns.get(turnId);
    const kind = codexToolFormShown(item) ? "form" : codexToolViewShown(item) ? "view" : null;
    if (!running || !kind || running.toolNotes.has(kind)) return;
    running.toolNotes.add(kind);
    const note = kind === "form" ? toolFormNote : toolViewNote;
    const steer = {
      threadId,
      expectedTurnId: turnId,
      clientUserMessageId: `${TOOL_VIEW_NOTE_ID_PREFIX}${randomUUID()}`,
      hostNote: true,
      input: [{ type: "text", text: note(getString(item, "server"), getString(item, "tool")) }],
    };
    Effect.runFork(
      client.request("turn/steer", steer, decodeRecordResponse).pipe(
        Effect.tapError(() => Effect.sync(() => running.toolNotes.delete(kind))),
        Effect.ignore,
      ),
    );
  }

  #interruptForOpenBot(client: AgentClient, threadId: string, turnId: string, stop: OpenBotStop): void {
    this.#openBotStops.set(turnId, stop);
    Effect.runFork(
      // Fork (docs/fork/FEATURES.md #83): a quiet end is OpenBot's stop, not the user's.
      client
        .request(
          "turn/interrupt",
          stop === "quiet" ? { threadId, turnId, forkAppStop: true } : { threadId, turnId },
          decodeRecordResponse,
        )
        .pipe(
          Effect.tapError(() => Effect.sync(() => this.forgetOpenBotStop(turnId))),
          Effect.ignore,
        ),
    );
  }

  #clearCompactionDeadline(threadId: string): void {
    const timer = this.#compactionDeadlines.get(threadId);
    if (timer) clearTimeout(timer);
    this.#compactionDeadlines.delete(threadId);
  }

  #holdCompactionFailure(
    turnId: string,
    context: FailureContext & { causeCode: CauseCode },
    stalled: boolean,
    client: AgentClient,
    loopMessage?: string,
  ): void {
    const held = this.#compactionFailures.get(turnId);
    if (held?.loop) return;
    const loop = loopMessage !== undefined;
    const variable = client.modelAddressVariable;
    const message =
      loopMessage ??
      (variable
        ? sourceText("error.agent.compactionConnectionLostAddress", {
            provider: agentProviderName(client.provider),
            variable,
          })
        : sourceText("error.agent.compactionConnectionLost"));
    const stopped = stalled || loop || held?.stalled === true;
    this.#compactionFailures.set(turnId, {
      message,
      context,
      ...(stopped ? { stalled: true as const } : {}),
      ...(loop ? { loop: true as const } : {}),
    });
    this.#turnErrors.set(turnId, message);
    this.#turnCauses.set(turnId, context.causeCode);
  }

  #showFailoverError(agentId: string, threadId: string, failover: HeldProviderError, showQuiet = false): void {
    const taskId = this.#taskForThread(agentId, threadId);
    const shown = shownFailoverMessage(failover);
    if (taskId === null && (!failover.quiet || showQuiet)) {
      this.#hooks.emitError("agent_error", shown, agentId, failover.context, failover.link);
      return;
    }
    this.#hooks.emitFailure?.({ code: "agent_error", agentId, ...failover.context });
    if (taskId !== null) this.#hooks.taskFailed(taskId, shown);
  }

  /**
   * Fork (docs/fork/FEATURES.md #110): Claude reports a compaction with `openbot/context-compaction`,
   * not with the `contextCompaction` item that marks a Codex turn `compacted`, so a `/compact` turn
   * (the cache-compact routine or a typed `/compact`) that compacted failed the no-answer check. A
   * compaction that ended in that turn marks it; a failed one unmarks it, so it still fails. Other
   * turns, also those with an automatic compaction, keep the no-answer check.
   */
  #forkCompactCommandEnded(agentId: string, threadId: string, source: AgentClient, compacted: boolean): void {
    for (const [turnId, running] of this.#runningTurns) {
      if (running.threadId !== threadId || running.agentId !== agentId || running.client !== source) continue;
      const deliveries = this.#mailbox.findDeliveriesByTurn(agentId, turnId);
      if (deliveries.length > 0 && deliveries.every(({ delivery }) => isCompactCommand(delivery.text)))
        running.compacted = compacted;
    }
  }

  #showsRefusedCredential(agentId: string, threadId: string, failover: HeldProviderError): boolean {
    return (
      failover.context.causeCode === "authentication" &&
      !failover.quiet &&
      this.#taskForThread(agentId, threadId) === null
    );
  }

  #channelPromptBlocked(agentId: string, threadId: string, turnId: string, source: AgentClient): boolean {
    const running = this.#runningTurns.get(turnId);
    if (
      !PROMPT_HOOK_PROVIDERS.has(source.provider) ||
      running?.client !== source ||
      running.threadId !== threadId ||
      running.ranStep ||
      running.startedBackgroundWork ||
      running.compacted ||
      this.#turnErrors.has(turnId) ||
      this.#failoverTurns.has(turnId) ||
      this.#limitedTurns.has(turnId)
    )
      return false;
    const publicId = this.#conversation.publicThreadId(agentId, threadId);
    if (this.#conversation.channelForThread(publicId) === null) return false;
    const snapshot = this.#conversation.ensureSnapshot(agentId, publicId);
    const output = snapshot.messages.filter((message) => message.turnId === turnId && message.author === "assistant");
    const [reply] = output;
    if (
      output.length > 1 ||
      reply?.attachments?.length ||
      (reply && (reply.status !== "completed" || !isAgentAnswer(reply)))
    )
      return false;
    if (reply && reply.text !== running.promptBlock && !PROMPT_BLOCK_TEXT.test(reply.text.trim())) return false;
    const reason = reply ? promptBlockReason(reply.text) : running.promptBlock;
    if (!reason) return false;
    const deliveries = this.#mailbox.findDeliveriesByTurn(agentId, turnId);
    if (deliveries.some(({ delivery }) => this.#hooks.channelResultPosted(delivery.id))) return false;
    if (reply) reply.status = "failed";
    running.promptBlock = this.#hooks.redactMcp(reason);
    this.#turnErrors.set(turnId, running.promptBlock);
    this.#turnCauses.set(turnId, "content_blocked");
    this.#hooks.emitFailure?.({
      code: "agent_error",
      agentId,
      turnId,
      provider: source.provider,
      model: this.#hooks.turnModel(agentId, turnId),
      causeCode: "content_blocked",
    });
    return true;
  }

  #holdNoAnswer(
    agentId: string,
    threadId: string,
    turnId: string,
    source: AgentClient,
    compactionFailure: string | null,
  ): boolean {
    const running = this.#runningTurns.get(turnId);
    if (
      running === undefined ||
      this.#heldNoAnswerNotices.get(turnId)?.unfinished !== undefined ||
      this.#turnErrors.has(turnId) ||
      this.#failoverTurns.has(turnId) ||
      this.#limitedTurns.has(turnId) ||
      this.#compaction.isCompactionTurn(threadId, turnId) ||
      this.#hooks.turnStopped(agentId, this.#taskForThread(agentId, threadId), turnId)
    )
      return false;
    if (source.provider === "antigravity") this.#settleTextBeforeWake(agentId, threadId, turnId, running.lastNote);
    if (running.startedBackgroundWork && this.#waitingThreads.has(threadId)) return false;
    const deliveries = this.#mailbox.findDeliveriesByTurn(agentId, turnId);
    if (deliveries.length === 0) {
      if (!running.compacted) this.#noteSelfStartedNoAnswer(agentId, threadId, turnId, source, running);
      return false;
    }
    const continuesPlan = deliveries.some(({ planContinuation }) => planContinuation !== undefined);
    const repliesBeforeStepList = source.provider === "antigravity";
    if (
      (running.compacted && deliveries.every(({ delivery }) => isCompactCommand(delivery.text))) ||
      (continuesPlan && !repliesBeforeStepList) ||
      deliveries.every(({ delivery }) => this.#quietTeammateTurnDelivery(delivery)) ||
      (this.#noUpdateTurns.has(turnId) && this.#quietRoutineTurn(agentId, threadId, deliveries, true))
    )
      return false;
    const snapshot = this.#conversation.ensureSnapshot(agentId, this.#conversation.publicThreadId(agentId, threadId));
    const { messages } = snapshot;
    if (messages.some((message) => message.turnId === turnId && isAgentAnswer(message))) return false;
    if (this.#failChannelTurnAfterSteps(agentId, turnId, source, deliveries, messages, running)) return true;
    const mayEndEmpty =
      continuesPlan || (!routineRunTurn(deliveries) && messages.some((message) => message.id === `${turnId}:plan`));
    if (mayEndEmpty && !repliesBeforeStepList) return false;
    const note = running.narration ?? noteBeforeLastSteps(source.provider, deliveries, running);
    const earlierTurnIds = deliveries.flatMap(({ planContinuation }) => planContinuation?.turnIds ?? []);
    if (closesStepsAfterAnswer(messages, note, earlierTurnIds, source.provider, !running.workedBesidesStepList))
      return false;
    if (
      this.#conversation.channelForThread(snapshot.threadId) === null &&
      deliveries.every(({ channelId }) => channelId === undefined) &&
      this.#answerWithNarration(messages, turnId, note)
    ) {
      logger.info("A turn's last narration became its answer.", { agentId, turnId, provider: source.provider });
      return false;
    }
    if (mayEndEmpty) return false;
    if (this.#noUpdateTurns.has(turnId) && this.#quietResultTurn(snapshot, turnId, deliveries)) {
      logger.info("A turn for a result ended quietly after the agent asked for no update.", {
        agentId,
        turnId,
        provider: source.provider,
      });
      return false;
    }
    if (
      this.#hooks.hasOpenWait(
        agentId,
        deliveries.map(({ delivery }) => delivery.id),
      )
    ) {
      logger.info("A turn that keeps a wait open ended with no answer.", {
        agentId,
        turnId,
        provider: source.provider,
      });
      return false;
    }
    const teammateResults = deliveries.every(({ delivery }) => teammateReply(delivery));
    if (teammateResults && this.#awaitsTeammateInOwnLane(agentId, threadId, snapshot.threadId)) {
      logger.info("A turn for a teammate result ended with no answer while a teammate still works.", {
        agentId,
        turnId,
        provider: source.provider,
      });
      dropEmptyAttempts(messages, turnId);
      return false;
    }
    const notesSteps = NO_ANSWER_CHECKED_PROVIDERS.has(source.provider);
    if (!notesSteps && source.provider !== "cursor") return false;
    if (deliveries.every(({ delivery }) => this.#mailbox.answersHandledRequest(delivery.id))) {
      logger.info("A turn for another teammate result to a handled request ended quietly.", {
        agentId,
        turnId,
        provider: source.provider,
      });
      dropEmptyAttempts(messages, turnId);
      return false;
    }
    if (deliveries.every(replaysStartedResult)) {
      logger.info("A turn for a teammate result that a restart gave again ended quietly.", {
        agentId,
        turnId,
        provider: source.provider,
      });
      return false;
    }
    const fullSession = this.#runsAgainAfterFullSession(source, snapshot.threadId, deliveries, compactionFailure);
    if (running.acted) {
      if (fullSession) return this.#failOnFullSession(agentId, turnId, source, compactionFailure);
      if (notesSteps)
        this.#noteNoAnswerAfterSteps(
          agentId,
          threadId,
          turnId,
          source,
          deliveries,
          messages,
          running.workedBesidesReaction,
        );
      return false;
    }
    if (deliveries.every((delivery) => this.#endsWithoutReply(agentId, delivery))) {
      logger.info("A turn for a teammate's unasked message or its no-reply note ended with no reply.", {
        agentId,
        turnId,
        provider: source.provider,
      });
      dropEmptyAttempts(messages, turnId);
      return false;
    }
    if (deliveries.every(({ delivery }) => this.#mailbox.isAgentSetupDelivery(delivery.id))) return false;
    if (this.#continuesOnlyClosedWaits(deliveries)) {
      logger.info("A turn for a closed wait ended quietly.", { agentId, turnId, provider: source.provider });
      dropEmptyAttempts(messages, turnId);
      return false;
    }
    if (this.#ownTaskReports(deliveries)) {
      logger.info("A turn for a task report ended quietly.", { agentId, turnId, provider: source.provider });
      dropEmptyAttempts(messages, turnId);
      return false;
    }
    const channelTask = this.#channelTask(snapshot.threadId, deliveries);
    if (channelTask && this.#answerWithNarration(messages, turnId, running.narration)) {
      logger.info("A channel turn's last narration became its answer.", {
        agentId,
        turnId,
        provider: source.provider,
      });
      return false;
    }
    if (fullSession) return this.#failOnFullSession(agentId, turnId, source, compactionFailure);
    const message = sourceText(
      channelTask
        ? "error.provider.channelNoAnswer"
        : teammateResults
          ? "error.provider.teammateResultsNoAnswer"
          : "error.provider.acpNoAnswer",
      { provider: agentProviderDescriptor(source.provider).displayName },
    );
    const context = {
      causeCode: "empty_answer" as const,
      provider: source.provider,
      model: this.#hooks.turnModel(agentId, turnId),
      turnId,
      severity: "error" as const,
    };
    logger.info("A turn ended with no answer.", { agentId, turnId, provider: source.provider });
    this.#turnErrors.set(turnId, message);
    this.#turnCauses.set(turnId, context.causeCode);
    this.#failoverTurns.set(turnId, { message, context });
    return true;
  }

  #runsAgainAfterFullSession(
    source: AgentClient,
    publicThreadId: string | null,
    deliveries: readonly DeliveryContext[],
    compactionFailure: string | null,
  ): compactionFailure is string {
    return (
      compactionFailure !== null &&
      continuesInNewSession(source.provider, refusedSessionFailure(source.provider, compactionFailure)) &&
      (this.#conversation.isTaskThread(publicThreadId) || !this.#conversation.isExecutionThread(publicThreadId)) &&
      deliveries.every(({ channelId, delivery }) => channelId === undefined && !this.#refusedRetries.has(delivery.id))
    );
  }

  #failOnFullSession(agentId: string, turnId: string, source: AgentClient, compactionFailure: string): true {
    logger.info("A turn with no answer runs again in a new session, because its session is full.", {
      agentId,
      turnId,
      provider: source.provider,
    });
    this.#turnErrors.set(turnId, compactionFailure);
    this.#turnCauses.set(turnId, "context_too_long");
    return true;
  }

  #awaitsTeammateInOwnLane(agentId: string, threadId: string, publicThreadId: string | null): boolean {
    const taskId = this.#taskForThread(agentId, threadId);
    if (taskId === null && this.#conversation.isExecutionThread(publicThreadId)) return false;
    return this.#mailbox.teammateStillWorks(agentId, taskId);
  }

  #ownTaskReports(deliveries: readonly DeliveryContext[]): boolean {
    return (
      deliveries.length > 0 &&
      deliveries.every(
        ({ delivery, senderTaskId, channelId }) =>
          senderTaskId !== undefined &&
          channelId === undefined &&
          delivery.sender.kind === "agent" &&
          delivery.sender.agentId === delivery.recipientAgentId &&
          this.#mailbox.heldRequestIdsOf(delivery.messageId).length === 0 &&
          (this.#mailbox.requesterIds(delivery.messageId).length === 0 || this.#mailbox.isShownTaskReport(delivery.id)),
      )
    );
  }

  #skippableTaskReports(deliveries: readonly DeliveryContext[]): boolean {
    return (
      deliveries.length > 0 && deliveries.every(({ delivery }) => this.#mailbox.isSkippableTaskReport(delivery.id))
    );
  }

  #continuesOnlyClosedWaits(deliveries: readonly DeliveryContext[]): boolean {
    return (
      deliveries.length > 0 &&
      deliveries.every(
        ({ delivery, resumeAfterUsageLimit }) =>
          resumeAfterUsageLimit === undefined && this.#hooks.continuesClosedWait(delivery.id),
      )
    );
  }

  #silentTurn(turnId: string): boolean {
    const running = this.#runningTurns.get(turnId);
    return running?.acted === false && running.narration === null && !this.#reportsFailure(turnId);
  }

  #silentTaskReportTurn(agentId: string, turnId: string): boolean {
    return this.#silentTurn(turnId) && this.#ownTaskReports(this.#mailbox.findDeliveriesByTurn(agentId, turnId));
  }

  #silentClosedWaitTurn(agentId: string, turnId: string): boolean {
    return (
      this.#silentTurn(turnId) && this.#continuesOnlyClosedWaits(this.#mailbox.findDeliveriesByTurn(agentId, turnId))
    );
  }

  #channelTask(threadId: string | null, deliveries: readonly DeliveryContext[]): boolean {
    return (
      this.#conversation.channelForThread(threadId) !== null ||
      deliveries.some(({ channelId }) => channelId !== undefined)
    );
  }

  #failChannelTurnAfterSteps(
    agentId: string,
    turnId: string,
    source: AgentClient,
    deliveries: readonly DeliveryContext[],
    messages: readonly ConversationMessage[],
    running: RunningTurn,
  ): boolean {
    if (
      !running.workedBesidesReaction ||
      !NO_ANSWER_CHECKED_PROVIDERS.has(source.provider) ||
      this.#noUpdateTurns.has(turnId) ||
      this.#hooks.hasOpenWait(
        agentId,
        deliveries.map(({ delivery }) => delivery.id),
      ) ||
      messages.some(
        (message) =>
          message.turnId === turnId &&
          (showsResult(message) ||
            (message.id === running.lastNote && !running.workedAfterNote && message.text.trim() !== "")),
      ) ||
      !deliveries.every(
        ({ delivery, channelId }) => channelId !== undefined && this.#hooks.channelAnswerMissing(delivery.id),
      )
    )
      return false;
    logger.info("A channel turn ended with no answer after its steps.", {
      agentId,
      turnId,
      provider: source.provider,
    });
    this.#turnErrors.set(
      turnId,
      sourceText("error.provider.channelStepsWithoutAnswer", {
        provider: agentProviderDescriptor(source.provider).displayName,
      }),
    );
    this.#turnCauses.set(turnId, "empty_answer");
    this.#unansweredChannelTurns.add(turnId);
    this.#hooks.emitFailure?.({
      code: "agent_error",
      agentId,
      turnId,
      provider: source.provider,
      model: this.#hooks.turnModel(agentId, turnId),
      causeCode: "empty_answer",
    });
    return true;
  }

  #noteNoAnswerAfterSteps(
    agentId: string,
    threadId: string,
    turnId: string,
    source: AgentClient,
    deliveries: readonly DeliveryContext[],
    messages: ConversationMessage[],
    workedBesidesReaction: boolean,
  ): void {
    if (routineRunTurn(deliveries)) {
      this.#noteRunWithoutReport(agentId, threadId, turnId, source, deliveries, messages);
      return;
    }
    const inTask = this.#conversation.isTaskThread(this.#conversation.publicThreadId(agentId, threadId));
    const ownRequest = deliveries.every(
      ({ delivery, channelId }) =>
        channelId === undefined &&
        (delivery.sender.kind === "user" ||
          (inTask && delivery.sender.kind === "agent" && delivery.sender.agentId === agentId)),
    );
    const afterTeammateReply =
      !ownRequest &&
      !inTask &&
      this.#userRequestOfReplies(agentId, deliveries) !== null &&
      !this.#onlyRepliesToWaitedRequest(agentId, deliveries) &&
      !this.#requestWorkOpen(agentId, threadId);
    if (
      !this.#noAnswerNoticeThread(agentId, threadId) ||
      !(ownRequest || afterTeammateReply) ||
      messages.some((message) => message.turnId === turnId && showsOutput(message)) ||
      (!workedBesidesReaction &&
        deliveries.some(
          ({ delivery }) => this.#mailbox.reactionFor(agentId, delivery.id, { kind: "agent", agentId }) !== null,
        ))
    )
      return;
    logger.info("A turn ended with no answer after its steps.", { agentId, turnId, provider: source.provider });
    if (inTask) {
      this.#addNoAnswerNotice(turnId, source.provider, messages);
      return;
    }
    keepBounded(this.#heldNoAnswerNotices, turnId, {
      provider: source.provider,
      model: this.#hooks.turnModel(agentId, turnId),
      afterTeammateReply,
    });
  }

  #noteRunWithoutReport(
    agentId: string,
    threadId: string,
    turnId: string,
    source: AgentClient,
    deliveries: readonly DeliveryContext[],
    messages: readonly ConversationMessage[],
  ): void {
    if (
      this.#noUpdateTurns.has(turnId) ||
      this.#reportsFailure(turnId) ||
      !deliveries.every(
        ({ delivery, channelId }) => channelId === undefined && this.#hooks.startedRoutineRun(delivery.id),
      ) ||
      messages.some((message) => message.turnId === turnId && showsResult(message)) ||
      this.#runOutcome(turnId, deliveries) !== null ||
      this.#runDeliveredOrWaits(agentId, threadId, turnId, deliveries, messages)
    )
      return;
    logger.info("A routine run ended with no report after its steps.", { agentId, turnId, provider: source.provider });
    this.#reportedFailures.set(
      turnId,
      sourceText("error.provider.routineNoReport", {
        provider: agentProviderDescriptor(source.provider).displayName,
      }),
    );
  }

  toolSucceeded(turnId: string, tool: string, args: unknown): void {
    this.#noteOutcome(turnId, outcomeOfAction(tool, args));
  }

  #noteOutcome(turnId: string, outcome: RoutineRunOutcome | null): void {
    const strongest = strongerOutcome([outcome, this.#turnOutcomes.get(turnId)]);
    if (strongest) keepBounded(this.#turnOutcomes, turnId, strongest);
  }

  #runOutcome(turnId: string, deliveries: readonly DeliveryContext[]): RoutineRunOutcome | null {
    return strongerOutcome([
      this.#turnOutcomes.get(turnId),
      ...deliveries.map(({ resumeAfterUsageLimit }) => resumeAfterUsageLimit?.outcome),
    ]);
  }

  #runDeliveredOrWaits(
    agentId: string,
    threadId: string,
    turnId: string,
    deliveries: readonly DeliveryContext[],
    messages: readonly ConversationMessage[],
  ): boolean {
    return (
      this.#ownWorkDeliveredOrWaits(agentId, threadId, turnId, deliveries, messages) ||
      this.#teammateWorksInBackground(agentId, this.#taskForThread(agentId, threadId)) ||
      this.#waitingThreads.get(threadId)?.agentId === agentId
    );
  }

  #ownWorkDeliveredOrWaits(
    agentId: string,
    threadId: string,
    turnId: string,
    deliveries: readonly DeliveryContext[],
    messages: readonly ConversationMessage[],
  ): boolean {
    const taskId = this.#taskForThread(agentId, threadId);
    const turnIds = turnIdsOfRequest(turnId, deliveries);
    return (
      this.#runOutcome(turnId, deliveries) === "shown" ||
      messages.some(
        (message) =>
          message.author === "assistant" &&
          message.turnId !== undefined &&
          message.turnId !== turnId &&
          turnIds.has(message.turnId) &&
          showsResult(message),
      ) ||
      [...turnIds].some((id) => this.#mailbox.sentFromTurn(agentId, id).length > 0) ||
      this.#hooks.awaitsChannelResult(agentId, taskId, turnIds) ||
      this.#hooks.briefedTaskWorks(agentId, taskId, turnIds)
    );
  }

  #requestWorkOpen(agentId: string, threadId: string): boolean {
    const taskId = this.#taskForThread(agentId, threadId);
    return (
      this.#mailbox.laneQueuedIds(agentId, taskId).length > 0 ||
      this.#otherRequestWorkOpen(agentId, taskId) ||
      this.#waitingThreads.get(threadId)?.agentId === agentId
    );
  }

  #otherRequestWorkOpen(agentId: string, taskId: string | null): boolean {
    return (
      this.#mailbox.awaitsTeammate(agentId, taskId, null) ||
      this.#teammateWorksInBackground(agentId, taskId) ||
      this.#hooks.awaitsChannelResult(agentId, taskId, null) ||
      this.#hooks.briefedTaskWorks(agentId, taskId, null) ||
      this.#hooks.workflowRunWorks(agentId, taskId, null)
    );
  }

  #noteSelfStartedNoAnswer(
    agentId: string,
    threadId: string,
    turnId: string,
    source: AgentClient,
    running: RunningTurn,
  ): void {
    if (
      !running.unprompted ||
      !running.acted ||
      !NO_ANSWER_CHECKED_PROVIDERS.has(source.provider) ||
      this.#noUpdateTurns.has(turnId) ||
      this.#continuesQuietTurns(running, []) ||
      this.#conversation.isRoutineSession(threadId) ||
      !this.#noAnswerNoticeThread(agentId, threadId)
    )
      return;
    const publicThreadId = this.#conversation.publicThreadId(agentId, threadId);
    const { messages } = this.#conversation.ensureSnapshot(agentId, publicThreadId);
    if (
      messages.some(
        (message) => message.turnId === turnId && (message.id === `${turnId}:plan` || showsOutput(message)),
      ) ||
      this.#awaitsTeammateInOwnLane(agentId, threadId, publicThreadId)
    )
      return;
    if (this.#answerWithNarration(messages, turnId, running.narration)) {
      logger.info("A turn's last narration became its answer.", { agentId, turnId, provider: source.provider });
      return;
    }
    logger.info("A turn that the agent started ended with no answer after its steps.", {
      agentId,
      turnId,
      provider: source.provider,
    });
    if (this.#conversation.isTaskThread(publicThreadId)) {
      this.#addNoAnswerNotice(turnId, source.provider, messages);
      return;
    }
    this.#showNoAnswerAfterSteps(
      agentId,
      turnId,
      { provider: source.provider, model: this.#hooks.turnModel(agentId, turnId), afterTeammateReply: false },
      messages,
    );
  }

  #noAnswerNoticeThread(agentId: string, threadId: string): boolean {
    const publicThreadId = this.#conversation.publicThreadId(agentId, threadId);
    return (
      this.#conversation.channelForThread(publicThreadId) === null &&
      (!this.#conversation.isExecutionThread(publicThreadId) || this.#conversation.isTaskThread(publicThreadId))
    );
  }

  #addNoAnswerNotice(
    turnId: string,
    provider: AgentProviderId,
    messages: ConversationMessage[],
    text = sourceText("error.provider.stepsWithoutAnswer", {
      provider: agentProviderDescriptor(provider).displayName,
    }),
  ): string {
    messages.push({
      id: `${turnId}:no-answer`,
      author: "system",
      source: "system",
      status: "completed",
      createdAt: new Date().toISOString(),
      itemType: NO_ANSWER_NOTICE_ITEM_TYPE,
      text,
    });
    return text;
  }

  #heldNoAnswerNotice(turnIds: readonly string[]): HeldNoAnswerNotice | undefined {
    return turnIds.map((id) => this.#heldNoAnswerNotices.get(id)).find((notice) => notice !== undefined);
  }

  #showNoAnswerAfterSteps(
    agentId: string,
    turnId: string,
    { provider, model, unfinished }: HeldNoAnswerNotice,
    messages: ConversationMessage[],
  ): void {
    const notice = this.#addNoAnswerNotice(turnId, provider, messages, unfinished?.notice);
    this.#hooks.emitError("agent_error", notice, agentId, {
      causeCode: "empty_answer",
      provider,
      model,
      turnId,
      severity: "warning",
    });
  }

  #showsTextBeforeWake(agentId: string, threadId: string, turnId: string): boolean {
    if (!this.#noAnswerNoticeThread(agentId, threadId)) return false;
    const deliveries = this.#mailbox.findDeliveriesByTurn(agentId, turnId);
    if (deliveries.length === 0) return this.#lastRequestFromUser(agentId, threadId);
    return deliveries.every(
      ({ delivery, channelId, planContinuation }) =>
        delivery.sender.kind === "user" && channelId === undefined && planContinuation === undefined,
    );
  }

  #lastRequestFromUser(agentId: string, threadId: string): boolean {
    const request = this.#threadSnapshot(agentId, threadId).messages.findLast(
      (message) => message.author === "user" || message.exchange?.direction === "incoming",
    );
    return request?.author === "user" && !request.exchange && !request.routine;
  }

  #settleTextBeforeWake(agentId: string, threadId: string, turnId: string, lastNote: string | null): void {
    const { messages } = this.#threadSnapshot(agentId, threadId);
    const shown = messages.filter((message) => message.turnId === turnId && isTextBeforeWake(message));
    if (shown.length === 0) return;
    for (const message of shown) message.itemType = "final_answer";
    dropEmptyAttempts(messages, turnId);
    if (lastNote !== null && this.#answerWithNarration(messages, turnId, lastNote)) sortConversationMessages(messages);
  }

  #answerWithNarration(messages: ConversationMessage[], turnId: string, narrationId: string | null): boolean {
    const narration = messages.find((message) => message.id === narrationId && message.turnId === turnId);
    if (narration?.itemType !== "commentary" || !narration.text.trim()) return false;
    narration.itemType = "final_answer";
    dropEmptyAttempts(messages, turnId);
    return true;
  }

  #mayHoldError(agentId: string, turnId: string, causeCode: CauseCode): boolean {
    return (
      forkSwitchesToBackup(causeCode) &&
      (this.#hooks.mayFailOver(agentId, turnId) ||
        (causeCode === "usage_limit" &&
          this.#carriesWork(agentId, turnId, this.#runningTurns.get(turnId)) &&
          this.#hooks.mayContinueOnBackup(agentId, turnId)))
    );
  }

  #channelsKeepDeliveries(deliveries: readonly DeliveryContext[], backupWait = false): Effect.Effect<boolean> {
    return Effect.gen({ self: this }, function* () {
      for (const { delivery, channelId } of deliveries)
        if (channelId && !(yield* this.#hooks.requeueChannelDelivery(delivery.id, true, backupWait))) return false;
      return true;
    });
  }

  #answeredInTurn(agentId: string, turnId: string, delivery: QueueDelivery): boolean {
    return (
      delivery.sender.kind === "agent" &&
      this.#mailbox.hasReplyFromTurn(agentId, turnId, delivery.messageId, delivery.sender.agentId)
    );
  }

  #sentMessagesNote(sent: readonly { recipientAgentIds: string[]; text: string }[]): string {
    if (sent.length === 0) return "";
    const lines = sent.slice(-SENT_MESSAGE_NOTE_LIMIT).map(({ recipientAgentIds, text }) => {
      const names = recipientAgentIds.map((id) => `${this.#store.get(id)?.name ?? "agent"} (${id})`).join(", ");
      return `- To ${names}: ${redactText(text).slice(0, SENT_MESSAGE_TEXT_LIMIT)}`;
    });
    return `Messages that this turn already sent with openbot.send_message. Do not send them again:\n${lines.join("\n")}`;
  }

  #carriesWork(agentId: string, turnId: string, running: { acted: boolean } | undefined): boolean {
    return (
      running !== undefined &&
      (running.acted ||
        this.#mailbox
          .findDeliveriesByTurn(agentId, turnId)
          .some((context) => context.resumeAfterUsageLimit !== undefined))
    );
  }

  #backgroundWork(
    agentId: string,
    turnId: string,
    snapshot: ConversationSnapshot,
    running: Pick<RunningTurn, "reports" | "continues" | "taskReports">,
  ): { deliveries: DeliveryContext[]; continuations: Map<string, UsageLimitContinuation> } | null {
    const reports = new Map<string, string[]>();
    for (const [subagentId, earlier] of running.reports) {
      const subagent = snapshot.messages
        .find((message) => message.id === `${earlier}:subagents`)
        ?.subagents?.find((candidate) => candidate.id === subagentId);
      if (!subagent) continue;
      const text = subagent.steps.findLast((step) => step.kind === "text")?.text ?? null;
      const report = subagent.status === "completed" ? text : (subagent.error ?? text);
      const line = `Background subagent "${subagent.title}" ${subagent.status}${report ? `: ${report}` : "."}`;
      reports.set(earlier, [...(reports.get(earlier) ?? []), this.#hooks.redactMcp(line)]);
    }
    for (const origin of new Set(running.continues)) {
      const lines = (running.taskReports.get(origin) ?? []).map((line) => this.#hooks.redactMcp(line));
      reports.set(origin, [...(reports.get(origin) ?? []), ...lines]);
    }
    const deliveries: DeliveryContext[] = [];
    const continuations = new Map<string, UsageLimitContinuation>();
    for (const [earlier, lines] of reports) {
      const { requests, turns } = this.#requestsBehindTurn(agentId, earlier);
      for (const context of requests) {
        if (context.channelId !== undefined || context.delivery.sender.kind === "routine") continue;
        const known = continuations.get(context.delivery.id);
        if (!known) deliveries.push(context);
        continuations.set(context.delivery.id, {
          turnId: known?.turnId ?? earlier,
          previousTurnIds: [
            ...new Set([...(known?.previousTurnIds ?? [context.delivery.turnId ?? earlier]), ...turns, turnId]),
          ],
          workSteps: [known?.workSteps, ...lines].filter(Boolean).join("\n\n").slice(-6000),
        });
      }
    }
    return deliveries.length > 0 ? { deliveries, continuations } : null;
  }

  requestsBehindSelfStartedTurn(agentId: string, turnId: string): DeliveryContext[] {
    const running = this.#runningTurns.get(turnId);
    if (!running?.unprompted) return [];
    const origins = new Set([...running.reports.values(), ...running.continues]);
    const found = [...origins].map((origin) => this.#requestsBehindTurn(agentId, origin).requests);
    return found.every((requests) => requests.length > 0) ? found.flat() : [];
  }

  #requestsBehindTurn(agentId: string, turnId: string): { requests: DeliveryContext[]; turns: string[] } {
    const requests: DeliveryContext[] = [];
    const turns = new Set<string>();
    let pending = [turnId];
    while (pending.length > 0 && turns.size < REQUEST_SEARCH_TURN_LIMIT) {
      const origins: string[] = [];
      for (const candidate of pending) {
        if (turns.has(candidate)) continue;
        turns.add(candidate);
        const found = this.#mailbox.completedDeliveriesOfTurn(agentId, candidate);
        if (found.length > 0) requests.push(...found);
        else origins.push(...(this.#selfStartedOrigins.get(candidate)?.origins ?? []));
      }
      pending = origins;
    }
    return { requests, turns: [...turns] };
  }

  #noteSelfStartedOrigins(turnId: string, origins: readonly string[]): void {
    const startedAt = this.#selfStartedOrigins.get(turnId)?.startedAt ?? new Date().toISOString();
    this.#selfStartedOrigins.delete(turnId);
    if (origins.length === 0) return;
    this.#selfStartedOrigins.set(turnId, { origins, startedAt, state: "open" });
    for (const oldest of this.#selfStartedOrigins.keys()) {
      if (this.#selfStartedOrigins.size <= SELF_STARTED_ORIGIN_LIMIT) break;
      this.#selfStartedOrigins.delete(oldest);
    }
  }

  selfStartedAfter(turnIds: ReadonlySet<string>): { turnId: string; startedAt: string }[] {
    const known = new Set(turnIds);
    return [...this.#selfStartedOrigins].flatMap(([turnId, { origins, startedAt, state }]) => {
      if (state === "stopped" || !origins.every((origin) => known.has(origin))) return [];
      known.add(turnId);
      return [{ turnId, startedAt }];
    });
  }

  selfStartedTurnOpen(turnId: string): boolean {
    return (
      this.#selfStartedOrigins.get(turnId)?.state === "open" &&
      (this.#runningTurns.has(turnId) || this.#completingTurns.has(turnId))
    );
  }

  #emitTurnCompleted(event: Extract<AgentEvent, { type: "turn-completed" }>): void {
    const selfStarted = this.#selfStartedOrigins.get(event.turnId);
    if (selfStarted) selfStarted.state = event.status === "completed" ? "completed" : "stopped";
    this.#hooks.emit(event);
  }

  routineDeliveryBehindTurn(agentId: string, turnId: string): string | undefined {
    const own = this.#mailbox.findDeliveriesByTurn(agentId, turnId);
    const behind = own.length > 0 ? own : this.#requestsBehindTurn(agentId, turnId).requests;
    const sources = new Set(
      behind.map(({ delivery }) => (delivery.sender.kind === "routine" ? delivery.id : this.#routineRequest(delivery))),
    );
    return sources.size === 1 ? sources.values().next().value : undefined;
  }

  #failureFlags(failover: HeldProviderError) {
    const resetDelayMs = providerResetDelayMs(failover.message, failover.retryAfterMs);
    const { causeCode, provider } = failover.context;
    return {
      resetDelayMs,
      spent: failover.quiet === true && resetDelayMs === null && isBalanceDiagnostic(failover.message),
      refused: causeCode === "authentication" || causeCode === "billing",
      notOffered: causeCode === "model_not_found" && provider === "claude",
      unlicensed: isGeminiLicenseRefusal(provider, failover.message),
      usageLimit: causeCode === "usage_limit",
    };
  }

  #spentWindowReset(
    agentId: string,
    model: string | null,
    run: RunAccount | undefined,
    failover: HeldProviderError,
  ): Effect.Effect<number | null> {
    const { spent, refused, notOffered } = this.#failureFlags(failover);
    return spent && !refused && !notOffered
      ? this.#usageLimits.spentWindowReset(agentId, model, run)
      : Effect.succeed(null);
  }

  readonly #markFailed = Effect.fn("TurnLifecycle.markFailed")(function* (
    this: TurnLifecycle,
    agentId: string,
    model: string | null,
    run: RunAccount | undefined,
    failover: HeldProviderError,
    windowReset: number | null,
    turn: RunningTurn | undefined,
  ) {
    if (turn?.credentialReplaced) return;
    if (windowReset !== null) yield* this.#usageLimits.reached(agentId, windowReset, model, run, false, true);
    else {
      const { resetDelayMs, spent, refused, notOffered, unlicensed, usageLimit } = this.#failureFlags(failover);
      const { causeCode, provider } = failover.context;
      this.#usageLimits.failed(
        agentId,
        model,
        resetDelayMs,
        spent,
        refused,
        notOffered,
        failover.message,
        unlicensed,
        usageLimit,
        run,
        isRefusedGeminiToken(provider, failover.message) ? "authentication" : causeCode,
      );
      const balanceEmpty = resetDelayMs === null && (spent || causeCode === "billing");
      this.#usageLimits.refused(agentId, causeCode, balanceEmpty, model, run);
    }
    if (turn) turn.ownFailureAt = Date.now();
  });

  #noteEvent(params: unknown): { threadId: string | null; agentId: string | undefined } {
    const threadId = getString(params, "threadId");
    const agentId = threadId ? this.#conversation.agentForThread(threadId) : undefined;
    if (agentId) this.#lastEventAt.set(agentId, Date.now());
    const eventTurn = this.#runningTurns.get(getString(params, "turnId") ?? "");
    if (eventTurn) eventTurn.lastEventAt = Date.now();
    return { threadId, agentId };
  }

  handleStreamingDelta(notification: AppServerNotification): void {
    perfCount("turn.streamingDelta");
    const params = notification.params;
    const { threadId, agentId } = this.#noteEvent(params);
    if (!threadId || !agentId) return;
    const turnId = getString(params, "turnId");
    const providerItemId = shortMessageId(getString(params, "itemId") ?? "");
    const delta = notification.method === "item/reasoning/summaryPartAdded" ? "\n\n" : getString(params, "delta");
    if (
      !turnId ||
      !providerItemId ||
      delta === null ||
      this.#endedTurns.has(turnId) ||
      this.#compaction.isCompactionTurn(threadId, turnId)
    )
      return;
    this.#capacityNotices.delete(turnId);
    this.#retryNotices.delete(turnId);
    const itemId = this.#runItemId(agentId, turnId, providerItemId);
    this.#itemTurns.set(itemId, turnId);
    const publicThreadId = this.#conversation.publicThreadId(agentId, threadId);
    this.#clearRetryWait(agentId, threadId, turnId);
    const snapshot = this.#conversation.ensureSnapshot(agentId, publicThreadId);
    const held = this.#heldQuietAnswers.get(turnId)?.get(itemId)?.message;
    let message = held ?? snapshot.messages.find((candidate) => candidate.id === itemId);
    const fresh = message === undefined;
    if (!message) {
      // Fork (docs/fork/FEATURES.md, vanish-2 V2): a reply that streams on after a pause can be missing
      // from the live snapshot (a reloaded latest page holds only the end of a long turn). A new empty row
      // with its id then replaced the stored text with only the text after the pause.
      message = this.#storedStreamingMessage(agentId, turnId, itemId) ?? newAssistantMessage(itemId, turnId);
      snapshot.messages.push(message);
    }
    this.#markProduced(
      turnId,
      notification.method === "item/agentMessage/delta" && delta.trim() !== "" && message.itemType !== "commentary",
      delta.trim() !== "",
    );
    this.#traces.observe(
      turnId,
      itemId,
      notification.method.startsWith("item/reasoning/") || message.itemType === "commentary" ? "reasoning" : "message",
      { completed: false },
    );
    if (notification.method.startsWith("item/reasoning/")) {
      if (message.itemType !== "commentary") {
        message.itemType = "commentary";
        this.#conversation.emitConversation(snapshot);
      }
      if (notification.method === "item/reasoning/summaryPartAdded" && !message.text) return;
    }
    const text = this.#replyMask.append({ agentId, threadId, turnId }, itemId, message.text, delta);
    const rewritten = !text.startsWith(message.text);
    if (rewritten) this.#deltas.flush(`${threadId}:${turnId}:${itemId}`);
    const shown = rewritten ? "" : text.slice(message.text.length);
    message.text = text;
    message.status = "streaming";
    if (
      (held !== undefined || notification.method === "item/agentMessage/delta") &&
      this.#holdsQuietAnswer(agentId, threadId, publicThreadId, turnId, snapshot, message, fresh)
    )
      return;
    if (held !== undefined || rewritten) {
      this.#conversation.emitConversation(snapshot);
      return;
    }
    this.#deltas.buffer({
      agentId,
      externalThreadId: threadId,
      publicThreadId,
      turnId,
      messageId: itemId,
      text: shown,
      createdAt: message.createdAt,
      ...(message.itemType === undefined ? {} : { itemType: message.itemType }),
    });
  }

  #showFinishedReplies(replies: readonly FinishedReply[]): void {
    for (const reply of replies) this.#showFinishedReply(reply);
  }

  #showFinishedReply(reply: FinishedReply): void {
    const publicThreadId = this.#conversation.publicThreadId(reply.agentId, reply.threadId);
    const snapshot = this.#conversation.ensureSnapshot(reply.agentId, publicThreadId);
    const message = snapshot.messages.find((candidate) => candidate.id === reply.messageId);
    if (!message || message.text === reply.text) return;
    this.#deltas.flush(`${reply.threadId}:${reply.turnId}:${reply.messageId}`);
    message.text = reply.text;
    this.#conversation.emitConversation(snapshot);
  }

  #holdsQuietAnswer(
    agentId: string,
    threadId: string,
    snapshotThreadId: string,
    turnId: string,
    snapshot: ConversationSnapshot,
    message: ConversationMessage,
    fresh: boolean,
  ): boolean {
    const answers = this.#heldQuietAnswers.get(turnId);
    const held = answers?.has(message.id) === true;
    const hold =
      (held || fresh) &&
      this.#runningTurns.has(turnId) &&
      this.#mayBecomeQuietAnswer(agentId, threadId, turnId, message.text);
    if (hold && !held) {
      const index = snapshot.messages.indexOf(message);
      if (index >= 0) snapshot.messages.splice(index, 1);
      this.#heldQuietAnswers.set(
        turnId,
        (answers ?? new Map()).set(message.id, { agentId, snapshotThreadId, message }),
      );
    } else if (!hold && held) {
      answers?.delete(message.id);
      if (answers?.size === 0) this.#heldQuietAnswers.delete(turnId);
      snapshot.messages.push(message);
    }
    return hold;
  }

  #mayBecomeQuietAnswer(agentId: string, threadId: string, turnId: string, text: string): boolean {
    const marker = mayBecomeNoUpdateAnswer(text);
    const noResponse = mayBecomeNoResponseRequestedAnswer(text);
    const lookalike = mayBecomeRoutineNoUpdateLookalike(text);
    const callText = mayBecomeNoUpdateCallText(text);
    if (!marker && !noResponse && !lookalike && !callText) return false;
    const deliveries = this.#mailbox.findDeliveriesByTurn(agentId, turnId);
    if (noResponse && selfStartedTurn(this.#runningTurns.get(turnId), deliveries)) return true;
    if (!marker && !noResponse && !lookalike) return this.#callTextEndsRun(agentId, threadId, deliveries);
    return (
      (marker || routineRunTurn(deliveries)) &&
      this.#quietRoutineTurn(agentId, threadId, deliveries, this.#noUpdateTurns.has(turnId))
    );
  }

  #callTextEndsRun(agentId: string, threadId: string | null, deliveries: readonly DeliveryContext[]): boolean {
    return (
      routineRunTurn(deliveries) &&
      deliveries.every(({ delivery }) => this.#hooks.noUpdateCallTextEndsRun(delivery.id)) &&
      this.#quietRoutineTurn(agentId, threadId, deliveries)
    );
  }

  endsQuietWithCallText(threadId: string, turnId: string, answer: string): boolean {
    if (!isNoUpdateCallText(answer) || this.#reportsFailure(turnId)) return false;
    const agentId = this.#conversation.agentForThread(threadId);
    return (
      agentId !== undefined &&
      this.#callTextEndsRun(agentId, threadId, this.#mailbox.findDeliveriesByTurn(agentId, turnId))
    );
  }

  #hasNothingToAdd(
    agentId: string,
    threadId: string,
    turnId: string,
    snapshot: ConversationSnapshot,
    deliveries: readonly DeliveryContext[],
  ): boolean {
    return (
      deliveries.length === 0 ||
      deliveries.every(({ delivery }) => this.#quietTeammateTurnDelivery(delivery)) ||
      deliveries.every(({ delivery }) => this.#mailbox.answersHandledRequest(delivery.id)) ||
      deliveries.every(({ delivery }) => this.#mailbox.isAgentSetupDelivery(delivery.id)) ||
      deliveries.every((delivery) => this.#endsWithoutReply(agentId, delivery)) ||
      deliveries.every(replaysStartedResult) ||
      this.#quietResultTurn(snapshot, turnId, deliveries) ||
      this.#continuesOnlyClosedWaits(deliveries) ||
      this.#ownTaskReports(deliveries) ||
      this.#hooks.hasOpenWait(
        agentId,
        deliveries.map(({ delivery }) => delivery.id),
      ) ||
      (deliveries.every(({ delivery }) => teammateReply(delivery)) &&
        this.#awaitsTeammateInOwnLane(agentId, threadId, snapshot.threadId))
    );
  }

  judgeUnfinishedReply(threadId: string, turnId: string, reply: string, notice: string): "keep" | "check" | "fail" {
    const running = this.#runningTurns.get(turnId);
    if (!running) return "fail";
    const { agentId } = running;
    const deliveries = this.#mailbox.findDeliveriesByTurn(agentId, turnId);
    if (this.#hasNothingToAdd(agentId, threadId, turnId, this.#threadSnapshot(agentId, threadId), deliveries))
      return "keep";
    return this.#holdUnfinishedReply(running, turnId, deliveries, { reply, notice }) ? "check" : "fail";
  }

  #holdUnfinishedReply(
    { agentId, client, threadId }: RunningTurn,
    turnId: string,
    deliveries: readonly DeliveryContext[],
    unfinished: { reply: string; notice: string },
  ): boolean {
    if (
      this.#hooks.checkFinish === undefined ||
      this.#hooks.skipsFinishCheck?.(agentId) === true ||
      !this.#noAnswerNoticeThread(agentId, threadId)
    )
      return false;
    const taskId = this.#taskForThread(agentId, threadId);
    if (
      routineRunTurn(deliveries) ||
      this.#planContinues(agentId, taskId, turnId, deliveries, unfinished.reply) === "no"
    )
      return false;
    const fromUser = deliveries.every(({ delivery }) => delivery.sender.kind === "user");
    const checked = fromUser
      ? deliveries.some(({ planContinuation }) => planContinuation !== undefined) ||
        usedToolsInRecentRequests(this.#threadSnapshot(agentId, threadId).messages)
      : this.#userRequestOfReplies(agentId, deliveries, this.#hooks.reportBriefs(agentId)) !== null;
    if (!checked) return false;
    keepBounded(this.#heldNoAnswerNotices, turnId, {
      provider: client.provider,
      model: this.#hooks.turnModel(agentId, turnId),
      afterTeammateReply: !fromUser,
      unfinished,
    });
    return true;
  }

  #releaseQuietAnswers(turnId: string): void {
    const answers = this.#heldQuietAnswers.get(turnId);
    if (!answers) return;
    this.#heldQuietAnswers.delete(turnId);
    for (const { agentId, snapshotThreadId, message } of answers.values()) {
      const snapshot = this.#conversation.ensureSnapshot(agentId, snapshotThreadId);
      if (!snapshot.messages.some((candidate) => candidate.id === message.id)) snapshot.messages.push(message);
    }
  }

  readonly handleNotification = Effect.fn("TurnLifecycle.handleNotification")(function* (
    this: TurnLifecycle,
    notification: AppServerNotification,
    source: AgentClient,
  ) {
    if (isStreamingDelta(notification.method)) {
      this.handleStreamingDelta(notification);
      return;
    }
    const params = notification.params;
    const { threadId, agentId } = this.#noteEvent(params);

    if (
      threadId &&
      agentId &&
      ["turn/started", "thread/tokenUsage/updated", "openbot/usage", "model/rerouted"].includes(notification.method)
    ) {
      if (notification.method === "openbot/usage" && isRecord(params) && typeof params.turnId === "string")
        this.#traces.observeModelRequests(params.turnId, params.modelRequests);
      const usage = this.#usageSession(agentId, threadId, source);
      if (usage) {
        try {
          collectProviderUsage(this.#store.database.usage, usage.agent, usage.session, notification.method, params);
        } catch {
          this.#hooks.emitError("usage_collection_failed", new Error("Usage data could not be saved."), agentId);
        }
      }
    }
    if (threadId && !agentId && notification.method === "thread/tokenUsage/updated")
      this.#collectCodexChildUsage(threadId, params, source);
    if (threadId && agentId && MODEL_ANSWERED_METHODS.has(notification.method))
      this.#clearRetryWait(agentId, threadId, getString(params, "turnId") ?? "");

    switch (notification.method) {
      case "account/login/completed": {
        yield* this.#providers.completeCodexLogin(params, source, decodeAccountLoginCompletedResult);
        return;
      }
      case "turn/started": {
        if (threadId && !agentId && source.provider === "codex") {
          const childTurnId = getString(getRecord(params, "turn"), "id");
          if (childTurnId) this.#startCodexChild(threadId, childTurnId, source);
          return;
        }
        if (!threadId || !agentId) return;
        this.#promptSuggestions.withdraw(threadId);
        const turn = getRecord(params, "turn");
        const turnId = getString(turn, "id");
        if (!turnId) return;
        const endedBeforeStart = this.hasEnded(turnId);
        if (this.#compaction.claimTurn(agentId, threadId, turnId)) return;
        this.#compaction.beginTurn(threadId);
        const unprompted = isRecord(params) && params.unprompted === true;
        const laneId = this.#laneForThread(agentId, threadId);
        const starting = unprompted
          ? undefined
          : (
              this.#mailbox.findDeliveriesByTurn(agentId, turnId)[0] ??
              this.#mailbox.startingDeliveryForAgent(agentId, laneId)
            )?.delivery;
        const sentAt = starting ? Date.parse(starting.createdAt) : Number.NaN;
        const start = starting ? (this.#deliveryStarts.get(starting.id) ?? null) : null;
        for (const [id, candidate] of this.#deliveryStarts) if (candidate === start) this.#deliveryStarts.delete(id);
        this.#attention.takeUserDecline(agentId, threadId);
        this.#runningTurns.set(turnId, {
          client: source,
          agentId,
          threadId,
          startedAt: Date.now(),
          sentAt: Number.isFinite(sentAt) ? sentAt : null,
          start,
          firstOutputAt: null,
          produced: false,
          wroteOutput: false,
          acted: false,
          carriedHistory: false,
          workedBesidesReaction: false,
          workedBesidesStepList: false,
          compacted: false,
          handoffCompactions: 0,
          toolsSinceCompaction: new Set(),
          startedBackgroundWork: false,
          narration: null,
          lastNote: null,
          workedAfterNote: false,
          narrationStepKnown: false,
          narrationOpenTools: new Set(),
          narrationLaterTools: new Set(),
          openTools: new OpenTools(),
          openMcpTools: new Map(),
          failureReports: new Set(),
          readFiles: [],
          lastEventAt: Date.now(),
          ownFailureAt: null,
          unprompted,
          reports: new Map(),
          continues:
            unprompted && isRecord(params) && Array.isArray(params.continues) ? params.continues.filter(isString) : [],
          taskIds:
            unprompted && isRecord(params) && Array.isArray(params.taskIds) ? params.taskIds.filter(isString) : [],
          taskReports: unprompted ? startedTaskReports(params) : new Map(),
          toolNotes: new Set(),
        });
        this.#traces.begin(turnId, new Date().toISOString(), source.provider);
        const publicThreadId = this.#conversation.publicThreadId(agentId, threadId);
        const reportsKey = `${agentId}\u0000${publicThreadId}`;
        const reports = this.#unreadReports.get(reportsKey);
        this.#unreadReports.delete(reportsKey);
        const started = this.#runningTurns.get(turnId);
        if (started && reports && unprompted) started.reports = reports;
        if (started?.unprompted) this.#noteSelfStartedOrigins(turnId, started.continues);
        const snapshot = this.#conversation.ensureSnapshot(agentId, publicThreadId);
        snapshot.activeTurnId = turnId;
        if (laneId === null || laneId === MESSAGING_LANE) this.#failedTurns.delete(agentId);
        const origin = starting?.sender.kind ?? "unknown";
        if (!unprompted) {
          const association = Deferred.makeUnsafe<void, TurnOperationFailed>();
          this.#turnAssociations.set(turnId, association);
          yield* Effect.gen({ self: this }, function* () {
            const exit = yield* Effect.exit(this.#associateStartedTurn(agentId, laneId, turnId, snapshot));
            yield* Deferred.done(association, exit);
            if (this.#turnAssociations.get(turnId) === association) this.#turnAssociations.delete(turnId);
          }).pipe(Effect.forkIn(this.#scope, { startImmediately: true }));
        } else {
          const moved = yield* this.#mailbox.moveSteerToTurn(agentId, turnId).pipe(
            Effect.catch((failure) =>
              Effect.sync(() => {
                this.#hooks.emitError("delivery_turn_association_failed", failure.cause, agentId);
                return false;
              }),
            ),
          );
          if (moved) {
            this.#mailboxSync.syncDeliveryMessage(snapshot, turnId);
            this.#mailboxSync.syncMailboxMessages(snapshot);
          }
        }
        const endedWhileStarting = () => !endedBeforeStart && this.hasEnded(turnId);
        if (endedWhileStarting()) return;
        // Fork: lines of the `/goal` command this turn answers go with the turn (docs/fork/FEATURES.md, "/goal").
        // A side thread's lane is its task id: its goal lines stay in it.
        const goalTaskId = laneId === null ? null : this.#taskForThread(agentId, threadId);
        if ((laneId === null || goalTaskId !== null) && !unprompted)
          for (const [index, text] of (forkHub.goals?.takeStartLines(agentId, goalTaskId) ?? []).entries())
            snapshot.messages.push({
              id: `${turnId}:goal-start-${index}`,
              author: "system",
              source: "system",
              status: "completed",
              createdAt: new Date().toISOString(),
              itemType: PLAN_CONTINUATION_ITEM_TYPE,
              text,
            });
        const workspace = this.#store.get(agentId)?.workspacePath;
        if (workspace) yield* this.#instructions.startTurn(agentId, turnId, workspace);
        if (endedWhileStarting()) {
          this.#instructions.dropTurn(agentId, turnId);
          return;
        }
        this.#hooks.emit({ type: "turn-started", agentId, threadId: publicThreadId, turnId, origin });
        this.#conversation.emitConversation(snapshot, "turn.started", { turnId });
        return;
      }
      case "item/started":
      case "item/completed": {
        if (threadId && !agentId) {
          this.#applyCodexChildItem(threadId, getRecord(params, "item"));
          return;
        }
        if (!threadId || !agentId) return;
        const turnId = getString(params, "turnId");
        const rawItem = withShortItemId(getRecord(params, "item"));
        if (!turnId || !rawItem) return;
        const reported =
          rawItem.type === "agentMessage" && isString(rawItem.id)
            ? { ...rawItem, id: this.#runItemId(agentId, turnId, rawItem.id) }
            : rawItem;
        const item: DynamicRecord =
          reported.beforeWake === true && this.#showsTextBeforeWake(agentId, threadId, turnId)
            ? { ...reported, phase: TEXT_BEFORE_WAKE_ITEM_TYPE }
            : reported;
        if (notification.method === "item/completed" && source.provider === "codex")
          this.#noteToolView(source, threadId, turnId, item);
        const workspace = this.#store.get(agentId)?.workspacePath;
        if (notification.method === "item/completed" && item.status === "completed" && workspace) {
          const written = writesFiles(item) ? getArray(params, "filePaths").filter(isString) : [];
          if (written.length > 0) yield* this.#instructions.agentWrote(agentId, workspace, written);
          else if (runsCommand(item) && writesInstructionFile(commandLine(item), workspace))
            yield* this.#instructions.agentRanCommand(agentId, workspace);
        }
        this.fileHistory.record(
          agentId,
          this.#conversation.publicThreadId(agentId, threadId),
          [...getArray(params, "filePaths"), ...fileChangePaths(item), ...shellReadPaths(item)],
          [...getArray(params, "folderPaths"), ...shellWorkFolders(item)],
        );
        if (notification.method === "item/completed" && source.provider === "codex" && codexAppNeedsAutoReview(item)) {
          const agent = this.#store.get(agentId);
          if (agent && codexSandboxMode(agent) === "danger-full-access")
            this.#hooks.emitError("mcp_app_auto_review", sourceText("error.backend.mcpAppAutoReview"), agentId);
        }
        const itemId = getString(item, "id");
        if (itemId) this.trackItem(itemId, turnId);
        if (itemId && item.failureReport === true) this.#runningTurns.get(turnId)?.failureReports.add(itemId);
        const running = this.#runningTurns.get(turnId);
        if (running && item.type === "userMessage" && carriesHandoff(item)) running.carriedHistory = true;
        if (running)
          running.readFiles = newestFiles(running.readFiles, readFilePaths(item, getArray(params, "filePaths")));
        if (item.type !== "userMessage" && (notification.method !== "item/completed" || !isEmptyAnswer(item))) {
          const acted = isRepeatedWork(item);
          if (running && acted && item.type !== "agentMessage") running.ranStep = true;
          if (running && acted && !isStepListTool(item.name)) running.workedBesidesStepList = true;
          this.#markProduced(
            turnId,
            acted,
            acted,
            acted && isUserReactionCall(item),
            item.type !== "contextCompaction",
          );
        }
        if (
          running?.narration &&
          !running.narrationStepKnown &&
          !(itemId !== null && running.narrationOpenTools.has(itemId))
        ) {
          const step = channelNoteStep(item);
          if (step === "result") this.#keepChannelResultNote(turnId, running.narration);
          if (step !== null) running.narrationStepKnown = true;
        }
        if (running && item.type === "agentMessage" && item.phase === "commentary") {
          if (
            notification.method === "item/completed" &&
            itemId !== null &&
            isNarrationItemId(itemId, source.provider) &&
            isString(item.text) &&
            item.text.trim()
          ) {
            running.narration = itemId;
            running.lastNote = itemId;
            running.workedAfterNote = false;
            running.narrationStepKnown = false;
            running.narrationOpenTools = new Set(running.openTools.ids());
            running.narrationLaterTools.clear();
          }
        } else if (running && isRepeatedWork(item)) {
          const completed = notification.method === "item/completed";
          if (!keepsNarration(item, completed) && !waitsForStepEnd(running, item, completed)) running.narration = null;
          if (!(itemId !== null && running.narrationOpenTools.has(itemId)) && !keepsChannelNote(item, completed))
            running.workedAfterNote = true;
        }
        if (running && notification.method === "item/completed" && isTextAnswerItem(item)) running.lastNote = null;
        if (item.type === "contextCompaction") {
          if (running) running.compacted = true;
          if (this.#conversation.openClientFor(threadId) !== source) return;
          if (notification.method === "item/started") this.#observedCompactions.set(threadId, turnId);
          else this.#observedCompactions.delete(threadId);
          if (
            notification.method === "item/started" &&
            source.contextCompaction === "events" &&
            this.#runningTurns.has(turnId) &&
            !this.#compaction.isCompactionTurn(threadId, turnId)
          ) {
            if (this.#compaction.repeatsCompaction(threadId))
              this.#stopCompactionLoop(
                agentId,
                threadId,
                turnId,
                source,
                this.#loopStopMessage(agentId, threadId, turnId, source),
              );
            else this.#armCompactionDeadline(agentId, threadId, turnId, source);
          } else this.#clearCompactionDeadline(threadId);
          if (!this.#compaction.isCompactionTurn(threadId, turnId))
            this.#compaction.observeCompaction(
              threadId,
              notification.method === "item/completed" ? "completed" : "running",
            );
          if (notification.method === "item/completed") {
            this.#compaction.markCompacted(threadId);
          }
          return;
        }
        if (this.#compaction.isCompactionTurn(threadId, turnId)) return;
        if (notification.method === "item/completed" && itemId) {
          this.#deltas.flush(`${threadId}:${turnId}:${itemId}`);
          const loads = skillLoads(item, getArray(params, "filePaths"));
          if (loads.length > 0)
            yield* this.#recordSkillLoads(
              agentId,
              threadId,
              turnId,
              itemId,
              getString(item, "cwd"),
              loads,
              source,
            ).pipe(Effect.forkIn(this.#scope, { startImmediately: true }));
        }
        if (item.type === "collabAgentToolCall" || item.type === "subAgentActivity")
          this.#applyCodexSubagents(agentId, threadId, turnId, item, source);
        if (
          item.type === "subAgentActivity" &&
          (notification.method === "item/completed" || item.kind === "started" || item.kind === "interacted")
        )
          this.#applyCodexSubagentActivity(agentId, threadId, turnId, item, source);
        const threadItem = toThreadItem(item);
        if (!threadItem) return;
        yield* this.#applyItem(agentId, threadId, turnId, threadItem, notification.method === "item/completed");
        return;
      }
      case PLAN_UPDATED_METHOD: {
        if (!threadId || !agentId) return;
        const turnId = getString(params, "turnId");
        const plan = planFromNotification(params);
        if (!turnId || !this.#runningTurns.has(turnId)) return;
        if (plan) {
          this.#turnPlanMarks.delete(turnId);
          this.#applyPlan(agentId, threadId, turnId, plan);
        } else if (isRecord(params) && Array.isArray(params.plan)) {
          this.#turnPlanMarks.set(turnId, "cleared");
          this.#clearPlan(agentId, threadId, turnId);
        } else if (isRecord(params) && params.untracked === true) this.#turnPlanMarks.set(turnId, "untracked");
        return;
      }
      case SUBAGENTS_UPDATED_METHOD: {
        if (!threadId || !agentId) return;
        const turnId = getString(params, "turnId");
        const subagents = subagentsFromNotification(params);
        if (!turnId || !subagents) return;
        this.#applySubagents(agentId, threadId, turnId, subagents);
        if (this.#subagentTurns.get(agentId)?.has(turnId)) this.#subagentThreads.set(turnId, threadId);
        return;
      }
      // Fork (docs/fork/FEATURES.md, "Stopped subagents continue").
      case FORK_BACKGROUND_STOPPED_METHOD: {
        if (!threadId || !agentId || !isRecord(params) || !Array.isArray(params.subagents)) return;
        const cause = params.cause === "crashed" || params.cause === "interrupted" ? params.cause : "closed";
        const subagents = params.subagents.filter(isRecord).flatMap((subagent) => {
          const id = getString(subagent, "id");
          return id
            ? [
                {
                  id,
                  title: getString(subagent, "title") ?? "",
                  providerAgentId: getString(subagent, "providerAgentId"),
                  // Fork (#92): an Antigravity agent starts a stopped subagent again from its task.
                  prompt: getString(subagent, "prompt"),
                },
              ]
            : [];
        });
        forkHub.restartResume?.captureStopped({
          agentId,
          threadId: this.#conversation.publicThreadId(agentId, threadId),
          externalSessionId: threadId,
          turnId: getString(params, "turnId"),
          cause,
          subagents,
        });
        return;
      }
      case "hook/completed": {
        if (source.provider !== "codex" || !threadId || !agentId) return;
        const run = getRecord(params, "run");
        if (run?.eventName !== "userPromptSubmit" || run.status !== "blocked") return;
        const publicId = this.#conversation.publicThreadId(agentId, threadId);
        if (this.#conversation.channelForThread(publicId) === null) return;
        const turnId =
          isRecord(params) && params.turnId === null
            ? this.#conversation.ensureSnapshot(agentId, publicId).activeTurnId
            : getString(params, "turnId");
        const running = turnId ? this.#runningTurns.get(turnId) : undefined;
        if (running?.client !== source || running.threadId !== threadId || running.produced) return;
        const reason = getArray(run, "entries")
          .filter((entry) => getString(entry, "kind") === "feedback")
          .map((entry) => getString(entry, "text")?.trim())
          .filter(Boolean)
          .join("\n");
        running.promptBlock = this.#hooks.redactMcp(reason || sourceText("error.backend.channelPromptBlocked"));
        return;
      }
      case "turn/completed": {
        if (threadId && !agentId) {
          const turn = getRecord(params, "turn");
          const live = this.#codexChildTurns.get(threadId);
          if (live?.client === source && live.turnId === getString(turn, "id")) {
            this.#codexChildTurns.delete(threadId);
            const owner = this.#codexOwners.get(threadId);
            const status = getString(turn, "status");
            if (owner && status === "completed") owner.endsWithoutReport += 1;
            if (owner && status === "interrupted") owner.parentTurnId = null;
            this.#endCodexChild(threadId, status, owner?.resumed);
          }
          return;
        }
        if (!threadId || !agentId) return;
        const turn = getRecord(params, "turn");
        const turnId = getString(turn, "id");
        if (!turnId || this.#completingTurns.has(turnId) || this.#endedTurns.has(turnId)) return;
        this.#releaseQuietAnswers(turnId);
        const reported = getString(turn, "status") ?? "completed";
        // Fork (docs/fork/FEATURES.md #131): OpenBot ended this turn's hung provider.
        const forkRestart = readForkProviderRestart(getRecord(params, "forkProviderRestart"));
        if (forkRestart) this.#forkRestarts.set(turnId, forkRestart);
        if (
          reported === "interrupted" &&
          turn?.quietStop === true &&
          this.#quietAfterNoUpdate(agentId, threadId, turnId)
        ) {
          this.#quietStops.add(turnId);
          this.#openBotStops.set(turnId, "quiet");
        }
        const ending = this.#runningTurns.get(turnId);
        if (ending && ending.narrationLaterTools.size > 0) ending.narration = null;
        const rejected =
          reported === "completed" &&
          turn?.handledCommand !== true &&
          ((turn?.modelAnswered !== true && this.#channelPromptBlocked(agentId, threadId, turnId, source)) ||
            this.#holdNoAnswer(agentId, threadId, turnId, source, getString(turn, "compactionFailure")));
        const status =
          ((reported === "failed" && this.#quietEmptyAnswers.has(turnId)) ||
            (reported === "interrupted" && this.#quietStops.has(turnId))) &&
          !this.#turnErrors.has(turnId)
            ? "completed"
            : (reported === "interrupted" &&
                  (this.#compactionFailures.get(turnId)?.stalled || this.#failoverTurns.get(turnId)?.movesToBackup) &&
                  !this.#hooks.turnStopped(agentId, this.#taskForThread(agentId, threadId), turnId)) ||
                rejected
              ? "failed"
              : reported;
        if (status !== "failed") this.#dropCapacityHandOff(turnId);
        const endError = getRecord(turn, "error");
        const endMessage = getString(endError, "message");
        if (
          status === "failed" &&
          !this.#turnErrors.has(turnId) &&
          this.#runningTurns.has(turnId) &&
          endMessage &&
          isCodexSafetyBlock(source.provider, endError)
        ) {
          this.#turnErrors.set(turnId, endMessage);
          if (isCodexRefusedCompaction(source.provider, endMessage, getString(endError, "codexErrorInfo")))
            this.#compactionRefusedTurns.add(turnId);
          else this.#safetyBlockedTurns.set(turnId, safetyBlock(source.provider, endError));
        }
        if (status === "failed" && !this.#turnErrors.has(turnId)) {
          this.#hooks.emitFailure?.({
            code: "agent_error",
            agentId,
            turnId,
            provider: source.provider,
            model: this.#hooks.turnModel(agentId, turnId),
            causeCode: classifyFailure(getRecord(turn, "error")),
          });
        }
        this.#attention.clearForTurn(threadId, turnId, status === "completed");
        if (this.#observedCompactions.get(threadId) === turnId) {
          this.#observedCompactions.delete(threadId);
          this.#clearCompactionDeadline(threadId);
          this.#compaction.observeCompaction(threadId, status === "completed" ? "completed" : "failed");
        }
        this.#compaction.threadTurnEnded(threadId);
        if (this.#compaction.isCompactionTurn(threadId, turnId)) {
          this.#runningTurns.delete(turnId);
          this.#forgetItemTurns(turnId);
          this.#noteRefusedCompaction(agentId, threadId, turnId, source.provider, endError);
          this.#compaction.finish(agentId, threadId, status);
          return;
        }
        const running = this.#runningTurns.get(turnId);
        this.#runningTurns.delete(turnId);
        this.#compaction.threadIdle(agentId, threadId, source);
        yield* this.#requeueUnreadSteers(agentId, threadId, turnId, getArray(turn, "unreadSteers").filter(isString));
        yield* this.#completeTurn(agentId, threadId, turnId, status, running).pipe(
          Effect.catchCause((cause) =>
            reportOriginalFailure(cause, (failure) =>
              this.#hooks.emitError("turn_completion_failed", failure, agentId),
            ),
          ),
        );
        return;
      }
      case "thread/tokenUsage/updated": {
        if (!threadId || !agentId) return;
        if (this.#conversation.openClientFor(threadId) !== source) return;
        const usage = getRecord(params, "tokenUsage");
        const last = getRecord(usage, "last");
        const windowAssumed = usage?.windowAssumed === true;
        if (windowAssumed) this.#compaction.forgetBudget(threadId);
        else this.#compaction.updateBudget(threadId, params, agentId, source);
        this.#compaction.noteProviderLimit(threadId, source.autoCompactTokenLimit?.(threadId));
        if (typeof last?.totalTokens === "number" && typeof usage?.modelContextWindow === "number")
          this.#compaction.observeUsage(
            threadId,
            last.totalTokens,
            usage.modelContextWindow,
            source.contextCompaction === "native" || source.compactsItself?.(threadId) === true,
            !windowAssumed && compactsOnRequest(source.contextCompaction)
              ? this.#compaction.autoCompactAt(threadId, source.provider, usage.modelContextWindow)
              : null,
            usage.estimated === true,
            isAgentContextCategories(usage.categories) ? usage.categories : undefined,
          );
        else if (last?.totalTokens === null && windowAssumed) this.#compaction.showUnknownSize(threadId);
        else if (last?.totalTokens === null) this.#compaction.forgetUsage(threadId);
        return;
      }
      case "openbot/auto-compact-limit": {
        if (!threadId || !agentId || this.#conversation.openClientFor(threadId) !== source) return;
        this.#compaction.noteProviderLimit(threadId, source.autoCompactTokenLimit?.(threadId));
        return;
      }
      case "openbot/turn-continues": {
        const turnId = getString(params, "turnId") ?? "";
        const running = this.#runningTurns.get(turnId);
        if (!running) return;
        const origin = isRecord(params) && isString(params.continues) ? params.continues : null;
        const taskId = getString(params, "taskId");
        const hadIds = running.taskIds.length === running.continues.length;
        running.continues = origin !== null && running.continues.length > 0 ? [...running.continues, origin] : [];
        running.taskIds =
          origin !== null && taskId !== null && hadIds && running.continues.length > 0
            ? [...running.taskIds, taskId]
            : [];
        const report = getString(params, "report");
        if (origin !== null && report !== null && running.continues.length > 0)
          running.taskReports.set(origin, [...(running.taskReports.get(origin) ?? []), report]);
        else if (running.continues.length === 0) running.taskReports.clear();
        if (origin !== null)
          this.#noteSelfStartedOrigins(turnId, [...(this.#selfStartedOrigins.get(turnId)?.origins ?? []), origin]);
        return;
      }
      case "openbot/unread-steers": {
        const turnId = getString(params, "turnId");
        if (!threadId || !agentId || !turnId) return;
        yield* this.#requeueUnreadSteers(agentId, threadId, turnId, getArray(params, "unreadSteers").filter(isString));
        this.#hooks.scheduleDrain(agentId);
        return;
      }
      case "openbot/background-work": {
        if (!threadId || !agentId) return;
        const runs = isRecord(params) && params.running === true;
        if (runs)
          for (const turn of this.#runningTurns.values())
            if (turn.threadId === threadId && turn.client === source) turn.startedBackgroundWork = true;
        const waited = this.#waitingThreads.has(threadId);
        if (!runs && isRecord(params) && params.closed === true)
          this.#loseBackgroundWork(threadId, agentId, source, params.lost === true ? source : null);
        if (runs === waited) return;
        if (runs) this.#waitingThreads.set(threadId, { agentId, client: source, since: Date.now() });
        else this.#waitingThreads.delete(threadId);
        this.#hooks.emitRuntimeSnapshot();
        return;
      }
      case "openbot/context-compaction": {
        if (!threadId || !agentId || this.#conversation.openClientFor(threadId) !== source) return;
        const status = getString(params, "status");
        if (status !== "running" && status !== "completed" && status !== "failed" && status !== "stopped") return;
        // Fork (docs/fork/FEATURES.md #110): only a `/compact` turn counts as compacted (upstream #18511 marks
        // every running turn of the thread); a failed compaction unmarks it.
        if (status !== "running") this.#forkCompactCommandEnded(agentId, threadId, source, status === "completed");
        if (this.#compaction.requested(threadId)) {
          if (source.contextCompaction === "events" && status === "completed") this.#compaction.markCompacted(threadId);
          if (source.compactsOnDemand === true || source.contextCompaction === "events") return;
        }
        if (status === "stopped") {
          this.#compaction.clearRunningCompaction(threadId);
          return;
        }
        this.#compaction.observeCompaction(threadId, status, "none");
        if (status === "completed" && getString(params, "compactionId"))
          this.#countHandoffCompaction(agentId, threadId, source);
        return;
      }
      case "openbot/steer-read": {
        // Fork (docs/fork/FEATURES.md, "Long turns stay visible"): the read receipt of a steer.
        const deliveryId = getString(params, "clientUserMessageId");
        if (!agentId || !deliveryId || !this.#mailbox.noteSteerRead(deliveryId)) return;
        this.#mailboxSync.emitQueue(agentId);
        return;
      }
      case "openbot/model-call": {
        // Fork (docs/fork/FEATURES.md, "Long turns stay visible"): the trace counts the real requests.
        const turnId = getString(params, "turnId");
        if (turnId) this.#traces.countModelCall(turnId);
        return;
      }
      case "openbot/model-followed": {
        const from = getString(params, "from");
        const to = getString(params, "to");
        if (!threadId || !agentId || !from || !to || !isAgentModel(to)) return;
        if (this.#conversation.loadedClientFor(threadId) !== source) return;
        this.#hooks.followProviderModel(agentId, from, to);
        return;
      }
      case "openbot/prompt-suggestion": {
        const turnId = getString(params, "turnId");
        const text = getString(params, "text");
        if (!threadId || !agentId || !turnId || !text) return;
        if (this.#conversation.loadedClientFor(threadId) !== source) return;
        this.#promptSuggestions.received(threadId, turnId, text);
        return;
      }
      case "openbot/turn-progress": {
        const turnId = getString(params, "turnId");
        const detail = getString(params, "detail");
        if (!threadId || !agentId || !turnId || !detail || !this.#runningTurns.has(turnId)) return;
        if (this.#conversation.loadedClientFor(threadId) !== source) return;
        const retry = isRecord(params) && isTurnRetryWait(params.retry) ? params.retry : null;
        this.#emitTurnProgress(
          agentId,
          this.#conversation.publicThreadId(agentId, threadId),
          turnId,
          detail,
          agentStepActivity(getString(params, "activity") ?? undefined),
          null,
          retry,
          isRecord(params) && params.running === true,
        );
        return;
      }
      case "thread/closed":
        if (threadId && source.provider === "codex") this.#forgetCodexSession(threadId, source);
        return;
      case QUIET_TURN_EMPTY_ANSWER_METHOD: {
        const turnId = getString(params, "turnId");
        if (!threadId || !agentId || !turnId || !this.#runningTurns.has(turnId)) return;
        if (this.#conversation.loadedClientFor(threadId) !== source || this.#quietStops.has(turnId)) return;
        if (this.#quietEndTimers.has(turnId)) {
          this.#armQuietEnd(agentId, turnId, "emptyAnswer");
          return;
        }
        const detail = getString(params, "detail");
        if (detail)
          this.#emitTurnProgress(
            agentId,
            this.#conversation.publicThreadId(agentId, threadId),
            turnId,
            detail,
            null,
            null,
            null,
          );
        return;
      }
      case "thread/archived": {
        if (threadId && source.provider === "codex") this.#forgetCodexSession(threadId, source);
        if (threadId && this.#conversation.loadedClientFor(threadId) === source)
          this.#conversation.unloadThread(threadId);
        return;
      }
      case "account/rateLimits/updated": {
        this.#providers.applyPushedUsage(source, params);
        return;
      }
      case RATE_LIMIT_RETRY_METHOD: {
        const turnId = getString(params, "turnId");
        const message = getString(params, "message");
        if (!threadId || !agentId || !turnId || !message || !this.#runningTurns.has(turnId)) return;
        if (this.#conversation.loadedClientFor(threadId) !== source) return;
        const association = this.#turnAssociations.get(turnId);
        if (association) yield* Deferred.await(association).pipe(Effect.catch(() => Effect.void));
        this.#movesToBackupOnRetry(
          agentId,
          threadId,
          turnId,
          source.provider,
          message,
          "rate_limit",
          reportedRetryAfter(params),
        );
        return;
      }
      case USAGE_LIMIT_METHOD: {
        const turnId = getString(params, "turnId");
        const resetsAt = isRecord(params) && typeof params.resetsAt === "number" ? params.resetsAt : null;
        if (turnId && this.#runningTurns.has(turnId)) {
          this.#limitedTurns.set(turnId, resetsAt);
          this.#backupWaitTurns.delete(turnId);
          if (isRecord(params) && params.creditsRefused === true) this.#creditsRefusedTurns.add(turnId);
        }
        return;
      }
      case "model/rerouted": {
        if (
          agentId &&
          threadId &&
          source.provider === "codex" &&
          this.#conversation.loadedClientFor(threadId) === source
        )
          this.#noteReroute(agentId, params);
        return;
      }
      case "error":
      case "warning": {
        const error = getRecord(params, "error");
        const message = getString(params, "message") ?? getString(error, "message") ?? "";
        const reportedCause = isRecord(params) && isCauseCode(params.causeCode) ? params.causeCode : null;
        const causeCode = usageLimitCause(reportedCause ?? classifyFailure(error ?? message), message);
        if (
          notification.method === "warning" &&
          (isNonActionableCodexWarning(message) || (source.provider === "codex" && isCodexLiveSearchFallback(message)))
        ) {
          logger.info("A provider warning needs no action.", {
            provider: source.provider,
            message: this.#hooks.redactMcp(message),
          });
          return;
        }
        if (isRecord(params) && params.willRetry === true) {
          const retriedTurnId = getString(params, "turnId");
          if (agentId && threadId && retriedTurnId && source.provider === "codex")
            this.#noteRetriedAnswers(agentId, threadId, retriedTurnId);
          if (
            agentId &&
            threadId &&
            retriedTurnId &&
            this.#compaction.providerRetried(agentId, threadId, retriedTurnId)
          )
            return;
          const details = getString(error, "additionalDetails");
          this.#providerRetried(
            agentId,
            threadId,
            getString(params, "turnId"),
            source.provider,
            details ?? message,
            modelAtCapacity(error, details) ? CAPACITY_CAUSE : retryCause(error, details ?? message),
            modelAtCapacity(error, details),
            message,
          );
          return;
        }
        const errorTurnId = getString(params, "turnId");
        const retryAfter = reportedRetryAfter(params);
        if (
          notification.method === "error" &&
          causeCode === "empty_answer" &&
          agentId &&
          threadId &&
          errorTurnId &&
          this.#quietAfterNoUpdate(agentId, threadId, errorTurnId)
        ) {
          this.#quietEmptyAnswers.add(errorTurnId);
          logger.info("A quiet turn ended with no answer after its no-update call.", {
            agentId,
            turnId: errorTurnId,
            provider: source.provider,
          });
          return;
        }
        if (
          notification.method === "error" &&
          causeCode === "empty_answer" &&
          agentId &&
          errorTurnId &&
          (this.#answeredTeammateTurn(agentId, errorTurnId) || this.#unaskedTeammateTurn(agentId, errorTurnId))
        ) {
          this.#quietEmptyAnswers.add(errorTurnId);
          logger.info("A turn that answered its teammate requests ended with no text.", {
            agentId,
            turnId: errorTurnId,
            provider: source.provider,
          });
          return;
        }
        if (
          notification.method === "error" &&
          causeCode === "empty_answer" &&
          agentId &&
          errorTurnId &&
          this.#silentClosedWaitTurn(agentId, errorTurnId)
        ) {
          this.#quietEmptyAnswers.add(errorTurnId);
          logger.info("A turn for a closed wait ended quietly.", {
            agentId,
            turnId: errorTurnId,
            provider: source.provider,
          });
          return;
        }
        if (
          notification.method === "error" &&
          causeCode === "empty_answer" &&
          agentId &&
          errorTurnId &&
          this.#silentTaskReportTurn(agentId, errorTurnId)
        ) {
          this.#quietEmptyAnswers.add(errorTurnId);
          logger.info("A turn for a task report ended quietly.", {
            agentId,
            turnId: errorTurnId,
            provider: source.provider,
          });
          return;
        }
        const compactionRefused =
          notification.method === "error" &&
          isCodexRefusedCompaction(source.provider, message, getString(error, "codexErrorInfo"));
        if (
          compactionRefused ||
          (notification.method === "error" &&
            isCodexCompactionError(source.provider, message) &&
            isCodexSafetyBlock(source.provider, error))
        ) {
          logger.warn("The provider refused to compact a chat.", {
            agentId,
            provider: source.provider,
            message: shortenDiagnostic(this.#hooks.redactMcp(message)),
          });
          if (
            agentId &&
            threadId &&
            errorTurnId &&
            this.#noteRefusedCompaction(agentId, threadId, errorTurnId, source.provider, error)
          )
            return;
        }
        const accountSettingsFailure =
          notification.method === "error" && source.provider === "codex" && isCodexAccountSettingsFailure(message);
        if (accountSettingsFailure)
          logger.warn("Codex could not load the settings of its ChatGPT account.", {
            message: this.#hooks.redactMcp(message),
          });
        const workspaceCredits =
          notification.method === "error" && source.provider === "codex" ? codexWorkspaceCreditsText(message) : null;
        if (workspaceCredits !== null)
          logger.warn("ChatGPT reported that its workspace is out of credits.", {
            message: this.#hooks.redactMcp(message),
          });
        const shownMessage = accountSettingsFailure
          ? sourceText("error.provider.codexAccountSettingsUnreadable")
          : (workspaceCredits ?? message);
        const providerShownMessage = getString(params, "shownMessage");
        if (notification.method === "error" && errorTurnId && this.#runningTurns.has(errorTurnId)) {
          if (isRecord(params) && typeof params.retryAttempts === "number" && params.retryAttempts > 0)
            this.#noteGaveUpRetries(errorTurnId, Math.round(params.retryAttempts));
          this.#turnErrors.set(errorTurnId, shownMessage);
          if (providerShownMessage !== null)
            this.#shownTurnErrors.set(errorTurnId, { message: shownMessage, shown: providerShownMessage });
          this.#turnCauses.set(errorTurnId, causeCode);
          if (causeCode === "stalled" || (isRecord(params) && params.stoppedBy === "openbot"))
            this.#openBotStops.set(errorTurnId, openBotStopOf(params, causeCode));
          if (isRecord(params) && params.freshSession === true) this.#freshSessionTurns.add(errorTurnId);
          const failedTurn = this.#runningTurns.get(errorTurnId);
          if (failedTurn && isRecord(params) && params.credentialReplaced === true)
            failedTurn.credentialReplaced = true;
          if (
            isRecord(params) &&
            params.refusedRequest === true &&
            !(agentId && this.#hooks.mayFailOver(agentId, errorTurnId))
          )
            this.#refusedRequestTurns.add(errorTurnId);
          if (
            isCodexContextOverflow(source.provider, message, getString(error, "codexErrorInfo")) &&
            !(threadId && this.#compaction.isCompactionTurn(threadId, errorTurnId))
          ) {
            this.#contextFullTurns.add(errorTurnId);
            return;
          }
          if (compactionRefused) {
            this.#compactionRefusedTurns.add(errorTurnId);
            return;
          }
          if (
            refusedSessionFailure(source.provider, message) !== null ||
            this.#refusedRequestTurns.has(errorTurnId) ||
            (agentId !== undefined &&
              threadId !== null &&
              this.#endsOnStoppedImage(agentId, threadId, errorTurnId, message, causeCode))
          )
            return;
          if (
            isCodexSafetyBlock(source.provider, error) ||
            (source.provider === "claude" && isRecord(params) && params.contentBlocked === true)
          ) {
            this.#safetyBlockedTurns.set(errorTurnId, safetyBlock(source.provider, error));
            return;
          }
        }
        if (
          notification.method === "error" &&
          causeCode === "rate_limit" &&
          agentId &&
          errorTurnId !== null &&
          this.#runningTurns.has(errorTurnId) &&
          !this.#limitedTurns.has(errorTurnId)
        ) {
          const backupReadyAt = this.#hooks.backupReadyAt(agentId);
          if (backupReadyAt !== null) {
            this.#limitedTurns.set(errorTurnId, backupReadyAt);
            this.#backupWaitTurns.add(errorTurnId);
          }
        }
        const usageLimitError =
          error?.codexErrorInfo === "usageLimitExceeded" ||
          (isUsageLimitDiagnostic(message) &&
            ((source.provider !== "antigravity" &&
              source.provider !== "cursor" &&
              source.provider !== "opencode" &&
              source.provider !== "kimi" &&
              agentProviderDescriptor(source.provider).reportsUsage) ||
              isPlanLimitDiagnostic(message)));
        if (usageLimitError || (errorTurnId !== null && this.#limitedTurns.has(errorTurnId))) {
          if (usageLimitError && notification.method === "error" && errorTurnId)
            this.#backupWaitTurns.delete(errorTurnId);
          const planLimit =
            isPlanLimitDiagnostic(message) ||
            (error?.codexErrorInfo === "usageLimitExceeded" && !isBalanceDiagnostic(message));
          if (planLimit && notification.method === "error" && errorTurnId && this.#runningTurns.has(errorTurnId)) {
            const readsReset =
              agentProviderDescriptor(source.provider).reportsUsage && source.provider !== "antigravity";
            const resetDelayMs = providerResetDelayMs(readsReset ? "" : message, retryAfter.retryAfterMs);
            const namedReset =
              resetDelayMs === null ? null : Math.ceil((Date.now() + resetDelayMs + TEXT_RESET_MARGIN_MS) / 1_000);
            this.#limitedTurns.set(errorTurnId, this.#limitedTurns.get(errorTurnId) ?? namedReset);
          }
          let limitCause = forkUsageLimitCause(causeCode, message);
          // Fork (docs/fork/FEATURES.md #81) with upstream #18793: a balance-worded error with no reset in its text
          // ("usage balance exhausted") is a usage limit when the provider's usage shows a full window with a future
          // reset, so it moves to a backup like one. Else it stays billing and does not move.
          if (
            limitCause === "billing" &&
            notification.method === "error" &&
            agentId &&
            errorTurnId !== null &&
            this.#runningTurns.has(errorTurnId) &&
            isBalanceDiagnostic(message) &&
            providerResetDelayMs(message) === null &&
            (yield* this.#usageLimits.spentWindowReset(agentId, this.#hooks.turnModel(agentId, errorTurnId))) !== null
          )
            limitCause = "usage_limit";
          const context = {
            turnId: errorTurnId,
            provider: source.provider,
            model: agentId && errorTurnId ? this.#hooks.turnModel(agentId, errorTurnId) : null,
            causeCode: limitCause,
            severity: notification.method === "warning" ? ("warning" as const) : ("error" as const),
          };
          yield* this.#providers.refreshUsageAfterLimit(source);
          const runningLimit =
            notification.method === "error" &&
            agentId !== undefined &&
            errorTurnId !== null &&
            this.#runningTurns.has(errorTurnId);
          const creditsPassOver =
            runningLimit &&
            source.provider === "codex" &&
            error?.codexErrorInfo === "usageLimitExceeded" &&
            !planLimit &&
            isWorkspaceCreditsDiagnostic(message) &&
            this.#hooks.poolMovesOffAccount(agentId);
          if (creditsPassOver)
            yield* this.#markFailed(
              agentId,
              context.model,
              this.#hooks.turnAccount(agentId, errorTurnId),
              { message, context, quiet: true },
              null,
              this.#runningTurns.get(errorTurnId),
            );
          if (
            runningLimit &&
            !this.#limitedTurns.has(errorTurnId) &&
            this.#mayHoldError(agentId, errorTurnId, limitCause)
          ) {
            const link = accountLink(params);
            this.#failoverTurns.set(errorTurnId, {
              message,
              ...(providerShownMessage === null ? {} : { shownMessage: providerShownMessage }),
              context,
              quiet: true,
              ...retryAfter,
              ...(link ? { link } : {}),
            });
            return;
          }
          if (
            runningLimit &&
            !creditsPassOver &&
            !this.#limitedTurns.has(errorTurnId) &&
            this.#hooks.runsOnBackup(agentId, context.model)
          ) {
            const failure = { message, context, quiet: true, ...retryAfter };
            const run = this.#hooks.turnAccount(agentId, errorTurnId);
            yield* this.#markFailed(
              agentId,
              context.model,
              run,
              failure,
              yield* this.#spentWindowReset(agentId, context.model, run, failure),
              this.#runningTurns.get(errorTurnId),
            );
          }
          const held = planLimit || (errorTurnId !== null && this.#limitedTurns.has(errorTurnId));
          if (held && notification.method === "error" && errorTurnId && this.#runningTurns.has(errorTurnId)) {
            this.#heldTurnTexts.set(errorTurnId, shownMessage);
            logger.warn("A provider limit holds the agent's model.", {
              agentId,
              provider: source.provider,
              causeCode,
              backupWait: this.#backupWaitTurns.has(errorTurnId),
              reason: redactText(this.#hooks.redactMcp(shownMessage)),
            });
          }
          const taskId =
            !held && notification.method === "error" && agentId && threadId
              ? this.#taskForThread(agentId, threadId)
              : null;
          if (
            taskId === null &&
            !held &&
            notification.method === "error" &&
            agentId &&
            errorTurnId !== null &&
            this.#runningTurns.has(errorTurnId)
          ) {
            this.#hooks.emitError(
              "agent_error",
              workspaceCredits ?? providerShownMessage ?? message,
              agentId,
              context,
              accountLink(params),
            );
            return;
          }
          this.#hooks.emitFailure?.({ code: "agent_error", ...(agentId !== undefined ? { agentId } : {}), ...context });
          if (taskId !== null) this.#hooks.taskFailed(taskId, workspaceCredits ?? providerShownMessage ?? message);
          return;
        }
        const context = {
          causeCode,
          provider: source.provider,
          model: agentId && errorTurnId ? this.#hooks.turnModel(agentId, errorTurnId) : null,
          turnId: errorTurnId,
          severity: notification.method === "warning" ? ("warning" as const) : ("error" as const),
        };
        const link = notification.method === "error" ? accountLink(params) : undefined;
        if (
          notification.method === "error" &&
          agentId &&
          threadId &&
          errorTurnId !== null &&
          this.#runningTurns.has(errorTurnId) &&
          this.#observedCompactions.get(threadId) === errorTurnId &&
          COMPACTION_RETRY_CAUSES.has(context.causeCode) &&
          !(this.#runningTurns.get(errorTurnId)?.acted === false && this.#hooks.mayFailOver(agentId, errorTurnId))
        ) {
          logger.warn("A provider compaction failed.", {
            provider: source.provider,
            causeCode: context.causeCode,
            message: this.#hooks.redactMcp(message),
          });
          this.#holdCompactionFailure(errorTurnId, context, false, source);
          return;
        }
        const userErrorKind = notification.method === "error" ? classifyUserError(message) : null;
        const answerCutOff = userErrorKind === "cut-off";
        const processCutAnswer = isRecord(params) && params.answerCut === true;
        const streamDroppedAfterOutput =
          userErrorKind === "interrupted" &&
          source.provider === "codex" &&
          agentId !== undefined &&
          errorTurnId !== null &&
          this.#runningTurns.get(errorTurnId)?.produced === true &&
          !this.#mayHoldError(agentId, errorTurnId, context.causeCode);
        if (
          notification.method === "error" &&
          agentId &&
          errorTurnId !== null &&
          this.#runningTurns.has(errorTurnId) &&
          ((source.provider === "claude" && context.causeCode === "provider_exited") ||
            processCutAnswer ||
            answerCutOff ||
            streamDroppedAfterOutput)
        ) {
          const held = this.#compactionFailures.get(errorTurnId);
          const reason =
            held?.message ??
            (answerCutOff || streamDroppedAfterOutput ? message : sourceText("error.agent.answerCutOff"));
          if (!held) this.#compactionFailures.set(errorTurnId, { message: reason, context, exited: true });
          this.#turnErrors.set(errorTurnId, reason);
          return;
        }
        const runningFailure =
          notification.method === "error" &&
          agentId !== undefined &&
          errorTurnId !== null &&
          this.#runningTurns.has(errorTurnId);
        const passedOver =
          runningFailure &&
          POOL_PASS_OVER_CAUSES.has(context.causeCode) &&
          !isRefusedGeminiToken(source.provider, message) &&
          ((context.causeCode === "authentication" && this.#hooks.mayFailOver(agentId, errorTurnId)) ||
            this.#hooks.poolHasOtherAccount(agentId));
        if (passedOver)
          yield* this.#markFailed(
            agentId,
            context.model,
            this.#hooks.turnAccount(agentId, errorTurnId),
            { message, context, ...retryAfter },
            null,
            this.#runningTurns.get(errorTurnId),
          );
        const failoverCause =
          failsOver(context.causeCode, params, message) ||
          (context.causeCode === "stalled" && isRecord(params) && params.silentWithoutWork === true);
        if (
          notification.method === "error" &&
          agentId &&
          errorTurnId !== null &&
          this.#runningTurns.has(errorTurnId) &&
          failoverCause &&
          ((context.causeCode === "empty_answer" &&
            !(threadId && this.#compaction.isCompactionTurn(threadId, errorTurnId))) ||
            isRefusedGeminiToken(source.provider, message) ||
            this.#mayHoldError(agentId, errorTurnId, context.causeCode))
        ) {
          this.#failoverTurns.set(errorTurnId, {
            message: workspaceCredits === null ? shownMessage : message,
            ...(providerShownMessage === null ? {} : { shownMessage: providerShownMessage }),
            context,
            ...retryAfter,
            ...(link ? { link } : {}),
            ...(isRecord(params) && params.continuesAfterWork === true ? { continuesAfterWork: true as const } : {}),
          });
          return;
        }
        if (
          runningFailure &&
          !passedOver &&
          !this.#limitedTurns.has(errorTurnId) &&
          context.causeCode !== "empty_answer" &&
          failoverCause &&
          this.#hooks.runsOnBackup(agentId, context.model)
        )
          yield* this.#markFailed(
            agentId,
            context.model,
            this.#hooks.turnAccount(agentId, errorTurnId),
            { message, context, ...retryAfter },
            null,
            this.#runningTurns.get(errorTurnId),
          );
        if (notification.method === "warning" && userErrorMessage(message, "") === "") {
          logger.info("A provider warning has no text to show.", {
            provider: source.provider,
            message: this.#hooks.redactMcp(message),
          });
          this.#hooks.emitFailure?.({ code: "agent_warning", ...(agentId ? { agentId } : {}), ...context });
          return;
        }
        const taskId =
          notification.method === "error" && agentId && threadId ? this.#taskForThread(agentId, threadId) : null;
        const blockedBackups =
          notification.method === "error" && context.causeCode === "usage_limit" && agentId !== undefined
            ? this.#hooks.blockedBackups(agentId)
            : null;
        if (blockedBackups)
          logger.warn("A usage limit stopped an agent, and no backup model can take over.", {
            agentId,
            provider: source.provider,
            model: context.model,
            reason: blockedBackups,
            message: this.#hooks.redactMcp(message),
          });
        const shown = blockedBackups
          ? sourceText(BLOCKED_BACKUPS_TEXT[blockedBackups])
          : (providerShownMessage ?? shownMessage);
        if (taskId !== null) {
          this.#hooks.emitFailure?.({ code: "agent_error", ...(agentId ? { agentId } : {}), ...context });
          this.#hooks.taskFailed(taskId, shown);
        } else this.#hooks.emitError(`agent_${notification.method}`, shown, agentId, context, link);
      }
    }
  }).bind(this);

  #turnAnswers(snapshot: ConversationSnapshot, turnId: string): ConversationMessage[] {
    const held = [...(this.#heldQuietAnswers.get(turnId)?.values() ?? [])].map(({ message }) => message);
    return [...snapshot.messages.filter((message) => message.turnId === turnId), ...held];
  }

  #noteRetriedAnswers(agentId: string, threadId: string, turnId: string): void {
    if (!this.#runningTurns.has(turnId)) return;
    const snapshot = this.#conversation.ensureSnapshot(agentId, this.#conversation.publicThreadId(agentId, threadId));
    const lastItemId = this.#lastTurnItems.get(turnId);
    const answer = this.#turnAnswers(snapshot, turnId).find(
      (message) => message.id === lastItemId && (isReplyAnswer(message) || isCutAnswer(message)),
    );
    if (!answer) return;
    this.#retriedAnswers.set(turnId, (this.#retriedAnswers.get(turnId) ?? new Set<string>()).add(answer.id));
  }

  isFailedAttempt(messageId: string): boolean {
    return this.#failedAttempts.has(messageId);
  }

  #forgetRetries(turnId: string): void {
    this.#retriedAnswers.delete(turnId);
    for (const [messageId, attemptTurnId] of this.#failedAttempts)
      if (attemptTurnId === turnId) this.#failedAttempts.delete(messageId);
  }

  #dropRetriedAnswers(agentId: string, snapshot: ConversationSnapshot, turnId: string, replacementId: string): void {
    const retried = this.#retriedAnswers.get(turnId);
    if (!retried || (retried.size === 1 && retried.has(replacementId))) return;
    this.#retriedAnswers.delete(turnId);
    const threadId = snapshot.threadId;
    const replaced = this.#turnAnswers(snapshot, turnId)
      .filter(
        (answer) =>
          answer.id !== replacementId && retried.has(answer.id) && (isReplyAnswer(answer) || isCutAnswer(answer)),
      )
      .map((answer) => answer.id);
    if (!threadId || replaced.length === 0) return;
    this.#deltas.flushTurn(turnId);
    const held = this.#heldQuietAnswers.get(turnId);
    for (const id of replaced) held?.delete(id);
    const revision = this.#store.database.persistConversationChanges({
      agentId,
      threadId,
      activeTurnId: snapshot.activeTurnId,
      changedMessages: snapshot.messages.filter((message) => message.id === replacementId),
      deletedMessageIds: replaced,
      eventType: "conversation.retried-answer-replaced",
      detail: { turnId, messageIds: replaced },
    });
    for (let index = snapshot.messages.length - 1; index >= 0; index -= 1)
      if (replaced.includes(snapshot.messages[index]?.id ?? "")) snapshot.messages.splice(index, 1);
    for (const id of replaced) this.#conversation.forgetDeletedMessage(agentId, threadId, id, revision);
    snapshot.revision = Math.max(snapshot.revision, revision);
  }

  #providerRetried(
    agentId: string | null | undefined,
    threadId: string | null | undefined,
    turnId: string | null,
    provider: AgentClient["provider"],
    message: string,
    causeCode: CauseCode,
    atCapacity: boolean,
    retryText: string,
  ): void {
    if (!agentId || !threadId || !turnId || !this.#runningTurns.has(turnId)) return;
    if (this.#failoverTurns.get(turnId)?.movesToBackup) return;
    const attempts = (this.#turnRetries.get(turnId) ?? 0) + 1;
    this.#turnRetries.set(turnId, attempts);
    logger.info("A provider retries a request.", {
      provider,
      attempts,
      atCapacity,
      causeCode,
      message: shortenDiagnostic(this.#hooks.redactMcp(message)),
      usedPercent: this.#compaction.usedPercent(threadId),
    });
    if (atCapacity) {
      if (this.#capacityNotices.has(turnId)) return;
      this.#capacityNotices.add(turnId);
      if (this.#movesToBackupOnRetry(agentId, threadId, turnId, provider, message, CAPACITY_CAUSE)) return;
    } else {
      this.#showRetryWait(agentId, threadId, turnId, provider, retryText, causeCode);
      if (attempts < RETRY_NOTICE_ATTEMPTS || this.#retryNotices.has(turnId)) return;
      this.#retryNotices.add(turnId);
    }
    this.#deltas.flushTurn(turnId);
    const compacts = !atCapacity && this.#compaction.retrying(threadId);
    const percent = this.#compaction.usedPercent(threadId);
    this.#hooks.emitError(
      "agent_warning",
      atCapacity
        ? sourceText("error.backend.providerModelAtCapacity")
        : compacts && percent !== null
          ? sourceText("error.backend.providerRetryingLargeContext", {
              attempts: String(attempts),
              percent: String(percent),
            })
          : sourceText(retryNotice(causeCode), { attempts: String(attempts) }),
      agentId,
      {
        provider,
        model: this.#hooks.turnModel(agentId, turnId),
        turnId,
        severity: "warning",
        causeCode,
      },
    );
  }

  #noteReroute(agentId: string, params: unknown): void {
    const fromModel = getString(params, "fromModel");
    const toModel = getString(params, "toModel");
    if (!fromModel || !toModel || fromModel === toModel) return;
    const cyber = getString(params, "reason") === CODEX_CYBER_REROUTE;
    this.#hooks.emitError(
      "agent_warning",
      sourceText(cyber ? "error.backend.providerModelReroutedCyber" : "error.backend.providerModelRerouted", {
        fromModel,
        toModel,
      }),
      agentId,
      { provider: "codex", model: toModel, turnId: getString(params, "turnId"), severity: "warning" },
      cyber ? OPENAI_CYBER_ACCESS_URL : undefined,
    );
  }

  #showRetryWait(
    agentId: string,
    threadId: string,
    turnId: string,
    provider: AgentClient["provider"],
    retryText: string,
    causeCode: CauseCode,
  ): void {
    const running = this.#runningTurns.get(turnId);
    if (!running) return;
    const now = Date.now();
    const startedAt = running.openRetry?.startedAt ?? now;
    const counts = RETRY_COUNTS.exec(retryText);
    const wait = counts
      ? { attempt: Number(counts[1]), maxAttempts: Number(counts[2]), nextAttemptAt: now, startedAt }
      : null;
    const retry = wait && isTurnRetryWait(wait) ? wait : null;
    const detail = retryStatus(causeCode, agentProviderName(provider), retry);
    this.#emitTurnProgress(
      agentId,
      this.#conversation.publicThreadId(agentId, threadId),
      turnId,
      detail,
      null,
      null,
      retry,
    );
    running.openRetry = { startedAt, detail, wait: retry };
  }

  #clearRetryWait(agentId: string, threadId: string, turnId: string): void {
    const running = this.#runningTurns.get(turnId);
    if (!running?.openRetry) return;
    delete running.openRetry;
    this.#emitTurnProgress(
      agentId,
      this.#conversation.publicThreadId(agentId, threadId),
      turnId,
      sourceText("status.provider.retryRecovered", { provider: agentProviderName(running.client.provider) }),
    );
  }

  #movesToBackupOnRetry(
    agentId: string,
    threadId: string,
    turnId: string,
    provider: AgentClient["provider"],
    message: string,
    causeCode: CauseCode,
    retryAfter: { retryAfterMs?: number } = {},
  ): boolean {
    const running = this.#runningTurns.get(turnId);
    const model = this.#hooks.turnModel(agentId, turnId);
    const failedKey = this.#usageLimits.failureKey(agentId, model, this.#hooks.turnAccount(agentId, turnId));
    const deliveries = this.#mailbox.findDeliveriesByTurn(agentId, turnId);
    if (
      // Fork (docs/fork/FEATURES.md #81): backup models switch only at a usage limit, not at capacity.
      !forkSwitchesToBackup(CAPACITY_CAUSE) ||
      running === undefined ||
      failedKey === null ||
      deliveries.length === 0 ||
      this.#limitedTurns.has(turnId) ||
      this.#failoverTurns.has(turnId) ||
      this.#observedCompactions.get(threadId) === turnId ||
      this.#compaction.isCompactionTurn(threadId, turnId) ||
      this.#channelTask(this.#conversation.publicThreadId(agentId, threadId), deliveries) ||
      deliveries.some(({ delivery }) => this.#failoverRetries.get(delivery.id)?.has(failedKey)) ||
      this.#hooks.turnStopped(agentId, this.#taskForThread(agentId, threadId), turnId) ||
      !this.#hooks.mayFailOver(agentId, turnId)
    )
      return false;
    const atCapacity = causeCode === CAPACITY_CAUSE;
    logger.info("A provider retries a model request, so OpenBot moves the turn to a backup model.", {
      provider,
      model,
      causeCode,
    });
    this.#turnErrors.set(turnId, message);
    this.#turnCauses.set(turnId, causeCode);
    this.#failoverTurns.set(turnId, {
      message,
      context: { causeCode, provider, model, turnId, severity: "error" },
      movesToBackup: true,
      ...retryAfter,
    });
    this.#openBotStops.set(turnId, atCapacity ? "capacity" : "rateLimit");
    Effect.runFork(
      running.client.request("turn/interrupt", { threadId, turnId }, decodeRecordResponse).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            if (!this.#dropCapacityHandOff(turnId) || !this.#runningTurns.has(turnId)) return;
            logger.warn("OpenBot could not stop a turn for a backup model, so the provider tries again.", {
              provider,
              causeCode,
              error,
            });
            if (!atCapacity) return;
            this.#hooks.emitError("agent_warning", sourceText("error.backend.providerModelAtCapacity"), agentId, {
              provider,
              model,
              turnId,
              severity: "warning",
              causeCode: CAPACITY_CAUSE,
            });
          }),
        ),
      ),
    );
    return true;
  }

  #dropCapacityHandOff(turnId: string): boolean {
    if (!this.#failoverTurns.get(turnId)?.movesToBackup) return false;
    this.forgetOpenBotStop(turnId);
    this.#failoverTurns.delete(turnId);
    this.#turnErrors.delete(turnId);
    this.#shownTurnErrors.delete(turnId);
    this.#turnCauses.delete(turnId);
    this.#refusedRequestTurns.delete(turnId);
    return true;
  }

  requestNoUpdate(
    agentId: string,
    threadId: string,
    turnId: string,
    channelRun = false,
  ): "quiet" | "shown" | "unanswered" | null {
    if (this.#questionedFailures.has(turnId)) return "shown";
    if (channelRun) {
      this.#quietChannelTurns.add(turnId);
      if (this.#reportedFailures.has(turnId)) return "shown";
      this.#armQuietEnd(agentId, turnId);
      return "quiet";
    }
    const deliveries = this.#mailbox.findDeliveriesByTurn(agentId, turnId);
    const running = this.#runningTurns.get(turnId);
    if (
      this.#continuesQuietTurns(running, deliveries) ||
      this.#quietResultTurn(this.#threadSnapshot(agentId, threadId), turnId, deliveries)
    ) {
      this.#noUpdateTurns.add(turnId);
      if (this.#reportedFailures.has(turnId)) return "shown";
      this.#armQuietEnd(agentId, turnId);
      return "quiet";
    }
    if (this.#ownTaskReports(deliveries)) return "shown";
    if (deliveries.length === 0 && running?.unprompted && running.continues.length > 0) return "shown";
    if (
      !deliveries.some(
        ({ delivery }) =>
          delivery.sender.kind === "routine" ||
          quietTeammateDelivery(delivery, this.#followsUpOwnAnswer) ||
          teammateRequest(delivery, this.#followsUpOwnAnswer) ||
          this.#continuesQuietRun(delivery),
      )
    )
      return null;
    this.#noUpdateTurns.add(turnId);
    if (this.#reportedFailures.has(turnId)) return "shown";
    if (this.#quietRoutineTurn(agentId, threadId, deliveries, true)) {
      this.#armQuietEnd(agentId, turnId);
      return "quiet";
    }
    return this.#quietRoutineTurn(agentId, threadId, deliveries, true, () => true) ? "unanswered" : "shown";
  }

  #quietAfterNoUpdate(agentId: string, threadId: string, turnId: string): boolean {
    const running = this.#runningTurns.get(turnId);
    if (!running || this.#reportsFailure(turnId)) return false;
    if (this.#quietChannelTurns.has(turnId)) return true;
    if (!this.#noUpdateTurns.has(turnId)) return false;
    const deliveries = this.#mailbox.findDeliveriesByTurn(agentId, turnId);
    return (
      this.#continuesQuietTurns(running, deliveries) ||
      this.#quietRoutineTurn(agentId, threadId, deliveries, true) ||
      this.#quietResultTurn(this.#threadSnapshot(agentId, threadId), turnId, deliveries)
    );
  }

  #answeredTeammateTurn(agentId: string, turnId: string): boolean {
    if (!this.#runningTurns.has(turnId) || this.#reportsFailure(turnId)) return false;
    const deliveries = this.#mailbox.findDeliveriesByTurn(agentId, turnId);
    return deliveries.length > 0 && this.#answeredEachTeammateRequest(deliveries);
  }

  #answeredEachTeammateRequest(deliveries: readonly DeliveryContext[]): boolean {
    return deliveries.every(
      ({ delivery }) =>
        teammateRequest(delivery, this.#followsUpOwnAnswer) && this.#mailbox.hasOwnReplyFrom(delivery.id),
    );
  }

  #placeholderRule(
    running: RunningTurn | undefined,
    deliveries: readonly DeliveryContext[],
  ): ((text: string) => boolean) | null {
    if (selfStartedTurn(running, deliveries)) return isNoResponseRequestedAnswer;
    if (!deliveries.some(({ delivery }) => delivery.sender.kind === "agent")) return null;
    if (this.#answeredEachTeammateRequest(deliveries)) return (text) => hasNoWords(text) || isFillerAnswer(text);
    if (deliveries.every(({ delivery }) => teammateUpdate(delivery)))
      return (text) => hasNoWords(text) || isNoResponseRequestedAnswer(text);
    return hasNoWords;
  }

  #unaskedTeammateTurn(agentId: string, turnId: string): boolean {
    if (!this.#runningTurns.has(turnId) || this.#reportsFailure(turnId)) return false;
    const deliveries = this.#mailbox.findDeliveriesByTurn(agentId, turnId);
    return deliveries.length > 0 && deliveries.every((delivery) => this.#endsWithoutReply(agentId, delivery));
  }

  #endsWithoutReply(agentId: string, context: DeliveryContext): boolean {
    return isNoReplyNote(context.delivery) || this.#unaskedTeammateMessage(agentId, context);
  }

  #unaskedTeammateMessage(agentId: string, { delivery, channelId }: DeliveryContext): boolean {
    return (
      channelId === undefined &&
      delivery.sender.kind === "agent" &&
      teammateRequest(delivery, this.#followsUpOwnAnswer) &&
      this.#mailbox.isFirstRequestSinceAsked(agentId, delivery.sender.agentId, delivery.messageId)
    );
  }

  #continuesQuietTurns(
    running: Pick<RunningTurn, "threadId" | "continues" | "taskIds"> | undefined,
    deliveries: readonly DeliveryContext[],
  ): boolean {
    const continues = running?.continues;
    if (deliveries.length > 0 || continues === undefined || continues.length === 0) return false;
    const pairedIds = running !== undefined && running.taskIds.length === continues.length;
    return continues.every(
      (origin, index) =>
        this.#quietTurns.has(origin) ||
        this.#followUpTurns.has(origin) ||
        (pairedIds && this.#reportedTasks.has(reportedTaskKey(running.threadId, origin, running.taskIds[index] ?? ""))),
    );
  }

  #armQuietEnd(agentId: string, turnId: string, trigger: "noUpdate" | "emptyAnswer" = "noUpdate"): void {
    const armed = this.#quietEndTimers.get(turnId);
    if (armed) {
      if (this.#quietRepeats.has(turnId)) return;
      this.#quietRepeats.add(turnId);
      clearTimeout(armed);
    }
    const repeated = armed !== undefined;
    const quietFor = repeated ? 0 : QUIET_END_MS;
    let calledAt = Date.now();
    const check = () => {
      this.#quietEndTimers.delete(turnId);
      const running = this.#runningTurns.get(turnId);
      if (!running || this.#quietStops.has(turnId)) return;
      const { client, threadId } = running;
      if (
        !this.#quietAfterNoUpdate(agentId, threadId, turnId) ||
        this.#hooks.turnStopped(agentId, this.#taskForThread(agentId, threadId), turnId)
      )
        return;
      if (this.#stopKillsBackgroundWork(client, threadId)) {
        calledAt = Date.now();
        wait(QUIET_END_MS);
        return;
      }
      const silentFor = Date.now() - Math.max(calledAt, running.lastEventAt);
      if (running.openTools.size > 0 || this.#attention.hasAttentionForTurn(threadId, turnId)) {
        wait(repeated ? QUIET_REPEAT_POLL_MS : QUIET_END_MS);
        return;
      }
      const sinceCall = Date.now() - calledAt;
      if (silentFor < quietFor && sinceCall < QUIET_END_MAX_MS) {
        wait(Math.min(quietFor - silentFor, QUIET_END_MAX_MS - sinceCall));
        return;
      }
      const end = () => {
        this.#quietStops.add(turnId);
        logger.info(
          trigger === "emptyAnswer"
            ? "A quiet turn got an empty model reply after its no-update call; OpenBot ends it."
            : repeated
              ? "A quiet turn called the no-update tool again; OpenBot ends it."
              : silentFor < quietFor
                ? "A quiet turn did not end in time after its no-update call; OpenBot ends it."
                : "A quiet turn sent nothing after its no-update call; OpenBot ends it.",
          { agentId, turnId, provider: client.provider },
        );
        this.#interruptForOpenBot(client, threadId, turnId, "quiet");
      };
      if (!client.holdsBackgroundWork) {
        end();
        return;
      }
      // Fork (docs/fork/FEATURES.md #83): a Claude stop ends every background subagent of the session
      // (the CLI kills its non-durable tasks on each `interrupt`), and Codex ends background terminals.
      // Zita, 20 Nov 2026: a teammate update's second no-update call stopped her turn at 18:21:23 and
      // killed 8 subagents; the CLI told her "stopped by the user". While the session holds background
      // work, the turn ends by itself. A failed check stops the turn as before: a provider without the
      // check (a Codex app-server that lacks `thread/backgroundTerminals/list`) must not loop on.
      const decide = (held: boolean) => {
        if (!this.#runningTurns.has(turnId) || this.#quietStops.has(turnId) || this.#quietEndTimers.has(turnId)) return;
        if (!held) {
          end();
          return;
        }
        if (!this.#quietKeptForBackground.has(turnId)) {
          this.#quietKeptForBackground.add(turnId);
          logger.info("A quiet turn holds background work; OpenBot lets the turn end by itself.", {
            agentId,
            turnId,
            provider: client.provider,
          });
        }
        wait(QUIET_END_MS);
      };
      Effect.runFork(
        Effect.result(client.holdsBackgroundWork(threadId)).pipe(
          Effect.map((background) => Result.isSuccess(background) && background.success),
          Effect.tap((held) => Effect.sync(() => decide(held))),
        ),
      );
    };
    const wait = (ms: number) => {
      const timer = setTimeout(check, ms);
      timer.unref?.();
      this.#quietEndTimers.set(turnId, timer);
    };
    wait(quietFor);
  }

  #waitsOnOwnSubagent(agentId: string, threadId: string, running: RunningTurn | undefined): Effect.Effect<boolean> {
    const work = this.#waitingThreads.get(threadId);
    if (running === undefined || work?.agentId !== agentId || work.client !== running.client)
      return Effect.succeed(false);
    return (running.client.waitsOnBackgroundSubagent?.(threadId) ?? Effect.succeed(false)).pipe(
      Effect.orElseSucceed(() => false),
    );
  }

  #stopKillsBackgroundWork(client: AgentClient, threadId: string): boolean {
    return client.provider === "claude" && this.#waitingThreads.get(threadId)?.client === client;
  }

  #clearQuietEnd(turnId: string): void {
    const timer = this.#quietEndTimers.get(turnId);
    if (timer) clearTimeout(timer);
    this.#quietEndTimers.delete(turnId);
    this.#quietStops.delete(turnId);
    this.#quietRepeats.delete(turnId);
    this.#quietKeptForBackground.delete(turnId);
  }

  quietChannelTurn(turnId: string): boolean {
    return this.#quietChannelTurns.has(turnId) && !this.#reportsFailure(turnId);
  }

  channelNote(turnId: string, messageId: string): "result" | "pending" | "running" | null {
    if (this.#channelResultNotes.get(turnId)?.has(messageId)) return "result";
    const running = this.#runningTurns.get(turnId);
    if (!running) return null;
    return running.narration === messageId && !running.narrationStepKnown ? "pending" : "running";
  }

  #keepChannelResultNote(turnId: string, messageId: string): void {
    const notes = this.#channelResultNotes.get(turnId);
    if (notes) {
      notes.add(messageId);
      return;
    }
    this.#channelResultNotes.set(turnId, new Set([messageId]));
    if (this.#channelResultNotes.size > ENDED_TURN_LIMIT) {
      const [oldest] = this.#channelResultNotes.keys();
      if (oldest !== undefined) this.#channelResultNotes.delete(oldest);
    }
  }

  keepChannelTurnAnswers(turnId: string): void {
    this.#quietChannelTurns.delete(turnId);
  }

  reportRoutineFailure(
    agentId: string,
    turnId: string,
    reason: string,
    channelRun: boolean,
    alreadyAsked: boolean,
  ): RoutineFailureReport | null {
    const deliveries = this.#mailbox.findDeliveriesByTurn(agentId, turnId);
    if (!channelRun && !deliveries.some(({ delivery }) => delivery.sender.kind === "routine")) return null;
    if (!alreadyAsked && !this.#reportsFailure(turnId)) {
      this.#questionedFailures.set(turnId, reason);
      this.#noUpdateTurns.delete(turnId);
      this.#quietChannelTurns.delete(turnId);
      return "questioned";
    }
    this.#reportedFailures.set(turnId, reason);
    return "failed";
  }

  #reportsFailure(turnId: string): boolean {
    return this.#reportedFailures.has(turnId) || this.#questionedFailures.has(turnId);
  }

  #quietRoutineTurn(
    agentId: string,
    threadId: string | null,
    deliveries: readonly DeliveryContext[],
    noUpdateCalled = false,
    answered: (delivery: QueueDelivery) => boolean = () => false,
  ): boolean {
    const publicThreadId = threadId === null ? null : this.#conversation.publicThreadId(agentId, threadId);
    return (
      deliveries.length > 0 &&
      (!this.#conversation.isExecutionThread(publicThreadId) ||
        (publicThreadId !== null && this.#hooks.isRoutineThread(publicThreadId))) &&
      deliveries.every(
        ({ delivery }) =>
          (teammateRequest(delivery, this.#followsUpOwnAnswer) && answered(delivery)) ||
          this.#quietTeammateTurnDelivery(delivery) ||
          (delivery.sender.kind === "routine" && this.#hooks.quietRoutineDelivery(delivery.id)) ||
          (noUpdateCalled && this.#continuesQuietRun(delivery)),
      )
    );
  }

  #threadSnapshot(agentId: string, threadId: string): ConversationSnapshot {
    return this.#conversation.ensureSnapshot(agentId, this.#conversation.publicThreadId(agentId, threadId));
  }

  #quietResultTurn(snapshot: ConversationSnapshot, turnId: string, deliveries: readonly DeliveryContext[]): boolean {
    return (
      this.#resultsAfterAnswer(snapshot, turnId, deliveries) ||
      this.#channelReturnTurn(snapshot, deliveries) ||
      this.#skippableTaskReports(deliveries)
    );
  }

  #channelReturnTurn(snapshot: ConversationSnapshot, deliveries: readonly DeliveryContext[]): boolean {
    return (
      deliveries.length > 0 &&
      !this.#conversation.isExecutionThread(snapshot.threadId) &&
      deliveries.every(({ delivery }) => this.#mailbox.isChannelReturn(delivery))
    );
  }

  #resultsAfterAnswer(snapshot: ConversationSnapshot, turnId: string, deliveries: readonly DeliveryContext[]): boolean {
    if (deliveries.length === 0 || deliveries.some(({ channelId }) => channelId !== undefined)) return false;
    if (this.#conversation.channelForThread(snapshot.threadId) !== null) return false;
    return deliveries.every(({ delivery }) => {
      const request = this.#mailbox.ownRequestOfResult(delivery);
      if (request === null || !snapshot.messages.some((message) => message.turnId === request.turnId)) return false;
      const requestedAt = Date.parse(request.createdAt);
      return snapshot.messages.some(
        (message) =>
          message.turnId !== undefined &&
          message.turnId !== request.turnId &&
          message.turnId !== turnId &&
          Date.parse(message.createdAt) > requestedAt &&
          isAgentAnswer(message) &&
          this.#tookTeammateResult(snapshot.agentId, message.turnId),
      );
    });
  }

  #tookTeammateResult(agentId: string, turnId: string): boolean {
    return this.#mailbox
      .completedDeliveriesOfTurn(agentId, turnId)
      .some(({ delivery }) => this.#mailbox.ownRequestOfResult(delivery) !== null);
  }

  #routineRequest(delivery: QueueDelivery): string | undefined {
    const requestId = answeredRequestId(delivery);
    return requestId
      ? this.#mailbox.routineDeliveryOfRequest(delivery.recipientAgentId, requestId)?.delivery.id
      : undefined;
  }

  #routineReplySource(deliveries: readonly DeliveryContext[]): string | undefined {
    const sources = new Set(deliveries.map(({ delivery }) => this.#routineRequest(delivery)));
    return sources.size === 1 ? sources.values().next().value : undefined;
  }

  #continuesQuietRun(delivery: DeliveryContext["delivery"]): boolean {
    const deliveryId = this.#routineRequest(delivery);
    return deliveryId !== undefined && this.#hooks.quietRoutineDelivery(deliveryId);
  }

  #quietTeammateTurnDelivery(delivery: QueueDelivery): boolean {
    return quietTeammateTurnDelivery(
      delivery,
      (request) => this.#mailbox.hasOwnReplyFrom(request.id),
      this.#followsUpOwnAnswer,
    );
  }

  readonly #followsUpOwnAnswer = (delivery: QueueDelivery): boolean => this.#mailbox.followsUpOwnAnswer(delivery);

  readonly #completeTurn = Effect.fn("TurnLifecycle.completeTurn")(
    function* (
      this: TurnLifecycle,
      agentId: string,
      threadId: string,
      turnId: string,
      status: string,
      preRemovedRunning?: RunningTurn,
    ) {
      const lowMemoryStop = this.#providerExitTurns.get(turnId) ?? null;
      const providerExited = this.#providerExitTurns.delete(turnId);
      if (this.#completingTurns.has(turnId) || this.#endedTurns.has(turnId)) return;
      this.#releaseQuietAnswers(turnId);
      const running = preRemovedRunning ?? this.#runningTurns.get(turnId);
      this.#runningTurns.delete(turnId);
      this.#markEnded(turnId);
      this.#completingTurns.add(turnId);
      const forkRestart = this.#forkRestarts.get(turnId);
      this.#forkRestarts.delete(turnId);
      this.#keepStopNote(agentId, threadId, turnId, status);
      const userDeclined = this.#attention.takeUserDecline(agentId, threadId);
      const toolOutcomes = this.#traces.toolOutcomes(turnId);
      const trace = this.#finishTrace(
        agentId,
        turnId,
        status,
        running?.sentAt ?? null,
        running?.start?.session ?? null,
      );
      this.#showFinishedReplies(this.#replyMask.finishTurn(turnId));
      const noUpdateSteps = this.#noUpdateSteps.get(turnId);
      this.#noUpdateSteps.delete(turnId);
      const noUpdateCalled = this.#noUpdateTurns.delete(turnId);
      const taskStarted = this.#taskStartTurns.delete(turnId);
      const planMark = this.#turnPlanMarks.get(turnId);
      this.#turnPlanMarks.delete(turnId);
      const quietChannelRun = this.#quietChannelTurns.has(turnId);
      this.#quietEmptyAnswers.delete(turnId);
      this.#clearQuietEnd(turnId);
      const confirmedFailure = this.#reportedFailures.get(turnId);
      this.#reportedFailures.delete(turnId);
      const questionedFailure = this.#questionedFailures.get(turnId);
      this.#questionedFailures.delete(turnId);
      if (questionedFailure !== undefined && status !== "completed") this.#hooks.routineRunFailed?.(turnId);
      if (running) {
        this.#keepTurnTiming(turnId, running);
        logger.info("A turn finished.", {
          provider: running.client.provider,
          model: this.#hooks.turnModel(agentId, turnId),
          status,
          waitMs: running.sentAt === null ? null : Math.max(0, running.startedAt - running.sentAt),
          firstOutputMs: running.firstOutputAt === null ? null : running.firstOutputAt - running.startedAt,
          durationMs: Date.now() - running.startedAt,
        });
      }
      const reportedError = this.#turnErrors.get(turnId);
      const shownError = this.#shownTurnErrors.get(turnId);
      this.#shownTurnErrors.delete(turnId);
      this.#turnErrors.delete(turnId);
      const failureCause = this.#turnCauses.get(turnId);
      this.#turnCauses.delete(turnId);
      const needsFreshSession = this.#freshSessionTurns.delete(turnId);
      const refusedRequest = this.#refusedRequestTurns.delete(turnId);
      this.#turnRetries.delete(turnId);
      this.#forgetRetries(turnId);
      this.#lastTurnItems.delete(turnId);
      this.#capacityNotices.delete(turnId);
      this.#retryNotices.delete(turnId);
      const imageLimitChat = this.#imageLimitChat(agentId, threadId, turnId);
      const imageLimitRepeated =
        imageLimitChat !== null && this.#imageLimitedChats.get(imageLimitChat.key) === imageLimitChat.model;
      const contextFull = this.#contextFullTurns.delete(turnId) && running !== undefined && status === "failed";
      const compactionRefused =
        this.#compactionRefusedTurns.delete(turnId) && running !== undefined && status === "failed";
      const knownRefusal = contextFull
        ? sourceText("error.provider.codexContextFull", { provider: agentProviderName("codex") })
        : compactionRefused
          ? sourceText("error.provider.codexCompactionRefused", { provider: agentProviderName("codex") })
          : running !== undefined &&
              status === "failed" &&
              reportedError !== undefined &&
              reportedError !== running.promptBlock
            ? refusedSessionFailure(
                running.client.provider,
                reportedError,
                {
                  contextWindow: running.client.contextWindow?.(threadId) ?? null,
                  localServer: running.client.servesLocalModel?.(threadId) ?? false,
                },
                imageLimitRepeated,
              )
            : null;
      const cancelledImageFailure =
        knownRefusal === null &&
        running !== undefined &&
        status === "failed" &&
        reportedError !== undefined &&
        reportedError !== running.promptBlock
          ? this.#cancelledImageRequest(agentId, turnId, running.client.provider, reportedError)
          : null;
      const earlierImageFailure =
        knownRefusal === null &&
        status === "failed" &&
        reportedError !== undefined &&
        this.#stopsOnEarlierImage(agentId, threadId, turnId, running, reportedError)
          ? sourceText("error.provider.opencodeInputRefused")
          : null;
      const generalRefusal =
        refusedRequest &&
        running !== undefined &&
        status === "failed" &&
        reportedError !== undefined &&
        reportedError !== running.promptBlock
          ? refusedRequestFailure(reportedError)
          : null;
      const refusedFailure = knownRefusal ?? cancelledImageFailure ?? earlierImageFailure ?? generalRefusal;
      const refused = running !== undefined && refusedFailure !== null;
      const refusedFiles = refusesUnreadableFile(running?.client.provider, refusedFailure)
        ? (running?.readFiles ?? [])
        : [];
      if (status === "completed") this.#hooks.forgetRefusedFiles(agentId, threadId);
      const block = this.#safetyBlockedTurns.get(turnId);
      this.#safetyBlockedTurns.delete(turnId);
      const safetyFailure = block
        ? yield* this.#dropSafetyBlockedTurn(
            block,
            agentId,
            running?.acted === false && !running.carriedHistory && !block.inCompaction ? running.client : null,
            threadId,
            turnId,
            reportedError ?? "",
          )
        : null;
      const limited = status === "failed" && this.#limitedTurns.has(turnId);
      const resetsAt = this.#limitedTurns.get(turnId) ?? null;
      this.#limitedTurns.delete(turnId);
      const backupWait = this.#backupWaitTurns.delete(turnId);
      const heldText = this.#heldTurnTexts.get(turnId) ?? null;
      this.#heldTurnTexts.delete(turnId);
      const creditsRefused = this.#creditsRefusedTurns.delete(turnId);
      const failover = this.#failoverTurns.get(turnId);
      this.#failoverTurns.delete(turnId);
      const compactionFailure = this.#compactionFailures.get(turnId);
      this.#compactionFailures.delete(turnId);
      this.#deltas.flushTurn(turnId);
      yield* this.#images.waitForOperations(threadId, turnId);
      const association = this.#turnAssociations.get(turnId);
      if (association) yield* Deferred.await(association).pipe(Effect.catch(() => Effect.void));
      const memoryStatus = this.#unansweredChannelTurns.delete(turnId) ? "completed" : status;
      const memoryChanges = this.#memories.finishTurn(turnId, memoryStatus).get(agentId) ?? [];
      yield* this.#store.studioHistory.finishTurn(agentId, turnId);
      const workspace = this.#store.get(agentId)?.workspacePath;
      const instructionsChange = yield* this.#instructions.finishTurn(agentId, turnId, workspace);
      const transientRoutine = this.#conversation.isRoutineSession(threadId);
      const failedOnProvider = failover !== undefined && !limited && status === "failed" && running !== undefined;
      const sentMessages =
        failedOnProvider || (limited && running !== undefined) || refused
          ? this.#mailbox.sentFromTurn(agentId, turnId)
          : [];
      const mayRunAgain = failedOnProvider && !running.acted;
      const tokenRefused = failover !== undefined && isRefusedGeminiToken(failover.context.provider, failover.message);
      const stoppedAfterWork =
        failedOnProvider && (sentMessages.length > 0 || this.#carriesWork(agentId, turnId, running));
      const spentAfterWork = stoppedAfterWork && failover.context.causeCode === "usage_limit";
      const failedAfterWork =
        stoppedAfterWork &&
        (CONTINUE_CAUSES.has(failover.context.causeCode) ||
          (failover.continuesAfterWork === true && this.#hooks.automaticBackupReady(agentId)));
      const mayContinue = spentAfterWork || failedAfterWork;
      const freshAfterLoop = this.#loopRestartTurns.delete(turnId) && compactionFailure?.loop === true;
      const failingSession =
        running !== undefined &&
        !refused &&
        (freshAfterLoop ||
          this.#countSessionFailure(
            running,
            threadId,
            status,
            !limited &&
              failover?.context.causeCode !== "usage_limit" &&
              compactionFailure === undefined &&
              !transientRoutine,
            needsFreshSession,
          ));
      const publicThreadId = this.#conversation.publicThreadId(agentId, threadId);
      const newChatFollows =
        this.#hooks.newChatRequested(agentId) && publicThreadId === this.#store.get(agentId)?.threadId;
      const shouldCompact =
        !refused &&
        !failingSession &&
        !limited &&
        !mayRunAgain &&
        !mayContinue &&
        !transientRoutine &&
        !newChatFollows &&
        this.#compaction.reserve(agentId, threadId, false, turnId);
      this.#browser.endControl(publicThreadId, turnId);
      if (status === "completed") this.#loopRestartChats.get(agentId)?.delete(publicThreadId);
      const snapshot = this.#conversation.ensureSnapshot(agentId, publicThreadId);
      if (snapshot.activeTurnId === turnId || !this.#runningTurns.has(snapshot.activeTurnId ?? ""))
        snapshot.activeTurnId = null;
      const deliveries = this.#mailbox.findDeliveriesByTurn(agentId, turnId);
      const taskTurn = this.#conversation.isTaskThread(snapshot.threadId);
      const laneTaskId = taskTurn ? this.#taskForThread(agentId, threadId) : null;
      const releaseTaskQueue = () => {
        if (laneTaskId === null || !running?.unprompted || status === "interrupted") return;
        this.#hooks.releaseTaskQueue(
          agentId,
          laneTaskId,
          deliveries.map(({ delivery }) => delivery.id),
        );
      };
      releaseTaskQueue();
      const routineRun =
        transientRoutine || (taskTurn && routineRunTurn(deliveries) && this.#hooks.isRoutineThread(publicThreadId));
      const runsAgainAfterRefusal =
        refused &&
        cancelledImageFailure === null &&
        deliveries.length > 0 &&
        (taskTurn || !this.#conversation.isExecutionThread(snapshot.threadId)) &&
        (deliveries.every(({ delivery }) => !this.#refusedRetries.has(delivery.id)) ||
          this.#mayRetryAlone(deliveries)) &&
        !(isCodexRefusedImage(running.client.provider, reportedError ?? "") && failedTurnImages(deliveries).length > 0);
      if (runsAgainAfterRefusal && !(compactionRefused ? running.wroteOutput : running.produced)) {
        if ((contextFull || compactionRefused) && !taskTurn)
          this.#hooks.emitError(
            "agent_warning",
            sourceText(
              contextFull ? "error.provider.codexContextRestarted" : "error.provider.codexCompactionRestarted",
              {
                provider: agentProviderName(running.client.provider),
              },
            ),
            agentId,
            {
              provider: running.client.provider,
              model: this.#hooks.turnModel(agentId, turnId),
              turnId,
              severity: "warning",
            },
          );
        yield* this.#retryRefusedTurn(agentId, threadId, turnId, snapshot, deliveries);
        this.#forgetItemTurns(turnId);
        return;
      }
      const refusedInGeneral = generalRefusal !== null && refusedFailure === generalRefusal;
      const channelRunsInNewSession =
        refused &&
        !running.produced &&
        reportedError !== undefined &&
        (refusedInGeneral || isLostSessionRefusal(running.client.provider, reportedError)) &&
        deliveries.length === 1 &&
        deliveries.every(
          ({ channelId, delivery }) =>
            channelId !== undefined &&
            !this.#refusedRetries.has(delivery.id) &&
            !this.#hooks.channelResultPosted(delivery.id),
        ) &&
        (yield* this.#channelsKeepDeliveries(deliveries, true));
      if (channelRunsInNewSession) {
        yield* this.#retryRefusedTurn(agentId, threadId, turnId, snapshot, deliveries);
        this.#forgetItemTurns(turnId);
        return;
      }
      const answeredBeforeRefusal = runsAgainAfterRefusal
        ? deliveries.filter(({ delivery }) => this.#answeredInTurn(agentId, turnId, delivery))
        : [];
      let continuesAfterRefusal =
        runsAgainAfterRefusal &&
        answeredBeforeRefusal.length < deliveries.length &&
        !limited &&
        failover === undefined &&
        compactionFailure === undefined &&
        reportedError !== undefined &&
        (isImageCountDiagnostic(reportedError)
          ? !imageLimitRepeated
          : continuesInNewSession(running.client.provider, refusedFailure));
      this.#noteImageLimit(imageLimitChat, status, reportedError);
      const channelTurn = !taskTurn && this.#conversation.isExecutionThread(snapshot.threadId);
      const compactionContinuation =
        compactionFailure !== undefined &&
        !compactionFailure.loop &&
        failover === undefined &&
        status === "failed" &&
        running !== undefined &&
        !limited &&
        !channelTurn &&
        !routineRun &&
        (!taskTurn || laneTaskId !== null) &&
        this.#planContinues(agentId, laneTaskId, turnId, deliveries, undefined) === "allowed"
          ? this.#planContinuation[compactionFailure.exited ? "afterProviderExit" : "afterFailedCompaction"]({
              agentId,
              taskId: laneTaskId,
              deliveryIds: deliveries.map(({ delivery }) => delivery.id),
              plan: continuationPlan(
                snapshot.messages.find((message) => message.id === `${turnId}:plan`)?.plan ?? null,
                planMark,
              ),
              earlierPlan: earlierPlanOf(snapshot.messages, turnId, (planTurnId) =>
                this.#mailbox.planWaitedForUser(agentId, planTurnId),
              ),
              briefedThread: this.#briefedThread(agentId, laneTaskId, deliveries),
            })
          : null;
      const carriesWork = sentMessages.length > 0 || this.#carriesWork(agentId, turnId, running);
      const waitsHere = channelTurn
        ? deliveries.some(({ channelId }) => channelId !== undefined)
        : deliveries.every(({ channelId }) => channelId === undefined);
      const continuing =
        limited &&
        carriesWork &&
        deliveries.length > 0 &&
        (waitsHere || this.#hooks.mayContinueOnBackup(agentId, turnId)) &&
        (yield* this.#channelsKeepDeliveries(deliveries, backupWait));
      if (continuesAfterRefusal) continuesAfterRefusal = yield* this.#channelsKeepDeliveries(deliveries);
      const repeatable = limited && deliveries.length > 0 && running !== undefined && (continuing || !running.acted);
      const answeredAtLimit = repeatable
        ? deliveries.filter(({ delivery }) => this.#answeredInTurn(agentId, turnId, delivery))
        : [];
      const requeue = repeatable && answeredAtLimit.length < deliveries.length && (!channelTurn || continuing);
      const resumed =
        limited && running?.unprompted === true && deliveries.length === 0 && !channelTurn && !transientRoutine
          ? this.#backgroundWork(agentId, turnId, snapshot, running)
          : null;
      const model = this.#hooks.turnModel(agentId, turnId);
      const run = this.#hooks.turnAccount(agentId, turnId);
      const failedKey = this.#usageLimits.failureKey(agentId, model, run);
      const channelTask = this.#channelTask(snapshot.threadId, deliveries);
      const movedUp = this.#usageLimits.movedUpTo(agentId, model, run);
      const backupTakes = () =>
        failover !== undefined &&
        forkSwitchesToBackup(failover.context.causeCode) &&
        (((mayRunAgain || failedAfterWork) && this.#hooks.mayFailOver(agentId, turnId)) ||
          (spentAfterWork && this.#hooks.mayContinueOnBackup(agentId, turnId)));
      const movesToBackup =
        (mayRunAgain || mayContinue) &&
        failover !== undefined &&
        forkSwitchesToBackup(failover.context.causeCode) &&
        failedKey !== null &&
        deliveries.length > 0 &&
        (!channelTask || movedUp) &&
        deliveries.every(({ delivery }) => !this.#failoverRetries.get(delivery.id)?.has(failedKey)) &&
        backupTakes();
      const answeredDeliveries = movesToBackup
        ? deliveries.filter(({ delivery }) => this.#answeredInTurn(agentId, turnId, delivery))
        : [];
      const openDeliveries = deliveries.filter((context) => !answeredDeliveries.includes(context));
      const failedOver =
        movesToBackup &&
        openDeliveries.length > 0 &&
        (!channelTask || (yield* this.#channelsKeepDeliveries(openDeliveries, true)));
      const answeredOnly = movesToBackup && openDeliveries.length === 0;
      const mayRunHere =
        !movesToBackup &&
        (mayRunAgain || (failedOnProvider && tokenRefused)) &&
        failedKey !== null &&
        deliveries.length > 0 &&
        deliveries.every(({ delivery }) => !this.#failoverRetries.get(delivery.id)?.has(failedKey));
      const [onlyDelivery] = deliveries;
      const channelRetry =
        mayRunHere &&
        channelTask &&
        deliveries.length === 1 &&
        onlyDelivery !== undefined &&
        failover.context.causeCode === "empty_answer" &&
        (yield* this.#hooks.keepChannelDelivery(onlyDelivery.delivery.id, trace?.costUsd ?? null));
      const channelRunsAgain = channelRetry === "requeue";
      const runsAgainHere =
        channelRunsAgain ||
        (mayRunHere &&
          this.#conversation.channelForThread(snapshot.threadId) === null &&
          (tokenRefused ||
            (failover.context.causeCode === "empty_answer" &&
              deliveries.every(({ delivery }) => teammateReply(delivery)))));
      const continuedWork = Effect.gen({ self: this }, function* () {
        let workSteps: string | undefined;
        if (running) {
          const history = yield* readCapturedSteps(running.client, threadId, turnId).pipe(
            Effect.timeout("2 seconds"),
            Effect.result,
          );
          if (Result.isSuccess(history)) workSteps = history.success.get(turnId);
          else logger.warn("Could not read the interrupted turn's work steps.", { error: history.failure });
        }
        if (trace) this.#attachTrace(snapshot.messages, turnId, trace);
        const traceSteps = trace
          ? trace.steps
              .filter((step) => step.kind === "tool")
              .map(
                (step) =>
                  `${step.command ?? step.text ?? "tool"} (${step.endedAt === null ? "interrupted" : step.failed ? "failed" : "completed"})`,
              )
              .join("\n")
          : "";
        const steps =
          workSteps || (traceSteps ? `Full tool results are unavailable. Verify the saved work.\n${traceSteps}` : "");
        return {
          turnId,
          previousTurnIds: [turnId],
          workSteps: this.#hooks.redactMcp([steps, this.#sentMessagesNote(sentMessages)].filter(Boolean).join("\n\n")),
        };
      });
      const subagents = snapshot.messages.find((message) => message.id === `${turnId}:subagents`);
      const turnAgent = this.#store.get(agentId);
      const ownChat = !transientRoutine && snapshot.threadId === turnAgent?.threadId;
      const keepsHelpers = ownChat || (taskTurn && routineRun);
      const working = new Set(
        keepsHelpers ? this.#workingCodexChildren(turnId).map(({ threadId: child }) => child) : [],
      );
      stopRunningSubagents(subagents?.subagents, new Date().toISOString(), { background: false, keep: working });
      if (this.#trackSubagents(agentId, turnId, subagents?.subagents)) this.#hooks.emitRuntimeSnapshot();
      if (transientRoutine && !this.#subagentsWork(agentId, turnId)) this.#archivableRoutineSessions.add(threadId);
      for (const [childId, parent] of this.#codexChildren)
        if (parent.turnId === turnId && !working.has(childId)) this.#codexChildren.delete(childId);
      // Fork (docs/fork/FEATURES.md #136): a teammate's hand-off that failed on a temporary cause runs once more.
      const forkRetry = forkRetriesTurn({
        agentId,
        status,
        cause: failureCause,
        otherPath:
          !ownChat ||
          refused ||
          limited ||
          repeatable ||
          resumed !== null ||
          compactionContinuation !== null ||
          failedOver ||
          runsAgainHere,
        providerRestart: forkRestart !== undefined,
        deliveries: deliveries.map(({ delivery, channelId, forkRetry: marker }) => ({
          id: delivery.id,
          senderAgentId: delivery.sender.kind === "agent" ? delivery.sender.agentId : null,
          expectsReply: this.#mailbox.expectsReply(delivery.messageId),
          channel: channelId !== undefined,
          retried: marker !== undefined,
        })),
      });
      if (!keepsHelpers || status === "interrupted")
        for (const owner of this.#codexOwners.values()) if (owner.parentTurnId === turnId) owner.parentTurnId = null;
      for (const [childId, parent] of this.#codexChildUsage)
        if (parent.turnId === turnId && !working.has(childId)) this.#codexChildUsage.delete(childId);
      for (const message of snapshot.messages) {
        if (message.status !== "streaming") continue;
        if (message.turnId !== turnId && this.#itemTurns.get(message.id) !== turnId) continue;
        message.status = normalizeCompletionStatus(
          repeatable ||
            resumed ||
            failedOver ||
            runsAgainHere ||
            compactionContinuation ||
            forkRetry ||
            continuesAfterRefusal
            ? "interrupted"
            : status,
        );
        markIncompleteMediaGeneration(message, message.status);
      }
      this.#dropSkippedWelcomeReply(snapshot.messages, turnId);
      this.#forgetItemTurns(turnId);
      if (resumed) {
        const steps = running?.acted ? (yield* continuedWork).workSteps : "";
        if (steps)
          for (const continuation of resumed.continuations.values())
            continuation.workSteps = `${continuation.workSteps}\n\n${steps}`.slice(-6000);
        yield* this.#requeueTurn(
          agentId,
          threadId,
          turnId,
          snapshot,
          resumed.deliveries,
          undefined,
          undefined,
          resumed.continuations,
        );
        releaseTaskQueue();
        if (!running?.credentialReplaced)
          yield* this.#usageLimits.reached(agentId, resetsAt, model, run, backupWait, creditsRefused, heldText);
        this.#hooks.scheduleDrain(agentId);
        return;
      }
      if (continuesAfterRefusal) {
        yield* this.#closeAnswered(snapshot, answeredBeforeRefusal);
        yield* this.#retryRefusedTurn(
          agentId,
          threadId,
          turnId,
          snapshot,
          deliveries.filter((context) => !answeredBeforeRefusal.includes(context)),
          yield* continuedWork,
          refusedFiles,
        );
        return;
      }
      if (requeue) {
        yield* this.#closeAnswered(snapshot, answeredAtLimit);
        const answered = new Set(answeredAtLimit);
        const waiting = deliveries.filter((delivery) => !answered.has(delivery));
        const resume = continuing ? yield* continuedWork : undefined;
        yield* this.#requeueTurn(agentId, threadId, turnId, snapshot, waiting, resume, running?.failureReports);
        if (!running?.credentialReplaced)
          yield* this.#usageLimits.reached(agentId, resetsAt, model, run, backupWait, creditsRefused, heldText);
        this.#hooks.scheduleDrain(agentId);
        return;
      }
      if (failover && (failedOver || runsAgainHere) && failedKey !== null) {
        if (failedOver && this.#showsRefusedCredential(agentId, threadId, failover))
          this.#hooks.emitError("agent_error", failover.message, agentId, failover.context, failover.link);
        else this.#hooks.emitFailure?.({ code: "agent_error", agentId, ...failover.context });
        const runAgain = failedOver ? openDeliveries : deliveries;
        for (const { delivery } of runAgain) {
          const failed = this.#failoverRetries.get(delivery.id) ?? new Set<string>();
          this.#failoverRetries.set(delivery.id, failed.add(failedKey));
          if (failover.context.causeCode === "empty_answer" && !channelTask && teammateReply(delivery))
            this.#emptyAnswerRetries.add(delivery.id);
          else this.#emptyAnswerRetries.delete(delivery.id);
        }
        if (failedOver) yield* this.#closeAnswered(snapshot, answeredDeliveries);
        const marksFailure = failedOver || (channelRunsAgain && backupTakes());
        const windowReset = marksFailure ? yield* this.#spentWindowReset(agentId, model, run, failover) : null;
        yield* this.#requeueTurn(
          agentId,
          threadId,
          turnId,
          snapshot,
          runAgain,
          (failedOver && (mayContinue || sentMessages.length > 0)) || (runsAgainHere && !mayRunAgain)
            ? yield* continuedWork
            : undefined,
          running?.failureReports,
        );
        if (marksFailure) yield* this.#markFailed(agentId, model, run, failover, windowReset, running);
        if (failingSession) yield* this.#dropFailingSession(agentId, threadId, running.client.provider);
        if (earlierImageFailure !== null) yield* this.#hooks.dropRefusedSession(agentId, threadId);
        if (failingSession && freshAfterLoop) this.#markLoopRestart(agentId, publicThreadId);
        this.#hooks.scheduleDrain(agentId);
        return;
      }
      if (forkRetry) {
        // Fork (docs/fork/FEATURES.md #136): the requester hears nothing of this failure; the retry answers.
        const reason = forkRetryReason(reportedError ?? failover?.message, failureCause);
        yield* this.#forkRetryTurn(agentId, threadId, turnId, snapshot, deliveries, reason);
        this.#hooks.scheduleDrain(agentId);
        return;
      }
      if (
        failover &&
        failedKey !== null &&
        forkSwitchesToBackup(failover.context.causeCode) &&
        ((mayRunAgain && taskTurn && this.#hooks.mayFailOver(agentId, turnId)) ||
          (channelTask && channelRetry !== "scheduled" && backupTakes()) ||
          (movedUp && status === "failed") ||
          answeredOnly)
      )
        yield* this.#markFailed(
          agentId,
          model,
          run,
          failover,
          yield* this.#spentWindowReset(agentId, model, run, failover),
          running,
        );
      if (movedUp && status === "failed" && !limited) this.#usageLimits.moveUpFailed(agentId, model, run);
      if (failover && channelRetry !== "scheduled" && cancelledImageFailure === null && earlierImageFailure === null)
        this.#showFailoverError(agentId, threadId, failover, status === "failed" && !limited);
      if (compactionFailure && compactionContinuation)
        this.#hooks.emitFailure?.({ code: "agent_error", agentId, ...compactionFailure.context });
      else if (compactionFailure && status === "failed" && !failover)
        this.#showFailoverError(agentId, threadId, compactionFailure);
      if (limited) {
        if (!running?.credentialReplaced)
          yield* this.#usageLimits.reached(agentId, resetsAt, model, run, backupWait, creditsRefused, heldText);
      } else if (status === "completed")
        yield* this.#usageLimits.completed(
          agentId,
          model,
          run,
          running ? (running.ownFailureAt ?? running.startedAt) : null,
        );
      let requeued = repeatable && channelTurn;
      for (const { delivery } of requeued ? deliveries : []) {
        if (yield* this.#hooks.requeueChannelDelivery(delivery.id)) continue;
        requeued = false;
        break;
      }
      const outcome = requeued || compactionContinuation ? "interrupted" : status;
      const stoppedProvider = running?.client.provider ?? this.#store.get(agentId)?.provider;
      const routineStopReason =
        providerExited &&
        status === "interrupted" &&
        !requeued &&
        stoppedProvider !== undefined &&
        deliveries.some(({ delivery }) => this.#openRoutineRun(delivery.id))
          ? (lowMemoryStop ??
            sourceText("error.agent.routineProviderStopped", { provider: agentProviderName(stoppedProvider) }))
          : null;
      const ownLane = !taskTurn && this.#conversation.channelForThread(snapshot.threadId) === null;
      if (ownLane && outcome === "failed") this.#failedTurns.set(agentId, turnId);
      else if (ownLane) this.#failedTurns.delete(agentId);
      const failure =
        refusedFailure ??
        safetyFailure ??
        (shownError !== undefined && shownError.message === reportedError ? shownError.shown : reportedError);
      if (refused) yield* this.#hooks.dropRefusedSession(agentId, threadId, undefined, refusedFiles);
      if (refused || safetyFailure !== null) {
        const refusedContext =
          refused && failureCause === "context_too_long"
            ? { causeCode: failureCause, provider: running.client.provider, model, turnId }
            : undefined;
        const context =
          safetyFailure === null || block === undefined
            ? refusedContext
            : { causeCode: "content_blocked" as const, provider: block.provider, model, turnId };
        if (laneTaskId !== null && failure !== undefined) {
          this.#hooks.emitFailure?.({ code: "agent_error", agentId, causeCode: classifyFailure(failure), ...context });
          this.#hooks.taskFailed(laneTaskId, failure);
        } else this.#hooks.emitError("agent_error", failure, agentId, context);
      }
      if (failingSession)
        yield* this.#dropFailingSession(agentId, threadId, running.client.provider, failedTurnImages(deliveries));
      if (failingSession && freshAfterLoop) this.#markLoopRestart(agentId, publicThreadId);
      const writtenAnswer = latestTurnAnswer(snapshot.messages, turnId)?.text;
      const isPlaceholder = this.#placeholderRule(running, deliveries);
      if (isPlaceholder) dropPlaceholderAnswers(snapshot, turnId, isPlaceholder);
      const answerText = latestTurnAnswer(snapshot.messages, turnId)?.text;
      const resultSent = (delivery: QueueDelivery) =>
        !this.#conversation.isExecutionThread(snapshot.threadId) &&
        this.#sendsResult(agentId, turnId, delivery, deliveries, answerText);
      const withdrawsFailure =
        (answerText !== undefined && !saysNothingNew(answerText)) ||
        snapshot.messages.some(
          (message) =>
            message.turnId === turnId &&
            message.author === "assistant" &&
            message.status === "completed" &&
            carriesMedia(message),
        ) ||
        (questionedFailure !== undefined &&
          (deliveries.some(({ delivery }) => this.#hooks.channelDeliveredOrWaits(delivery.id)) ||
            (running?.startedBackgroundWork === true && this.#waitingThreads.get(threadId)?.agentId === agentId) ||
            this.#ownWorkDeliveredOrWaits(agentId, threadId, turnId, deliveries, snapshot.messages)));
      const reportedFailure = confirmedFailure ?? (withdrawsFailure ? undefined : questionedFailure);
      if (outcome === "completed" && confirmedFailure === undefined && reportedFailure !== undefined)
        this.#hooks.routineRunFailed?.(turnId);
      const settles = outcome === "completed" && reportedFailure === undefined;
      if (routineRun && !settles) this.#hooks.forgetRoutineSource(threadId);
      const lateResult =
        settles &&
        noUpdateCalled &&
        writesNoAnswer(snapshot, turnId) &&
        this.#quietResultTurn(snapshot, turnId, deliveries);
      const quietTurn =
        settles &&
        (this.#continuesQuietTurns(running, deliveries) ||
          this.#quietRoutineTurn(agentId, snapshot.threadId, deliveries, noUpdateCalled, resultSent) ||
          (routineRun && routineRunTurn(deliveries) && (noUpdateCalled || isNoUpdateAnswer(answerText ?? ""))) ||
          lateResult);
      const silentUpdate =
        settles &&
        running?.acted === false &&
        writesNoAnswer(snapshot, turnId) &&
        (this.#ownTaskReports(deliveries) || this.#continuesOnlyClosedWaits(deliveries));
      if (silentUpdate) dropEmptyAttempts(snapshot.messages, turnId);
      const includesRoutine = deliveries.some(({ delivery }) => delivery.sender.kind === "routine");
      const heldAnswer = routineRun ? answerBeforeContinuation(snapshot.messages, deliveries, turnId) : undefined;
      const quiet =
        silentUpdate ||
        (settles &&
          (quietTurn
            ? settleQuietRoutineTurn(
                snapshot,
                turnId,
                noUpdateCalled || answeredRequestTurn(deliveries, snapshot, turnId, this.#followsUpOwnAnswer),
                running?.client.provider ?? this.#store.get(agentId)?.provider,
                routineRunTurn(deliveries),
                this.#callTextEndsRun(agentId, snapshot.threadId, deliveries),
              )
            : quietChannelRun
              ? settleQuietChannelTurn(snapshot, turnId)
              : !channelTurn && !includesRoutine && dropNoUpdateAnswers(snapshot, turnId)));
      if (quiet && quietTurn) {
        keepNewest(this.#quietTurns, turnId);
        if (includesRoutine && heldAnswer === undefined)
          this.#hooks.routineRunEndedQuiet?.(
            agentId,
            turnId,
            !this.#runDeliveredOrWaits(agentId, threadId, turnId, deliveries, snapshot.messages),
          );
      }
      if (settles && running?.unprompted && deliveries.length === 0 && running.continues.length > 0) {
        keepNewest(this.#followUpTurns, turnId);
        // Fork (docs/fork/FEATURES.md #197, repeat-wake-quiet-per-task): once a wake for a specific
        // (thread, origin, taskId) settles visibly, repeat/interim notifications for that same taskId
        // may end quiet with `routine_no_update`, while other parallel subagents from the same origin
        // still require showing their first result.
        if (!quiet && running.taskIds.length === running.continues.length) {
          for (let index = 0; index < running.continues.length; index += 1) {
            const origin = running.continues[index];
            const taskId = running.taskIds[index];
            if (origin !== undefined && taskId !== undefined)
              keepNewest(this.#reportedTasks, reportedTaskKey(running.threadId, origin, taskId));
          }
        }
      }
      if (!quiet) this.#quietChannelTurns.delete(turnId);
      if (routineRun && settles && !quiet && running)
        yield* this.#addHiddenRoutineReport(agentId, laneTaskId, turnId, snapshot, deliveries, running.client.provider);
      const latestAssistant = latestTurnAnswer(snapshot.messages, turnId);
      const hiddenAnswer =
        !quiet &&
        latestAssistant === undefined &&
        writtenAnswer !== undefined &&
        isNoResponseRequestedAnswer(writtenAnswer)
          ? writtenAnswer
          : undefined;
      const judgedAnswer = latestAssistant?.text ?? hiddenAnswer;
      const markerAnswer = includesRoutine && latestAssistant !== undefined && isNoUpdateAnswer(latestAssistant.text);
      let routineDelivery = routineRun ? deliveries[0]?.delivery.id : undefined;
      if (!routineRun && laneTaskId && this.#hooks.isRoutineThread(publicThreadId)) {
        if (deliveries.length) routineDelivery = this.#routineReplySource(deliveries);
        else if (running?.unprompted && running.continues.length)
          routineDelivery = this.#mailbox.routineDeliveryOfTurns(agentId, running.continues, laneTaskId)?.delivery.id;
      }
      if (!channelTurn && !routineRun && !taskTurn) forkHub.cacheCompact?.turnEnded(agentId);
      let forkRestartWait: string | null = null;
      if (!channelTurn && !routineRun && !taskTurn && running !== undefined && forkRestart) {
        // Fork (docs/fork/FEATURES.md #131): OpenBot ended a hung provider; the chat resumes by itself.
        const request =
          deliveries.findLast(({ delivery }) => delivery.sender.kind === "user") ?? deliveries.at(0) ?? null;
        forkRestartWait =
          forkHub.networkResume?.providerRestarted({
            agentId,
            turnId,
            provider: running.client.provider,
            outcome,
            error: reportedError ?? null,
            requestMessageId: request?.delivery.id ?? null,
            requestText: request?.delivery.text ?? null,
            restart: forkRestart,
            teammateRequests:
              outcome === "failed"
                ? this.#teammateRequests(agentId, deliveries).map(({ delivery }) => ({
                    messageId: delivery.messageId,
                    requesterName:
                      delivery.sender.kind === "agent"
                        ? (this.#store.get(delivery.sender.agentId)?.name ?? delivery.sender.agentId)
                        : "",
                  }))
                : [],
          }) ?? null;
      } else if (!channelTurn && !routineRun && !taskTurn && running !== undefined) {
        const dropError = forkNetworkDrop(outcome, reportedError, failover?.message);
        if (dropError !== null) {
          const request =
            deliveries.findLast(({ delivery }) => delivery.sender.kind === "user") ?? deliveries.at(0) ?? null;
          forkHub.networkResume?.turnFailed({
            agentId,
            turnId,
            provider: running.client.provider,
            error: dropError,
            requestMessageId: request?.delivery.id ?? null,
            requestText: request?.delivery.text ?? null,
          });
        } else if (outcome === "completed") forkHub.networkResume?.turnCompleted(agentId);
      }
      // Fork: a goal belongs to one thread, the own chat or a side thread (`laneTaskId`); only that
      // thread's goal counts, reports and continues this turn (docs/fork/FEATURES.md, "/goal").
      const goalTurn =
        compactionContinuation === null &&
        !channelTurn &&
        !routineRun &&
        (!taskTurn || laneTaskId !== null) &&
        deliveries.length > 0
          ? (forkHub.goals?.turnEnded(agentId, laneTaskId, {
              outcome,
              stopped: this.#hooks.turnStopped(agentId, laneTaskId, turnId),
              mayContinue:
                outcome === "completed" &&
                reportedFailure === undefined &&
                running !== undefined &&
                deliveries.every(({ channelId }) => channelId === undefined) &&
                !this.#hooks.hasOpenWait(
                  agentId,
                  deliveries.map(({ delivery }) => delivery.id),
                ) &&
                !this.#attention.hasAttentionFor(agentId) &&
                this.#mailbox.laneQueuedIds(agentId, laneTaskId).length === 0,
            }) ?? null)
          : null;
      const requestTurns = turnIdsOfRequest(turnId, deliveries);
      const mayContinueTurn =
        goalTurn === null &&
        outcome === "completed" &&
        !userDeclined &&
        reportedFailure === undefined &&
        running !== undefined &&
        !silentUpdate &&
        !channelTurn &&
        !this.#onlyWelcomed(snapshot, turnId, deliveries, trace) &&
        (!taskTurn || laneTaskId !== null) &&
        !this.#mailbox.awaitsTeammate(agentId, laneTaskId, requestTurns) &&
        !this.#hooks.awaitsChannelResult(agentId, laneTaskId, requestTurns) &&
        !this.#hooks.briefedTaskWorks(agentId, laneTaskId, requestTurns) &&
        !this.#hooks.workflowRunWorks(agentId, laneTaskId, requestTurns) &&
        !this.#onlyRepliesToWaitedRequest(agentId, deliveries);
      const mayContinueAlone = mayContinueTurn && !routineRun;
      const mayContinueRoutineRun =
        mayContinueTurn &&
        routineRun &&
        !transientRoutine &&
        !quiet &&
        !markerAnswer &&
        latestAssistant !== undefined &&
        !taskStarted &&
        running.startedBackgroundWork !== true &&
        this.#mayContinueRoutineRun(agentId, laneTaskId, turnId, deliveries) &&
        !(yield* this.#waitsOnOwnSubagent(agentId, threadId, running));
      const planMode: FinishCheckMode = mayContinueAlone
        ? this.#planContinues(agentId, laneTaskId, turnId, deliveries, judgedAnswer)
        : "no";
      const continueMode: FinishCheckMode =
        planMode !== "no" &&
        (taskStarted ||
          (running?.startedBackgroundWork === true &&
            (yield* (running.client.wakesAfterBackgroundWork?.(threadId) ?? Effect.succeed(false)).pipe(
              Effect.orElseSucceed(() => false),
            ))))
          ? "no"
          : planMode;
      const awaitsEarlierRequest =
        continueMode !== "no" &&
        (this.#otherRequestWorkOpen(agentId, laneTaskId) ||
          (yield* this.#waitsOnOwnSubagent(agentId, threadId, running)));
      const turnPlan = continuationPlan(
        snapshot.messages.find((message) => message.id === `${turnId}:plan`)?.plan ?? null,
        planMark,
      );
      const toolSteps = trace?.steps.filter((step) => step.kind === "tool") ?? [];
      const origin =
        continueMode === "no"
          ? null
          : this.#userRequestOfReplies(agentId, deliveries, this.#hooks.reportBriefs(agentId));
      const requestTurnIds = [turnId, ...deliveries.flatMap(({ planContinuation }) => planContinuation?.turnIds ?? [])];
      const turnShowsResult =
        latestAssistant !== undefined ||
        snapshot.messages.some((message) => message.turnId === turnId && showsOutput(message));
      const requestShowsResult = snapshot.messages.some(
        (message) =>
          message.turnId !== undefined &&
          requestTurnIds.includes(message.turnId) &&
          message.author === "assistant" &&
          showsResult(message),
      );
      if (turnShowsResult) for (const id of requestTurnIds) this.#heldNoAnswerNotices.delete(id);
      const heldNoAnswerNotice = turnShowsResult ? undefined : this.#heldNoAnswerNotice(requestTurnIds);
      const consideredAnswer = judgedAnswer ?? heldNoAnswerNotice?.unfinished?.reply;
      const checkedAnswer =
        consideredAnswer ?? (heldNoAnswerNotice !== undefined && toolSteps.length > 0 ? "" : undefined);
      const continuesRecentWork =
        checkedAnswer !== undefined &&
        !waitsForUser(checkedAnswer) &&
        deliveries.length > 0 &&
        deliveries.every(({ delivery }) => delivery.sender.kind === "user") &&
        usedToolsInRecentRequests(snapshot.messages);
      const finishCheck: FinishCheckMode =
        checkedAnswer === undefined ||
        this.#hooks.checkFinish === undefined ||
        this.#hooks.skipsFinishCheck?.(agentId) === true ||
        (toolSteps.length === 0 &&
          instructionsChange === null &&
          !leavesWorkUndone(checkedAnswer) &&
          !awaitsEarlierRequest &&
          origin === null &&
          !continuesRecentWork)
          ? "no"
          : continueMode;
      const canCheckFinish = this.#hooks.checkFinish !== undefined && this.#hooks.skipsFinishCheck?.(agentId) !== true;
      const eventWaitOpen = this.#hooks.waitOpenInChat(agentId, laneTaskId);
      const proposed = mayContinueRoutineRun
        ? this.#planContinuation.considerRoutineRun({
            agentId,
            taskId: laneTaskId,
            deliveryIds: deliveries.map(({ delivery }) => delivery.id),
            plan: turnPlan,
            answer: latestAssistant.text,
            worked: toolSteps.length > 0,
          })
        : continueMode === "no" || (continueMode === "only" && finishCheck === "no")
          ? null
          : this.#planContinuation.consider({
              agentId,
              taskId: laneTaskId,
              deliveryIds: deliveries.map(({ delivery }) => delivery.id),
              plan: turnPlan,
              earlierPlan: earlierPlanOf(snapshot.messages, turnId, (planTurnId) =>
                this.#mailbox.planWaitedForUser(agentId, planTurnId),
              ),
              answer: consideredAnswer,
              finishCheck,
              briefedThread: this.#briefedThread(agentId, laneTaskId, deliveries),
              nextStep: !awaitsEarlierRequest && (instructionsChange === null || finishCheck === "no"),
              checkFirst: canCheckFinish && eventWaitOpen,
              checkPlan: canCheckFinish && consideredAnswer !== undefined,
              origin: origin?.delivery.id,
              worked: toolSteps.length > 0,
              evidence: toolSteps.map((step) =>
                step.endedAt === null ? null : (toolOutcomes.get(step.id)?.evidence ?? null),
              ),
            });
      const provider = running?.client.provider;
      if (outcome === "completed" && latestAssistant)
        moveAnnouncementsToSteps(
          snapshot.messages,
          requestTurnIds.filter((id) => id !== turnId),
          provider,
        );
      const doneBeforeCheck =
        proposed?.kind === "check" &&
        proposed.replaces !== "plan" &&
        checkedAnswer !== undefined &&
        latestAssistant !== undefined &&
        outcome === "completed" &&
        ownLane &&
        !transientRoutine &&
        !this.#hooks.inMessagingLane(agentId, publicThreadId) &&
        deliveries.length > 0 &&
        deliveries.every(({ delivery, channelId }) => delivery.sender.kind === "user" && channelId === undefined);
      if (doneBeforeCheck) {
        if (trace) this.#attachTrace(snapshot.messages, turnId, trace);
        this.#mailbox.holdMainLaneForFinishCheck(
          turnId,
          agentId,
          deliveries.map(({ delivery }) => delivery.id),
        );
        yield* this.#showDoneBeforeFinishCheck(agentId, snapshot, deliveries);
      }
      const checked: FinishCheckOutcome =
        proposed?.kind === "check" &&
        (proposed.earlierGaps.length === 0 ||
          (awaitsEarlierRequest && proposed.replaces === "plan") ||
          !this.#briefedThread(agentId, laneTaskId, deliveries))
          ? yield* this.#checkFinish(
              agentId,
              laneTaskId,
              turnId,
              snapshot,
              deliveries,
              toolSteps,
              toolOutcomes,
              yield* this.#workspaceRoots(agentId),
              turnPlan,
              checkedAnswer ?? "",
              proposed,
              awaitsEarlierRequest,
              origin,
              proposed.replaces === "plan" && (proposed.elseStops === true || !eventWaitOpen),
              () => running !== undefined && this.#hooks.nextTurnWaits(running.client, threadId, turnId),
            )
          : NO_VERDICT;
      if (checked.kind === "waitsForUser") yield* this.#rememberPlanWait(agentId, deliveries);
      const considered =
        proposed?.kind !== "check" ? proposed : this.#continuationAfterCheck(agentId, laneTaskId, checked);
      const acknowledged =
        mayContinueAlone &&
        !taskStarted &&
        running.startedBackgroundWork !== true &&
        !this.#otherRequestWorkOpen(agentId, laneTaskId) &&
        this.#mayContinueNow(agentId, laneTaskId, turnId, deliveries) &&
        !(yield* this.#waitsOnOwnSubagent(agentId, threadId, running))
          ? this.#acknowledgedRequest(agentId, turnId, snapshot, deliveries, toolSteps, latestAssistant)
          : null;
      const continuation = goalTurn
        ? this.#planContinuation.continueGoal(
            agentId,
            laneTaskId,
            deliveries.map(({ delivery }) => delivery.id),
            goalTurn,
          )
        : (compactionContinuation ??
          (considered && considered.kind !== "stopped" && considered.kind !== "limitReached" ? considered : null) ??
          (acknowledged &&
            this.#planContinuation.continueAcknowledged(agentId, laneTaskId, acknowledged.deliveryId, acknowledged)));
      const stoppedInCheck = mayContinueRoutineRun && this.#routineRunStopped(deliveries);
      const planStopped = considered?.kind === "stopped";
      const limitReached = considered?.kind === "limitReached";
      if (!continuation) {
        this.#planContinuation.cancel(
          agentId,
          laneTaskId ?? (this.#laneForThread(agentId, threadId) === MESSAGING_LANE ? MESSAGING_LANE : null),
        );
        for (const id of requestTurnIds) {
          this.#heldNoAnswerNotices.delete(id);
          this.#unshownTraces.delete(id);
        }
        if (
          outcome === "completed" &&
          heldNoAnswerNotice !== undefined &&
          !(heldNoAnswerNotice.afterTeammateReply && this.#requestWorkOpen(agentId, threadId)) &&
          !this.#hooks.turnStopped(agentId, laneTaskId, turnId)
        ) {
          if (this.#conversation.isTaskThread(snapshot.threadId))
            this.#addNoAnswerNotice(
              turnId,
              heldNoAnswerNotice.provider,
              snapshot.messages,
              heldNoAnswerNotice.unfinished?.notice,
            );
          else this.#showNoAnswerAfterSteps(agentId, turnId, heldNoAnswerNotice, snapshot.messages);
        }
      }
      if (continuation && latestAssistant && isAnnouncement(latestAssistant, provider))
        this.#planContinuation.hideAnswer(agentId, laneTaskId);
      if (continuation && continuation.kind !== "providerExit") this.#hooks.answerStays(turnId);
      const reportsRoutineRun = outcome === "completed" && !continuation && !quiet && !markerAnswer;
      const ownReport = reportsRoutineRun
        ? (latestAssistant ??
          snapshot.messages.findLast(
            (message) => message.turnId === turnId && message.author === "assistant" && message.attachments?.length,
          ))
        : undefined;
      const heldReport =
        !continuation && (outcome !== "interrupted" || routineStopReason !== null) ? heldAnswer : undefined;
      const runReport =
        ownReport && !(heldReport && isEmptyRunAnswer(ownReport.text) && !ownReport.attachments?.length)
          ? ownReport
          : heldReport;
      if (routineDelivery && (reportsRoutineRun || runReport))
        this.#hooks.routineReportDue({ agentId, deliveryId: routineDelivery, turnId: runReport?.turnId ?? turnId });
      const resultsKey = `${agentId}\u0000${publicThreadId}`;
      let laterResultOf: readonly string[] = [];
      if (deliveries.length > 0) {
        const terminal = outcome === "failed" ? "failed" : outcome === "interrupted" ? "interrupted" : "completed";
        const resulted: DeliveryContext[] = [];
        // Fork (docs/fork/FEATURES.md #136, GAPS R3-3): another agent's message without a request that came
        // into this failed turn runs in the next one (once), when the cause can be temporary or the chat
        // resumes by itself (#131); else its sender's failure note lists it.
        const steeredAgain =
          !continuation &&
          terminal === "failed" &&
          !refused &&
          !limited &&
          (forkRestartWait !== null || forkRetryCause(failureCause))
            ? new Set(
                deliveries
                  .filter(
                    ({ delivery, channelId, forkRetry: marker }) =>
                      marker === undefined &&
                      channelId === undefined &&
                      delivery.sender.kind === "agent" &&
                      delivery.sender.agentId !== agentId &&
                      !this.#mailbox.expectsReply(delivery.messageId) &&
                      this.#mailbox.steeredIntoOtherWork(delivery.id),
                  )
                  .map(({ delivery }) => delivery.id),
              )
            : new Set<string>();
        const steeredReason = forkRetryReason(failure ? this.#hooks.redactMcp(failure) : undefined, failureCause);
        for (const delivery of deliveries) {
          this.#refusedRetries.delete(delivery.delivery.id);
          this.#failoverRetries.delete(delivery.delivery.id);
          this.#emptyAnswerRetries.delete(delivery.delivery.id);
          if (continuation) {
            yield* this.#mailbox
              .requeueForPlan(delivery.delivery.id, turnId, doneBeforeCheck ? ["completed"] : undefined)
              .pipe(toTurnOperationFailed);
            if (doneBeforeCheck) this.#mailboxSync.syncDeliveryMessage(snapshot, delivery.delivery.id);
            continue;
          }
          if (steeredAgain.has(delivery.delivery.id)) {
            yield* this.#mailbox
              .forkRequeueForRetry(delivery.delivery.id, {
                kind: "steered",
                turnId,
                reason: steeredReason,
                at: new Date().toISOString(),
              })
              .pipe(toTurnOperationFailed);
            this.#mailboxSync.syncDeliveryMessage(snapshot, delivery.delivery.id);
            continue;
          }
          const reason =
            terminal === "failed" && failure
              ? this.#hooks.redactMcp(failure)
              : terminal === "completed" &&
                  reportedFailure !== undefined &&
                  (delivery.delivery.sender.kind === "routine" || delivery.channelId !== undefined)
                ? this.#hooks.redactMcp(reportedFailure)
                : terminal === "interrupted" && this.#openRoutineRun(delivery.delivery.id)
                  ? routineStopReason
                  : null;
          yield* this.#mailbox.markTerminal(delivery.delivery.id, terminal, reason).pipe(toTurnOperationFailed);
          this.#mailboxSync.syncDeliveryMessage(snapshot, delivery.delivery.id);
        }
        this.#mailbox.releaseMainLaneAfterFinishCheck(turnId);
        if (
          !continuation &&
          (!this.#conversation.isExecutionThread(snapshot.threadId) ||
            this.#servesTeammateThread(agentId, laneTaskId)) &&
          terminal === "completed"
        ) {
          const resultText = quiet ? answerText : latestAssistant?.text;
          const noResultFor = (withoutEvidence: string | null) =>
            noResultNote(
              snapshot.messages,
              turnId,
              trace,
              subagents?.subagents,
              (text) => redactText(this.#hooks.redactMcp(text)),
              withoutEvidence,
            );
          const noResult = noResultFor(null);
          const newResultFor = ({ delivery }: DeliveryContext) =>
            resultText !== undefined &&
            addsNoResult(resultText) &&
            this.#mailbox.hasReplyFrom(agentId, delivery.messageId)
              ? undefined
              : resultText;
          for (const delivery of deliveries)
            if (
              yield* this.#relayAgentResult(
                agentId,
                turnId,
                delivery,
                deliveries,
                newResultFor(delivery),
                resultText === undefined && this.#unaskedTeammateMessage(agentId, delivery)
                  ? noResultFor(NO_REPLY_NOTE)
                  : noResult,
              )
            )
              resulted.push(delivery);
          yield* this.#relayTaskResults(agentId, turnId, deliveries, resultText ?? noResult);
        }
        if (resulted.length > 0)
          keepBounded(this.#lastResults, resultsKey, {
            turnIds: [turnId],
            requests: resulted,
            ...(running?.startedBackgroundWork ? { interim: true as const } : {}),
          });
        else this.#lastResults.delete(resultsKey);
        if (!continuation && (terminal === "failed" || terminal === "interrupted")) {
          const temporary =
            !refused &&
            !limited &&
            (tokenRefused || (failureCause !== undefined && TEMPORARY_REQUEST_CAUSES.has(failureCause)));
          // Fork (docs/fork/FEATURES.md #131): while the chat resumes by itself after a hung provider, a
          // teammate's request stays open and its sender gets a note, not a failure to act on.
          const held =
            forkRestartWait !== null && terminal === "failed"
              ? new Set(this.#teammateRequests(agentId, deliveries).map(({ delivery }) => delivery.id))
              : new Set<string>();
          const evidence = turnEvidence(snapshot.messages, turnId, trace, subagents?.subagents, (text) =>
            redactText(this.#hooks.redactMcp(text)),
          );
          const stoppedByUser =
            terminal === "interrupted" &&
            laneTaskId !== null &&
            this.#servesTeammateThread(agentId, laneTaskId) &&
            this.#hooks.userStoppedTask(laneTaskId, turnId);
          const blocked =
            !refused &&
            (block
              ? !block.stopsConversation
              : failureCause === "content_blocked" || CONTENT_BLOCKED_REPLY.test(reportedError ?? ""));
          yield* this.#forkFailureNotes(
            agentId,
            deliveries,
            terminal,
            temporary,
            held,
            steeredAgain,
            steeredReason,
            evidence,
            stoppedByUser,
            blocked,
          );
          if (forkRestartWait !== null && held.size > 0) {
            const earlier = this.#forkRestartPending.get(agentId)?.deliveryIds ?? [];
            this.#forkRestartPending.set(agentId, { waitId: forkRestartWait, deliveryIds: [...earlier, ...held] });
          }
          yield* this.#relayTaskResults(
            agentId,
            turnId,
            deliveries,
            endedTaskReportNote(
              terminal === "failed" && failure ? this.#hooks.redactMcp(failure) : null,
              terminal === "failed" ? "The provider gave no reason." : "The turn was stopped.",
            ),
          );
        }
        yield* this.#settleRestartWake(agentId, turnId, deliveries, outcome, forkRestartWait, latestAssistant?.text);
        for (const { delivery } of deliveries) {
          if (delivery.sender.kind === "agent") this.#hooks.scheduleDrain(delivery.sender.agentId);
        }
      } else if (
        running?.unprompted &&
        outcome === "completed" &&
        !continuation &&
        !noUpdateCalled &&
        (answerText?.trim() || hiddenAnswer !== undefined)
      ) {
        const stillWorks = hiddenAnswer !== undefined && this.#waitingThreads.has(threadId);
        const laterResult = answerText?.trim() ? answerText : nothingToAddNote(stillWorks);
        const last = this.#lastResults.get(resultsKey);
        if (last && (running.continues.length === 0 || running.continues.some((id) => last.turnIds.includes(id)))) {
          laterResultOf = last.turnIds;
          const kept: DeliveryContext[] = [];
          for (const request of last.requests)
            if (yield* this.#relayLaterResult(agentId, turnId, request, laterResult)) kept.push(request);
          if (kept.length > 0)
            this.#lastResults.set(resultsKey, {
              turnIds: [...last.turnIds, turnId],
              requests: kept,
              ...(running.startedBackgroundWork || stillWorks ? { interim: true as const } : {}),
            });
          else this.#lastResults.delete(resultsKey);
        }
      }
      if (latestAssistant && !markerAnswer) {
        if (!this.#conversation.isExecutionThread(snapshot.threadId)) {
          yield* this.#store
            .updatePreview(agentId, withDashboardPageLinkTitles(latestAssistant.text))
            .pipe(toTurnOperationFailed);
          this.#hooks.emit({ type: "agents-changed", agents: this.#hooks.listAgents() });
        }
        if (!quiet && outcome === "completed") {
          const paths = answerFilePaths(latestAssistant.text);
          if (paths.length) yield* this.#hooks.attachAnswerFiles(agentId, snapshot, latestAssistant, paths);
        }
      }
      const quietRunSteps =
        trace && quiet && quietTurn && includesRoutine && traceMessage(snapshot.messages, turnId) === undefined
          ? quietRunStepsMessage(turnId, trace, noUpdateSteps)
          : null;
      if (quietRunSteps) snapshot.messages.push(quietRunSteps);
      if (trace && !this.#attachTrace(snapshot.messages, turnId, trace) && continuation)
        keepBounded(this.#unshownTraces, turnId, trace);
      const memoryLine = memoryChangesMessage(turnId, memoryChanges, (text) => this.#hooks.redactMcp(text));
      if (memoryLine) snapshot.messages.push(memoryLine);
      if (instructionsChange) snapshot.messages.push(instructionsChangeMessage(turnId, instructionsChange));
      // Fork: the goal ended or paused with this turn; its line goes with the turn (docs/fork/FEATURES.md, "/goal").
      const goalLine = continuation ? null : (forkHub.goals?.takeLine(agentId, laneTaskId) ?? null);
      if (goalLine)
        snapshot.messages.push({
          id: `${turnId}:goal`,
          author: "system",
          source: "system",
          status: "completed",
          createdAt: new Date().toISOString(),
          itemType: PLAN_CONTINUATION_ITEM_TYPE,
          text: goalLine,
        });
      if (continuation) {
        if (continuation.kind !== "finishCheck")
          snapshot.messages.push({
            id: `${turnId}:plan-continuation`,
            author: "system",
            source: "system",
            status: "completed",
            createdAt: new Date().toISOString(),
            itemType: PLAN_CONTINUATION_ITEM_TYPE,
            text:
              continuation.kind === "goal" && goalTurn
                ? goalTurn.line
                : continuation.kind === "compaction"
                  ? sourceText("status.agent.compactionContinues")
                  : continuation.kind === "providerExit"
                    ? sourceText("status.agent.providerExitContinues")
                    : sourceText(
                        continuation.kind === "plan" ? "status.agent.planContinues" : "status.agent.nextStepContinues",
                        {
                          current: continuation.current,
                          limit: continuation.limit,
                        },
                      ),
          });
      } else if (planStopped || limitReached) {
        snapshot.messages.push({
          id: `${turnId}${PLAN_STOPPED_ID_SUFFIX}`,
          author: "system",
          source: "system",
          status: "completed",
          createdAt: new Date().toISOString(),
          itemType: PLAN_CONTINUATION_ITEM_TYPE,
          text: sourceText(planStopped ? "status.agent.planStopped" : "status.agent.continuationLimitReached"),
        });
      } else if (routineStopReason !== null) {
        if (!snapshot.messages.some((message) => message.id === `${turnId}:stopped`))
          snapshot.messages.push({ ...turnStoppedNotice(turnId), text: routineStopReason });
      } else if (
        outcome === "interrupted" &&
        !requeued &&
        ownLane &&
        !routineRun &&
        !this.#hooks.inMessagingLane(agentId, publicThreadId) &&
        (deliveries.length > 0 || snapshot.messages.some((message) => message.turnId === turnId))
      ) {
        snapshot.messages.push(turnStoppedNotice(turnId));
      }
      const signInExpired =
        provider !== undefined &&
        failure === sourceText("error.provider.signInExpired", { provider: agentProviderName(provider) });
      const needsFailureNotice =
        outcome === "failed" &&
        (ownLane || (taskTurn && !this.#hooks.isRoutineThread(publicThreadId))) &&
        !this.#hooks.inMessagingLane(agentId, publicThreadId) &&
        !routineRun &&
        !continuation &&
        !limited &&
        !answerText?.trim() &&
        deliveries.length > 0 &&
        (deliveries.every(({ delivery }) => delivery.sender.kind === "user") ||
          this.#briefedThread(agentId, laneTaskId, deliveries));
      const failedReminder =
        needsFailureNotice && deliveries.length === 1 && deliveries[0]
          ? this.#mailbox.reminderReference(deliveries[0].delivery.id)
          : undefined;
      if (failedReminder) this.#hooks.reminderFailed(failedReminder);
      const failedProvider = provider ?? this.#store.get(agentId)?.provider;
      if (needsFailureNotice && !failedReminder && !signInExpired && failedProvider !== undefined) {
        const reason =
          taskTurn && failureCause === "network"
            ? sourceText("error.kind.network")
            : this.#hooks.redactMcp(
                failover ? shownFailoverMessage(failover) : (compactionFailure?.message ?? failure ?? ""),
              );
        snapshot.messages.push(turnFailureNotice(turnId, reason, failedProvider));
      }
      if (ownLane && outcome === "failed" && !this.#hooks.inMessagingLane(agentId, publicThreadId) && signInExpired)
        snapshot.messages.push({
          id: `${turnId}:sign-in-failure`,
          author: "system",
          source: "system",
          status: "completed",
          createdAt: new Date().toISOString(),
          itemType: `${SIGN_IN_FAILURE_ITEM_TYPE_PREFIX}${provider}`,
          text: failure,
        });
      this.#dropSkippedWelcomeReply(snapshot.messages, turnId);
      this.#skippedWelcomes.delete(turnId);
      let reportedTo: string | null = null;
      if (routineDelivery && runReport)
        reportedTo = yield* this.#hooks.routineAnswered(agentId, routineDelivery, runReport, snapshot);
      this.#conversation.emitConversation(snapshot, "turn.completed", { turnId, status: outcome });
      const teammateThread =
        laneTaskId !== null && this.#servesTeammateThread(agentId, laneTaskId)
          ? { taskId: laneTaskId, threadId: publicThreadId }
          : null;
      if (
        (ownLane || teammateThread) &&
        !quiet &&
        outcome === "completed" &&
        (deliveries.length > 0 || laterResultOf.length > 0)
      )
        this.#keepTeammateWorkRead(agentId, turnId, laterResultOf, teammateThread);
      if (deliveries.length > 0) {
        try {
          this.#mailboxSync.emitQueue(agentId);
        } catch (error) {
          this.#hooks.emitError("delivery_reconciliation_pending", error, agentId);
          this.#mailboxSync.retryDeliveryReconciliation(agentId);
        }
      }
      const answersUser =
        !quiet &&
        (hiddenAnswer === undefined || requestShowsResult) &&
        !continuation &&
        !taskTurn &&
        !channelTurn &&
        !transientRoutine &&
        this.#answersUser(agentId, outcome, deliveries);
      const onlyHiddenAnswer =
        settles &&
        !continuation &&
        hiddenAnswer !== undefined &&
        !turnShowsResult &&
        selfStartedTurn(running, deliveries) &&
        !(laneTaskId !== null && this.#hooks.startedThread(agentId, laneTaskId));
      this.#emitTurnCompleted({
        type: "turn-completed",
        agentId,
        threadId: publicThreadId,
        turnId,
        status: outcome,
        origin: deliveries[0]?.delivery.sender.kind ?? "unknown",
        ...((quiet && heldAnswer === undefined) || failedReminder || onlyHiddenAnswer || stoppedInCheck
          ? { quiet: true as const }
          : {}),
        ...(continuation ? { continues: true as const } : {}),
        ...(answersUser ? { answersUser: true as const } : {}),
        ...(reportedTo
          ? { routineReport: { threadId: reportedTo, taskId: this.#hooks.taskForThread(reportedTo) } }
          : {}),
      });
      const mainChat =
        outcome === "completed" &&
        ownLane &&
        !quiet &&
        !continuation &&
        !taskTurn &&
        !channelTurn &&
        !transientRoutine &&
        deliveries.length > 0 &&
        !this.#hooks.inMessagingLane(agentId, publicThreadId);
      const directChat =
        mainChat &&
        deliveries.every(({ delivery }) => delivery.sender.kind === "user") &&
        deliveries.some(({ delivery }) => !this.#mailbox.isReminderDelivery(delivery.id));
      if (mainChat && deliveries.every(({ delivery }) => delivery.sender.kind === "agent")) {
        const ids = new Set(deliveries.map(({ delivery }) => delivery.id));
        this.#hooks.followUpResults(agentId, [
          ...snapshot.messages.filter((message) => ids.has(message.id)),
          ...(latestAssistant ? [latestAssistant] : []),
        ]);
      }
      const joinsSubagentWork =
        running?.unprompted === true &&
        deliveries.length === 0 &&
        ownLane &&
        !continuation &&
        !channelTurn &&
        !transientRoutine &&
        !this.#hooks.inMessagingLane(agentId, publicThreadId);
      if ((directChat || joinsSubagentWork) && ownChat && settles && turnAgent && isStudioProject(turnAgent)) {
        const request =
          deliveries.at(-1)?.delivery.id ?? snapshot.messages.findLast((message) => message.author === "user")?.id;
        yield* this.#hooks.finishGame(turnAgent, request).pipe(Effect.forkIn(this.#scope, { startImmediately: true }));
      }
      if (directChat) {
        const ids = new Set(deliveries.map(({ delivery }) => delivery.id));
        this.#hooks.followUpMessages(
          agentId,
          snapshot.messages.filter((message) => ids.has(message.id)),
        );
      }
      if (
        directChat &&
        this.#promptSuggestions.offer(threadId, {
          agentId,
          publicThreadId,
          turnId,
          userText: recentUserText(snapshot.messages),
        })
      ) {
        if (running && this.#promptSuggestions.samples(running.client))
          Effect.runFork(
            this.#promptSuggestions
              .sample(running.client, threadId, turnId)
              .pipe(Effect.forkIn(this.#scope, { startImmediately: true })),
          );
      } else this.#promptSuggestions.withdraw(threadId, turnId);
      if (proposed?.kind === "check") this.#hooks.emitRuntimeSnapshot();
      if (!channelTurn && !routineRun) {
        const counts = outcome === "completed" && !quiet && !continuation && !includesRoutine;
        const memoryCommitted = memoryChanges.some((change) => change.action !== "notChanged");
        const sideThreadId = taskTurn ? snapshot.threadId : null;
        yield* this.#hooks.conversationTurnEnded(agentId, sideThreadId, counts, memoryCommitted);
      }
      releaseTaskQueue();
      if (shouldCompact) yield* this.#compaction.request(agentId, threadId);
      else this.#hooks.scheduleDrain(agentId);
    },
    Effect.uninterruptible,
    (completion, agentId, threadId, turnId, status, _preRemovedRunning) =>
      Effect.suspend(() => {
        if (this.#completingTurns.has(turnId) || this.#endedTurns.has(turnId)) return Effect.void;
        return completion.pipe(
          Effect.onError((cause) =>
            Effect.andThen(
              Effect.sync(() => this.#compaction.dropReservation(agentId, threadId, turnId)),
              Cause.hasInterruptsOnly(cause)
                ? Effect.void
                : this.settleOrphanedTurn(agentId, threadId, turnId, status === "failed" ? "failed" : "interrupted"),
            ),
          ),
          Effect.ensuring(
            Effect.andThen(
              Effect.sync(() => {
                this.#completingTurns.delete(turnId);
                this.#openBotStops.delete(turnId);
                this.#forgetItemTurns(turnId);
                this.#quietChannelTurns.delete(turnId);
                if (!this.#mailbox.releaseMainLaneAfterFinishCheck(turnId)) return;
                this.#emitQueueOrRetry(agentId);
                this.#hooks.scheduleDrain(agentId);
              }),
              () => this.#closeRoutineSession(threadId, this.#archivableRoutineSessions.delete(threadId)),
            ),
          ),
        );
      }),
  );

  readonly settleOrphanedTurn = Effect.fn("TurnLifecycle.settleOrphanedTurn")(function* (
    this: TurnLifecycle,
    agentId: string,
    threadId: string | null,
    turnId: string,
    terminal: "failed" | "interrupted",
  ) {
    const report = (cause: Cause.Cause<TurnOperationFailed>) =>
      reportOriginalFailure(cause, (failure) => this.#hooks.emitError("turn_completion_failed", failure, agentId));
    this.#releaseQuietAnswers(turnId);
    const running = this.#runningTurns.get(turnId);
    const runningThreadId = running?.threadId ?? threadId;
    if (running) this.#keepTurnTiming(turnId, running);
    this.#showKeptSafetyBlock(agentId, runningThreadId, turnId);
    this.#runningTurns.delete(turnId);
    this.#turnPlanMarks.delete(turnId);
    this.#turnRetries.delete(turnId);
    this.#forgetRetries(turnId);
    this.#lastTurnItems.delete(turnId);
    this.#capacityNotices.delete(turnId);
    this.#retryNotices.delete(turnId);
    this.#reportedFailures.delete(turnId);
    if (this.#questionedFailures.delete(turnId)) this.#hooks.routineRunFailed?.(turnId);
    this.#quietEmptyAnswers.delete(turnId);
    this.#clearQuietEnd(turnId);
    this.#markEnded(turnId);
    this.#instructions.dropTurn(agentId, turnId);
    const trace = this.#finishTrace(
      agentId,
      turnId,
      terminal,
      running?.sentAt ?? null,
      running?.start?.session ?? null,
    );
    this.#showFinishedReplies(this.#replyMask.finishTurn(turnId));
    this.#noUpdateSteps.delete(turnId);
    yield* this.#store.studioHistory.finishTurn(agentId, turnId);
    const deliveries = yield* turnStep(() => this.#mailbox.findDeliveriesByTurn(agentId, turnId)).pipe(
      Effect.catchCause((cause) => report(cause).pipe(Effect.as([]))),
    );
    for (const { delivery } of deliveries) {
      yield* this.#mailbox
        .markTerminal(delivery.id, terminal, null)
        .pipe(toTurnOperationFailed, Effect.catchCause(report));
    }
    const owner = this.#conversation.snapshotWithTurn(agentId, turnId);
    yield* turnStep(() => {
      if (
        !owner &&
        deliveries.length === 0 &&
        (threadId === null ||
          this.#store.database.readActiveTurnId(agentId, this.#conversation.publicThreadId(agentId, threadId)) !==
            turnId)
      )
        return;
      const snapshot = owner ?? this.#conversation.ensureSnapshot(agentId, threadId);
      const publicThreadId = snapshot.threadId;
      if (!publicThreadId) return;
      const closed = structuredClone(snapshot);
      const changedIds = new Set<string>();
      const status = normalizeCompletionStatus(terminal);
      const now = new Date().toISOString();
      for (const message of closed.messages) {
        if (message.status !== "streaming") continue;
        if (message.turnId !== turnId && this.#itemTurns.get(message.id) !== turnId) continue;
        stopRunningSubagents(message.subagents, now, { background: false });
        if (message.subagents && this.#trackSubagents(agentId, turnId, message.subagents))
          this.#hooks.emitRuntimeSnapshot();
        message.status = status;
        markIncompleteMediaGeneration(message, status);
        changedIds.add(message.id);
      }
      for (const { delivery } of deliveries) {
        this.#mailboxSync.syncDeliveryMessage(closed, delivery.id);
        changedIds.add(delivery.id);
      }
      const traced = trace && this.#attachTrace(closed.messages, turnId, trace);
      if (traced) changedIds.add(traced.id);
      const removedMessageIds = this.#dropSkippedWelcomeReply(closed.messages, turnId);
      if (closed.activeTurnId === turnId) closed.activeTurnId = null;
      closed.revision = this.#store.database.persistConversationChanges({
        agentId,
        threadId: publicThreadId,
        activeTurnId: closed.activeTurnId,
        changedMessages: closed.messages.filter((message) => changedIds.has(message.id)),
        removedMessageIds,
        eventType: "turn.completed",
        detail: { turnId, status: terminal },
      });
      this.#conversation.setSnapshot(agentId, closed);
      this.#conversation.publishConversation(closed);
      this.#emitTurnCompleted({
        type: "turn-completed",
        agentId,
        threadId: publicThreadId,
        turnId,
        status: terminal,
        origin: deliveries[0]?.delivery.sender.kind ?? "unknown",
      });
    }).pipe(Effect.catchCause(report));
    this.#forgetItemTurns(turnId);
    this.#forgetTurnState(turnId);
    this.#rerunItems.endTurn(turnId);
    this.#skippedWelcomes.delete(turnId);
    if (runningThreadId && this.#conversation.isRoutineSession(runningThreadId))
      yield* this.#closeRoutineSession(runningThreadId, !this.#subagentsWork(agentId, turnId));
    yield* turnStep(() => this.#mailboxSync.emitQueue(agentId)).pipe(Effect.catchCause(report));
    yield* turnStep(() => {
      for (const { delivery } of deliveries) {
        if (delivery.sender.kind === "agent") this.#hooks.scheduleDrain(delivery.sender.agentId);
      }
      this.#hooks.scheduleDrain(agentId);
    }).pipe(Effect.catchCause(report));
  }, Effect.uninterruptible);

  #countSessionFailure(
    running: { client: AgentClient },
    threadId: string,
    status: string,
    count: boolean,
    needsFreshSession: boolean,
  ): boolean {
    if (running.client.provider !== "antigravity") return false;
    if (status === "completed") this.#sessionFailures.delete(threadId);
    if (status !== "failed" || !count) return false;
    const failures = (this.#sessionFailures.get(threadId) ?? 0) + 1;
    if (needsFreshSession || failures >= SESSION_FAILURE_LIMIT) {
      this.#sessionFailures.delete(threadId);
      return true;
    }
    this.#sessionFailures.set(threadId, failures);
    if (this.#sessionFailures.size > ENDED_TURN_LIMIT) {
      const [oldest] = this.#sessionFailures.keys();
      if (oldest !== undefined) this.#sessionFailures.delete(oldest);
    }
    return false;
  }

  #cancelledImageRequest(
    agentId: string,
    turnId: string,
    provider: AgentClient["provider"],
    message: string,
  ): string | null {
    const failure = cancelledImageRequestFailure(provider, message);
    if (failure === null) return null;
    return failedTurnImages(this.#mailbox.findDeliveriesByTurn(agentId, turnId)).length > 0 ? failure : null;
  }

  #endsOnStoppedImage(
    agentId: string,
    threadId: string,
    turnId: string,
    message: string,
    causeCode: CauseCode,
  ): boolean {
    const running = this.#runningTurns.get(turnId);
    if (!running) return false;
    const backupTakes = FAILOVER_CAUSES.has(causeCode) && this.#hooks.mayFailOver(agentId, turnId);
    if (this.#cancelledImageRequest(agentId, turnId, running.client.provider, message) !== null) return !backupTakes;
    if (!this.#stopsOnEarlierImage(agentId, threadId, turnId, running, message)) return false;
    const inChannel =
      this.#conversation.channelForThread(this.#conversation.publicThreadId(agentId, threadId)) !== null;
    return !inChannel || !backupTakes;
  }

  #stopsOnEarlierImage(
    agentId: string,
    threadId: string,
    turnId: string,
    running: RunningTurn | undefined,
    message: string,
  ): boolean {
    if (!running || running.produced || running.acted) return false;
    if (cancelledImageRequestFailure(running.client.provider, message) === null) return false;
    const publicThreadId = this.#conversation.publicThreadId(agentId, threadId);
    const deliveries = this.#mailbox.findDeliveriesByTurn(agentId, turnId);
    return (
      deliveries.length > 0 &&
      failedTurnImages(deliveries).length === 0 &&
      deliveries.every(({ delivery }) => !this.#refusedRetries.has(delivery.id)) &&
      this.#conversation
        .ensureSnapshot(agentId, publicThreadId)
        .messages.some((item) => item.attachments?.some((attachment) => attachment.kind === "image"))
    );
  }

  forgetImageLimit(agentId: string, threadId: string): void {
    this.#imageLimitedChats.delete(`${agentId}\u0000${threadId}`);
  }

  #imageLimitChat(agentId: string, threadId: string, turnId: string): ImageLimitChat | null {
    const publicThreadId = this.#conversation.publicThreadId(agentId, threadId);
    if (this.#conversation.isExecutionThread(publicThreadId) || this.#conversation.isRoutineSession(threadId))
      return null;
    return { key: `${agentId}\u0000${publicThreadId}`, model: this.#hooks.turnModel(agentId, turnId) ?? null };
  }

  #noteImageLimit(chat: ImageLimitChat | null, status: string, reportedError: string | undefined): void {
    if (chat === null) return;
    if (status === "completed") this.#imageLimitedChats.delete(chat.key);
    if (status !== "failed" || reportedError === undefined || !isImageCountDiagnostic(reportedError)) return;
    this.#imageLimitedChats.delete(chat.key);
    this.#imageLimitedChats.set(chat.key, chat.model);
    if (this.#imageLimitedChats.size > ENDED_TURN_LIMIT) {
      const [oldest] = this.#imageLimitedChats.keys();
      if (oldest !== undefined) this.#imageLimitedChats.delete(oldest);
    }
  }

  readonly #dropFailingSession = Effect.fn("TurnLifecycle.dropFailingSession")(function* (
    this: TurnLifecycle,
    agentId: string,
    threadId: string,
    provider: AgentClient["provider"],
    images: readonly string[] = [],
  ) {
    logger.warn("A provider session cannot answer; OpenBot opens a new one.", {
      provider,
      images: images.length,
    });
    yield* this.#hooks.dropRefusedSession(agentId, threadId, images);
  });

  #forgetItemTurns(turnId: string): void {
    for (const [itemId, itemTurnId] of this.#itemTurns) if (itemTurnId === turnId) this.#itemTurns.delete(itemId);
  }

  #forgetTurnState(turnId: string): void {
    this.#turnErrors.delete(turnId);
    this.#shownTurnErrors.delete(turnId);
    this.#turnCauses.delete(turnId);
    this.#freshSessionTurns.delete(turnId);
    this.#refusedRequestTurns.delete(turnId);
    this.#limitedTurns.delete(turnId);
    this.#backupWaitTurns.delete(turnId);
    this.#heldTurnTexts.delete(turnId);
    this.#creditsRefusedTurns.delete(turnId);
    this.#failoverTurns.delete(turnId);
    this.#compactionFailures.delete(turnId);
    this.#contextFullTurns.delete(turnId);
    this.#compactionRefusedTurns.delete(turnId);
    this.#noUpdateTurns.delete(turnId);
    this.#taskStartTurns.delete(turnId);
  }

  #markEnded(turnId: string): void {
    this.#endedTurns.add(turnId);
    if (this.#endedTurns.size > ENDED_TURN_LIMIT) {
      const [oldest] = this.#endedTurns;
      if (oldest !== undefined) this.#endedTurns.delete(oldest);
    }
  }

  readonly #dropSafetyBlockedTurn = Effect.fn("TurnLifecycle.dropSafetyBlockedTurn")(function* (
    this: TurnLifecycle,
    block: SafetyBlock,
    agentId: string,
    client: AgentClient | null,
    threadId: string,
    turnId: string,
    reason: string,
  ) {
    const dropped =
      client !== null &&
      (yield* client
        .request(
          "thread/revert",
          { threadId, beforeTurnId: turnId },
          decodeRecordResponse,
          SAFETY_BLOCK_REVERT_TIMEOUT_MS,
        )
        .pipe(
          Effect.as(true),
          Effect.catch((error) => {
            logger.warn("A provider kept a turn that its safety check blocked.", {
              provider: client.provider,
              error: this.#hooks.redactMcp(String(error.cause ?? error.message)),
            });
            return Effect.succeed(false);
          }),
        ));
    return safetyBlockText(block, reason, dropped, this.#conversationPlace(agentId, threadId));
  });

  #conversationPlace(agentId: string, threadId: string | null): ConversationPlace {
    const publicThreadId = threadId === null ? null : this.#conversation.publicThreadId(agentId, threadId);
    if (this.#conversation.isSideThread(publicThreadId)) return "sideThread";
    return this.#conversation.isExecutionThread(publicThreadId) ? "linkedChat" : "mainChat";
  }

  #noteRefusedCompaction(
    agentId: string,
    threadId: string,
    turnId: string,
    provider: AgentProviderId,
    error: DynamicRecord | null | undefined,
  ): boolean {
    const message = getString(error, "message") ?? "";
    if (isCodexRefusedCompaction(provider, message, getString(error, "codexErrorInfo"))) {
      const name = agentProviderName(provider);
      return this.#compaction.providerRefused(threadId, turnId, {
        notice: sourceText("error.backend.contextCompactionRefused", { provider: name }),
        stoppedNotice: sourceText("error.backend.contextCompactionRefusedStopped", { provider: name }),
      });
    }
    const block = safetyBlock(provider, error);
    if (!block.inCompaction || !block.stopsConversation) return false;
    const notice = safetyBlockText(block, message, false, this.#conversationPlace(agentId, threadId));
    return this.#compaction.providerRefused(threadId, turnId, { notice, stoppedNotice: notice });
  }

  #showKeptSafetyBlock(agentId: string, threadId: string | null, turnId: string): void {
    const block = this.#safetyBlockedTurns.get(turnId);
    if (!block) return;
    this.#safetyBlockedTurns.delete(turnId);
    this.#hooks.emitError(
      "agent_error",
      safetyBlockText(block, this.#turnErrors.get(turnId) ?? "", false, this.#conversationPlace(agentId, threadId)),
      agentId,
      {
        causeCode: "content_blocked",
        provider: block.provider,
        turnId,
      },
    );
  }

  #mayRetryAlone(deliveries: readonly DeliveryContext[]): boolean {
    const retries = deliveries.map(({ delivery }) => this.#refusedRetries.get(delivery.id));
    return deliveries.length > 1 && retries.includes("together") && !retries.includes("alone");
  }

  readonly #retryRefusedTurn = Effect.fn("TurnLifecycle.retryRefusedTurn")(function* (
    this: TurnLifecycle,
    agentId: string,
    threadId: string,
    turnId: string,
    snapshot: ConversationSnapshot,
    deliveries: readonly DeliveryContext[],
    continuation?: UsageLimitContinuation,
    refusedFiles?: readonly string[],
  ) {
    const alone = deliveries.some(({ delivery }) => this.#refusedRetries.has(delivery.id));
    for (const { delivery } of deliveries) this.#refusedRetries.set(delivery.id, alone ? "alone" : "together");
    yield* this.#requeueTurn(
      agentId,
      threadId,
      turnId,
      snapshot,
      deliveries,
      continuation,
      undefined,
      undefined,
      !alone,
    );
    yield* this.#hooks.dropRefusedSession(agentId, threadId, undefined, refusedFiles);
    this.#hooks.scheduleDrain(agentId);
  }, Effect.uninterruptible);

  /**
   * Fork (docs/fork/FEATURES.md #136): queues a failed teammate turn's deliveries again, each with its
   * marker: the teammate's requests run once more with the retry line, the other messages of the turn
   * start with them (`MailboxStore.forkRetryCompanions`).
   */
  readonly #forkRetryTurn = Effect.fn("TurnLifecycle.forkRetryTurn")(function* (
    this: TurnLifecycle,
    agentId: string,
    threadId: string,
    turnId: string,
    snapshot: ConversationSnapshot,
    deliveries: readonly DeliveryContext[],
    reason: string,
  ) {
    logger.warn("A teammate's turn failed on a temporary cause; its hand-off runs once more.", {
      agentId,
      turnId,
      deliveries: deliveries.length,
    });
    const at = new Date().toISOString();
    for (const { delivery } of deliveries) {
      const request =
        delivery.sender.kind === "agent" &&
        delivery.sender.agentId !== agentId &&
        this.#mailbox.expectsReply(delivery.messageId);
      yield* this.#mailbox
        .forkRequeueForRetry(delivery.id, { kind: request ? "retry" : "steered", turnId, reason, at })
        .pipe(toTurnOperationFailed);
      this.#mailboxSync.syncDeliveryMessage(snapshot, delivery.id);
    }
    for (let index = snapshot.messages.length - 1; index >= 0; index -= 1)
      if (isEmptyAttemptText(snapshot.messages[index], turnId)) snapshot.messages.splice(index, 1);
    this.#conversation.emitConversation(snapshot, "turn.completed", { turnId, status: "interrupted" });
    try {
      this.#mailboxSync.emitQueue(agentId);
    } catch (error) {
      this.#hooks.emitError("delivery_reconciliation_pending", error, agentId);
      this.#mailboxSync.retryDeliveryReconciliation(agentId);
    }
    this.#hooks.emit({
      type: "turn-completed",
      agentId,
      threadId: this.#conversation.publicThreadId(agentId, threadId),
      turnId,
      status: "interrupted",
      origin: deliveries[0]?.delivery.sender.kind ?? "unknown",
    });
  }, Effect.uninterruptible);

  readonly #closeAnswered = Effect.fn("TurnLifecycle.closeAnswered")(function* (
    this: TurnLifecycle,
    snapshot: ConversationSnapshot,
    answered: readonly DeliveryContext[],
  ) {
    for (const { delivery } of answered) {
      this.#refusedRetries.delete(delivery.id);
      this.#failoverRetries.delete(delivery.id);
      this.#emptyAnswerRetries.delete(delivery.id);
      yield* this.#mailbox.markTerminal(delivery.id, "completed", null).pipe(toTurnOperationFailed);
      this.#mailboxSync.syncDeliveryMessage(snapshot, delivery.id);
    }
  }, Effect.uninterruptible);

  readonly #requeueTurn = Effect.fn("TurnLifecycle.requeueTurn")(function* (
    this: TurnLifecycle,
    agentId: string,
    threadId: string,
    turnId: string,
    snapshot: ConversationSnapshot,
    deliveries: readonly DeliveryContext[],
    resumeAfterUsageLimit?: UsageLimitContinuation,
    failureReports?: ReadonlySet<string>,
    finished?: ReadonlyMap<string, UsageLimitContinuation>,
    startsTogether = true,
  ) {
    const taskThread = this.#conversation.publicThreadId(agentId, threadId);
    const stoppedTask =
      this.#taskForThread(agentId, threadId) !== null && this.#conversation.channelForThread(taskThread) === null
        ? taskThread
        : null;
    if (!resumeAfterUsageLimit)
      for (let index = snapshot.messages.length - 1; index >= 0; index -= 1) {
        const message = snapshot.messages[index];
        if (isEmptyAttemptText(message, turnId) || (message && failureReports?.has(message.id)))
          snapshot.messages.splice(index, 1);
      }
    for (const { delivery, resumeAfterUsageLimit: earlier } of deliveries) {
      const finishedWork = finished?.get(delivery.id);
      const resume = finishedWork ?? resumeAfterUsageLimit;
      let continuation: UsageLimitContinuation | undefined;
      if (resume) {
        const ids = new Set(earlier?.previousTurnIds);
        for (const id of resume.previousTurnIds) ids.add(id);
        const outcome = strongerOutcome([earlier?.outcome, this.#turnOutcomes.get(turnId)]);
        continuation = { ...resume, previousTurnIds: [...ids], ...(outcome ? { outcome } : {}) };
        if (!finishedWork)
          continuation.workSteps = [earlier?.workSteps, resume.workSteps].filter(Boolean).join("\n\n").slice(-6000);
      }
      yield* this.#mailbox
        .requeueRefused(delivery.id, continuation, finishedWork !== undefined, startsTogether)
        .pipe(toTurnOperationFailed);
      this.#mailboxSync.syncDeliveryMessage(snapshot, delivery.id);
      if (stoppedTask) keepBounded(this.#stoppedTaskDeliveries, delivery.id, { agentId, threadId: stoppedTask });
    }
    this.#conversation.emitConversation(snapshot, "turn.completed", { turnId, status: "interrupted" });
    try {
      this.#mailboxSync.emitQueue(agentId);
    } catch (error) {
      this.#hooks.emitError("delivery_reconciliation_pending", error, agentId);
      this.#mailboxSync.retryDeliveryReconciliation(agentId);
    }
    this.#emitTurnCompleted({
      type: "turn-completed",
      agentId,
      threadId: this.#conversation.publicThreadId(agentId, threadId),
      turnId,
      status: "interrupted",
      origin: deliveries[0]?.delivery.sender.kind ?? "unknown",
    });
  }, Effect.uninterruptible);

  #markProduced(turnId: string, acted: boolean, streamed = acted, reaction = false, wroteOutput = true): void {
    const running = this.#runningTurns.get(turnId);
    if (!running) return;
    running.produced = true;
    if (wroteOutput) running.wroteOutput = true;
    if (acted) running.acted = true;
    if (acted && !reaction) running.workedBesidesReaction = true;
    if (streamed) running.firstOutputAt ??= Date.now();
  }

  readonly #associateStartedTurn = Effect.fn("TurnLifecycle.associateStartedTurn")(function* (
    this: TurnLifecycle,
    agentId: string,
    laneId: string | null,
    turnId: string,
    snapshot: ConversationSnapshot,
  ) {
    const deliveries = yield* turnStep(() => this.#mailbox.startingDeliveriesForAgent(agentId, laneId));
    if (deliveries.length === 0) return;
    const startedAt = new Date().toISOString();
    yield* Effect.gen({ self: this }, function* () {
      for (const { delivery } of deliveries) {
        yield* this.#mailbox.markRunning(delivery.id, turnId, startedAt).pipe(toTurnOperationFailed);
        yield* turnStep(() => this.#mailboxSync.syncDeliveryMessage(snapshot, delivery.id));
      }
      yield* turnStep(() => this.#mailboxSync.emitQueue(agentId));
    }).pipe(
      Effect.catch((failure) =>
        Effect.sync(() => this.#hooks.emitError("delivery_turn_association_failed", failure.cause, agentId)),
      ),
    );
  }, Effect.uninterruptible);

  /** Fork (docs/fork/FEATURES.md #131): the requests from other agents among a turn's deliveries. */
  #teammateRequests(agentId: string, deliveries: readonly DeliveryContext[]): DeliveryContext[] {
    return deliveries.filter(
      ({ delivery }) =>
        delivery.sender.kind === "agent" &&
        delivery.sender.agentId !== agentId &&
        this.#mailbox.expectsReply(delivery.messageId),
    );
  }

  /**
   * Fork (docs/fork/FEATURES.md #131): the end of the resume turn after a hung provider. Its answer
   * goes to the teammates whose requests the ended turn held; if it failed and does not resume again,
   * they get the failure note they would have got at once.
   */
  readonly #settleRestartWake = Effect.fn("TurnLifecycle.settleRestartWake")(function* (
    this: TurnLifecycle,
    agentId: string,
    turnId: string,
    deliveries: readonly DeliveryContext[],
    outcome: string,
    resumesAgain: string | null,
    answer: string | undefined,
  ) {
    const pending = this.#forkRestartPending.get(agentId);
    if (
      !pending ||
      !deliveries.some(({ delivery }) => delivery.sender.kind === "routine" && delivery.sender.runId === pending.waitId)
    )
      return;
    this.#forkRestartPending.delete(agentId);
    if (resumesAgain !== null) {
      this.#forkRestartPending.set(agentId, { waitId: resumesAgain, deliveryIds: pending.deliveryIds });
      return;
    }
    for (const deliveryId of pending.deliveryIds) {
      const request = this.#mailbox.getDelivery(deliveryId);
      if (!request) continue;
      if (outcome !== "completed" || !answer) {
        yield* this.#answerFailedRequest(agentId, deliveryId, true);
        continue;
      }
      if (!this.#mailbox.hasReplyFrom(agentId, request.delivery.messageId))
        yield* this.#relayLaterResult(agentId, turnId, request, answer).pipe(
          Effect.catch((failure) =>
            Effect.sync(() => this.#hooks.emitError("failed_request_answer_failed", failure.cause, agentId)),
          ),
        );
    }
  });

  #noteProviderRestart(agentId: string, deliveryId: string): Effect.Effect<void> {
    return this.#mailbox
      .noteProviderRestart(deliveryId, this.#store.get(agentId)?.name ?? agentId, (id) => this.#store.has(id))
      .pipe(
        Effect.match({
          onFailure: (failure) => this.#hooks.emitError("failed_request_answer_failed", failure.cause, agentId),
          onSuccess: (requesterId) => {
            if (requesterId) {
              this.#mailboxSync.emitQueue(requesterId);
              this.#hooks.scheduleDrain(requesterId);
            }
          },
        }),
      );
  }

  readonly #requeueUnreadSteers = Effect.fn("TurnLifecycle.requeueUnreadSteers")(function* (
    this: TurnLifecycle,
    agentId: string,
    threadId: string,
    turnId: string,
    reported: readonly string[],
  ) {
    const deliveryIds = reported.filter((deliveryId) => this.#mailbox.steeredIntoOtherWork(deliveryId));
    if (deliveryIds.length === 0) return;
    for (const deliveryId of deliveryIds)
      yield* this.#mailbox
        .restoreUnsteered(deliveryId, turnId)
        .pipe(
          Effect.catch((failure) =>
            Effect.sync(() => this.#hooks.emitError("delivery_turn_association_failed", failure.cause, agentId)),
          ),
        );
    yield* turnStep(() => {
      const restored = new Set(
        deliveryIds.filter((deliveryId) => this.#mailbox.getDelivery(deliveryId)?.delivery.status === "queued"),
      );
      if (restored.size === 0) return;
      for (const deliveryId of restored) this.#hooks.dropClosedTeammateQuestion(deliveryId);
      const snapshot = this.#conversation.ensureSnapshot(agentId, this.#conversation.publicThreadId(agentId, threadId));
      for (let index = snapshot.messages.length - 1; index >= 0; index -= 1)
        if (restored.has(snapshot.messages[index]?.id ?? "")) snapshot.messages.splice(index, 1);
      this.#mailboxSync.syncMailboxMessages(snapshot);
      this.#mailboxSync.emitQueue(agentId);
    }).pipe(
      Effect.catchCause((cause) =>
        reportOriginalFailure(cause, (failure) => this.#hooks.emitError("turn_completion_failed", failure, agentId)),
      ),
    );
  });

  #answerFailedRequest(
    agentId: string,
    deliveryId: string,
    temporary: boolean,
    extra: readonly string[] = [],
    evidence: FailedTurnEvidence | null = null,
    stoppedByUser = false,
    blocked = false,
  ): Effect.Effect<boolean> {
    return this.#mailbox
      .answerFailedRequest(
        deliveryId,
        (taskId) => this.#hooks.taskOpen(taskId),
        (id) => this.#store.has(id),
        false,
        temporary,
        extra,
        evidence,
        stoppedByUser,
        blocked,
      )
      .pipe(
        Effect.match({
          onFailure: (failure) => {
            this.#hooks.emitError("failed_request_answer_failed", failure.cause, agentId);
            return false;
          },
          onSuccess: (requesterId) => {
            if (requesterId) this.#mailboxSync.emitQueue(requesterId);
            return requesterId !== null;
          },
        }),
      );
  }

  /**
   * The notes to the agents whose messages a failed or stopped turn held. Fork (docs/fork/FEATURES.md
   * #136, GAPS R3-3): on a failure, each sender gets one note: the first of its requests that gets one
   * lists its other messages of the turn (and says which run again); a sender with only messages that
   * need no answer gets one note that lists them. Before, each request had its own note and the others
   * were dropped without a word.
   */
  readonly #forkFailureNotes = Effect.fn("TurnLifecycle.forkFailureNotes")(function* (
    this: TurnLifecycle,
    agentId: string,
    deliveries: readonly DeliveryContext[],
    terminal: string,
    temporary: boolean,
    held: ReadonlySet<string>,
    steeredAgain: ReadonlySet<string>,
    reason: string,
    evidence: FailedTurnEvidence | null = null,
    stoppedByUser = false,
    blocked = false,
  ) {
    const failed = terminal === "failed";
    const noted = new Set<string>();
    const senderOf = (delivery: QueueDelivery) =>
      delivery.sender.kind === "agent" && delivery.sender.agentId !== agentId ? delivery.sender.agentId : null;
    for (const { delivery, forkRetry: marker } of deliveries) {
      if (held.has(delivery.id)) {
        yield* this.#noteProviderRestart(agentId, delivery.id);
        continue;
      }
      const sender = senderOf(delivery);
      if (failed && steeredAgain.has(delivery.id)) continue;
      if (failed && sender !== null && noted.has(sender)) continue;
      const others = failed
        ? deliveries.filter(
            (other) => other.delivery.id !== delivery.id && sender !== null && senderOf(other.delivery) === sender,
          )
        : [];
      const listed = others.filter((other) => !steeredAgain.has(other.delivery.id) && !held.has(other.delivery.id));
      const again = others.filter((other) => steeredAgain.has(other.delivery.id));
      const extra = [
        ...(failed && marker?.kind === "retry"
          ? [`OpenBot already ran this request once more by itself (the first attempt failed: ${marker.reason}).`]
          : []),
        ...forkListedMessages(
          listed.map(({ delivery: item }) => item),
          "Your other messages in that turn were not handled either:",
        ),
        ...forkListedMessages(
          again.map(({ delivery: item }) => item),
          "These messages of yours from that turn are queued again for the teammate's next turn:",
        ),
      ];
      if (
        (yield* this.#answerFailedRequest(agentId, delivery.id, temporary, extra, evidence, stoppedByUser, blocked)) &&
        sender !== null
      )
        noted.add(sender);
    }
    if (!failed) return;
    // Senders whose messages in the failed turn needed no answer, so no note covered them. Not a reply
    // (a teammate's report or OpenBot's own note): a note about that would go back and forth.
    const unnoted = new Map<string, string[]>();
    for (const { delivery, channelId } of deliveries) {
      const sender = senderOf(delivery);
      if (sender === null || noted.has(sender) || channelId !== undefined || delivery.replyToMessageId !== null)
        continue;
      if (steeredAgain.has(delivery.id) || held.has(delivery.id)) continue;
      unnoted.set(sender, [...(unnoted.get(sender) ?? []), delivery.id]);
    }
    for (const ids of unnoted.values()) {
      const requesterId = yield* this.#mailbox
        .forkNoteUnhandled(ids, reason, (id) => this.#store.has(id))
        .pipe(
          Effect.catch((failure) =>
            Effect.sync(() => {
              this.#hooks.emitError("failed_request_answer_failed", failure.cause, agentId);
              return null;
            }),
          ),
        );
      if (requesterId) this.#mailboxSync.emitQueue(requesterId);
    }
  });

  #sendsResult(
    agentId: string,
    turnId: string,
    delivery: QueueDelivery,
    turnDeliveries: readonly DeliveryContext[],
    text: string | undefined,
  ): boolean {
    if (delivery.sender.kind !== "agent") return false;
    const messageId = delivery.messageId;
    const originAgentId = this.#mailbox.chainOriginAgentId(messageId);
    const recipientAgentId = delivery.sender.agentId;
    if (!this.#store.has(recipientAgentId)) return false;
    const requestIds = new Set(
      turnDeliveries
        .filter(
          ({ delivery: other }) =>
            other.sender.kind === "agent" &&
            other.sender.agentId === recipientAgentId &&
            this.#mailbox.expectsReply(other.messageId),
        )
        .map(({ delivery: other }) => other.messageId),
    );
    return !(
      !originAgentId ||
      originAgentId === agentId ||
      !this.#mailbox.expectsReply(messageId) ||
      this.#mailbox.hasResultFrom(agentId, messageId) ||
      this.#mailbox.heldByTask(agentId, messageId) ||
      this.#mailbox.hasAgentReplyOrRequestFromTurnTo(agentId, turnId, recipientAgentId, requestIds) ||
      (text === undefined && this.#mailbox.hasRequestFromTurn(agentId, turnId)) ||
      this.#mailbox.steeredIntoOtherWork(delivery.id)
    );
  }

  readonly #relayAgentResult = Effect.fn("TurnLifecycle.relayAgentResult")(function* (
    this: TurnLifecycle,
    agentId: string,
    turnId: string,
    delivery: DeliveryContext,
    turnDeliveries: readonly DeliveryContext[],
    text: string | undefined,
    noResult: string,
  ) {
    if (!this.#sendsResult(agentId, turnId, delivery.delivery, turnDeliveries, text)) return false;
    if (delivery.delivery.sender.kind !== "agent") return false;
    yield* this.#sendResult(
      agentId,
      turnId,
      delivery.delivery.messageId,
      delivery.delivery.sender.agentId,
      text ?? noResult,
    );
    return true;
  });

  readonly #relayLaterResult = Effect.fn("TurnLifecycle.relayLaterResult")(function* (
    this: TurnLifecycle,
    agentId: string,
    turnId: string,
    { delivery }: DeliveryContext,
    text: string,
  ) {
    if (delivery.sender.kind !== "agent" || !this.#store.has(delivery.sender.agentId)) return false;
    if (this.#mailbox.hasAgentMessageFromTurnTo(agentId, turnId, delivery.sender.agentId, new Set())) return false;
    yield* this.#sendResult(agentId, turnId, delivery.messageId, delivery.sender.agentId, text);
    return true;
  });

  readonly #relayTaskResults = Effect.fn("TurnLifecycle.relayTaskResults")(function* (
    this: TurnLifecycle,
    agentId: string,
    turnId: string,
    deliveries: readonly DeliveryContext[],
    text: string,
  ) {
    const reportedTaskIds = new Set(
      deliveries.flatMap(({ delivery, senderTaskId }) =>
        senderTaskId && delivery.sender.kind === "agent" && delivery.sender.agentId === agentId ? [senderTaskId] : [],
      ),
    );
    const finishedTaskIds = new Set(
      [...reportedTaskIds].filter((taskId) => !this.#mailbox.taskStillWorks(agentId, taskId)),
    );
    const requestIds = new Set(
      [...finishedTaskIds].flatMap((taskId) => this.#mailbox.requestsHeldByTask(agentId, taskId)),
    );
    const turnRequestIds = new Set(deliveries.map(({ delivery }) => delivery.messageId));
    for (const requestId of requestIds) {
      const requesterId = this.#mailbox.requestSenderAgentId(requestId);
      if (
        !requesterId ||
        !this.#store.has(requesterId) ||
        this.#mailbox.hasResultFrom(agentId, requestId) ||
        this.#mailbox.hasAgentMessageFromTurnTo(agentId, turnId, requesterId, turnRequestIds) ||
        this.#mailbox.heldByTask(agentId, requestId, finishedTaskIds)
      )
        continue;
      yield* this.#sendResult(agentId, turnId, requestId, requesterId, text);
    }
  });

  readonly #sendResult = Effect.fn("TurnLifecycle.sendResult")(function* (
    this: TurnLifecycle,
    agentId: string,
    turnId: string,
    messageId: string,
    recipientAgentId: string,
    text: string,
  ) {
    // Fork (docs/fork/FEATURES.md #135): a "Status: done" answer to a request with a check runs it first;
    // the first failure goes back to the teammate instead of to the requester.
    const teamGuards = forkHub.teamGuards;
    const gate = teamGuards
      ? yield* Effect.promise(() =>
          teamGuards.gateReply({
            teammateId: agentId,
            requestId: messageId,
            recipientAgentIds: [recipientAgentId],
            text,
            via: "auto",
          }),
        )
      : null;
    if (gate?.kind === "held" || gate?.kind === "refuse") return;
    const answerTaskId = this.#mailbox.answerTaskId(agentId, messageId, [recipientAgentId]);
    const taskId = answerTaskId && this.#hooks.taskOpen(answerTaskId) ? answerTaskId : undefined;
    const senderTaskId = this.#mailbox.teammateThreadOfRequest(agentId, messageId);
    const receipt = yield* this.#mailbox
      .enqueue({
        sender: { kind: "agent", agentId },
        requesterIds: this.#mailbox.requesterIds(messageId),
        recipientAgentIds: [recipientAgentId],
        text: gate?.kind === "send" ? gate.text : text,
        replyToMessageId: messageId,
        ...(taskId ? { taskId } : {}),
        ...(senderTaskId ? { senderTaskId } : {}),
        expectsReply: false,
        idempotencyKey: `${AUTO_RESULT_KEY_PREFIX}${turnId}:${messageId}`,
      })
      .pipe(toTurnOperationFailed);
    const senderSnapshot = this.#conversation.snapshotToUpdate(agentId);
    if (senderSnapshot) {
      this.#mailboxSync.syncMailboxMessages(senderSnapshot);
      this.#conversation.emitConversation(senderSnapshot);
    }
    for (const queued of receipt.deliveries) yield* this.#hooks.steerAgentMessage(recipientAgentId, queued.id);
    this.#mailboxSync.emitQueue(recipientAgentId);
    this.#hooks.scheduleDrain(recipientAgentId);
  }, Effect.uninterruptible);

  #usageSession(agentId: string, threadId: string, source: AgentClient) {
    const saved = this.#store.get(agentId);
    if (!saved) return undefined;
    const agent = this.#hooks.threadAgent(saved, threadId);
    const session =
      this.#store.database
        .listProviderSessions(this.#conversation.publicThreadId(agentId, threadId))
        .find((entry) => entry.externalSessionId === threadId && entry.provider === source.provider) ??
      (this.#conversation.isRoutineSession(threadId)
        ? { id: `routine:${threadId}`, provider: source.provider, createdAt: new Date().toISOString() }
        : undefined);
    return session ? { agent, session } : undefined;
  }

  readonly #recordSkillLoads = Effect.fn("TurnLifecycle.recordSkillLoads")(function* (
    this: TurnLifecycle,
    agentId: string,
    threadId: string,
    turnId: string,
    itemId: string,
    cwd: string | null,
    loads: readonly SkillLoad[],
    source: AgentClient,
  ) {
    const found = this.#usageSession(agentId, threadId, source);
    if (!found) return;
    const sizes: (number | null)[] = [];
    for (const load of loads)
      sizes.push(
        yield* skillLoadTokens(load, {
          cwd,
          workspace: found.agent.workspacePath ?? null,
          provider: found.session.provider,
          skillFolders: source.skillFolders?.(found.agent.model),
        }),
      );
    const owner = this.#usageSession(agentId, threadId, source);
    if (!owner) return;
    const { agent, session } = owner;
    const usage = this.#store.database.usage;
    const model = usage.turnModel(agent.id, session.id, turnId) ?? agent.model;
    const occurredAt = new Date().toISOString();
    try {
      for (const [index, load] of loads.entries())
        usage.recordSkillLoad({
          agentId: agent.id,
          sessionId: session.id,
          turnId,
          itemId,
          provider: session.provider,
          model,
          skill: load.skill,
          tokens: sizes[index] ?? null,
          occurredAt,
        });
    } catch {
      this.#hooks.emitError("usage_collection_failed", new Error("Usage data could not be saved."), agentId);
    }
  });

  /**
   * Fork (docs/fork/FEATURES.md, vanish-2 V1): the stored id of a provider item of a running turn. A
   * progress note id that an earlier run of the same turn wrote gets a new id, so the earlier note stays.
   */
  #runItemId(agentId: string, turnId: string, itemId: string): string {
    const running = this.#runningTurns.get(turnId);
    return running ? this.#rerunItems.itemId(agentId, turnId, running.startedAt, itemId) : itemId;
  }

  /** Fork (docs/fork/FEATURES.md, vanish-2 V2): the stored copy of a reply that is still being written. */
  #storedStreamingMessage(agentId: string, turnId: string, itemId: string): ConversationMessage | undefined {
    if (!this.#runningTurns.has(turnId)) return undefined;
    return storedStreamingRow(this.#store.database.readTurnAssistantMessages(agentId, turnId), itemId);
  }

  readonly #applyItem = Effect.fn("TurnLifecycle.applyItem")(function* (
    this: TurnLifecycle,
    agentId: string,
    threadId: string,
    turnId: string,
    item: ThreadItem,
    completed: boolean,
  ) {
    if (!completed && this.#endedTurns.has(turnId)) return;
    if (isString(item.id)) this.#lastTurnItems.set(turnId, item.id);
    if (item.type === "userMessage") this.#retriedAnswers.delete(turnId);
    const usage = completed ? toolUsage(item) : null;
    if (usage) this.#hooks.emitToolUsage({ ...usage, agentId, turnId });
    if (!completed && item.type !== "userMessage") this.#clearRetryWait(agentId, threadId, turnId);
    if (yield* this.#images.handleItem(agentId, threadId, turnId, item, completed)) return;
    const toolProgress = toolProgressText(item, completed, (text) => this.#hooks.redactMcp(text));
    const running = this.#runningTurns.get(turnId);
    const openTools = running?.openTools;
    if (running && isToolItem(item) && isString(item.id)) {
      running.toolsSinceCompaction.add(item.id);
      const mcpTool = completed ? undefined : toolUsage(item)?.tool;
      if (completed) running.openMcpTools.delete(item.id);
      else if (mcpTool) running.openMcpTools.set(item.id, mcpTool);
    }
    const failure = completed ? toolFailureText(item, (text) => this.#hooks.redactMcp(text)) : null;
    this.#observeTraceStep(turnId, item, { completed, toolProgress, failure });
    const steps = openTools
      ? openTools.progress(item, completed, toolProgress, failure)
      : toolProgress
        ? [{ detail: toolProgress, activity: toolActivity(item, completed), error: failure }]
        : [];
    if (steps.length > 0 || isToolItem(item)) {
      const publicThreadId = this.#conversation.publicThreadId(agentId, threadId);
      for (const step of steps)
        this.#emitTurnProgress(
          agentId,
          publicThreadId,
          turnId,
          step.detail,
          step.activity,
          step.error,
          running?.openRetry?.wait,
        );
      const openRetry = running?.openRetry;
      if (openRetry && !openRetry.wait) this.#emitTurnProgress(agentId, publicThreadId, turnId, openRetry.detail);
      return;
    }
    if (completed && item.type !== "agentMessage" && isString(item.id)) {
      const reply = this.#replyMask.finish(item.id);
      if (reply) this.#showFinishedReply(reply);
    }
    if (item.type !== "agentMessage" || !isString(item.id)) return;
    const snapshot = this.#conversation.ensureSnapshot(agentId, threadId);
    let message =
      this.#heldQuietAnswers.get(turnId)?.get(item.id)?.message ??
      snapshot.messages.find((candidate) => candidate.id === item.id);
    const fresh = message === undefined;
    if (!message) {
      message = newAssistantMessage(item.id, turnId);
      snapshot.messages.push(message);
    }
    if (isString(item.text)) message.text = this.#replyMask.complete(item.id, item.text);
    if (isString(item.phase)) message.itemType = item.phase;
    message.status = completed ? "completed" : "streaming";
    this.trackItem(item.id, turnId);
    const held = this.#holdsQuietAnswer(agentId, threadId, threadId, turnId, snapshot, message, fresh);
    if (item.failedAttempt === true) this.#failedAttempts.set(item.id, turnId);
    else this.#failedAttempts.delete(item.id);
    const replacedAnswerIds = getArray(item, "replacedAnswerIds").filter(isString);
    if (replacedAnswerIds.length > 0) this.#retriedAnswers.set(turnId, new Set(replacedAnswerIds));
    if (completed && isReplyAnswer(message)) this.#dropRetriedAnswers(agentId, snapshot, turnId, item.id);
    if (held) return;
    this.#conversation.emitConversation(snapshot);
  });

  #applyPlan(agentId: string, threadId: string, turnId: string, plan: ConversationPlan): void {
    const snapshot = this.#conversation.ensureSnapshot(agentId, threadId);
    const id = `${turnId}:plan`;
    let message = snapshot.messages.find((candidate) => candidate.id === id);
    // Fork: the step that runs now follows the order in which steps start. A new turn's plan
    // continues the open steps of the agent's last plan.
    const previous =
      message?.plan ??
      snapshot.messages.findLast((candidate) => candidate.itemType === CONVERSATION_PLAN_ITEM_TYPE)?.plan;
    if (!message) {
      message = newAssistantMessage(id, turnId);
      snapshot.messages.push(message);
    }
    const previousStep = conversationPlanStep(message.plan);
    message.itemType = CONVERSATION_PLAN_ITEM_TYPE;
    message.text = conversationPlanText(plan);
    message.plan = withPlanCurrent(previous, plan);
    message.status = "streaming";
    this.trackItem(id, turnId);
    this.#conversation.emitConversation(snapshot);
    const step = conversationPlanStep(plan);
    if (previousStep?.current !== step?.current || previousStep?.total !== step?.total) {
      this.#hooks.emitRuntimeSnapshot();
    }
  }

  #applySubagents(agentId: string, threadId: string, turnId: string, subagents: ConversationSubagent[]): void {
    const snapshot = this.#conversation.ensureSnapshot(agentId, threadId);
    const id = `${turnId}:subagents`;
    let message = snapshot.messages.find((candidate) => candidate.id === id);
    if (!message && !this.#runningTurns.has(turnId)) {
      message = this.#store.database.readConversationMessages(agentId, snapshot.threadId, [id])[0];
      if (!message) {
        if (this.#trackSubagents(agentId, turnId, subagents)) this.#hooks.emitRuntimeSnapshot();
        return;
      }
      snapshot.messages.push(message);
    }
    if (!message) {
      message = newAssistantMessage(id, turnId);
      snapshot.messages.push(message);
      this.trackItem(id, turnId);
    }
    const previous = message.subagents;
    if (
      ![...this.#runningTurns.values()].some(
        (running) =>
          running.agentId === agentId &&
          this.#conversation.publicThreadId(agentId, running.threadId) === snapshot.threadId,
      )
    ) {
      const key = `${agentId}\u0000${snapshot.threadId}`;
      for (const subagent of subagents)
        if (
          subagent.background &&
          subagent.status !== "running" &&
          previous?.find((candidate) => candidate.id === subagent.id)?.status === "running"
        )
          this.#unreadReports.set(key, (this.#unreadReports.get(key) ?? new Map()).set(subagent.id, turnId));
    }
    message.itemType = CONVERSATION_SUBAGENTS_ITEM_TYPE;
    message.text = conversationSubagentsText(subagents);
    message.subagents = subagents;
    if (previous && subagentStates(previous) === subagentStates(subagents)) {
      this.#conversation.emitReplacedMessage(snapshot, id, "turn.subagents-updated");
      return;
    }
    this.#conversation.emitConversation(snapshot);
    if (this.#trackSubagents(agentId, turnId, subagents)) this.#hooks.emitRuntimeSnapshot();
    const publicThreadId = snapshot.threadId;
    if (!publicThreadId) return;
    // Fork (docs/fork/FEATURES.md, "Background work stays open and reaches the phone"): subagents that
    // end after their turn ended tell the channel task that waits for them and the phone.
    if (!this.#runningTurns.has(turnId)) {
      const runningBefore = new Set(previous?.filter((subagent) => subagent.status === "running").map(({ id }) => id));
      const ended = subagents.flatMap((subagent) =>
        runningBefore.has(subagent.id) && subagent.status !== "running"
          ? [{ id: subagent.id, title: subagent.title, status: subagent.status }]
          : [],
      );
      if (ended.length > 0)
        this.#hooks.emit({
          type: "subagents-ended",
          agentId,
          threadId: publicThreadId,
          turnId,
          subagents: ended,
          running: subagents.some((subagent) => subagent.status === "running"),
        });
    }
    const failedBefore = new Set(previous?.filter((subagent) => subagent.status === "failed").map(({ id }) => id));
    for (const subagent of subagents)
      if (subagent.status === "failed" && !failedBefore.has(subagent.id))
        this.#hooks.emit({
          type: "subagent-failed",
          agentId,
          threadId: publicThreadId,
          turnId,
          subagentId: subagent.id,
          title: subagent.title,
        });
  }

  #trackSubagents(agentId: string, turnId: string, subagents: readonly ConversationSubagent[] | undefined): boolean {
    const running = subagents?.some((subagent) => subagent.status === "running") === true;
    const turns = this.#subagentTurns.get(agentId);
    if (running === (turns?.has(turnId) === true)) return false;
    if (running) this.#subagentTurns.set(agentId, (turns ?? new Set()).add(turnId));
    else if (turns) {
      turns.delete(turnId);
      this.#subagentThreads.delete(turnId);
      if (turns.size === 0) this.#subagentTurns.delete(agentId);
    }
    return true;
  }

  #subagentsWork(agentId: string, turnId: string): boolean {
    if (this.#subagentTurns.get(agentId)?.has(turnId)) return true;
    for (const parent of this.#codexChildren.values()) if (parent.turnId === turnId) return true;
    return false;
  }

  #applyCodexSubagents(
    agentId: string,
    threadId: string,
    turnId: string,
    item: DynamicRecord,
    client: AgentClient,
  ): void {
    const followsUp = item.tool === "sendInput" || item.tool === "resumeAgent";
    const ended = new Set<string>();
    if (!followsUp)
      for (const [child, state] of Object.entries(getRecord(item, "agentsStates") ?? {}))
        if (codexSubagentStatus(getString(state, "status"))) ended.add(child);
    for (const child of ended) if (this.#codexChildren.get(child)?.turnId === turnId) this.#codexChildren.delete(child);
    for (const receiver of getArray(item, "receiverThreadIds").filter(isString)) {
      if (followsUp) this.#noteCodexFollowUp(receiver, { agentId, threadId, turnId }, client);
      this.#linkCodexChildUsage(
        receiver,
        { agentId, threadId, turnId },
        getString(item, "model"),
        item.tool === "spawnAgent",
      );
    }
    const snapshot = this.#conversation.ensureSnapshot(agentId, threadId);
    const current = snapshot.messages.find((candidate) => candidate.id === `${turnId}:subagents`)?.subagents ?? [];
    const reported = followsUp ? { ...item, agentsStates: {} } : item;
    const agent = this.#store.list().find((entry) => entry.id === agentId);
    const subagents = foldCodexSubagentItem(current, reported, new Date().toISOString(), {
      parent: agent ? { model: agent.model, effort: agent.reasoningEffort } : undefined,
      resolved: this.#codexSubagentModels,
    });
    const clamped = subagents && clampConversationSubagents(subagents);
    if (!clamped) return;
    for (const subagent of clamped)
      if (subagent.status === "running") {
        this.#trackCodexChild(subagent.id, { agentId, threadId, turnId }, client);
        this.#linkCodexChildUsage(subagent.id, { agentId, threadId, turnId }, subagent.agentType, false);
      } else {
        if (ended.has(subagent.id)) this.#codexChildren.delete(subagent.id);
        if (!this.#runningTurns.has(turnId)) this.#codexChildUsage.delete(subagent.id);
      }
    this.#applySubagents(agentId, threadId, turnId, clamped);
  }

  #applyCodexSubagentActivity(
    agentId: string,
    threadId: string,
    turnId: string,
    item: DynamicRecord,
    client: AgentClient,
  ): void {
    const childThreadId = getString(item, "agentThreadId");
    if (!childThreadId) return;
    const kind = getString(item, "kind");
    const starts = kind === "started" || kind === "interacted";
    if (kind === "completed" && this.#reportsEarlierCodexTurn(childThreadId)) return;
    const tracked = kind === "started" ? undefined : this.#codexChildren.get(childThreadId);
    if (starts && (!tracked || !this.#codexOwners.has(childThreadId)))
      this.#trackCodexChild(childThreadId, tracked ?? { agentId, threadId, turnId }, client);
    if (starts) this.#noteCodexFollowUp(childThreadId, { agentId, threadId, turnId }, client);
    const parent = this.#codexChildren.get(childThreadId) ?? { agentId, threadId, turnId };
    if (starts) this.#linkCodexChildUsage(childThreadId, parent, getString(item, "model"), kind === "started");
    else if (!this.#runningTurns.has(parent.turnId)) this.#codexChildUsage.delete(childThreadId);
    const snapshot = this.#conversation.ensureSnapshot(parent.agentId, parent.threadId);
    const id = `${parent.turnId}:subagents`;
    const current =
      snapshot.messages.find((candidate) => candidate.id === id)?.subagents ??
      this.#store.database.readConversationMessages(parent.agentId, snapshot.threadId, [id])[0]?.subagents ??
      [];
    const agent = this.#store.list().find((entry) => entry.id === parent.agentId);
    const subagents = foldCodexSubagentActivity(current, item, new Date().toISOString(), {
      parent: agent ? { model: agent.model, effort: agent.reasoningEffort } : undefined,
      resolved: this.#codexSubagentModels,
    });
    const clamped = subagents && clampConversationSubagents(subagents);
    if (clamped) this.#applySubagents(parent.agentId, parent.threadId, parent.turnId, clamped);
    if (!starts) this.#codexChildren.delete(childThreadId);
  }

  #reportsEarlierCodexTurn(child: string): boolean {
    const owner = this.#codexOwners.get(child);
    if (!owner) return false;
    owner.endsWithoutReport -= 1;
    return owner.endsWithoutReport >= 0 && this.#codexChildTurns.has(child);
  }

  workingCodexChildren(
    agentId: string,
    turnId: string,
  ): Array<{ threadId: string; turnId: string; client: AgentClient }> {
    const turnIds = new Set(
      [...this.#codexChildren.values()]
        .filter((parent) => parent.agentId === agentId && !this.#runningTurns.has(parent.turnId))
        .map((parent) => parent.turnId),
    );
    if (!turnIds.has(turnId)) return [];
    const children = [...turnIds].flatMap((ended) => this.#workingCodexChildren(ended));
    return children.some((child) => this.#codexChildren.get(child.threadId)?.turnId === turnId) ? children : [];
  }

  #workingCodexChildren(turnId: string): Array<{ threadId: string; turnId: string; client: AgentClient }> {
    return [...this.#codexChildren]
      .filter(([, parent]) => parent.turnId === turnId)
      .flatMap(([threadId]) => {
        const live = this.#codexChildTurns.get(threadId);
        return live ? [{ threadId, ...live }] : [];
      });
  }

  #endCodexChild(childThreadId: string, turnStatus: string | null, endsInParentTurn = false): void {
    const parent = this.#codexChildren.get(childThreadId);
    if (!parent || (!endsInParentTurn && this.#runningTurns.has(parent.turnId))) return;
    this.#codexChildren.delete(childThreadId);
    if (!this.#runningTurns.has(parent.turnId)) this.#codexChildUsage.delete(childThreadId);
    const snapshot = this.#conversation.ensureSnapshot(parent.agentId, parent.threadId);
    const id = `${parent.turnId}:subagents`;
    const current =
      snapshot.messages.find((candidate) => candidate.id === id)?.subagents ??
      this.#store.database.readConversationMessages(parent.agentId, snapshot.threadId, [id])[0]?.subagents;
    if (!current) {
      const working = this.#workingCodexChildren(parent.turnId).length > 0;
      if (!working && this.#trackSubagents(parent.agentId, parent.turnId, [])) this.#hooks.emitRuntimeSnapshot();
      return;
    }
    const subagents = endCodexChild(current, childThreadId, turnStatus, new Date().toISOString());
    if (subagents) this.#applySubagents(parent.agentId, parent.threadId, parent.turnId, subagents);
  }

  #noteCodexFollowUp(child: string, parent: CodexSubagentParent, client: AgentClient): void {
    const owner = this.#codexOwners.get(child);
    if (owner?.client !== client || owner.threadId !== parent.threadId || owner.agentId !== parent.agentId) return;
    owner.parentTurnId = parent.turnId;
    if (owner.sawTurn && this.#codexChildTurns.has(child) && !this.#codexChildren.has(child))
      this.#resumeCodexChild(child, parent, owner);
  }

  #resumeCodexChild(child: string, parent: CodexSubagentParent, owner: CodexChildOwner): void {
    const { agentId, threadId, turnId } = parent;
    const now = new Date().toISOString();
    const rows = this.#subagentRows(agentId, threadId, turnId);
    const row = rows.find(({ id }) => id === child);
    const earlier = row ?? this.#subagentRows(agentId, threadId, owner.rowTurnId).find(({ id }) => id === child);
    const resumed: ConversationSubagent = {
      id: child,
      title: earlier?.title ?? child,
      agentType: earlier?.agentType ?? null,
      prompt: earlier?.prompt ?? null,
      status: "running",
      startedAt: row?.startedAt ?? now,
      endedAt: null,
      steps: row?.steps ?? [],
      error: null,
    };
    this.#codexChildren.set(child, parent);
    owner.rowTurnId = turnId;
    owner.resumed = true;
    this.#linkCodexChildUsage(child, parent, resumed.agentType, false);
    if (row?.status === "running") return;
    const subagents = clampConversationSubagents(
      row ? rows.map((other) => (other === row ? resumed : other)) : [...rows, resumed],
    );
    if (subagents) this.#applySubagents(agentId, threadId, turnId, subagents);
  }

  #subagentRows(agentId: string, threadId: string, turnId: string): readonly ConversationSubagent[] {
    const snapshot = this.#conversation.ensureSnapshot(agentId, threadId);
    const id = `${turnId}:subagents`;
    const message =
      snapshot.messages.find((candidate) => candidate.id === id) ??
      this.#store.database.readConversationMessages(agentId, snapshot.threadId, [id])[0];
    return message?.subagents ?? [];
  }

  #forgetCodexSession(threadId: string, client?: AgentClient): void {
    for (const [child, owner] of this.#codexOwners) {
      if (client && owner.client !== client) continue;
      const works = this.#codexChildTurns.get(child)?.client === owner.client;
      if (child === threadId || (owner.threadId === threadId && !works)) this.#codexOwners.delete(child);
    }
  }

  #trackCodexChild(child: string, parent: CodexSubagentParent, client: AgentClient): void {
    const { agentId, threadId } = parent;
    if (client.provider !== "codex" || this.#conversation.openClientFor(threadId) !== client) return;
    if (this.#conversation.agentForThread(child)) return;
    const owner = this.#codexOwners.get(child);
    if (owner && (owner.client !== client || owner.threadId !== threadId || owner.agentId !== agentId)) return;
    if (!owner) {
      const sawTurn = this.#codexChildTurns.get(child)?.client === client;
      this.#codexOwners.set(child, {
        agentId,
        threadId,
        client,
        sawTurn,
        resumed: false,
        parentTurnId: parent.turnId,
        rowTurnId: parent.turnId,
        endsWithoutReport: 0,
      });
    } else owner.rowTurnId = parent.turnId;
    this.#codexChildren.set(child, parent);
  }

  #startCodexChild(child: string, turnId: string, client: AgentClient): void {
    const owner = this.#codexOwners.get(child);
    const previous = this.#codexChildTurns.get(child);
    if (previous?.client === client && previous.turnId === turnId) return;
    this.#codexChildTurns.set(child, { turnId, client });
    if (!owner || owner.client !== client) return;
    owner.endsWithoutReport = Math.max(0, owner.endsWithoutReport);
    const resumed = owner.sawTurn || !this.#codexChildren.has(child);
    owner.sawTurn = true;
    if (!resumed) return;
    const { agentId, threadId } = owner;
    const running = [...this.#runningTurns].flatMap(([id, parent]) =>
      parent.client === client && parent.threadId === threadId && parent.agentId === agentId ? [id] : [],
    );
    const parentTurnId = running.length === 1 ? running[0] : owner.parentTurnId;
    if (parentTurnId) this.#resumeCodexChild(child, { agentId, threadId, turnId: parentTurnId }, owner);
  }

  readonly codexSubagentParent: CodexSubagentLookup = (child, turnId, client) => {
    const owner = this.#codexOwners.get(child);
    if (!owner || owner.client !== client) return;
    const { agentId, threadId } = owner;
    const openClient = this.#conversation.openClientFor(threadId);
    if (this.#conversation.agentForThread(threadId) !== agentId || (openClient && openClient !== client)) {
      this.#codexOwners.delete(child);
      return;
    }
    const live = this.#codexChildTurns.get(child);
    if (live ? live.client !== client || live.turnId !== turnId : owner.sawTurn) return;
    const active = this.#codexChildren.get(child);
    return active?.agentId === agentId && active.threadId === threadId ? active : undefined;
  };

  #linkCodexChildUsage(
    childThreadId: string,
    parent: CodexSubagentParent,
    model: string | null,
    spawned: boolean,
  ): void {
    const known = this.#codexChildUsage.get(childThreadId);
    this.#codexChildUsage.set(childThreadId, {
      ...parent,
      model: model ?? known?.model ?? null,
      spawned: spawned || (known?.spawned ?? false),
    });
    const unlinked = this.#unlinkedCodexChildUsage.get(childThreadId);
    if (!unlinked) return;
    this.#unlinkedCodexChildUsage.delete(childThreadId);
    this.#collectCodexChildUsage(childThreadId, unlinked.params, unlinked.source);
  }

  #collectCodexChildUsage(childThreadId: string, params: unknown, source: AgentClient): void {
    const child = this.#codexChildUsage.get(childThreadId);
    if (!child) {
      this.#unlinkedCodexChildUsage.delete(childThreadId);
      this.#unlinkedCodexChildUsage.set(childThreadId, { params, source });
      const oldest = this.#unlinkedCodexChildUsage.keys().next().value;
      if (this.#unlinkedCodexChildUsage.size > UNLINKED_CODEX_CHILD_USAGE_LIMIT && oldest !== undefined)
        this.#unlinkedCodexChildUsage.delete(oldest);
      return;
    }
    const usage = this.#usageSession(child.agentId, child.threadId, source);
    if (!usage) return;
    try {
      collectCodexChildUsage(
        this.#store.database.usage,
        usage.agent,
        usage.session,
        { threadId: childThreadId, turnId: child.turnId, model: child.model, spawned: child.spawned },
        params,
      );
    } catch {
      this.#hooks.emitError("usage_collection_failed", new Error("Usage data could not be saved."), child.agentId);
    }
  }

  #applyCodexChildItem(childThreadId: string, item: DynamicRecord | null): void {
    const parent = this.#codexChildren.get(childThreadId);
    if (!parent || !item) return;
    this.#lastEventAt.set(parent.agentId, Date.now());
    const snapshot = this.#conversation.ensureSnapshot(parent.agentId, parent.threadId);
    const current = snapshot.messages.find((candidate) => candidate.id === `${parent.turnId}:subagents`)?.subagents;
    const subagents = current && foldCodexChildItem(current, childThreadId, item);
    const clamped = subagents && clampConversationSubagents(subagents);
    if (clamped) this.#applySubagents(parent.agentId, parent.threadId, parent.turnId, clamped);
  }

  #clearPlan(agentId: string, threadId: string, turnId: string): void {
    const snapshot = this.#conversation.ensureSnapshot(agentId, threadId);
    const index = snapshot.messages.findIndex((candidate) => candidate.id === `${turnId}:plan`);
    if (index < 0) return;
    snapshot.messages.splice(index, 1);
    this.#itemTurns.delete(`${turnId}:plan`);
    this.#conversation.emitConversation(snapshot);
  }

  #observeTraceStep(
    turnId: string,
    item: ThreadItem,
    step: {
      completed: boolean;
      toolProgress: string | null;
      failure: string | null;
    },
  ): void {
    const { toolProgress, failure } = step;
    const completed = step.completed && getString(item, "status") !== "interrupted";
    if (!isString(item.id)) return;
    if (isToolItem(item)) {
      if (item.type === "dynamicToolCall" && openBotTool(item) === "wait_for_command") return;
      if (isNoUpdateToolCall(item))
        this.#noUpdateSteps.set(turnId, (this.#noUpdateSteps.get(turnId) ?? new Set()).add(item.id));
      if (this.#hooks.checkFinish !== undefined && isSearchTool(item)) keepBounded(this.#searchTurns, turnId, true);
      const failed = completed && toolFailed(item);
      // Fork (docs/fork/FEATURES.md #135): the team watchdog sees the tool calls of running turns.
      forkHub.teamWatchdog?.tools.observe(turnId, item, completed, failed);
      if (completed && !failed) this.#noteOutcome(turnId, outcomeOfItem(item));
      this.#traces.observe(turnId, item.id, "tool", {
        completed,
        failed,
        shell: toolUsage(item)?.kind === "command",
        text: toolProgress,
        error: failure,
        ...toolTraceDetail(item, (text) => this.#hooks.redactMcp(text)),
        ...(this.#hooks.checkFinish === undefined
          ? {}
          : {
              tool: toolCallName(item),
              input: completed ? toolInputText(item, (text) => redactText(this.#hooks.redactMcp(text))) : null,
              result: completed
                ? toolResultText(
                    item,
                    (text) => redactText(this.#hooks.redactMcp(text)),
                    (text) =>
                      routineResultSummary(toolCallName(item), text) ??
                      historySearchSummary(
                        toolCallName(item),
                        toolInputText(item, (input) => input),
                        text,
                      ),
                  )
                : null,
              evidence: completed ? toolEvidence(item) : null,
              folder: item.type === "commandExecution" && isString(item.cwd) ? item.cwd : null,
            }),
      });
    } else if (item.type === "agentMessage")
      this.#traces.observe(turnId, item.id, item.phase === "commentary" ? "reasoning" : "message", { completed });
  }

  #finishTrace(
    agentId: string,
    turnId: string,
    status: string,
    sentAt: number | null,
    session: SessionStart | null,
  ): ConversationTurnTrace | null {
    const end = new Date();
    const finished = this.#traces.take(turnId, end.toISOString());
    if (!finished) return null;
    const { trace, metrics } = finished;
    let usage = null;
    try {
      const since = new Date(Date.parse(trace.startedAt) - TURN_USAGE_MARGIN_MS).toISOString();
      usage = this.#store.database.usage.readTurnTotals(agentId, turnId, since);
    } catch (error) {
      logger.warn("The usage of a turn could not be read for its trace.", { error });
    }
    turnMetrics.info("Turn", {
      ...metrics,
      platform: process.platform,
      session,
      elapsedMs: sentAt === null ? null : Math.max(metrics.turnMs, end.getTime() - sentAt),
      status: status === "completed" || status === "interrupted" ? status : "failed",
      modelRequests: metrics.provider === "codex" ? (usage?.codexRequests ?? null) : metrics.modelRequests,
      cachedInput: usage?.cachedInputKnown ? usage.cachedInput : null,
      uncachedInput: usage?.uncachedInput ?? null,
      cacheCreation: usage?.cacheCreation ?? null,
      costUsd: usage?.costUsd ?? null,
      costSource: usage?.costSource ?? null,
    });
    return usage ? { ...trace, tokens: usage.tokens, cachedInput: usage.cachedInput, costUsd: usage.costUsd } : trace;
  }

  #attachTrace(
    messages: ConversationMessage[],
    turnId: string,
    trace: ConversationTurnTrace,
  ): ConversationMessage | undefined {
    const message = traceMessage(messages, turnId);
    if (!message) return undefined;
    message.trace = trace;
    return message;
  }

  #emitTurnProgress(
    agentId: string,
    threadId: string,
    turnId: string,
    text: string,
    activity: AgentStepActivity | null = null,
    error: string | null = null,
    retry: TurnRetryWait | null = null,
    writesCall = false,
  ): void {
    const running = writesCall || (this.#runningTurns.get(turnId)?.openTools.size ?? 0) > 0;
    this.#hooks.emit({
      type: "turn-progress",
      agentId,
      threadId,
      turnId,
      detail: text,
      ...(running ? { running } : {}),
      ...(activity ? { activity } : {}),
      ...(error ? { error } : {}),
      ...(retry ? { retry } : {}),
    });
  }
}

function answeredRequestTurn(
  deliveries: readonly DeliveryContext[],
  snapshot: ConversationSnapshot,
  turnId: string,
  followsUpOwnAnswer: FollowsUpOwnAnswer,
): boolean {
  return (
    deliveries.length > 0 &&
    deliveries.every(({ delivery }) => teammateRequest(delivery, followsUpOwnAnswer)) &&
    writesNoAnswer(snapshot, turnId)
  );
}

function addsNoResult(text: string): boolean {
  return isFillerAnswer(text) || isNoUpdateAnswer(text) || onlyAcknowledgesRequest(text);
}

function acknowledgesOnly(answer: ConversationMessage): boolean {
  return (
    !answer.attachments?.length &&
    !answer.imageGeneration &&
    !answer.videoGeneration &&
    onlyAcknowledgesRequest(answer.text)
  );
}

function turnIdsOfRequest(turnId: string, deliveries: readonly DeliveryContext[]): ReadonlySet<string> {
  return new Set([
    turnId,
    ...deliveries.flatMap(({ resumeAfterUsageLimit, planContinuation }) => [
      ...(resumeAfterUsageLimit?.previousTurnIds ?? []),
      ...(planContinuation?.turnIds ?? []),
    ]),
  ]);
}

function answerBeforeContinuation(
  messages: ConversationMessage[],
  deliveries: readonly DeliveryContext[],
  turnId: string,
): ConversationMessage | undefined {
  return deliveries
    .flatMap(({ planContinuation }) => planContinuation?.turnIds ?? [])
    .filter((id) => id !== turnId)
    .map((id) => latestTurnAnswer(messages, id))
    .findLast((message) => message !== undefined && !isEmptyRunAnswer(message.text));
}

function routineRunTurn(deliveries: readonly DeliveryContext[]): boolean {
  return deliveries.length > 0 && deliveries.every(({ delivery }) => delivery.sender.kind === "routine");
}

function selfStartedTurn(running: RunningTurn | undefined, deliveries: readonly DeliveryContext[]): boolean {
  return running?.unprompted === true && deliveries.length === 0;
}

function hasNoWords(text: string): boolean {
  return !/[\p{L}\p{N}]/u.test(text);
}

function dropPlaceholderAnswers(
  snapshot: ConversationSnapshot,
  turnId: string,
  isPlaceholder: (text: string) => boolean,
): void {
  for (let index = snapshot.messages.length - 1; index >= 0; index -= 1) {
    const message = snapshot.messages[index];
    if (message?.author !== "assistant" || message.turnId !== turnId) continue;
    if (
      message.itemType === "commentary" ||
      message.itemType === "question_prompt" ||
      message.itemType === CONVERSATION_PLAN_ITEM_TYPE ||
      message.itemType === CONVERSATION_SUBAGENTS_ITEM_TYPE
    )
      continue;
    if (message.attachments?.length || message.imageGeneration || message.videoGeneration) continue;
    if (!message.text.trim() || !isPlaceholder(message.text)) continue;
    snapshot.messages.splice(index, 1);
  }
}

function teammateReply(delivery: QueueDelivery): boolean {
  return delivery.sender.kind === "agent" && Boolean(delivery.replyToMessageId);
}

function dropEmptyAttempts(messages: ConversationMessage[], turnId: string): void {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    const row = message?.itemType === "final_answer" ? { ...message, itemType: "agentMessage" } : message;
    if (isEmptyAttemptText(row, turnId)) messages.splice(index, 1);
  }
}

function isEmptyAttemptText(message: ConversationMessage | undefined, turnId: string): boolean {
  return (
    message?.author === "assistant" &&
    message.turnId === turnId &&
    (message.itemType === "agentMessage" || message.itemType === "commentary") &&
    !message.text.trim() &&
    !message.attachments?.length &&
    !message.imageGeneration &&
    !message.videoGeneration
  );
}

export class TurnOperationFailed extends Schema.TaggedError<TurnOperationFailed>()("TurnOperationFailed", {
  cause: Schema.Defect(),
}) {}

const { sync: turnStep, rewrap: toTurnOperationFailed } = causeHelpers(TurnOperationFailed);

const NO_RESULT_STEP_LIMIT = 6;
const NO_RESULT_FILE_LIMIT = 8;
const NO_RESULT_TEXT_LIMIT = 160;
const NO_REPLY_NOTE = [
  "Status: no reply",
  "Result: OpenBot note, not written by this teammate: the teammate read your message and ended its turn without a reply. Do not send this message again.",
  "Evidence: none",
].join("\n");

function nothingToAddNote(stillWorks: boolean): string {
  return [
    "Status: nothing to add",
    "Result: OpenBot note, not written by this teammate: a background job of this teammate ended, and the teammate added nothing to its earlier answer.",
    "Evidence: none",
    stillWorks
      ? "Unblock: Other background work of this teammate still runs. Do not send the same request again while it runs. Wait for it, or ask the teammate for its state."
      : "Unblock: If the earlier answer does not have the result that you need, ask the teammate for the result.",
  ].join("\n");
}

function isNoReplyNote(delivery: QueueDelivery): boolean {
  return (
    delivery.sender.kind === "agent" &&
    delivery.expectsReply === false &&
    delivery.replyToMessageId !== null &&
    delivery.text === NO_REPLY_NOTE
  );
}

function noResultNote(
  messages: readonly ConversationMessage[],
  turnId: string,
  trace: ConversationTurnTrace | null,
  subagents: readonly ConversationSubagent[] | undefined,
  redact: (text: string) => string,
  withoutEvidence: string | null,
): string {
  const { lines, unblock } = turnEvidence(messages, turnId, trace, subagents, redact);
  if (lines.length === 0 && withoutEvidence !== null) return withoutEvidence;
  return [
    "Status: blocked",
    "Result: OpenBot note, not written by this teammate: the teammate's turn ended with no written result and no error. The requested work can be unfinished.",
    `Evidence: ${lines.length > 0 ? lines.join(" ") : "none"}`,
    `Unblock: ${unblock}`,
  ].join("\n");
}

function turnEvidence(
  messages: readonly ConversationMessage[],
  turnId: string,
  trace: ConversationTurnTrace | null,
  subagents: readonly ConversationSubagent[] | undefined,
  redact: (text: string) => string,
): FailedTurnEvidence {
  const line = (text: string) => redact(text).replace(/\s+/gu, " ").trim().slice(0, NO_RESULT_TEXT_LIMIT);
  const steps = trace?.steps.filter((step) => step.kind === "tool") ?? [];
  const files = messages
    .filter((message) => message.author === "assistant" && message.turnId === turnId)
    .flatMap((message) => message.attachments ?? [])
    .map((file) => line(file.name));
  const running = (subagents ?? []).filter((subagent) => subagent.status === "running");
  const evidence: string[] = [];
  if (steps.length > 0) {
    const failed = steps.filter((step) => step.failed).length;
    const shown = steps
      .slice(-NO_RESULT_STEP_LIMIT)
      .map(
        (step) =>
          `${line(step.command ?? step.text ?? "") || "tool"} (${step.endedAt === null ? "not finished" : step.failed ? "failed" : "completed"})`,
      );
    evidence.push(`Tool steps in the turn: ${steps.length}, failed: ${failed}. Last steps: ${shown.join("; ")}.`);
  }
  if (files.length > 0)
    evidence.push(`Files that the turn made (${files.length}): ${files.slice(-NO_RESULT_FILE_LIMIT).join(", ")}.`);
  if (running.length > 0)
    evidence.push(
      `Background work of the turn still runs (${running.length}): ${running
        .slice(0, NO_RESULT_STEP_LIMIT)
        .map((subagent) => line(subagent.title) || "subagent")
        .join("; ")}.`,
    );
  const unblock =
    running.length > 0
      ? "Do not send the same request again while the background work runs. Wait for it, or ask the teammate for its state."
      : evidence.length > 0
        ? "Do not send the same request again. Check the steps and files above first, then finish the rest yourself or ask the teammate only for the part that is missing."
        : "Check what is done, then finish the rest yourself or send the teammate a narrower request.";
  return { lines: evidence, unblock };
}

function isRepeatedWork(item: { type?: unknown; phase?: unknown; text?: unknown; failureReport?: unknown }): boolean {
  if (item.type === "userMessage" || item.type === "reasoning" || item.type === "contextCompaction") return false;
  if (item.type !== "agentMessage") return true;
  if (item.failureReport === true) return false;
  return item.phase !== "commentary" && hasText(item);
}

export function turnStoppedNotice(turnId: string): ConversationMessage {
  return {
    id: `${turnId}:stopped`,
    turnId,
    author: "system",
    source: "system",
    status: "completed",
    createdAt: new Date().toISOString(),
    itemType: NO_ANSWER_NOTICE_ITEM_TYPE,
    text: sourceText("status.agent.turnStopped"),
  };
}

function turnFailureNotice(turnId: string, failure: string, provider: AgentProviderId): ConversationMessage {
  const fallback = sourceText("error.provider.acpRefusedNoReason", {
    provider: agentProviderDescriptor(provider).displayName,
  });
  return {
    id: `${turnId}:turn-failure`,
    author: "system",
    source: "system",
    status: "completed",
    createdAt: new Date().toISOString(),
    itemType: TURN_FAILURE_NOTICE_ITEM_TYPE,
    text: redactText(userErrorMessage(failure, fallback)),
  };
}

function noteBeforeLastSteps(
  provider: AgentProviderId,
  deliveries: readonly DeliveryContext[],
  running: RunningTurn,
): string | null {
  const userRequest = deliveries.every(({ delivery }) => delivery.sender.kind === "user");
  return provider === "antigravity" && userRequest ? running.lastNote : null;
}

const NO_ANSWER_CHECKED_PROVIDERS: ReadonlySet<AgentProviderId> = new Set([
  "codex",
  "claude",
  "pi",
  "opencode",
  ...KEY_ONLY_PROVIDERS,
]);

const NARRATION_KEEPING_TOOLS = new Set([
  "messaging_history",
  "messaging_list_places",
  "messaging_remember",
  "messaging_forget_memory",
  "remember",
  "forget_memory",
  "search_memories",
  "history_read",
  "history_search",
  "react_to_user_message",
]);

function waitsForStepEnd(running: RunningTurn, item: DynamicRecord, completed: boolean): boolean {
  const step = toThreadItem(item);
  if (step === null || step.id === undefined || !isToolItem(step)) return false;
  if (!completed) {
    running.narrationLaterTools.add(step.id);
    return true;
  }
  running.narrationLaterTools.delete(step.id);
  return getString(step, "status") === "interrupted";
}

const CHANNEL_NOTE_KEEPING_TOOLS = new Set([
  ...NARRATION_KEEPING_TOOLS,
  "channel_history",
  "channel_remember",
  "channel_forget_memory",
  "send_message",
]);

const PLAN_TOOL_NAMES = new Set(["todowrite", "todoread", "taskcreate", "taskupdate", "tasklist", "taskget"]);

function keepsChannelNote(item: DynamicRecord, completed: boolean): boolean {
  const threadItem = toThreadItem(item);
  if (threadItem === null) return false;
  if (isToolLoading(threadItem, openBotTool(threadItem))) return true;
  if (threadItem.type === "toolCall" && PLAN_TOOL_NAMES.has((getString(threadItem, "name") ?? "").toLowerCase()))
    return true;
  return keepsNarration(item, completed, CHANNEL_NOTE_KEEPING_TOOLS);
}

function keepsNarration(
  item: DynamicRecord,
  completed: boolean,
  tools: ReadonlySet<string> = NARRATION_KEEPING_TOOLS,
): boolean {
  const threadItem = toThreadItem(item);
  if (threadItem === null) return false;
  const tool = openBotTool(threadItem);
  if (tool !== null) return tools.has(tool);
  if (threadItem.type !== "toolCall" || getString(threadItem, "name") !== "execute") return false;
  if (!completed) return true;
  const calls = codeModeCalls(threadItem);
  return calls.length > 0 && calls.every((call) => tools.has(codeModeOpenBotTool(call) ?? ""));
}

const CHANNEL_RESULT_NAME = /(?:^|[._])channel_result$/u;
const BRIDGE_TOOL = /(?:^|[._])(?:tool_call|use_tool)$/u;
const CODE_CHANNEL_RESULT_CALL = /\bchannel_result\s*\(|["'`]openbot\.channel_result["'`]/u;

function channelNoteStep(item: DynamicRecord): "result" | "other" | null {
  const threadItem = toThreadItem(item);
  if (threadItem === null || !isToolItem(threadItem)) return null;
  if (openBotTool(threadItem) === "channel_result") return "result";
  if (threadItem.type !== "toolCall") return "other";
  const name = getString(threadItem, "name") ?? "";
  if (name === "execute") {
    const code = getString(getRecord(threadItem, "arguments"), "code");
    if (!code) return null;
    return CODE_CHANNEL_RESULT_CALL.test(code) ? "result" : "other";
  }
  if (!BRIDGE_TOOL.test(name)) return CHANNEL_RESULT_NAME.test(name) ? "result" : "other";
  const args = threadItem.arguments;
  const called = getString(args, "name") ?? getString(args, "tool") ?? getString(args, "tool_name");
  if (called === null) return null;
  return CHANNEL_RESULT_NAME.test(called) ? "result" : "other";
}

function codeModeCalls(item: ThreadItem): readonly unknown[] {
  if (item.type !== "toolCall" || getString(item, "name") !== "execute") return [];
  return getArray(getRecord(getRecord(item, "result"), "metadata"), "toolCalls");
}

function outcomeOfItem(item: ThreadItem): RoutineRunOutcome | null {
  const codeCalls = codeModeCalls(item).filter((call) => getString(call, "status") !== "error");
  return strongerOutcome([openBotTool(item), ...codeCalls.map(codeModeOpenBotTool)].map(outcomeOfTool));
}

function codeModeOpenBotTool(call: unknown): string | null {
  const tool = getString(call, "tool");
  const name = tool === "openbot.tool_call" ? getString(getRecord(call, "input"), "name") : tool;
  return name?.startsWith("openbot.") ? name.slice("openbot.".length) : null;
}

function isUserReactionCall(item: DynamicRecord): boolean {
  const threadItem = toThreadItem(item);
  return threadItem !== null && openBotTool(threadItem) === "react_to_user_message";
}

const FILE_WRITE_TOOL_KINDS: readonly unknown[] = ["edit", "delete", "move"];

function writesFiles(item: DynamicRecord): boolean {
  return item.type === "fileChange" || (item.type === "toolCall" && FILE_WRITE_TOOL_KINDS.includes(item.toolKind));
}

function commandLine(item: DynamicRecord): string {
  return getString(item, "command") ?? getString(getRecord(item, "arguments"), "command") ?? "";
}

function runsCommand(item: DynamicRecord): boolean {
  return item.type === "commandExecution" || (item.type === "toolCall" && item.toolKind === "execute");
}

function isTextAnswerItem(item: { type?: unknown; phase?: unknown; text?: unknown }): boolean {
  return item.type === "agentMessage" && item.phase !== "commentary" && hasText(item);
}

function isEmptyAnswer(item: { type?: unknown; phase?: unknown; text?: unknown }): boolean {
  return item.type === "agentMessage" && item.phase !== "commentary" && !hasText(item);
}

function isReplyAnswer(message: ConversationMessage): boolean {
  return (
    message.author === "assistant" &&
    message.itemType === "final_answer" &&
    message.status === "completed" &&
    message.text.trim() !== ""
  );
}

function isCutAnswer(message: ConversationMessage): boolean {
  return (
    message.author === "assistant" &&
    message.itemType === "final_answer" &&
    message.status === "streaming" &&
    message.text.trim() !== ""
  );
}

function hasText(item: { text?: unknown }): boolean {
  return isString(item.text) && item.text.trim() !== "";
}

function replaysStartedResult({ delivery, restartedResult, restartedTurnId }: DeliveryContext): boolean {
  return restartedResult === true && restartedTurnId !== undefined && answeredRequestId(delivery) !== null;
}

function showsResult(message: ConversationMessage): boolean {
  return (
    message.itemType !== CONVERSATION_PLAN_ITEM_TYPE &&
    message.itemType !== CONVERSATION_SUBAGENTS_ITEM_TYPE &&
    showsOutput(message)
  );
}

function showsOutput(message: ConversationMessage): boolean {
  return (
    message.author !== "user" &&
    message.delivery === undefined &&
    message.itemType !== "commentary" &&
    (message.text.trim() !== "" ||
      (message.attachments?.length ?? 0) > 0 ||
      message.imageGeneration !== undefined ||
      message.videoGeneration !== undefined ||
      message.questionPrompt !== undefined ||
      message.uiBlock !== undefined)
  );
}

function subagentStates(subagents: readonly ConversationSubagent[]): string {
  return subagents.map((subagent) => `${subagent.id}:${subagent.status}`).join("\n");
}

const ENDED_TASK_REPORT_REASON_LIMIT = 2_000;

function openBotStopOf(params: unknown, causeCode: CauseCode): OpenBotStop {
  if (isRecord(params) && params.openBotStop === "repetition") return "repetition";
  return causeCode === "turn_limit" ? "toolLoop" : "stalled";
}

function endedTaskReportNote(reason: string | null, fallback: string): string {
  return [
    "Status: blocked",
    `Result: OpenBot note, not written by this teammate: the task for this request ended, but the teammate's turn that read its result ended before the teammate answered. ${(reason ?? fallback).slice(0, ENDED_TASK_REPORT_REASON_LIMIT)}`,
    "Evidence: none",
    "Unblock: The teammate's chat has the task result. Send the request again if you still need the answer.",
  ].join("\n");
}

function reportedTaskKey(threadId: string, origin: string, taskId: string): string {
  return `${threadId}\u0000${origin}\u0000${taskId}`;
}

function startedTaskReports(params: unknown): Map<string, string[]> {
  const reports = new Map<string, string[]>();
  const listed = isRecord(params) && Array.isArray(params.taskReports) ? params.taskReports : [];
  for (const entry of listed) {
    const origin = getString(entry, "origin");
    const text = getString(entry, "text");
    if (origin !== null && text !== null) reports.set(origin, [...(reports.get(origin) ?? []), text]);
  }
  return reports;
}
