import { copyRoutineModel } from "../ipc-routine-models";
import { isNullableThreadModel, type ThreadModelChoice } from "../ipc-thread-models";
import { isDynamicRecord } from "../runtime-values";
import { adminRoute, fields, identifier, list, nullable, type OptionalRouteCodec, string } from "./admin-wire";
import { modelChoiceWire } from "./agent-backup-models-v1";
import { agentTaskCodec } from "./agent-tasks-v1";
import { AGENT_THREAD_FILES_LIMIT } from "./agent-thread-files-v1";

export const THREAD_MODELS_CAPABILITY = "thread-models-v1";

export const THREAD_MODELS_ROUTES = {
  start: "/v1/thread-models/start",
  set: "/v1/thread-models/set",
} as const;

const start = fields(
  {
    agentId: identifier,
    text: string(100_000),
    attachmentDraftIds: list(identifier, AGENT_THREAD_FILES_LIMIT),
    model: modelChoiceWire,
  },
  { clientMessageId: identifier },
);
const saved = fields({ model: nullable(modelChoiceWire) });

export const THREAD_MODELS_CODECS: ReadonlyMap<string, OptionalRouteCodec> = new Map([
  [THREAD_MODELS_ROUTES.start, adminRoute(start, agentTaskCodec)],
  [
    THREAD_MODELS_ROUTES.set,
    adminRoute(fields({ agentId: identifier, taskId: identifier, model: nullable(modelChoiceWire) }), saved),
  ],
]);

export function decodeThreadModel(value: unknown): ThreadModelChoice | null {
  const decoded = saved(value);
  if (!isDynamicRecord(decoded) || !isNullableThreadModel(decoded.model)) throw new Error("Invalid thread model.");
  return decoded.model ? copyRoutineModel(decoded.model) : null;
}
