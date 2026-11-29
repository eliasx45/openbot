import {
  isPlannerSettings,
  PLANNER_ENTITIES,
  PLANNER_LIMITS,
  PLANNER_TASK_STATUSES,
  type PlannerActor,
  type PlannerApplyInput,
  type PlannerSettings,
} from "@openbot/contracts/planner";
import { isDynamicRecord } from "@openbot/contracts/runtime-values";
import { z } from "zod";
import type { PlannerStore } from "../../backend/planner/planner-store";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { handler, payloadHandler } from "./define-ipc-group";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
const dateOrTime = z.string().regex(/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/u);
const id = z.string().min(1).max(128);

const taskQuery = z.strictObject({
  ids: z.array(id).max(PLANNER_LIMITS.page).optional(),
  status: z.array(z.enum(PLANNER_TASK_STATUSES)).max(6).optional(),
  includeDone: z.boolean().optional(),
  dueFrom: date.optional(),
  dueTo: date.optional(),
  overdueOn: date.optional(),
  noDue: z.boolean().optional(),
  owner: id.optional(),
  assignee: id.optional(),
  tag: z.string().min(1).max(PLANNER_LIMITS.tag).optional(),
  parentId: id.nullable().optional(),
  text: z.string().max(200).optional(),
  includeTrashed: z.boolean().optional(),
  limit: z.number().int().min(1).max(PLANNER_LIMITS.page).optional(),
  cursor: z.string().max(32).optional(),
});
const range = z.strictObject({ from: dateOrTime, to: dateOrTime });
const agenda = z.strictObject({ date: date.optional(), days: z.number().int().min(1).max(31).optional() });
const search = z.strictObject({
  text: z.string().min(1).max(200),
  entities: z.array(z.enum(PLANNER_ENTITIES)).max(4).optional(),
  limit: z.number().int().min(1).max(PLANNER_LIMITS.search).optional(),
});
const history = z.strictObject({
  limit: z.number().int().min(1).max(PLANNER_LIMITS.history).optional(),
  itemId: id.optional(),
  agentId: id.optional(),
  beforeSeq: z.number().int().min(0).optional(),
});
const undo = z.strictObject({ changeId: id.optional(), groupId: z.string().min(1).max(300).optional() });
const decide = z.strictObject({ proposalId: id, approve: z.boolean(), alwaysAllow: z.boolean().optional() });

function decoder<T>(schema: z.ZodType<T>, label: string) {
  return (value: unknown): T => {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new Error(`Invalid planner ${label} request.`);
    return parsed.data;
  };
}

function isApplyInput(value: unknown): value is PlannerApplyInput {
  return (
    isDynamicRecord(value) &&
    isDynamicRecord(value.op) &&
    typeof value.op.kind === "string" &&
    (value.groupId === undefined || (typeof value.groupId === "string" && value.groupId.length <= 300))
  );
}

function decodeApply(value: unknown): PlannerApplyInput {
  if (!isApplyInput(value)) throw new Error("Invalid planner change request.");
  return value;
}

function decodeSettings(value: unknown): PlannerSettings {
  if (!isPlannerSettings(value)) throw new Error("Invalid planner settings.");
  return value;
}

const PERSON: PlannerActor = { kind: "user" };

function store(planner: () => PlannerStore | null): PlannerStore {
  const current = planner();
  if (!current) throw new Error("The planner is not ready.");
  return current;
}

export function plannerIpcHandlers(dependencies: {
  planner: () => PlannerStore | null;
}): Pick<IpcGroupHandlers, "planner"> {
  const planner = () => store(dependencies.planner);
  return {
    planner: {
      snapshot: handler(() => planner().snapshot()),
      listTasks: payloadHandler(decoder(taskQuery, "tasks"), (query) => planner().listTasks(query)),
      listEvents: payloadHandler(decoder(range, "events"), (query) => planner().listEvents(query)),
      agenda: payloadHandler(decoder(agenda, "agenda"), (query) => planner().agenda(query)),
      search: payloadHandler(decoder(search, "search"), (query) => planner().search(query)),
      apply: payloadHandler(decodeApply, (input) =>
        planner().apply(input.op, PERSON, input.groupId === undefined ? {} : { groupId: input.groupId }),
      ),
      undo: payloadHandler(decoder(undo, "undo"), (input) => planner().undo(input, PERSON)),
      history: payloadHandler(decoder(history, "history"), (query) => planner().history(query)),
      proposals: handler(() => planner().proposals()),
      decide: payloadHandler(decoder(decide, "decision"), (input) => planner().decide(input, PERSON)),
      settings: handler(() => planner().settings()),
      setSettings: payloadHandler(decodeSettings, (settings) => planner().setSettings(settings)),
    },
  };
}
