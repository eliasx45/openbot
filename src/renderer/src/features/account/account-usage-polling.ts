import { createEffect, createMemo, untrack } from "solid-js";
import { useAgents } from "../agents/agents-context";
import { useServers } from "../servers/servers-context";
import { useAuth } from "./account-context";
import { createUsageRefreshPoll } from "./usage-refresh-poll";

export function useAccountUsagePolling() {
  const auth = useAuth();
  const { agentStatus, refreshHostAccountUsage, hostAccountLimits } = useAgents();
  const { activeServerId } = useServers();
  const usageReady = createMemo(() => {
    const status = agentStatus();
    return (
      status.phase === "ready" ||
      Boolean(status.providers?.some((item) => item.state === "available" && item.connectionState !== "connecting"))
    );
  });
  const usageTargetKey = createMemo(() => {
    const serverId = activeServerId();
    if (!serverId) return null;
    const connected = (agentStatus().providers ?? [])
      .filter((item) => item.state === "available" && item.connectionState !== "connecting")
      .map((item) => item.id)
      .sort()
      .join(",");
    return `${serverId}:${connected}`;
  });
  const providersLoading = createMemo(() => {
    const status = agentStatus();
    return (
      status.phase === "starting" ||
      status.phase === "restarting" ||
      Boolean(status.providers?.some((item) => item.state === "checking" || item.connectionState === "connecting"))
    );
  });
  let selectedServerId: string | null = null;

  createEffect(
    () => usageTargetKey(),
    (targetKey) =>
      untrack(() => {
        const serverId = activeServerId() ?? null;
        if (serverId !== selectedServerId) auth.invalidateAccountUsage();
        selectedServerId = serverId;
        auth.selectAccountUsageTarget(targetKey);
      }),
  );
  createEffect(
    () => usageReady() || providersLoading(),
    (refreshFollows) => {
      // Fork (docs/fork/FEATURES.md "Usage accounts stay listed offline"): keep the readings, marked stale.
      if (!refreshFollows) untrack(auth.markAccountUsageStale);
    },
  );

  const hasReading = createMemo(() => (auth.accountUsage()?.limits.length ?? 0) > 0);
  createUsageRefreshPoll({
    target: () => (usageReady() && !(hasReading() && providersLoading()) ? usageTargetKey() : null),
    refreshAtStart: true,
    refreshWhenOnline: true,
    // Fork: a stale or failed reading is read again with backoff (see usage-refresh-poll.ts).
    refresh: async (targetKey) => {
      const [host, own] = await Promise.all([
        refreshHostAccountUsage().then(
          () => true,
          () => false,
        ),
        auth.refreshAccountUsage(targetKey).then(
          () => true,
          () => false,
        ),
      ]);
      const stale = [...(auth.accountUsage()?.limits ?? []), ...hostAccountLimits()].some(
        (limit) => limit.stale === true,
      );
      return host && own && !stale;
    },
  });
}
