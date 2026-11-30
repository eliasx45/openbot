/**
 * Fork (docs/fork/FEATURES.md, "⌥Space launcher", WP-LAUNCHER): the launcher's agent tool, deferred (found with
 * `tool_search`).
 * - `open_launcher(tab, query?)`: shows the launcher on the user's screen on a tab, without taking the keyboard
 *   focus. Only when the user asks to see it ("show me my day in the launcher").
 *
 * Every launcher tab is a planner query an agent already has, so the tool answers with that mapping:
 * Today → `plan_agenda`, Tasks → `plan_list_tasks` / `plan_task_groups`, Events → `plan_list_events`,
 * Calendar → `plan_agenda` with a date, Notes and Search → `plan_search`, Ask is the agent itself. Its capture
 * lines are `plan_create_task` / `plan_create_event`; the row actions are `plan_complete_task`, `plan_move` and
 * `plan_update_task`.
 *
 * No tool, on purpose: switching tabs, the picked day and the Esc order only change what the panel shows; the
 * hotkey is the user's own setting (Settings › General › Planner), as it takes keys from every app.
 */
import { LAUNCHER_TABS, type LauncherTab } from "@openbot/contracts/planner-launcher";
import { Effect } from "effect";
import { z } from "zod";
import { openBotToolFailure, openBotToolResult } from "../agent/routine-tools";
import type { ForkLauncherHook } from "../fork-hub";

const openSchema = z.strictObject({
  tab: z.enum(LAUNCHER_TABS),
  query: z.string().max(500).optional().describe("text for the capture line or search"),
});

export const PLANNER_LAUNCHER_TOOL_DEFINITIONS = [
  {
    name: "open_launcher",
    description:
      "Show the user's launcher panel on a tab (search, today, tasks, events, calendar, notes, ask). Only when the user asks to see it; to read data use plan_agenda, plan_list_tasks, plan_list_events, plan_search.",
    shape: openSchema.shape,
  },
] as const;

export const PLANNER_LAUNCHER_TOOL_NAMES: ReadonlySet<string> = new Set(
  PLANNER_LAUNCHER_TOOL_DEFINITIONS.map((tool) => tool.name),
);

/** The planner tool that reads what each tab shows. */
const LAUNCHER_TAB_TOOLS: Readonly<Record<LauncherTab, string>> = {
  search: "plan_search",
  today: "plan_agenda",
  tasks: "plan_list_tasks",
  events: "plan_list_events",
  calendar: "plan_agenda",
  notes: "plan_search",
  ask: "none (you are the bot it asks)",
};

export const handlePlannerLauncherTool = Effect.fn("PlannerLauncherTools.handle")(function* (
  tool: string,
  args: unknown,
  context: { launcher: ForkLauncherHook | null },
) {
  if (!PLANNER_LAUNCHER_TOOL_NAMES.has(tool)) return null;
  const parsed = openSchema.safeParse(args ?? {});
  if (!parsed.success)
    return openBotToolFailure(
      parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; "),
    );
  const launcher = context.launcher;
  if (!launcher) return openBotToolFailure("The launcher is only on the OpenBot desktop app of this computer.");
  const { tab, query } = parsed.data;
  const opened = yield* Effect.tryPromise({
    try: () => launcher.open({ tab, ...(query === undefined ? {} : { query }) }),
    catch: (cause) => cause,
  }).pipe(Effect.catch(() => Effect.succeed(false)));
  if (!opened) return openBotToolFailure("The launcher did not open.");
  return openBotToolResult({
    opened: true,
    tab,
    focus: "The launcher shows without taking the keyboard; the user clicks into it or presses the hotkey.",
    readWith: LAUNCHER_TAB_TOOLS[tab],
  });
});
