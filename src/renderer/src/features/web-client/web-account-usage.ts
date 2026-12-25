import {
  type AccountUsage,
  type AgentStatus,
  keepLastKnownUsage,
  keepUsageCredits,
  withReadCredits,
} from "@openbot/contracts/ipc";
import { withSignInUsage } from "@openbot/team-client/plan-limits";
import type { TextValue } from "@openbot/ui/text";
import { type Accessor, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import type { WebWorkspace } from "./web-client-context";

export function createWebAccountUsage(options: {
  workspace: Pick<WebWorkspace, "state" | "runtime" | "onHostEvent">;
  status: Accessor<AgentStatus>;
  t: TextValue["t"];
}) {
  const { workspace, status } = options;
  const [accountUsage, setAccountUsage] = createSignal<AccountUsage | null>(null);
  let usageGeneration = 0;
  let usageResets = 0;
  let usageReads = 0;
  const usageHostId = createMemo(() => {
    const hostId = workspace.state.host?.hostId;
    return hostId && workspace.runtime.accountUsage && workspace.state.status === "online" ? hostId : null;
  });
  const usageTargetKey = createMemo(() => {
    const hostId = usageHostId();
    if (!hostId) return null;
    const connected = (status().providers ?? [])
      .filter((item) => item.state === "available" && item.connectionState !== "connecting")
      .map((item) => item.id)
      .sort()
      .join(",");
    return `${hostId}:${connected}`;
  });
  const usageReady = createMemo(() => {
    const current = status();
    return (
      workspace.state.status === "online" &&
      (current.phase === "ready" ||
        Boolean(current.providers?.some((item) => item.state === "available" && item.connectionState !== "connecting")))
    );
  });
  const providersLoading = createMemo(() => {
    const current = status();
    return (
      current.phase === "starting" ||
      current.phase === "restarting" ||
      Boolean(current.providers?.some((item) => item.state === "checking" || item.connectionState === "connecting"))
    );
  });
  // Fork (docs/fork/FEATURES.md "Usage accounts stay listed offline"): losing the connection to the host keeps
  // its readings, marked stale; only another host starts a new list.
  let readHostId: string | null = null;
  createEffect(usageHostId, (hostId) => {
    if (hostId === null) {
      markStale();
      return;
    }
    if (readHostId !== null && hostId !== readHostId) reset();
    readHostId = hostId;
  });
  createEffect(
    () => usageReady() || providersLoading() || workspace.state.status !== "online",
    (refreshFollows) => {
      if (!refreshFollows) markStale();
    },
  );
  const hasReading = createMemo(() => accountUsage()?.limits.some((limit) => limit.readFailed !== true) ?? false);
  createEffect(
    createMemo(() => (usageReady() && !(hasReading() && providersLoading()) ? usageTargetKey() : null)),
    (target) => {
      if (target) void refreshUsage().catch(() => undefined);
    },
  );
  onCleanup(
    workspace.onHostEvent((event) => {
      if (event.type === "usage-changed" && untrack(usageTargetKey) && event.usage.limits.length > 0) {
        usageGeneration += 1;
        // Fork (docs/fork/FEATURES.md "Usage accounts stay listed offline"): a push names only the accounts it
        // read; the others keep their readings instead of dropping out of the list.
        setAccountUsage((current) => {
          const pushed = event.usage.limits.map((limit) =>
            keepUsageCredits(
              current?.limits.find((kept) => kept.id === limit.id && kept.accountId === limit.accountId),
              limit,
            ),
          );
          const others = (current?.limits ?? []).filter(
            (kept) => !pushed.some((limit) => limit.id === kept.id && limit.accountId === kept.accountId),
          );
          return { limits: [...pushed, ...others] };
        });
      }
      if (event.type === "usage-credits-changed" && untrack(usageTargetKey)) void refreshUsage().catch(() => undefined);
    }),
  );
  async function refreshUsage(): Promise<AccountUsage> {
    const readUsage = workspace.runtime.accountUsage;
    if (!readUsage || workspace.state.status !== "online") throw new Error(options.t("webClient.error.usageOffline"));
    const generation = ++usageGeneration;
    const resets = usageResets;
    const read = ++usageReads;
    const usage = await readUsage();
    if (generation === usageGeneration) setAccountUsage((current) => keepLastKnownUsage(current, usage));
    else if (resets === usageResets && read === usageReads)
      setAccountUsage((current) =>
        current
          ? withSignInUsage(usage, {
              limits: current.limits.map((limit) =>
                withReadCredits(
                  usage.limits.find((read) => read.id === limit.id && read.accountId === limit.accountId),
                  limit,
                ),
              ),
            })
          : current,
      );
    return usage;
  }
  function markStale(): void {
    usageGeneration += 1;
    setAccountUsage((current) =>
      current?.limits.some((limit) => limit.stale !== true)
        ? { limits: current.limits.map((limit) => (limit.stale === true ? limit : { ...limit, stale: true })) }
        : current,
    );
  }
  function reset(): void {
    usageGeneration += 1;
    usageResets += 1;
    setAccountUsage(null);
  }
  return { accountUsage, usageTargetKey, usageReady, refreshUsage, reset };
}
