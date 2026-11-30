import { PLANNER_LIMITS, type PlannerActor, type PlannerApplyResult, type TaskDraft } from "@openbot/contracts/planner";
import { Effect } from "effect";
import { z } from "zod";
import { openBotToolFailure, openBotToolResult } from "../agent/routine-tools";
import { PlannerError, plannerId } from "./planner-ops";
import type { PlannerSlash } from "./planner-slash";
import type { PlannerStore } from "./planner-store";

/**
 * Fork (docs/fork/FEATURES.md #150): the agent side of "Draft with ▾" and the Drafts panel. Deferred tools
 * (found with tool_search). The user's other `/task` actions already have tools: `plan_create_task` (the chat
 * link is added on its own), `plan_complete_task` (the card's checkbox), `plan_update_task` with `assignees`
 * (change the bot). Approving a proposal has no tool on purpose: only the user approves.
 */

const person = z.string().min(1).max(128).describe('"me" (you) or an agent id');

const requestSchema = z.strictObject({
  taskId: plannerId,
  agentIds: z.array(person).min(1).max(8),
  kind: z.enum(["draft", "analysis"]).optional().describe("default draft"),
  reason: z.string().trim().min(1).max(PLANNER_LIMITS.reason).optional(),
});
const submitSchema = z.strictObject({
  taskId: plannerId.optional(),
  draftId: plannerId.optional(),
  summary: z.string().trim().min(1).max(4_000).describe("one line"),
  contentMd: z.string().max(PLANNER_LIMITS.text).optional(),
  files: z.array(z.string().min(1).max(4_096)).max(50).optional(),
  confidence: z.number().min(0).max(1).optional(),
  estimateMin: z.number().int().min(0).max(1_000_000).optional(),
  failed: z.boolean().optional(),
});
const listSchema = z.strictObject({ taskId: plannerId });
const acceptSchema = z.strictObject({
  taskId: plannerId,
  draftId: plannerId,
  complete: z.boolean().optional(),
  reason: z.string().trim().min(1).max(PLANNER_LIMITS.reason).optional(),
});

export const PLANNER_SLASH_TOOL_DEFINITIONS = [
  {
    name: "plan_request_drafts",
    description:
      "Ask bots to each draft a planner task in their own side thread (or write a read-only analysis). Asking others for a task you do not own waits for approval.",
    shape: requestSchema.shape,
  },
  {
    name: "plan_submit_draft",
    description: "Hand in your draft or analysis of a planner task. In a draft thread, no ids needed.",
    shape: submitSchema.shape,
  },
  {
    name: "plan_list_drafts",
    description: "A planner task's drafts and analyses.",
    shape: listSchema.shape,
  },
  {
    name: "plan_accept_draft",
    description:
      "Accept one draft of a planner task; the others are discarded and the task is done. Waits for approval unless you own the task.",
    shape: acceptSchema.shape,
  },
] as const;

export const PLANNER_SLASH_TOOL_NAMES: ReadonlySet<string> = new Set(
  PLANNER_SLASH_TOOL_DEFINITIONS.map((tool) => tool.name),
);

export interface PlannerSlashToolContext {
  slash: PlannerSlash | null;
  planner: PlannerStore | null;
  agentId: string;
  threadId: string | null;
  turnId: string;
  redact: (text: string) => string;
}

class PlannerSlashInputError extends Error {}

function parse<T>(schema: z.ZodType<T>, args: unknown): T {
  const parsed = schema.safeParse(args ?? {});
  if (!parsed.success)
    throw new PlannerSlashInputError(
      parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "),
    );
  return parsed.data;
}

function reply(result: PlannerApplyResult | null) {
  if (result === null) return { status: "unchanged", next: "Those bots already work on it." };
  if (result.status === "pending")
    return {
      status: "pending",
      proposalId: result.proposal.id,
      reason: result.proposal.reason,
      next: "The user approves or rejects it in the chat. Do not ask again.",
    };
  return {
    status: "done",
    changeId: result.change.id,
    groupId: result.change.groupId,
    summary: result.change.summary,
  };
}

function draftView(draft: TaskDraft) {
  return {
    draftId: draft.id,
    kind: draft.kind,
    agentId: draft.agentId,
    state: draft.state,
    ...(draft.summary ? { summary: draft.summary } : {}),
    ...(draft.confidence === undefined ? {} : { confidence: draft.confidence }),
    ...(draft.estimateMin === undefined ? {} : { estimateMin: draft.estimateMin }),
    ...(draft.files?.length ? { files: draft.files } : {}),
    ...(draft.contentMd ? { contentMd: draft.contentMd.slice(0, 8_000) } : {}),
    ...(draft.threadId ? { threadId: draft.threadId } : {}),
    startedAt: draft.startedAt,
    ...(draft.finishedAt ? { finishedAt: draft.finishedAt } : {}),
  };
}

function runTool(
  tool: string,
  args: unknown,
  context: PlannerSlashToolContext & { slash: PlannerSlash; planner: PlannerStore },
) {
  const { slash, planner, agentId } = context;
  const actor: Extract<PlannerActor, { kind: "agent" }> = {
    kind: "agent",
    agentId,
    ...(context.threadId ? { threadId: context.threadId } : {}),
    turnId: context.turnId,
  };
  switch (tool) {
    case "plan_request_drafts": {
      const input = parse(requestSchema, args);
      const agentIds = input.agentIds.map((id) => (id === "me" ? agentId : id));
      return reply(slash.request({ taskId: input.taskId, agentIds, kind: input.kind ?? "draft" }, actor));
    }
    case "plan_submit_draft":
      return reply(slash.submit(actor, parse(submitSchema, args)));
    case "plan_list_drafts": {
      const { taskId } = parse(listSchema, args);
      const task = planner.task(taskId);
      if (!task) throw new PlannerSlashInputError("This planner task is gone.");
      return {
        taskId,
        title: task.title,
        status: task.status,
        assignees: task.assignees,
        ...(task.assignment ? { assignment: task.assignment } : {}),
        drafts: task.drafts.map(draftView),
      };
    }
    case "plan_accept_draft": {
      const input = parse(acceptSchema, args);
      return reply(
        slash.accept(
          {
            taskId: input.taskId,
            draftId: input.draftId,
            ...(input.complete === undefined ? {} : { complete: input.complete }),
          },
          actor,
        ),
      );
    }
    default:
      throw new PlannerSlashInputError(`Unknown planner tool ${tool}.`);
  }
}

export const handlePlannerSlashTool = Effect.fn("PlannerSlashTools.handle")(function* (
  tool: string,
  args: unknown,
  context: PlannerSlashToolContext,
) {
  if (!PLANNER_SLASH_TOOL_NAMES.has(tool)) return null;
  const { slash, planner } = context;
  if (!slash || !planner) return openBotToolFailure("The planner is unavailable.");
  return yield* Effect.try({
    try: () => openBotToolResult(runTool(tool, args, { ...context, slash, planner })),
    catch: (cause) => cause,
  }).pipe(
    Effect.catch((cause) =>
      cause instanceof PlannerError || cause instanceof PlannerSlashInputError
        ? Effect.succeed(openBotToolFailure(context.redact(cause.message)))
        : Effect.die(cause),
    ),
  );
});
