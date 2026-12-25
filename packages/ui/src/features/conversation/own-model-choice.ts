import type {
  AgentModelId,
  AgentProviderId,
  AgentReasoningEffort,
  AgentStatus,
  ClientAgentModelOption,
  RoutineModelChoice,
} from "@openbot/contracts/ipc";
import { DEFAULT_PROVIDER_ACCOUNT_ID } from "@openbot/contracts/ipc";
import { findModelOption } from "../../components/provider-accounts";

export interface OwnModelOptions {
  modelOptions: ClientAgentModelOption[];
  agentStatus: AgentStatus;
}

export interface PickedModel {
  model: AgentModelId;
  provider: AgentProviderId;
  accountId?: string | null | undefined;
}

export function withModelEffort<Choice extends RoutineModelChoice>(
  options: OwnModelOptions,
  choice: Choice,
  effort: AgentReasoningEffort,
): Choice & { reasoningEffort: AgentReasoningEffort } {
  const model = findModelOption(options.modelOptions, options.agentStatus.providers, choice.provider, choice.model);
  return {
    ...choice,
    reasoningEffort: !model || model.supportedReasoningEfforts.includes(effort) ? effort : model.defaultReasoningEffort,
  };
}

export function pickedModelChoice(current: RoutineModelChoice, picked: PickedModel): RoutineModelChoice {
  const { model, provider, accountId } = picked;
  const kept = accountId === undefined && provider === current.provider ? current.providerAccountId : accountId;
  const followsAgent = accountId === undefined && provider === current.provider && kept === undefined;
  return { provider, model, ...(followsAgent ? {} : { providerAccountId: kept ?? DEFAULT_PROVIDER_ACCOUNT_ID }) };
}
