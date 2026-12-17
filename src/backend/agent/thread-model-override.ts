import type { AgentProviderRef } from "@openbot/contracts/agent-providers";
import { type AgentReasoningEffort, type AgentSummary, isAgentProvider } from "@openbot/contracts/ipc";

export interface ThreadModelOverride {
  provider?: AgentProviderRef;
  model?: string;
  reasoningEffort?: AgentReasoningEffort;
  providerAccountId?: string;
}

export interface ResolvedTaskModelOverride {
  provider: AgentSummary["provider"];
  model: string;
  reasoningEffort: AgentReasoningEffort;
  providerAccountId?: string;
}

export interface TaskModelOverrideRequest {
  provider?: string;
  model?: string;
  reasoningEffort?: AgentReasoningEffort;
  accountId?: string;
}

export type TaskModelResolutionResult =
  | { ok: true; override: ResolvedTaskModelOverride }
  | { ok: false; error: string };

export function hasThreadModelOverride(thread?: ThreadModelOverride | null): boolean {
  return Boolean(
    thread &&
      (thread.provider !== undefined ||
        thread.model !== undefined ||
        thread.reasoningEffort !== undefined ||
        thread.providerAccountId !== undefined),
  );
}

export function effectiveAgentForThread(agent: AgentSummary, thread?: ThreadModelOverride | null): AgentSummary {
  if (!hasThreadModelOverride(thread) || !thread) return agent;
  const provider = thread.provider !== undefined && isAgentProvider(thread.provider) ? thread.provider : agent.provider;
  const sameProvider = provider === agent.provider;
  return {
    ...agent,
    provider,
    model: thread.model ?? agent.model,
    reasoningEffort: thread.reasoningEffort ?? agent.reasoningEffort,
    providerAccountId:
      thread.providerAccountId !== undefined
        ? thread.providerAccountId
        : sameProvider
          ? agent.providerAccountId
          : undefined,
  };
}
