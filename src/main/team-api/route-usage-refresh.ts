import { canAdministerServer, DEFAULT_PROVIDER_ACCOUNT_ID, isAgentProvider } from "@openbot/contracts/ipc";
import { USAGE_REFRESH_CAPABILITY, USAGE_REFRESH_ROUTES } from "@openbot/contracts/team-protocol/usage-refresh-v1";
import { sourceText } from "@openbot/i18n/source";
import { agentAccountUse } from "../../backend/agent/agent-account-use";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { TeamApiAgents } from "./dependencies";
import { HttpError } from "./http-error";
import type { RouteOutcome, TeamApiRequestContext } from "./request-context";
import { readJson } from "./request-helpers";

export async function routeUsageRefresh(
  { method, url, capabilities, member, request, json }: TeamApiRequestContext,
  agents: Pick<TeamApiAgents, "refreshUsage" | "listAgents" | "getStatus">,
  hiddenAgentIds: ReadonlySet<string>,
): Promise<RouteOutcome> {
  if (method !== "POST" || url.pathname !== USAGE_REFRESH_ROUTES.refresh) return "unmatched";
  if (!capabilities.has(USAGE_REFRESH_CAPABILITY))
    throw new HttpError(400, sourceText("error.team.providersUnsupported"));
  const { provider } = await readJson(request);
  if (!isAgentProvider(provider)) throw new HttpError(400, "Unknown provider.");
  const { failedAccountIds } = await runCauseEffect(agents.refreshUsage(provider));
  const usable = agentAccountUse(
    agents.listAgents().filter((agent) => !hiddenAgentIds.has(agent.id)),
    agents.getStatus().providers,
  );
  const shown = (accountId: string) =>
    accountId === DEFAULT_PROVIDER_ACCOUNT_ID || canAdministerServer(member.role) || usable(provider, accountId);
  return json(200, { failed: failedAccountIds.some(shown) });
}
