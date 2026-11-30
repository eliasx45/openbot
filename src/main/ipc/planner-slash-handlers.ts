import { PLANNER_DRAFT_KINDS, type PlannerActor } from "@openbot/contracts/planner";
import { PLANNER_QUICK_TASK_LIMITS } from "@openbot/contracts/planner-slash";
import { z } from "zod";
import type { PlannerSlash } from "../../backend/planner/planner-slash";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { handler, payloadHandler } from "./define-ipc-group";

/** Fork (docs/fork/FEATURES.md #150): `/task`, its card and drafts. This computer only; the actor is the user. */

const id = z.string().min(1).max(256);
const quickTask = z.strictObject({
  agentId: id,
  agentTaskId: id.nullable().optional(),
  text: z.string().max(PLANNER_QUICK_TASK_LIMITS.text),
  replyToMessageId: id.nullable().optional(),
  messageIds: z.array(id).max(PLANNER_QUICK_TASK_LIMITS.messageIds).optional(),
});
const tasks = z.strictObject({ ids: z.array(id).max(200) });
const requestDrafts = z.strictObject({
  taskId: id,
  agentIds: z.array(id).min(1).max(PLANNER_QUICK_TASK_LIMITS.agentIds),
  kind: z.enum(PLANNER_DRAFT_KINDS),
});
const acceptDraft = z.strictObject({ taskId: id, draftId: id, complete: z.boolean().optional() });
const assign = z.strictObject({ taskId: id, agentId: id });

function decoder<T>(schema: z.ZodType<T>, label: string) {
  return (value: unknown): T => {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new Error(`Invalid planner ${label} request.`);
    return parsed.data;
  };
}

const PERSON: PlannerActor = { kind: "user" };

export function plannerSlashIpcHandlers(dependencies: {
  slash: () => PlannerSlash | null;
}): Pick<IpcGroupHandlers, "plannerSlash"> {
  const slash = () => {
    const current = dependencies.slash();
    if (!current) throw new Error("The planner is not ready.");
    return current;
  };
  return {
    plannerSlash: {
      quickTask: payloadHandler(decoder(quickTask, "task"), (input) => slash().quickTask(input)),
      tasks: payloadHandler(decoder(tasks, "tasks"), (input) => slash().tasks(input.ids)),
      requestDrafts: payloadHandler(decoder(requestDrafts, "drafts"), (input) => slash().request(input, PERSON)),
      acceptDraft: payloadHandler(decoder(acceptDraft, "accept"), (input) => slash().accept(input, PERSON)),
      assign: payloadHandler(decoder(assign, "assign"), (input) => slash().assign(input, PERSON)),
      runs: handler(() => slash().runs()),
    },
  };
}
