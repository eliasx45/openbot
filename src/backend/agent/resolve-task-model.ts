import {
  AGENT_PROVIDERS,
  type AgentModelChoice,
  type AgentModelOption,
  type AgentSummary,
  composedCustomModelId,
  DEFAULT_PROVIDER_ACCOUNT_ID,
  isAgentProvider,
  isProviderAccountId,
} from "@openbot/contracts/ipc";
import type { AgentProvider } from "../agent-client";
import { isEncodedModelOf } from "../encoded-model-id";
import { AgentSettingsRefused } from "./agent-settings-refused";
import {
  type ListedCustomEndpoint,
  type ProviderAccountRows,
  type ProviderStatusRow,
  providerCanRun,
  requestedToolModel,
  requireReasoningEffort,
  requireRunnableProvider,
} from "./model-tools";
import { providerLabel } from "./thread-items";
import type { TaskModelOverrideRequest, TaskModelResolutionResult } from "./thread-model-override";

export interface TaskModelResolutionRuntime {
  listModels(): AgentModelOption[];
  agentModels(choice: Pick<AgentModelChoice, "provider" | "providerAccountId">): AgentModelOption[];
  providerAccounts: ProviderAccountRows;
  providerStatuses(): readonly ProviderStatusRow[];
  customEndpoints?(): readonly ListedCustomEndpoint[];
}

function withListModelsHint(message: string): string {
  return message.includes("list_models") ? message : `${message} Check list_models for available providers and models.`;
}

function allAvailableModels(runtime: TaskModelResolutionRuntime): AgentModelOption[] {
  const base = runtime.listModels();
  const seen = new Set(base.map((model) => `${model.provider}\u0000${model.id}`));
  const combined = [...base];
  for (const provider of AGENT_PROVIDERS) {
    for (const account of runtime.providerAccounts(provider) ?? []) {
      for (const model of account.models ?? []) {
        const key = `${model.provider}\u0000${model.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        combined.push(model);
      }
    }
  }
  return combined;
}

function matchesModelId(candidate: AgentModelOption, model: string): boolean {
  if (candidate.id === model || isEncodedModelOf(candidate.id, model)) return true;
  const separator = model.indexOf("/");
  if (separator > 0) {
    const escaped = composedCustomModelId(model.slice(0, separator), model.slice(separator + 1));
    if (candidate.id === escaped) return true;
  }
  return false;
}

export function resolveTaskModelOverride(
  caller: Pick<AgentSummary, "provider" | "model" | "reasoningEffort" | "providerAccountId">,
  request: TaskModelOverrideRequest,
  runtime: TaskModelResolutionRuntime,
): TaskModelResolutionResult {
  const statuses = runtime.providerStatuses();
  const endpoints = runtime.customEndpoints?.() ?? [];

  let provider: AgentProvider | undefined;
  let model = request.model;

  if (request.provider !== undefined) {
    if (isAgentProvider(request.provider)) {
      provider = request.provider;
    } else {
      const endpoint = endpoints.find((candidate) => candidate.id === request.provider);
      if (!endpoint) {
        return {
          ok: false,
          error: `Unknown provider "${request.provider}". Check list_models for available providers and models.`,
        };
      }
      provider = endpoint.provider;
      if (model !== undefined && !model.startsWith(`${endpoint.id}/`)) {
        model = `${endpoint.id}/${model}`;
      } else if (model === undefined) {
        const endpointModel = runtime
          .listModels()
          .find((candidate) => candidate.provider === endpoint.provider && candidate.id.startsWith(`${endpoint.id}/`));
        if (!endpointModel) {
          return {
            ok: false,
            error: `Custom provider "${endpoint.name}" (${endpoint.id}) has no available models right now. Check list_models for available providers and models.`,
          };
        }
        model = endpointModel.id;
      }
    }
  }

  if (request.accountId !== undefined && !isProviderAccountId(request.accountId)) {
    return {
      ok: false,
      error: `Invalid accountId "${request.accountId}". Check list_models for available accounts.`,
    };
  }

  if (provider === undefined && model !== undefined) {
    const allModels = allAvailableModels(runtime);
    const matching = allModels.filter(
      (candidate) => matchesModelId(candidate, model) && providerCanRun(candidate.provider, statuses),
    );
    const matchingProviders = [...new Set(matching.map((candidate) => candidate.provider))];
    if (matchingProviders.length > 1) {
      return {
        ok: false,
        error: `Model "${model}" matches multiple providers (${matchingProviders.join(", ")}). Specify provider as well, or check list_models.`,
      };
    }
    if (matchingProviders.length === 1) {
      provider = matchingProviders[0];
    } else {
      const anyMatching = allModels.filter((candidate) => matchesModelId(candidate, model));
      const anyProviders = [...new Set(anyMatching.map((candidate) => candidate.provider))];
      if (anyProviders.length === 1) {
        provider = anyProviders[0];
      } else {
        return {
          ok: false,
          error: `Model "${model}" is not available on any enabled provider. Check list_models for available providers and models.`,
        };
      }
    }
  }

  const targetProvider = provider ?? caller.provider;
  const accountId =
    request.accountId !== undefined
      ? request.accountId === DEFAULT_PROVIDER_ACCOUNT_ID
        ? undefined
        : request.accountId
      : targetProvider === caller.provider
        ? caller.providerAccountId
        : undefined;

  if (request.accountId !== undefined) {
    const rows = runtime.providerAccounts(targetProvider);
    const accountExists = rows
      ? rows.some((account) => account.id === request.accountId)
      : request.accountId === DEFAULT_PROVIDER_ACCOUNT_ID;
    if (!accountExists) {
      return {
        ok: false,
        error: `Account "${request.accountId}" is not available for ${providerLabel(targetProvider)}. Check list_models for available accounts.`,
      };
    }
  }

  const models = runtime.agentModels({
    provider: targetProvider,
    providerAccountId: accountId,
  });

  try {
    const chosen = requestedToolModel(
      {
        provider: targetProvider,
        model: model ?? (provider === undefined ? caller.model : undefined),
        reasoningEffort: request.reasoningEffort,
      },
      models,
      statuses,
    );
    if (!chosen) {
      return {
        ok: false,
        error: `No available model found for provider "${targetProvider}". Check list_models for available providers and models.`,
      };
    }
    requireRunnableProvider(chosen, statuses);
    if (request.reasoningEffort !== undefined) requireReasoningEffort(chosen, request.reasoningEffort);
    const sameModel = chosen.provider === caller.provider && chosen.id === caller.model;
    const reasoningEffort =
      request.reasoningEffort ??
      (sameModel
        ? caller.reasoningEffort
        : chosen.supportedReasoningEfforts.includes(caller.reasoningEffort)
          ? caller.reasoningEffort
          : chosen.defaultReasoningEffort);
    return {
      ok: true,
      override: {
        provider: chosen.provider,
        model: chosen.id,
        reasoningEffort,
        ...(accountId !== undefined ? { providerAccountId: accountId } : {}),
      },
    };
  } catch (error) {
    if (error instanceof AgentSettingsRefused) {
      return { ok: false, error: withListModelsHint(error.message) };
    }
    throw error;
  }
}
