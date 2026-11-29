/**
 * Fork (docs/fork/FEATURES.md #151, "Today page", WP-TODAY): the Today page's agent tools, deferred (found with
 * `tool_search`). `plan_carry_over` is the page's "Move all to today" / "Move all to tomorrow"; `plan_briefing`
 * is what the briefing routine templates post; `plan_briefing_templates` lists those templates, so an agent
 * can make one with `create_routine` when the user asks (they are never made on their own).
 *
 * No tool, on purpose: picking a day in the strip and Hide only change what the page shows. Day start and end
 * are the user's settings (Settings > General > Planner); agents read them from `plan_agenda` (`day`).
 */

import { PLANNER_LIMITS, type PlannerActor } from "@openbot/contracts/planner";
import {
  PLANNER_BRIEFING_KINDS,
  PLANNER_BRIEFING_TEMPLATES,
  type PlannerBriefing,
  type PlannerBriefingTemplate,
  type PlannerCarryOverResult,
} from "@openbot/contracts/planner-today";
import { Effect } from "effect";
import { z } from "zod";
import { openBotToolFailure, openBotToolResult } from "../agent/routine-tools";
import { PlannerError, plannerId } from "./planner-ops";
import type { PlannerStore } from "./planner-store";
import { PLANNER_CARRY_OVER_MAX, plannerBriefing, plannerCarryOver } from "./planner-today";
import type { PlannerToolContext } from "./planner-tools";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, "Use YYYY-MM-DD.");

const carryOverSchema = z.strictObject({
  from: date,
  to: z.union([date, z.literal("someday")]),
  ids: z.array(plannerId).min(1).max(PLANNER_CARRY_OVER_MAX).optional().describe("default all"),
  includeEarlier: z.boolean().optional().describe("default true"),
  reason: z.string().trim().min(1).max(PLANNER_LIMITS.reason).optional(),
});
const briefingSchema = z.strictObject({
  kind: z.enum(PLANNER_BRIEFING_KINDS),
  date: date.optional().describe("default today"),
});
const templatesSchema = z.strictObject({});

export const PLANNER_TODAY_TOOL_DEFINITIONS = [
  {
    name: "plan_carry_over",
    description:
      "Move unfinished planner tasks from a day (and before) to another day as one change, keeping times. Several tasks wait for approval.",
    shape: carryOverSchema.shape,
  },
  {
    name: "plan_briefing",
    description: "A morning, evening or weekly planner briefing. Post its message as it is: it shows as item cards.",
    shape: briefingSchema.shape,
  },
  {
    name: "plan_briefing_templates",
    description: "Briefing routine templates for create_routine. Make one only when the user asks.",
    shape: templatesSchema.shape,
  },
] as const;

export const PLANNER_TODAY_TOOL_NAMES: ReadonlySet<string> = new Set(
  PLANNER_TODAY_TOOL_DEFINITIONS.map((tool) => tool.name),
);

class PlannerTodayInputError extends Error {}

function parse<T>(schema: z.ZodType<T>, args: unknown): T {
  const parsed = schema.safeParse(args ?? {});
  if (!parsed.success)
    throw new PlannerTodayInputError(
      parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "),
    );
  return parsed.data;
}

type CarryOverReply = PlannerCarryOverResult | { status: "pending"; moved: 0; proposalId: string; next: string };

type TemplateReply = { templates: readonly PlannerBriefingTemplate[]; next: string };

function runTool(
  tool: string,
  args: unknown,
  context: PlannerToolContext & { planner: PlannerStore },
): CarryOverReply | PlannerBriefing | TemplateReply {
  const { planner, agentId } = context;
  const actor: PlannerActor = {
    kind: "agent",
    agentId,
    ...(context.threadId ? { threadId: context.threadId } : {}),
    turnId: context.turnId,
  };
  switch (tool) {
    case "plan_carry_over": {
      const { reason, ...input } = parse(carryOverSchema, args);
      const result = plannerCarryOver(planner, actor, input, reason ? { reason } : {});
      if (result.status !== "pending") return result;
      return { ...result, next: "The user approves or rejects it in the planner. Do not propose it again." };
    }
    case "plan_briefing": {
      const input = parse(briefingSchema, args);
      return plannerBriefing(planner, input.kind, input.date ?? planner.today(context.timezone));
    }
    case "plan_briefing_templates":
      parse(templatesSchema, args);
      return {
        templates: PLANNER_BRIEFING_TEMPLATES,
        next: "Only when the user asks: create_routine with this name, instruction, schedule, missedPolicy and runIn.",
      };
    default:
      throw new PlannerTodayInputError(`Unknown planner tool ${tool}.`);
  }
}

export const handlePlannerTodayTool = Effect.fn("PlannerTodayTools.handle")(function* (
  tool: string,
  args: unknown,
  context: PlannerToolContext,
) {
  if (!PLANNER_TODAY_TOOL_NAMES.has(tool)) return null;
  const planner = context.planner;
  if (!planner) return openBotToolFailure("The planner is unavailable.");
  return yield* Effect.try({
    try: () => openBotToolResult(runTool(tool, args, { ...context, planner })),
    catch: (cause) => cause,
  }).pipe(
    Effect.catch((cause) =>
      cause instanceof PlannerError || cause instanceof PlannerTodayInputError
        ? Effect.succeed(openBotToolFailure(context.redact(cause.message)))
        : Effect.die(cause),
    ),
  );
});
