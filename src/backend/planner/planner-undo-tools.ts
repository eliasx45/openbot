// Fork (docs/fork/FEATURES.md, WP-UNDO "Undo everything"): the agent side of History. plan_history (with
// `trash: true` for History › Trash) and plan_undo live in planner-tools.ts (WP-CORE); this adds redo. An agent
// redoes only its own steps. Restoring is plan_update_task / plan_update_event with trash false (no approval).
import type { UndoOutcome } from "@openbot/contracts/app-undo";
import type { PlannerActor } from "@openbot/contracts/planner";
import { Effect } from "effect";
import { z } from "zod";
import { openBotToolFailure, openBotToolResult } from "../agent/routine-tools";
import { PlannerError } from "./planner-ops";
import type { PlannerToolContext } from "./planner-tools";

const redoSchema = z.strictObject({ groupId: z.string().min(1).max(300).optional() });

export const PLANNER_UNDO_TOOL_DEFINITIONS = [
  {
    name: "plan_redo",
    description: "Redo your undone planner changes: a groupId from plan_history, or by default the last.",
    shape: redoSchema.shape,
  },
] as const;

export const PLANNER_UNDO_TOOL_NAMES: ReadonlySet<string> = new Set(
  PLANNER_UNDO_TOOL_DEFINITIONS.map((tool) => tool.name),
);

class UndoToolInputError extends Error {}

function parse<T>(schema: z.ZodType<T>, args: unknown): T {
  const parsed = schema.safeParse(args ?? {});
  if (!parsed.success)
    throw new UndoToolInputError(
      parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "),
    );
  return parsed.data;
}

function outcomeReply(outcome: UndoOutcome) {
  if (outcome.status === "refused") throw new UndoToolInputError(outcome.message);
  return {
    status: outcome.status,
    groupId: outcome.step.id,
    label: outcome.step.label,
    items: outcome.step.refs,
  };
}

function runTool(
  tool: string,
  args: unknown,
  context: PlannerToolContext & { planner: NonNullable<PlannerToolContext["planner"]> },
) {
  const { planner } = context;
  const actor: PlannerActor = {
    kind: "agent",
    agentId: context.agentId,
    ...(context.threadId ? { threadId: context.threadId } : {}),
    turnId: context.turnId,
  };
  switch (tool) {
    case "plan_redo": {
      const input = parse(redoSchema, args);
      return outcomeReply(planner.redoStep({ id: input.groupId }, actor));
    }
    default:
      throw new UndoToolInputError(`Unknown planner tool ${tool}.`);
  }
}

export const handlePlannerUndoTool = Effect.fn("PlannerUndoTools.handle")(function* (
  tool: string,
  args: unknown,
  context: PlannerToolContext,
) {
  if (!PLANNER_UNDO_TOOL_NAMES.has(tool)) return null;
  const planner = context.planner;
  if (!planner) return openBotToolFailure("The planner is unavailable.");
  return yield* Effect.try({
    try: () => openBotToolResult(runTool(tool, args, { ...context, planner })),
    catch: (cause) => cause,
  }).pipe(
    Effect.catch((cause) =>
      cause instanceof PlannerError || cause instanceof UndoToolInputError
        ? Effect.succeed(openBotToolFailure(context.redact(cause.message)))
        : Effect.die(cause),
    ),
  );
});
