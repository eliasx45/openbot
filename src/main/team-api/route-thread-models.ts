import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import { isAgentBackupModelChoice, isNullableThreadModel } from "@openbot/contracts/ipc";
import { isString } from "@openbot/contracts/runtime-values";
import { THREAD_MODELS_CAPABILITY, THREAD_MODELS_ROUTES } from "@openbot/contracts/team-protocol/thread-models-v1";
import { sourceText } from "@openbot/i18n/source";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { TeamApiAgentTasks } from "./dependencies";
import { HttpError } from "./http-error";
import { countSentMessage, type RouteOutcome, type TeamApiRequestContext } from "./request-context";
import {
  memberSender,
  readJson,
  requireAgentLevel,
  requireListedAgent,
  requireVisibleBodyAgent,
  stringArray,
  stringField,
} from "./request-helpers";
import { agentTaskWire } from "./route-agent-tasks";

export async function routeThreadModels(
  context: TeamApiRequestContext,
  tasks: TeamApiAgentTasks | undefined,
  hiddenAgentIds: ReadonlySet<string>,
): Promise<RouteOutcome> {
  const { method, url, capabilities, request, member, json } = context;
  if (method !== "POST" || !Object.values(THREAD_MODELS_ROUTES).some((path) => path === url.pathname))
    return "unmatched";
  if (!tasks || !capabilities.has(THREAD_MODELS_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.threadModelsUnsupported"));
  const body = await readJson(request);
  requireVisibleBodyAgent(body, hiddenAgentIds);
  const agentId = stringField(body, "agentId");
  requireListedAgent(tasks, agentId);
  requireAgentLevel(context, agentId, "manage");
  const { model } = body;
  if (url.pathname === THREAD_MODELS_ROUTES.set) {
    if (!isNullableThreadModel(model)) throw new HttpError(400, sourceText("error.agent.modelUnavailable"));
    return json(200, { model: tasks.setTaskModel({ agentId, taskId: stringField(body, "taskId"), model }) });
  }
  if (!isAgentBackupModelChoice(model)) throw new HttpError(400, sourceText("error.agent.modelUnavailable"));
  const message = {
    agentId,
    text: stringField(body, "text", true, INPUT_LIMITS.messageText),
    attachmentDraftIds: stringArray(body, "attachmentDraftIds"),
    model,
    ...(isString(body.clientMessageId) ? { clientMessageId: body.clientMessageId } : {}),
  };
  const task = await runCauseEffect(tasks.startTask(message, memberSender(member), undefined, context.fromChrome));
  return json(200, agentTaskWire(countSentMessage(context, body, task), capabilities));
}
