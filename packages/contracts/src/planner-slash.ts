/**
 * Fork (docs/fork/FEATURES.md #150, "`/task` in any chat"): the shapes of `/task`, its chat card, the drafts
 * a bot (or several) writes for a planner task, and the runs that work them. Writes still go through
 * `PlannerStore.apply`; these are the inputs of the `plannerSlash` IPC group and the agent tools.
 */

import { isIdentifier } from "./ipc-bounded-values";
import type { ConversationMessage } from "./ipc-conversation-messages";
import {
  isPlannerApplyResult,
  isPlannerTask,
  PLANNER_DRAFT_KINDS,
  PLANNER_DRAFT_STATES,
  type PlannerApplyResult,
  type PlannerDraftKind,
  type PlannerDraftState,
  type PlannerTask,
} from "./planner";
import { isDynamicRecord, isNumber, isOneOf, isString } from "./runtime-values";

/** A system message with this item type (plus the task id) is a task card in the chat. */
export const PLANNER_TASK_CARD_ITEM_TYPE_PREFIX = "planner-task:";

export function plannerTaskCardEvent(
  message: Pick<ConversationMessage, "author" | "source" | "status" | "itemType">,
): { taskId: string } | null {
  if (message.author !== "system" || message.source !== "system" || message.status !== "completed") return null;
  if (!message.itemType?.startsWith(PLANNER_TASK_CARD_ITEM_TYPE_PREFIX)) return null;
  const taskId = message.itemType.slice(PLANNER_TASK_CARD_ITEM_TYPE_PREFIX.length);
  return isIdentifier(taskId) ? { taskId } : null;
}

export const PLANNER_QUICK_TASK_LIMITS = { text: 4_000, messageIds: 50, agentIds: 8 } as const;

export interface PlannerQuickTaskInput {
  /** The chat's agent. */
  agentId: string;
  /** The side thread (AgentTasks task id) the command was typed in, or null for the agent's own chat. */
  agentTaskId?: string | null | undefined;
  /** What follows `/task` (may be empty when messages are selected). */
  text: string;
  replyToMessageId?: string | null | undefined;
  /** Selected messages (or the right-clicked one): their text becomes the task's context. */
  messageIds?: string[] | undefined;
}

export interface PlannerQuickTaskResult {
  task: PlannerTask;
  /** The chat card's message id. */
  messageId: string;
  /** How long the backend took, for the "under 150 ms" check. */
  ms: number;
}

export interface PlannerRequestDraftsInput {
  taskId: string;
  agentIds: string[];
  kind: PlannerDraftKind;
}

export interface PlannerAcceptDraftInput {
  taskId: string;
  draftId: string;
  /** Also mark the task done (the default). */
  complete?: boolean | undefined;
}

export interface PlannerAssignInput {
  taskId: string;
  agentId: string;
}

/** A draft that is queued, running or ready, for the island and the team board. */
export interface PlannerDraftRun {
  taskId: string;
  taskTitle: string;
  draftId: string;
  kind: PlannerDraftKind;
  agentId: string;
  agentTaskId?: string | undefined;
  threadId?: string | undefined;
  state: PlannerDraftState;
  startedAt: string;
  finishedAt?: string | undefined;
}

export function isPlannerQuickTaskResult(value: unknown): value is PlannerQuickTaskResult {
  return isDynamicRecord(value) && isPlannerTask(value.task) && isString(value.messageId) && isNumber(value.ms);
}

export function isPlannerTaskList(value: unknown): value is PlannerTask[] {
  return Array.isArray(value) && value.every(isPlannerTask);
}

export function isPlannerApplyResults(value: unknown): value is PlannerApplyResult[] {
  return Array.isArray(value) && value.every(isPlannerApplyResult);
}

export function isPlannerDraftRun(value: unknown): value is PlannerDraftRun {
  return (
    isDynamicRecord(value) &&
    isIdentifier(value.taskId) &&
    isString(value.taskTitle) &&
    isIdentifier(value.draftId) &&
    isOneOf(PLANNER_DRAFT_KINDS, value.kind) &&
    isIdentifier(value.agentId) &&
    isOneOf(PLANNER_DRAFT_STATES, value.state) &&
    isString(value.startedAt)
  );
}

export function isPlannerDraftRunList(value: unknown): value is PlannerDraftRun[] {
  return Array.isArray(value) && value.every(isPlannerDraftRun);
}
