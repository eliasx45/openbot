import type { AgentProviderId } from "@openbot/contracts/agent-providers";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import {
  CONVERSATION_MEMORY_CHANGES_ITEM_TYPE,
  CONVERSATION_PLAN_ITEM_TYPE,
  CONVERSATION_SUBAGENTS_ITEM_TYPE,
  CONVERSATION_TRACE_STEP_LIMIT,
  CONVERSATION_TRACE_TEXT_LIMIT,
  type ConversationMessage,
  type ConversationTraceStep,
  type ConversationTraceStepKind,
  type ConversationTurnTrace,
} from "@openbot/contracts/ipc";
import { redactText } from "@openbot/logging";

export interface ToolOutcome {
  tool: string | null;
  result: string | null;
  evidence: string | null;
}

interface RunningTrace {
  provider: AgentProviderId;
  startedAt: string;
  steps: ConversationTraceStep[];
  open: Map<string, ConversationTraceStep>;
  lastEventAt: Map<string, string>;
  lastItemId: string | null;
  segments: Map<string, number>;
  modelCalls: number | null;
  outcomes: Map<string, ToolOutcome>;
  commands: Set<string>;
  startedTools: Set<string>;
  limited: boolean;
  modelRequests: number | null;
}

function measuredSteps(trace: RunningTrace, end: string) {
  const start = Date.parse(trace.startedAt);
  const finish = Date.parse(end);
  let commandMs = 0;
  let toolMs = 0;
  let lastToolEnd = start;
  let lastCommandEnd = start;
  let timedCommands = 0;
  for (const step of trace.steps.values()) {
    if (!trace.startedTools.has(step.id) || !step.endedAt) continue;
    const from = Date.parse(step.startedAt);
    const to = Math.min(finish, Date.parse(step.endedAt));
    toolMs += Math.max(0, to - Math.max(from, lastToolEnd));
    lastToolEnd = Math.max(lastToolEnd, to);
    if (!trace.commands.has(step.id)) continue;
    timedCommands += 1;
    commandMs += Math.max(0, to - Math.max(from, lastCommandEnd));
    lastCommandEnd = Math.max(lastCommandEnd, to);
  }
  return {
    provider: trace.provider,
    turnMs: Math.max(0, finish - start),
    toolMs,
    commands: trace.commands.size,
    timedCommands,
    commandMs,
    modelRequests: trace.modelRequests,
    stepsLimited: trace.limited,
  };
}

export class TurnTraces {
  readonly #turns = new Map<string, RunningTrace>();

  begin(turnId: string, startedAt: string, provider: AgentProviderId = "codex"): void {
    this.#turns.set(turnId, {
      provider,
      startedAt,
      steps: [],
      open: new Map(),
      lastEventAt: new Map(),
      lastItemId: null,
      segments: new Map(),
      modelCalls: null,
      outcomes: new Map(),
      commands: new Set(),
      startedTools: new Set(),
      limited: false,
      modelRequests: null,
    });
  }

  countModelCall(turnId: string): void {
    const trace = this.#turns.get(turnId);
    if (trace) trace.modelCalls = (trace.modelCalls ?? 0) + 1;
  }

  observeModelRequests(turnId: string, count: unknown): void {
    const trace = this.#turns.get(turnId);
    if (trace && typeof count === "number" && Number.isSafeInteger(count) && count > 0)
      trace.modelRequests = (trace.modelRequests ?? 0) + count;
  }

  observe(
    turnId: string,
    itemId: string,
    kind: ConversationTraceStepKind,
    event: {
      completed: boolean;
      failed?: boolean;
      text?: string | null;
      command?: string | null;
      shell?: boolean;
      recipientAgentIds?: string[] | null;
      error?: string | null;
      tool?: string | null;
      result?: string | null;
      evidence?: string | null;
    },
  ): void {
    const trace = this.#turns.get(turnId);
    if (!trace || !itemId || itemId.length > INPUT_LIMITS.identifier) return;
    const now = new Date().toISOString();
    let step = trace.open.get(itemId);
    if (step && step.kind !== "tool" && kind !== "tool" && trace.lastItemId !== itemId) {
      // Another step came between: the open segment ends at its last event. A completion only ends it.
      step.endedAt = trace.lastEventAt.get(itemId) ?? step.startedAt;
      if (event.completed) {
        step.kind = kind;
        trace.open.delete(itemId);
        return;
      }
      step = undefined;
    }
    // A repeated completion of an item whose last segment has ended starts no new one.
    if (!step && event.completed && trace.segments.has(itemId)) return;
    trace.lastItemId = itemId;
    if (!step) {
      if (trace.steps.length >= CONVERSATION_TRACE_STEP_LIMIT) {
        trace.limited = true;
        return;
      }
      const segment = (trace.segments.get(itemId) ?? 0) + 1;
      const id = segment === 1 ? itemId : `${itemId}#${segment}`;
      if (id.length > INPUT_LIMITS.identifier) return;
      trace.segments.set(itemId, segment);
      step = { id, kind, startedAt: now, endedAt: null };
      trace.steps.push(step);
      trace.open.set(itemId, step);
    }
    if (step.kind !== "tool") {
      step.kind = kind;
      trace.lastEventAt.set(itemId, now);
    }
    if (kind === "tool" && !event.completed) trace.startedTools.add(step.id);
    if (event.shell) trace.commands.add(step.id);
    if (kind === "tool" && step.text === undefined && event.text)
      step.text = event.text.slice(0, CONVERSATION_TRACE_TEXT_LIMIT);
    const command = event.command?.trim();
    if (kind === "tool" && step.command === undefined && command)
      step.command = redactText(command).slice(0, CONVERSATION_TRACE_TEXT_LIMIT);
    if (kind === "tool" && step.recipientAgentIds === undefined && event.recipientAgentIds?.length)
      step.recipientAgentIds = [...event.recipientAgentIds];
    if (kind === "tool" && step.error === undefined && event.error) step.error = event.error;
    if (event.completed && step.endedAt === null) step.endedAt = now;
    if (event.completed && event.failed) step.failed = true;
    if (event.completed) trace.open.delete(itemId);
    if (step.kind === "tool" && (event.tool || event.result || event.evidence)) {
      const outcome = trace.outcomes.get(itemId);
      trace.outcomes.set(itemId, {
        tool: outcome?.tool ?? event.tool ?? null,
        result: event.result ?? outcome?.result ?? null,
        evidence: event.evidence ?? outcome?.evidence ?? null,
      });
    }
  }

  toolOutcomes(turnId: string): ReadonlyMap<string, ToolOutcome> {
    return this.#turns.get(turnId)?.outcomes ?? new Map();
  }

  take(turnId: string, endedAt: string) {
    const trace = this.#turns.get(turnId);
    this.#turns.delete(turnId);
    if (!trace) return null;
    // A thought that the turn's end completes ends at its own last event, not at the end of the turn.
    for (const [itemId, step] of trace.open)
      if (step.kind !== "tool" && step.endedAt === null) step.endedAt = trace.lastEventAt.get(itemId) ?? null;
    const result: ConversationTurnTrace = {
      startedAt: trace.startedAt,
      endedAt,
      steps: trace.steps,
      ...(trace.modelCalls === null ? {} : { modelCalls: trace.modelCalls }),
    };
    return { trace: result, metrics: measuredSteps(trace, endedAt) };
  }

  drop(turnId: string): void {
    this.#turns.delete(turnId);
  }

  clear(): void {
    this.#turns.clear();
  }
}

export function traceMessage(
  messages: readonly ConversationMessage[],
  turnId: string,
): ConversationMessage | undefined {
  let thinking: ConversationMessage | undefined;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.author !== "assistant" || message.turnId !== turnId) continue;
    if (message.itemType === "commentary") {
      thinking ??= message;
      continue;
    }
    if (
      message.itemType === "question_prompt" ||
      message.itemType === CONVERSATION_PLAN_ITEM_TYPE ||
      message.itemType === CONVERSATION_SUBAGENTS_ITEM_TYPE ||
      message.itemType === CONVERSATION_MEMORY_CHANGES_ITEM_TYPE
    )
      continue;
    if (message.text.trim()) return message;
  }
  return thinking;
}
