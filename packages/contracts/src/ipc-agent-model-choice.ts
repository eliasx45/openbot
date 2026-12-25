import { type AgentProviderId, isAgentProvider } from "./agent-providers";
import { type AgentModelId, type AgentReasoningEffort, isAgentModel, isReasoningEffort } from "./ipc-agent-identity";
import { isProviderAccountId } from "./ipc-agent-status";
import { isDynamicRecord } from "./runtime-values";

export interface AgentModelChoice {
  provider: AgentProviderId;
  model: AgentModelId;
  providerAccountId?: string | undefined;
}

export interface AgentBackupModelChoice extends AgentModelChoice {
  reasoningEffort?: AgentReasoningEffort | undefined;
}

export function isAgentModelChoice(value: unknown): value is AgentModelChoice {
  return (
    isDynamicRecord(value) &&
    isAgentProvider(value.provider) &&
    isAgentModel(value.model) &&
    (value.providerAccountId === undefined || isProviderAccountId(value.providerAccountId))
  );
}

export function isAgentBackupModelChoice(value: unknown): value is AgentBackupModelChoice {
  return (
    isAgentModelChoice(value) &&
    isDynamicRecord(value) &&
    (value.reasoningEffort === undefined || isReasoningEffort(value.reasoningEffort))
  );
}
