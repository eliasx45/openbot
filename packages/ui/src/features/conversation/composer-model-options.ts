import { encodeModelTagId, parseModelTagId } from "@openbot/contracts/chat-tag-references";
import {
  type AgentProviderId,
  type AgentStatus,
  agentProviderName,
  type ClientAgentModelOption,
  type CustomProviderSummary,
  DEFAULT_PROVIDER_ACCOUNT_ID,
  isAgentProvider,
  isKnownAgentProvider,
  type ProviderRuntimeStatus,
} from "@openbot/contracts/ipc";
import type { AppTranslate } from "@openbot/i18n";
import { providerAccountName } from "../../components/provider-accounts";
import {
  accountModelOptions,
  pickerModels,
  providerOffersModels,
  splitServiceName,
} from "../../components/provider-model-options";
import type { ComposerModel } from "../../data";

export interface BuildComposerModelsInput {
  modelOptions: readonly ClientAgentModelOption[];
  agentStatus?: AgentStatus | undefined;
  customProviders?: readonly CustomProviderSummary[] | undefined;
  runtimeStatuses?: Partial<Record<AgentProviderId, ProviderRuntimeStatus>> | undefined;
  t: AppTranslate;
}

export function buildComposerModelOptions(input: BuildComposerModelsInput): ComposerModel[] {
  const { modelOptions = [], agentStatus, customProviders = [], runtimeStatuses, t } = input;
  const sharedByProvider = new Map<AgentProviderId, ClientAgentModelOption[]>();
  const providerOrder: AgentProviderId[] = [];
  const addProvider = (provider: AgentProviderId) => {
    if (!sharedByProvider.has(provider)) {
      sharedByProvider.set(provider, []);
      providerOrder.push(provider);
    }
  };

  for (const option of modelOptions) {
    if (!isKnownAgentProvider(option.provider)) continue;
    addProvider(option.provider);
    sharedByProvider.get(option.provider)?.push(option);
  }
  for (const status of agentStatus?.providers ?? []) {
    if (!isKnownAgentProvider(status.id)) continue;
    if (status.accounts?.some((account) => (account.models?.length ?? 0) > 0)) {
      addProvider(status.id);
    }
  }

  const results: ComposerModel[] = [];
  const seenIds = new Set<string>();

  for (const provider of providerOrder) {
    const shared = sharedByProvider.get(provider) ?? [];
    if (agentStatus && !providerOffersModels(agentStatus, shared, provider, runtimeStatuses?.[provider])) {
      continue;
    }

    const providerStatus = agentStatus?.providers?.find((item) => item.id === provider);
    const allAccounts = providerStatus?.accounts ?? [];
    const usableAccounts = allAccounts.filter(
      (account) => account.state === "connected" || account.state === "checking",
    );
    const defaultProviderLabel = agentProviderName(provider);

    if (usableAccounts.length > 1) {
      for (const account of usableAccounts) {
        const accountLabel = providerAccountName(t, allAccounts, account.id);
        const options = accountModelOptions(shared, account, null);
        const models = pickerModels(options, customProviders);
        for (const model of models) {
          const harnessLabel = model.service || defaultProviderLabel;
          const id = encodeModelTagId({
            provider: model.provider,
            model: model.id,
            accountId: account.id,
          });
          if (seenIds.has(id)) continue;
          seenIds.add(id);
          const providerName = `${harnessLabel} · ${accountLabel}`;
          results.push({
            id,
            provider: model.provider,
            model: model.id,
            name: model.name,
            providerName,
            accountId: account.id,
            accountLabel,
            displayLabel: `${model.name} · ${harnessLabel} (${accountLabel})`,
            searchText: `${defaultProviderLabel} ${model.provider} ${model.service} ${model.id} ${accountLabel} ${account.email ?? ""}`,
          });
        }
      }
      continue;
    }

    const singleAccount = usableAccounts.length === 1 ? usableAccounts[0] : undefined;
    const options = singleAccount ? accountModelOptions(shared, singleAccount, null) : shared;
    const accountId = singleAccount && singleAccount.id !== DEFAULT_PROVIDER_ACCOUNT_ID ? singleAccount.id : undefined;
    const models = pickerModels(options, customProviders);
    for (const model of models) {
      const harnessLabel = model.service || defaultProviderLabel;
      const id = encodeModelTagId({
        provider: model.provider,
        model: model.id,
        ...(accountId ? { accountId } : {}),
      });
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      results.push({
        id,
        provider: model.provider,
        model: model.id,
        name: model.name,
        providerName: harnessLabel,
        ...(accountId ? { accountId } : {}),
        displayLabel: `${model.name} · ${harnessLabel}`,
        searchText: `${defaultProviderLabel} ${model.provider} ${model.service} ${model.id}`,
      });
    }
  }

  return results;
}

export function modelMatchRank(model: ComposerModel, query: string): 0 | 1 | 2 | 3 | 4 | null {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return 0;

  const name = model.name.toLocaleLowerCase();
  const modelId = model.model.toLocaleLowerCase();
  const providerName = model.providerName.toLocaleLowerCase();
  const providerId = model.provider.toLocaleLowerCase();
  const accountLabel = model.accountLabel?.toLocaleLowerCase() ?? "";
  const search = model.searchText?.toLocaleLowerCase() ?? "";
  const haystack = `${name} ${providerName} ${providerId} ${accountLabel} ${modelId} ${search}`;

  const tokens = normalized.split(/\s+/u).filter(Boolean);
  if (!tokens.every((token) => haystack.includes(token))) return null;

  if (name === normalized || modelId === normalized || providerName === normalized || providerId === normalized) {
    return 0;
  }
  if (
    name.startsWith(normalized) ||
    modelId.startsWith(normalized) ||
    providerName.startsWith(normalized) ||
    providerId.startsWith(normalized)
  ) {
    return 1;
  }
  if (
    name.split(/[\s\-_./·()]+/u).some((word) => word.startsWith(normalized)) ||
    providerName.split(/[\s\-_./·()]+/u).some((word) => word.startsWith(normalized))
  ) {
    return 2;
  }
  if (name.includes(normalized) || providerName.includes(normalized) || accountLabel.includes(normalized)) {
    return 3;
  }
  return 4;
}

export function filterComposerModels(models: readonly ComposerModel[], query: string): ComposerModel[] {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return [...models];
  const ranked: Array<{ model: ComposerModel; rank: number; index: number }> = [];
  for (const [index, model] of models.entries()) {
    const rank = modelMatchRank(model, normalized);
    if (rank !== null) ranked.push({ model, rank, index });
  }
  ranked.sort((left, right) => (left.rank !== right.rank ? left.rank - right.rank : left.index - right.index));
  return ranked.map((entry) => entry.model);
}

export interface ParsedModelChipInfo {
  provider: string;
  providerLabel: string;
  model: string;
  accountId?: string | undefined;
  chipLabel: string;
  tooltip: string;
}

export function formatModelProviderLabel(provider: string): string {
  return isAgentProvider(provider) ? agentProviderName(provider) : provider;
}

export function modelChipInfo(referenceName: string, encodedId: string): ParsedModelChipInfo {
  const parsed = parseModelTagId(encodedId);
  const provider = parsed?.provider ?? "";
  const providerLabel = provider ? formatModelProviderLabel(provider) : "";
  const model = parsed?.model ?? referenceName;
  const accountId = parsed?.accountId;

  const trimmedName = referenceName.trim();
  const baseLabel =
    trimmedName.includes("·") || !providerLabel ? trimmedName || model : `${trimmedName || model} · ${providerLabel}`;
  const chipLabel = baseLabel.startsWith("@") ? baseLabel : `@${baseLabel}`;

  const tooltipBase = providerLabel ? `${providerLabel} / ${model}` : model;
  const tooltip = accountId ? `${tooltipBase} (${accountId})` : tooltipBase;

  return {
    provider,
    providerLabel,
    model,
    ...(accountId ? { accountId } : {}),
    chipLabel,
    tooltip,
  };
}

export interface TaskModelBadgeInfo {
  provider: string;
  providerLabel: string;
  modelName: string;
  label: string;
  compactLabel: string;
  tooltip: string;
}

export function formatTaskModelBadge(
  provider: string | undefined,
  model: string | undefined,
): TaskModelBadgeInfo | null {
  const rawProvider = provider?.trim() ?? "";
  const rawModel = model?.trim() ?? "";
  if (!rawProvider && !rawModel) return null;

  const providerLabel = rawProvider ? formatModelProviderLabel(rawProvider) : "";
  let modelName = rawModel;
  if (rawModel) {
    const split = splitServiceName(rawProvider || "opencode", rawModel);
    if (split.name) modelName = split.name;
    else if (rawModel.includes("/")) {
      const last = rawModel.slice(rawModel.lastIndexOf("/") + 1);
      if (last) modelName = last;
    }
  }

  const label = modelName && providerLabel ? `${modelName} · ${providerLabel}` : modelName || providerLabel;
  const compactLabel = modelName || providerLabel;
  const tooltip = rawModel && providerLabel ? `${providerLabel} / ${rawModel}` : label;

  return {
    provider: rawProvider,
    providerLabel,
    modelName,
    label,
    compactLabel,
    tooltip,
  };
}
