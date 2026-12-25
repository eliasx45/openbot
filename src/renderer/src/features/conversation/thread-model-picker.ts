import type {
  AgentModelId,
  AgentProviderId,
  AgentReasoningEffort,
  AgentStatus,
  ClientAgentModelOption,
  RoutineModelChoice,
} from "@openbot/contracts/ipc";
import { type ProviderModelScope, reasoningLabel } from "@openbot/ui/components/ProviderModelPicker";
import { findModelOption } from "@openbot/ui/components/provider-accounts";
import { pickedModelChoice, withModelEffort } from "@openbot/ui/features/conversation/own-model-choice";
import type { TextValue } from "@openbot/ui/text";
import type { ConversationThreadModel } from "./conversation-types";

type AgentModelInUse = RoutineModelChoice & { reasoningEffort: AgentReasoningEffort };

export interface ThreadModelPickerInput {
  t: TextValue["t"];
  threadModel: () => ConversationThreadModel | undefined;
  agentModel: () => AgentModelInUse;
  modelOptions: () => ClientAgentModelOption[];
  agentStatus: () => AgentStatus;
}

export function createThreadModelPicker(input: ThreadModelPickerInput) {
  const { t, threadModel, agentModel } = input;
  const options = () => ({ modelOptions: input.modelOptions(), agentStatus: input.agentStatus() });
  const ownModel = () => threadModel()?.value ?? null;
  const shownChoice = (): RoutineModelChoice => ownModel() ?? agentModel();
  const shownEffort = () => shownChoice().reasoningEffort ?? agentModel().reasoningEffort;
  const shownAccountId = () => {
    const own = ownModel();
    const agent = agentModel();
    return own?.providerAccountId ?? (!own || own.provider === agent.provider ? agent.providerAccountId : undefined);
  };
  const scope = (): ProviderModelScope | undefined => {
    const thread = threadModel();
    if (!thread) return undefined;
    const agent = agentModel();
    const model = findModelOption(input.modelOptions(), input.agentStatus().providers, agent.provider, agent.model);
    const change = thread.onChange;
    return {
      note: t("provider.picker.threadOnly"),
      resetLabel: t("provider.picker.sameAsAgent"),
      resetTitle: t("routine.settings.model.agent", {
        model: model?.name ?? agent.model,
        effort: reasoningLabel(agent.reasoningEffort, t),
      }),
      onReset: thread.value && change ? () => change(null) : undefined,
    };
  };
  const chooseModel = (
    model: AgentModelId,
    provider: AgentProviderId,
    accountId?: string | null,
    effort?: AgentReasoningEffort,
  ) => {
    const picked = pickedModelChoice(shownChoice(), { model, provider, accountId });
    threadModel()?.onChange?.(withModelEffort(options(), picked, effort ?? shownEffort()));
  };
  const chooseEffort = (effort: AgentReasoningEffort) =>
    threadModel()?.onChange?.(withModelEffort(options(), shownChoice(), effort));
  const readOnly = () => threadModel() !== undefined && threadModel()?.onChange === undefined;
  return { ownModel, shownChoice, shownEffort, shownAccountId, scope, chooseModel, chooseEffort, readOnly };
}
